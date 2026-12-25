import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  addBookMember, createAccount, createBook, createInvestmentSplit, createTransactionWithSplits, createUser,
  resetTestDatabase, setupTestDatabase,
} from "../helpers/db-utils";
import { rows } from "../helpers/sql";
import { sessionHttpClient, startHttpTestServer } from "../helpers/http-parity";
import { createInvestmentScenario, stable } from "../helpers/investment-scenario";
import { contract } from "../helpers/contract";

const securityListSchema = contract("SecurityList");
const securitySchema = contract("SecurityRow");
const securityDetailSchema = contract("SecurityDetail");
const securityLotListSchema = contract("SecurityLotList");
const securitySplitPageSchema = contract("SecuritySplitPage");
const successSchema = contract("Success");
const apiErrorSchema = contract("ApiError");

function json(method: string, body: unknown): RequestInit {
  return { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) };
}

// Full bodies are snapshots; see investments.test.ts.
describe("security HTTP parity", () => {
  let baseUrl: string;
  let stop: () => Promise<void>;
  let client: Awaited<ReturnType<typeof sessionHttpClient>>;
  let scenario: Awaited<ReturnType<typeof createInvestmentScenario>>;

  beforeAll(async () => {
    await setupTestDatabase();
    ({ baseUrl, stop } = await startHttpTestServer());
  }, 120_000);
  beforeEach(async () => {
    await resetTestDatabase();
    client = await sessionHttpClient(baseUrl);
    scenario = await createInvestmentScenario();
  });
  afterAll(async () => { await stop?.(); });

  async function ok(path: string, init?: RequestInit) {
    const response = await client.request(path, init);
    expect(response.status, path).toBe(200);
    return response.json();
  }

  async function expectError(path: string, init: RequestInit, status: number, error: string) {
    const response = await client.request(path, init);
    expect(response.status, `${init.method ?? "GET"} ${path}`).toBe(status);
    const body = await response.json();
    apiErrorSchema.parse(body);
    expect(body).toEqual({ error });
  }

  it("lists securities by name with book-wide positions and asset-leg income", async () => {
    const list = await ok("/api/b/1/securities");
    expect(list.map((row: { symbol: string }) => row.symbol)).toEqual(["BND", "IDLE", "VTI"]);
    expect(list.find((row: { symbol: string }) => row.symbol === "VTI").incomeCents).toBe(950);
    expect(list.find((row: { symbol: string }) => row.symbol === "IDLE")).toMatchObject({
      sharesMicros: 0, costBasisCents: 0, priceMicros: null, marketValueCents: null, incomeCents: 0,
    });
    securityListSchema.parse(list);
    expect(stable(list)).toMatchSnapshot();
  });

  // A client can write a reinvested dividend with gross cash legs (+D and -D
  // on cash). The income is the income legs less the expense legs, so the
  // read does not count the gross legs: D - F.
  it("reads the income of a reinvested dividend with gross cash legs as D - F", async () => {
    const dividends = await createAccount({ name: "DRIP Dividends", type: "income" });
    const fees = await createAccount({ name: "DRIP Fees", type: "expense" });
    const drip = await createTransactionWithSplits({
      date: "2025-06-01", description: "VTI reinvested",
      splits: [
        // D = 1000, G = 900, F = 20, R = 80.
        { accountId: scenario.brokerage.id, amount: 900 }, { accountId: fees.id, amount: 20 },
        { accountId: dividends.id, amount: -1000 },
        { accountId: scenario.cash.id, amount: 1000 }, { accountId: scenario.cash.id, amount: -1000 },
        { accountId: scenario.cash.id, amount: 80 },
      ],
    });
    for (const split of [
      { action: "dividend" as const, sharesMicros: 0, priceMicros: 0 },
      { action: "buy" as const, sharesMicros: 1_000_000, priceMicros: 9_000_000, feesCents: 20 },
    ]) {
      await createInvestmentSplit({ ...split, transactionId: drip.id, accountId: scenario.brokerage.id, securityId: scenario.vti.id });
    }
    const list = await ok("/api/b/1/securities");
    // 950 from the dividend of the scenario, 980 from the reinvested one.
    expect(list.find((row: { symbol: string }) => row.symbol === "VTI").incomeCents).toBe(1930);
    const page = await ok(`/api/b/1/securities/${scenario.vti.id}/splits?limit=1000`);
    const income = page.splits.filter((row: { transactionId: number; action: string }) =>
      row.transactionId === drip.id && row.action === "dividend");
    expect(income.map((row: { cashAmountCents: number }) => row.cashAmountCents)).toEqual([980]);
  });

  it("creates a trimmed security and refuses a case-insensitive duplicate symbol", async () => {
    const created = await ok("/api/b/1/securities", json("POST", {
      name: "﻿ Money Market ", symbol: " mmf", securityType: "mutual_fund",
      fetchPrices: true, fixedPriceMicros: 1_000_000, bookId: 999,
    }));
    securitySchema.parse(created);
    expect(created).toMatchObject({
      bookId: 1, name: "Money Market", symbol: "mmf", securityType: "mutual_fund",
      fetchPrices: false, fixedPriceMicros: 1_000_000,
    });
    expect(Math.abs(Date.parse(created.createdAt) - Date.now())).toBeLessThan(60_000);
    const plain = await ok("/api/b/1/securities", json("POST", { name: "Plain", symbol: "PLN", securityType: "stock" }));
    securitySchema.parse(plain);
    expect(plain).toMatchObject({ fetchPrices: true, fixedPriceMicros: null, promptPrices: true });
    const quiet = await ok("/api/b/1/securities", json("POST", {
      name: "Plan Trust", symbol: "TRUST", securityType: "mutual_fund", fetchPrices: false, promptPrices: false,
    }));
    securitySchema.parse(quiet);
    expect(quiet).toMatchObject({ fetchPrices: false, promptPrices: false });
    await expectError("/api/b/1/securities", json("POST", { name: "Again", symbol: " VTi ", securityType: "etf" }),
      409, `A security with symbol "VTi" already exists (id ${scenario.vti.id})`);
    for (const [body, error] of [
      [[], "The request body must be a JSON object"],
      [{ name: " ", symbol: "X", securityType: "etf" }, "name: must not be blank"],
      [{ name: 5, symbol: "X", securityType: "etf" }, "name: invalid type: number, expected a string"],
      [{ name: "A" }, "missing field `symbol`"],
      [{ name: "A", symbol: "B" }, "missing field `securityType`"],
      [{ name: "A", symbol: "B", securityType: "bond" }, "securityType: must be one of: etf, mutual_fund, stock"],
      [{ name: "A", symbol: "B", securityType: "etf", fetchPrices: null }, "fetchPrices: invalid type: null, expected a boolean"],
      [{ name: "A", symbol: "B", securityType: "etf", promptPrices: null }, "promptPrices: invalid type: null, expected a boolean"],
      [{ name: "A", symbol: "B", securityType: "etf", fixedPriceMicros: 1.5 }, "fixedPriceMicros: must be a positive integer"],
      [{ name: "A", symbol: "B", securityType: "etf", fixedPriceMicros: 0 }, "fixedPriceMicros: must be a positive integer"],
    ] as const) {
      await expectError("/api/b/1/securities", json("POST", body), 400, error);
    }
    await expectError("/api/b/1/securities", { method: "POST", body: "{" }, 400, "Invalid JSON body");
    // The symbol check trims first, so a trailing space still clashes.
    await expectError("/api/b/1/securities", json("POST", { name: "Plain", symbol: "PLN ", securityType: "stock" }),
      409, `A security with symbol "PLN" already exists (id ${plain.id})`);
  });

  it("reads, updates, and deletes one security with the Node errors", async () => {
    const path = `/api/b/1/securities/${scenario.idle.id}`;
    securitySchema.parse(await ok(path));
    expect(stable(await ok(path))).toMatchSnapshot("read");
    expect((await ok(`/api/b/1/securities/${scenario.idle.id}abc`)).id).toBe(scenario.idle.id);
    await expectError("/api/b/1/securities/abc", {}, 400, "Invalid security id");
    await expectError("/api/b/1/securities/999999", {}, 404, "Security not found");
    await expectError("/api/b/1/securities/3000000000", {}, 404, "Security not found");

    const updated = await ok(path, json("PUT", { name: " Renamed ", fixedPriceMicros: 2_000_000, fetchPrices: true }));
    securitySchema.parse(updated);
    expect(updated).toMatchObject({ name: "Renamed", symbol: "IDLE", fetchPrices: false, fixedPriceMicros: 2_000_000 });
    const cleared = await ok(path, json("PUT", { fixedPriceMicros: null }));
    securitySchema.parse(cleared);
    expect(cleared).toMatchObject({ fetchPrices: false, fixedPriceMicros: null, promptPrices: true });
    const quiet = await ok(path, json("PUT", { promptPrices: false }));
    expect(quiet).toEqual({ ...cleared, promptPrices: false });
    // Another edit keeps it, and the list and the detail give it.
    expect(await ok(path, json("PUT", { name: "Renamed" }))).toMatchObject({ promptPrices: false });
    const list = await ok("/api/b/1/securities");
    expect(list.find((row: { id: number }) => row.id === scenario.idle.id)).toMatchObject({ promptPrices: false });
    expect((await ok(`${path}/detail`)).security).toMatchObject({ promptPrices: false });
    for (const [id, body, status, error] of [
      [scenario.idle.id, null, 400, "The request body must be a JSON object"],
      [scenario.idle.id, {}, 400, "No fields to update"],
      [scenario.idle.id, { symbol: " " }, 400, "symbol: must not be blank"],
      [scenario.idle.id, { name: null }, 400, "name: invalid type: null, expected a string"],
      [scenario.idle.id, { fixedPriceMicros: 0 }, 400, "fixedPriceMicros: must be a positive integer"],
      [scenario.idle.id, { fetchPrices: "x" }, 400, "fetchPrices: invalid type: string \"x\", expected a boolean"],
      [scenario.idle.id, { securityType: null }, 400, "securityType: must be one of: etf, mutual_fund, stock"],
      [scenario.idle.id, { symbol: "vti" }, 409, `A security with symbol "vti" already exists (id ${scenario.vti.id})`],
      ["abc", { name: "X" }, 400, "Invalid security id"],
      ["abc", null, 400, "Invalid security id"],
      ["999999", { name: "X" }, 404, "Security not found"],
      ["3000000000", {}, 404, "Security not found"],
      ["3000000000", { name: "X" }, 404, "Security not found"],
    ] as const) {
      await expectError(`/api/b/1/securities/${id}`, json("PUT", body), status, error);
    }
    await expectError(path, { method: "PUT", body: "{" }, 400, "Invalid JSON body");

    await expectError(`/api/b/1/securities/${scenario.vti.id}`, { method: "DELETE" }, 400,
      "Cannot delete security with investment transactions");
    await expectError("/api/b/1/securities/999999", { method: "DELETE" }, 404, "Security not found");
    await expectError("/api/b/1/securities/abc", { method: "DELETE" }, 400, "Invalid security id");
    const deleted = await ok(path, { method: "DELETE" });
    successSchema.parse(deleted);
    expect(deleted).toEqual({ success: true });
    expect(await rows("SELECT * FROM securities WHERE id = $1", [scenario.idle.id])).toEqual([]);
  });

  it("returns detail with per-account positions, lot basis, and newest-first splits", async () => {
    const detail = await ok(`/api/b/1/securities/${scenario.vti.id}/detail`);
    expect(detail.security).toMatchObject({ symbol: "VTI", latestPriceMicros: 120_333_333, latestPriceDate: "2025-06-02" });
    expect(detail.positionsByAccount.map((row: { accountName: string }) => row.accountName))
      .toEqual(["Brokerage", "Closed Brokerage"]);
    securityDetailSchema.parse(detail);
    expect(stable(detail)).toMatchSnapshot("vti");
    const fixed = await ok(`/api/b/1/securities/${scenario.bnd.id}/detail`);
    expect(stable(fixed.security)).toMatchObject({ latestPriceMicros: 1_000_000, latestPriceDate: "<today>" });
    securityDetailSchema.parse(fixed);
    expect(stable(fixed)).toMatchSnapshot("bnd");
    await expectError("/api/b/1/securities/abc/detail", {}, 400, "Invalid security id");
    await expectError("/api/b/1/securities/999999/detail", {}, 404, "Security not found");
  });

  it("lists open lots oldest first", async () => {
    const lots = await ok(`/api/b/1/securities/${scenario.vti.id}/lots`);
    securityLotListSchema.parse(lots);
    expect(lots.length).toBeGreaterThan(0);
    expect(lots.every((lot: { sharesMicros: number }) => lot.sharesMicros > 0)).toBe(true);
    expect(lots).toMatchSnapshot();
    await expectError("/api/b/1/securities/999999/lots", {}, 404, "Security not found");
  });

  it("pages investment splits and adds the cash amount of income rows", async () => {
    const path = `/api/b/1/securities/${scenario.vti.id}/splits`;
    const first = await ok(`${path}?limit=3`);
    expect(first).toMatchObject({ totalCount: 14, hasMore: true });
    expect(first.splits).toHaveLength(3);
    const income = first.splits.find((row: { action: string }) => row.action === "dividend");
    expect(income.cashAmountCents).toBe(950);
    expect(first.splits.find((row: { action: string }) => row.action !== "dividend")).not.toHaveProperty("cashAmountCents");
    securitySplitPageSchema.parse(first);
    expect(stable(first)).toMatchSnapshot("first page");
    const last = await ok(`${path}?limit=4&offset=12`);
    securitySplitPageSchema.parse(last);
    expect(stable(last)).toMatchSnapshot("last page");
    expect(await ok(`${path}?limit=1e300&offset=-1`)).toEqual(await ok(path));
    expect((await ok(`${path}?limit=1000`)).splits).toHaveLength(14);
    // Number() trims U+FEFF, and U+0085 makes the value NaN, so the default applies.
    expect((await ok(`${path}?limit=%EF%BB%BF3`)).splits).toHaveLength(3);
    expect((await ok(`${path}?limit=%C2%853`)).splits).toHaveLength(14);
    await expectError("/api/b/1/securities/999999/splits", {}, 404, "Security not found");
  });

  it("answers 404 for a book of which the user is not a member", async () => {
    const other = await createUser({ username: "other" });
    const book = await createBook({ name: "Other Book", userId: other.id });
    for (const path of [
      `/api/b/${book.id}/securities`, `/api/b/${book.id}/securities/1`,
      `/api/b/${book.id}/securities/1/detail`, `/api/b/${book.id}/securities/1/lots`,
      `/api/b/${book.id}/securities/1/splits`,
    ]) {
      await expectError(path, {}, 404, "Book not found");
    }
    await expectError(`/api/b/${book.id}/securities`, json("POST", { name: "X", symbol: "X", securityType: "etf" }), 404, "Book not found");
    await expectError(`/api/b/${book.id}/securities/1`, json("PUT", { name: "X" }), 404, "Book not found");
    await expectError(`/api/b/${book.id}/securities/1`, { method: "DELETE" }, 404, "Book not found");
  });

  it("denies viewers every security write", async () => {
    const owner = await createUser({ username: "owner" });
    const shared = await createBook({ name: "Shared", userId: owner.id });
    await addBookMember({ bookId: shared.id, userId: 1, role: "viewer" });
    const readOnly = "You have read-only access to this book";
    expect(await ok(`/api/b/${shared.id}/securities`)).toEqual([]);
    await expectError(`/api/b/${shared.id}/securities`, { method: "POST", body: "{" }, 403, readOnly);
    await expectError(`/api/b/${shared.id}/securities/1`, json("PUT", { name: "X" }), 403, readOnly);
    await expectError(`/api/b/${shared.id}/securities/1`, { method: "DELETE" }, 403, readOnly);
  });
});
