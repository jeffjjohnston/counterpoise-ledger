import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { toDateString } from "../../lib/formatters";
import {
  addBookMember, createAccount, createBook, createInvestmentSplit, createSecurity, createSecurityPrice,
  createTransactionWithSplits, createUser, resetTestDatabase, setupTestDatabase,
} from "../helpers/db-utils";
import { rows } from "../helpers/sql";
import { sessionHttpClient, startHttpTestServer } from "../helpers/http-parity";
import { contract } from "../helpers/contract";

const pricePageSchema = contract("SecurityPricePage");
const pricesDueSchema = contract("PricesDue");
const bulkResultSchema = contract("BulkUpdatePricesResult");
const tiingoResultSchema = contract("FetchTiingoPricesResult");
const successSchema = contract("Success");
const apiErrorSchema = contract("ApiError");

function json(method: string, body: unknown): RequestInit {
  return { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) };
}

type Client = Awaited<ReturnType<typeof sessionHttpClient>>;

async function ok(client: Client, path: string, init?: RequestInit) {
  const response = await client.request(path, init);
  expect(response.status, `${init?.method ?? "GET"} ${path}`).toBe(200);
  return response.json();
}

async function expectError(client: Client, path: string, init: RequestInit, status: number, error: string) {
  const response = await client.request(path, init);
  expect(response.status, `${init.method ?? "GET"} ${path} ${String(init.body)}`).toBe(status);
  const body = await response.json();
  apiErrorSchema.parse(body);
  expect(body).toEqual({ error });
}

async function pricesOf(securityId: number) {
  return rows<{ priceDate: string; priceMicros: number; source: string | null }>(
    "SELECT price_date, price_micros, source FROM security_prices WHERE security_id = $1 ORDER BY price_date",
    [securityId],
  );
}

/** Buy (or sell) shares in a fresh transaction on the given account. */
async function trade(accountId: number, securityId: number, action: "buy" | "sell", sharesMicros: number, date: string) {
  const transaction = await createTransactionWithSplits({
    date, description: `${action} ${date}`,
    splits: [{ accountId, amount: 100 }, { accountId, amount: -100 }],
  });
  await createInvestmentSplit({ transactionId: transaction.id, accountId, securityId, action, sharesMicros, priceMicros: 1_000_000 });
}

/** JavaScript `Date#getDay`: Sunday is 0 and Saturday is 6. */
function lastWeekday(): string {
  const date = new Date();
  while (date.getDay() === 0 || date.getDay() === 6) date.setDate(date.getDate() - 1);
  return toDateString(date);
}

const TIINGO_KEY = "test-key";

/**
 * The replies of the Tiingo mock, by decoded symbol. An unknown symbol is a
 * 404. The server may not call the real API.
 */
const TIINGO_REPLIES: Record<string, { status: number; body?: unknown; raw?: string }> = {
  VTI: { status: 200, body: [{ ticker: "VTI", date: "2026-07-02T00:00:00.000Z", close: 300.1, adjClose: 299.123456 }] },
  bnd: { status: 200, body: [{ ticker: "BND", date: "2026-07-01", close: 73, adjClose: 73 }, { date: "2026-06-30", adjClose: 1 }] },
  "ß": { status: 200, body: [{ date: "2026-07-02T00:00:00.000Z", adjClose: 1.5 }] },
  EMPTY: { status: 200, body: [] },
  NULLBODY: { status: 200, body: null },
  NOADJ: { status: 200, body: [{ date: "2026-07-02T12:00:00Z" }] },
  NULLADJ: { status: 200, body: [{ date: "2026-07-02", adjClose: null }] },
  NODATE: { status: 200, body: [{ adjClose: 1 }] },
  NULLDATE: { status: 200, body: [{ adjClose: 1, date: null }] },
  BADDATE: { status: 200, body: [{ adjClose: 1, date: 5 }] },
  OBJ: { status: 200, body: { detail: "Not found." } },
  NULLFIRST: { status: 200, body: [null] },
  LENGTHZERO: { status: 200, body: { length: 0 } },
  BROKE: { status: 500, body: { detail: "broken" } },
  LIMITED: { status: 429, body: { detail: "Too many requests" } },
  "5": { status: 200, body: [{ date: "2026-07-02", adjClose: 5 }] },
  null: { status: 200, body: [{ date: "2026-07-02", adjClose: 5 }] },
  "[object Object]": { status: 200, body: [{ date: "2026-07-02", adjClose: 5 }] },
  // Beyond the double range, so JSON.parse reads Infinity.
  OVER: { status: 200, raw: '[{"date":"2026-07-02","adjClose":1e400}]' },
};

async function startTiingoMock(): Promise<{ url: string; requests: string[]; server: Server }> {
  const requests: string[] = [];
  const server = createServer((request, response) => {
    requests.push(request.url ?? "");
    const url = new URL(request.url ?? "/", "http://mock");
    const match = /^\/tiingo\/daily\/([^/]*)\/prices$/.exec(url.pathname);
    // The key goes only in the Authorization header, never in the URL:
    // traces record the URL of each outgoing request.
    const reply = match && request.headers.authorization === `Token ${TIINGO_KEY}` && url.search === ""
      ? TIINGO_REPLIES[decodeURIComponent(match[1])]
      : undefined;
    const { status, body, raw } = reply ?? { status: 404, body: { detail: "Not found." } };
    response.writeHead(status, { "content-type": "application/json" });
    response.end(raw ?? JSON.stringify(body));
  });
  await new Promise<void>((resolveReady) => server.listen(0, "127.0.0.1", () => resolveReady()));
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}`, requests, server };
}

beforeAll(async () => {
  await setupTestDatabase();
}, 120_000);

describe("security price HTTP parity", () => {
  let baseUrl: string;
  let stop: () => Promise<void>;
  let client: Client;
  let tiingo: Awaited<ReturnType<typeof startTiingoMock>>;

  beforeAll(async () => {
    tiingo = await startTiingoMock();
    ({ baseUrl, stop } = await startHttpTestServer({ TIINGO_API_KEY: TIINGO_KEY, TIINGO_API_URL: tiingo.url }));
  }, 120_000);
  beforeEach(async () => {
    await resetTestDatabase();
    client = await sessionHttpClient(baseUrl);
    tiingo.requests.length = 0;
  });
  afterAll(async () => {
    await stop?.();
    await new Promise((resolveClosed) => tiingo?.server.close(resolveClosed));
  });

  it("pages the price history newest first", async () => {
    const acme = await createSecurity({ name: "Acme", symbol: "ACME", securityType: "stock" });
    const other = await createSecurity({ name: "Other", symbol: "OTH", securityType: "stock" });
    await createSecurityPrice({ securityId: acme.id, priceDate: "2024-01-10", priceMicros: 10_000_000, source: "manual" });
    await createSecurityPrice({ securityId: acme.id, priceDate: "2024-03-10", priceMicros: 12_000_000 });
    await createSecurityPrice({ securityId: acme.id, priceDate: "2024-02-10", priceMicros: 11_000_000, source: "tiingo" });
    await createSecurityPrice({ securityId: other.id, priceDate: "2024-04-10", priceMicros: 1 });
    const path = `/api/b/1/securities/${acme.id}/prices`;

    const all = {
      prices: [
        { priceDate: "2024-03-10", priceMicros: 12_000_000, source: null },
        { priceDate: "2024-02-10", priceMicros: 11_000_000, source: "tiingo" },
        { priceDate: "2024-01-10", priceMicros: 10_000_000, source: "manual" },
      ],
      totalCount: 3,
      hasMore: false,
    };
    expect(pricePageSchema.parse(await ok(client, path))).toEqual(all);
    expect(await ok(client, `${path}?limit=2`)).toEqual({ ...all, prices: all.prices.slice(0, 2), hasMore: true });
    expect(await ok(client, `${path}?limit=2&offset=2`)).toEqual({ ...all, prices: all.prices.slice(2) });
    expect(await ok(client, `${path}?offset=5`)).toEqual({ ...all, prices: [] });
    // A malformed value falls back to its default.
    for (const query of ["limit=abc&offset=x", "limit=0&offset=-1", "limit=1.5", "limit=1e300", "limit=&offset="]) {
      expect(await ok(client, `${path}?${query}`), query).toEqual(all);
    }
    expect((await ok(client, `/api/b/1/securities/${acme.id}abc/prices?limit=1`)).prices).toHaveLength(1);

    await expectError(client, "/api/b/1/securities/abc/prices", {}, 400, "Invalid security id");
    await expectError(client, "/api/b/1/securities/999999/prices", {}, 404, "Security not found");
    await expectError(client, "/api/b/1/securities/3000000000/prices", {}, 404, "Security not found");
  });

  it("filters the price history to an inclusive date range", async () => {
    const acme = await createSecurity({ name: "Acme", symbol: "ACME", securityType: "stock" });
    for (const [priceDate, priceMicros] of [
      ["2024-01-10", 10_000_000], ["2024-02-10", 11_000_000], ["2024-03-10", 12_000_000], ["2024-04-10", 13_000_000],
    ] as const) {
      await createSecurityPrice({ securityId: acme.id, priceDate, priceMicros });
    }
    const path = `/api/b/1/securities/${acme.id}/prices`;
    const dates = (body: { prices: { priceDate: string }[] }) => body.prices.map((price) => price.priceDate);

    // Both bounds are inclusive. The count is the count in the range.
    const both = pricePageSchema.parse(await ok(client, `${path}?startDate=2024-02-10&endDate=2024-03-10`));
    expect(dates(both)).toEqual(["2024-03-10", "2024-02-10"]);
    expect(both).toMatchObject({ totalCount: 2, hasMore: false });
    // One bound is enough.
    const fromFeb = await ok(client, `${path}?startDate=2024-02-11`);
    expect(dates(fromFeb)).toEqual(["2024-04-10", "2024-03-10"]);
    expect(fromFeb.totalCount).toBe(2);
    const toFeb = await ok(client, `${path}?endDate=2024-02-10`);
    expect(dates(toFeb)).toEqual(["2024-02-10", "2024-01-10"]);
    expect(toFeb.totalCount).toBe(2);
    // Paging counts only rows in the range.
    const paged = await ok(client, `${path}?startDate=2024-02-10&limit=2`);
    expect(dates(paged)).toEqual(["2024-04-10", "2024-03-10"]);
    expect(paged).toMatchObject({ totalCount: 3, hasMore: true });
    // A range with no row is empty. An equal start and end is one day.
    expect(await ok(client, `${path}?startDate=2025-01-01`)).toEqual({ prices: [], totalCount: 0, hasMore: false });
    expect(dates(await ok(client, `${path}?startDate=2024-03-10&endDate=2024-03-10`))).toEqual(["2024-03-10"]);

    await expectError(client, `${path}?startDate=2024-13-01`, {}, 400, "Invalid ISO date");
    await expectError(client, `${path}?endDate=yesterday`, {}, 400, "Invalid ISO date");
    await expectError(client, `${path}?startDate=2024-03-10&endDate=2024-03-09`, {}, 400,
      "startDate must not be after endDate");
  });

  it("returns up to 5000 price rows for one request", async () => {
    const acme = await createSecurity({ name: "Acme", symbol: "ACME", securityType: "stock" });
    const first = Date.UTC(2020, 0, 1);
    for (let day = 0; day < 300; day += 1) {
      const priceDate = new Date(first + day * 86_400_000).toISOString().slice(0, 10);
      await createSecurityPrice({ securityId: acme.id, priceDate, priceMicros: 1_000_000 + day });
    }
    const path = `/api/b/1/securities/${acme.id}/prices`;

    const all = await ok(client, `${path}?limit=300`);
    expect(all.prices).toHaveLength(300);
    expect(all).toMatchObject({ totalCount: 300, hasMore: false });
    // The default page stays 50.
    expect((await ok(client, path)).prices).toHaveLength(50);
    // A limit above the cap is capped, not refused.
    expect((await ok(client, `${path}?limit=999999`)).prices).toHaveLength(300);
  });

  it("updates a price in place or moves it to another date", async () => {
    const acme = await createSecurity({ name: "Acme", symbol: "ACME", securityType: "stock" });
    await createSecurityPrice({ securityId: acme.id, priceDate: "2025-01-10", priceMicros: 5_000_000, source: "manual" });
    await createSecurityPrice({ securityId: acme.id, priceDate: "2025-01-11", priceMicros: 6_000_000, source: "manual" });
    const path = `/api/b/1/securities/${acme.id}/prices/2025-01-10`;

    // The same date: the entry changes in place.
    expect(successSchema.parse(await ok(client, path, json("PUT", { priceDate: "2025-01-10", priceMicros: 7_000_000, source: "tiingo" }))))
      .toEqual({ success: true });
    expect((await pricesOf(acme.id))[0]).toEqual({ priceDate: "2025-01-10", priceMicros: 7_000_000, source: "tiingo" });
    // An absent source clears it.
    await ok(client, path, json("PUT", { priceDate: "2025-01-10", priceMicros: 7_500_000, bookId: 99 }));
    expect((await pricesOf(acme.id))[0]).toEqual({ priceDate: "2025-01-10", priceMicros: 7_500_000, source: null });

    await expectError(client, path, json("PUT", { priceDate: "2025-01-11", priceMicros: 1 }), 409,
      "A price already exists for 2025-01-11");
    // A new date: the entry moves. PUT never adds an entry for a date that has none.
    expect(successSchema.parse(await ok(client, path, json("PUT", { priceDate: "2025-01-20", priceMicros: 8_000_000, source: "manual" }))))
      .toEqual({ success: true });
    expect(await pricesOf(acme.id)).toEqual([
      { priceDate: "2025-01-11", priceMicros: 6_000_000, source: "manual" },
      { priceDate: "2025-01-20", priceMicros: 8_000_000, source: "manual" },
    ]);
    await expectError(client, path, json("PUT", { priceDate: "2025-01-10", priceMicros: 1 }), 404, "Price entry not found");
  });

  it("stores a source string, clears it on null, and refuses another type", async () => {
    const acme = await createSecurity({ name: "Acme", symbol: "ACME", securityType: "stock" });
    await createSecurityPrice({ securityId: acme.id, priceDate: "2025-01-10", priceMicros: 5_000_000 });
    const path = `/api/b/1/securities/${acme.id}/prices/2025-01-10`;
    const put = (source: unknown) =>
      client.request(path, json("PUT", { priceDate: "2025-01-10", priceMicros: 5_000_000, source }));
    for (const [source, stored] of [["manual", "manual"], ["", ""], [null, null]] as const) {
      expect((await put(source)).status).toBe(200);
      expect((await pricesOf(acme.id))[0].source).toBe(stored);
    }
    await put("manual");
    for (const source of [5, 1.5, true, false, { a: 1 }, [1, "b"]]) {
      await expectError(client, path, json("PUT", { priceDate: "2025-01-10", priceMicros: 5_000_000, source }), 400,
        "source: must be a string or null");
    }
    expect((await pricesOf(acme.id))[0].source).toBe("manual");
  });

  it("validates a price update in the Node order", async () => {
    const acme = await createSecurity({ name: "Acme", symbol: "ACME", securityType: "stock" });
    const owner = await createUser({ username: "owner" });
    const otherBook = await createBook({ name: "Other", userId: owner.id });
    const foreign = await createSecurity({ name: "Foreign", symbol: "FOR", securityType: "stock", bookId: otherBook.id });
    await createSecurityPrice({ securityId: foreign.id, priceDate: "2025-01-10", priceMicros: 1, bookId: otherBook.id });
    await createSecurityPrice({ securityId: acme.id, priceDate: "2025-01-10", priceMicros: 5_000_000 });
    const valid = { priceDate: "2025-01-10", priceMicros: 1 };
    const path = `/api/b/1/securities/${acme.id}/prices/2025-01-10`;

    const badDate = "priceDate: must be a date as YYYY-MM-DD";
    const badPrice = "priceMicros: must be a positive integer";
    for (const [body, error] of [
      [null, "The request body must be a JSON object"],
      [[], "The request body must be a JSON object"],
      ["x", "The request body must be a JSON object"],
      [{}, "missing field `priceDate`"],
      [{ priceDate: "2025-02-30", priceMicros: 1 }, badDate],
      [{ priceDate: "20250110", priceMicros: 1 }, badDate],
      [{ priceDate: 20250110, priceMicros: 1 }, badDate],
      [{ priceDate: "2025-01-10" }, "missing field `priceMicros`"],
      [{ priceDate: "2025-01-10", priceMicros: "5" }, badPrice],
      [{ priceDate: "2025-01-10", priceMicros: 1.5 }, badPrice],
      [{ priceDate: "2025-01-10", priceMicros: 0 }, badPrice],
      [{ priceDate: "2025-01-10", priceMicros: -1 }, badPrice],
      [{ priceDate: "2025-01-10", priceMicros: 9_007_199_254_740_992 }, badPrice],
      [{ priceDate: "2025-01-10", priceMicros: 1, source: 5 }, "source: must be a string or null"],
    ] as const) {
      await expectError(client, path, json("PUT", body), 400, error);
    }
    expect(await pricesOf(acme.id)).toEqual([{ priceDate: "2025-01-10", priceMicros: 5_000_000, source: null }]);

    // The ID is checked before the body is read (400 when it is not a
    // number, 404 when it is outside the int4 range), and the body before
    // the security is looked up.
    await expectError(client, "/api/b/1/securities/abc/prices/2025-01-10", { method: "PUT", body: "{" }, 400, "Invalid security id");
    await expectError(client, path, { method: "PUT", body: "{" }, 400, "Invalid JSON body");
    await expectError(client, "/api/b/1/securities/3000000000/prices/2025-01-10", json("PUT", {}), 404, "Security not found");
    await expectError(client, "/api/b/1/securities/3000000000/prices/2025-01-10", json("PUT", valid), 404, "Security not found");
    await expectError(client, "/api/b/1/securities/999999/prices/2025-01-10", json("PUT", valid), 404, "Security not found");
    await expectError(client, `/api/b/1/securities/${foreign.id}/prices/2025-01-10`, json("PUT", valid), 404, "Security not found");
    expect(await pricesOf(foreign.id)).toEqual([{ priceDate: "2025-01-10", priceMicros: 1, source: null }]);
  });

  it("deletes a price entry", async () => {
    const acme = await createSecurity({ name: "Acme", symbol: "ACME", securityType: "stock" });
    await createSecurityPrice({ securityId: acme.id, priceDate: "2025-01-10", priceMicros: 5_000_000 });
    await createSecurityPrice({ securityId: acme.id, priceDate: "2025-01-11", priceMicros: 6_000_000 });
    const path = `/api/b/1/securities/${acme.id}/prices/2025-01-10`;

    expect(successSchema.parse(await ok(client, path, { method: "DELETE" }))).toEqual({ success: true });
    expect(await pricesOf(acme.id)).toEqual([{ priceDate: "2025-01-11", priceMicros: 6_000_000, source: null }]);
    await expectError(client, path, { method: "DELETE" }, 404, "Price entry not found");
    await expectError(client, "/api/b/1/securities/abc/prices/2025-01-11", { method: "DELETE" }, 400, "Invalid security id");
    await expectError(client, "/api/b/1/securities/999999/prices/2025-01-11", { method: "DELETE" }, 404, "Security not found");
    await expectError(client, "/api/b/1/securities/3000000000/prices/2025-01-11", { method: "DELETE" }, 404,
      "Security not found");
  });

  it("writes bulk prices, keeps the source of an updated row, and drops malformed items", async () => {
    const acme = await createSecurity({ name: "Acme", symbol: "ACME", securityType: "stock" });
    const beta = await createSecurity({ name: "Beta", symbol: "BETA", securityType: "stock" });
    await createSecurityPrice({ securityId: acme.id, priceDate: "2025-01-01", priceMicros: 10_000_000, source: "tiingo" });

    expect(bulkResultSchema.parse(await ok(client, "/api/b/1/security-prices/bulk", json("POST", {
      bookId: 99,
      priceUpdates: [
        { securityId: acme.id, priceMicros: 11_500_000, priceDate: "2025-01-01" },
        { securityId: acme.id, priceMicros: 12_250_000, priceDate: "2025-01-02", source: "tiingo" },
        { securityId: beta.id, priceMicros: 1, priceDate: "2025-01-02" },
        { securityId: beta.id, priceMicros: 2, priceDate: "2025-01-02" },
        { securityId: beta.id, priceMicros: 3.5, priceDate: "2025-01-03" },
        { securityId: beta.id, priceMicros: 3, priceDate: "2025-02-30" },
        { securityId: "1", priceMicros: 3, priceDate: "2025-01-04" },
        [beta.id, 3, "2025-01-05"],
        null,
      ],
    })))).toEqual({ message: "Successfully updated 4 price(s)", count: 4 });
    expect(await pricesOf(acme.id)).toEqual([
      { priceDate: "2025-01-01", priceMicros: 11_500_000, source: "tiingo" },
      { priceDate: "2025-01-02", priceMicros: 12_250_000, source: "manual" },
    ]);
    expect(await pricesOf(beta.id)).toEqual([{ priceDate: "2025-01-02", priceMicros: 2, source: "manual" }]);
  });

  it("refuses a bulk write in the Node order and writes nothing", async () => {
    const acme = await createSecurity({ name: "Acme", symbol: "ACME", securityType: "stock" });
    const owner = await createUser({ username: "owner" });
    const otherBook = await createBook({ name: "Other", userId: owner.id });
    const foreign = await createSecurity({ name: "Foreign", symbol: "FOR", securityType: "stock", bookId: otherBook.id });
    const item = (securityId: number) => ({ securityId, priceMicros: 1, priceDate: "2025-01-02" });
    const path = "/api/b/1/security-prices/bulk";

    for (const [body, error] of [
      [null, "The request body must be a JSON object"],
      [[], "The request body must be a JSON object"],
      [{}, "missing field `priceUpdates`"],
      [{ priceUpdates: {} }, "priceUpdates: must be an array"],
      [{ priceUpdates: [] }, "No valid price updates provided"],
      [{ priceUpdates: [{ securityId: acme.id, priceMicros: 0, priceDate: "2025-01-02" }, 5] }, "No valid price updates provided"],
      [{ priceUpdates: [item(acme.id), item(foreign.id)] }, "One or more securities do not belong to this book"],
      [{ priceUpdates: [item(acme.id), item(999999)] }, "One or more securities do not belong to this book"],
    ] as const) {
      await expectError(client, path, json("POST", body), 400, error);
    }
    await expectError(client, path, json("POST", { priceUpdates: [item(acme.id), item(3_000_000_000)] }), 500,
      "Failed to update security prices");
    await expectError(client, path, { method: "POST", body: "{" }, 400, "Invalid JSON body");
    expect(await pricesOf(acme.id)).toEqual([]);
  });

  it("lists manually priced open positions that lack the due date's price", async () => {
    const brokerage = await createAccount({ name: "Brokerage", type: "asset", subtype: "investment" });
    const vti = await createSecurity({ name: "VTI", symbol: "VTI", securityType: "etf" });
    await createSecurityPrice({ securityId: vti.id, priceDate: "2026-06-30", priceMicros: 1 });
    // The newest fetched price sets the due date, held or not.
    const bnd = await createSecurity({ name: "BND", symbol: "BND", securityType: "etf" });
    await createSecurityPrice({ securityId: bnd.id, priceDate: "2026-07-02", priceMicros: 1 });
    await trade(brokerage.id, vti.id, "buy", 1_000_000, "2026-06-01");

    const stale = await createSecurity({ name: "banana call", symbol: "BAN", securityType: "stock", fetchPrices: false });
    await trade(brokerage.id, stale.id, "buy", 2_000_000, "2026-06-05");
    await createSecurityPrice({ securityId: stale.id, priceDate: "2026-07-01", priceMicros: 4_350_000 });
    const never = await createSecurity({ name: "Apple put", symbol: "APP", securityType: "stock", fetchPrices: false });
    await trade(brokerage.id, never.id, "buy", 1_000_000, "2026-07-01");
    const umlaut = await createSecurity({ name: "Äpfel", symbol: "APF", securityType: "stock", fetchPrices: false });
    await trade(brokerage.id, umlaut.id, "buy", 1_000_000, "2026-07-01");
    await createSecurityPrice({ securityId: umlaut.id, priceDate: "2026-06-01", priceMicros: 7 });
    const current = await createSecurity({ name: "Current", symbol: "CUR", securityType: "stock", fetchPrices: false });
    await trade(brokerage.id, current.id, "buy", 1_000_000, "2026-06-01");
    await createSecurityPrice({ securityId: current.id, priceDate: "2026-07-02", priceMicros: 1 });
    const closed = await createSecurity({ name: "Closed", symbol: "CLO", securityType: "stock", fetchPrices: false });
    await trade(brokerage.id, closed.id, "buy", 1_000_000, "2026-05-01");
    await trade(brokerage.id, closed.id, "sell", 1_000_000, "2026-06-30");
    const fixed = await createSecurity({
      name: "Money Market", symbol: "MMF", securityType: "mutual_fund", fetchPrices: false, fixedPriceMicros: 1_000_000,
    });
    await trade(brokerage.id, fixed.id, "buy", 5_000_000, "2026-06-01");
    // A fund priced on a quarterly statement: its price is old, and no one asks.
    const statement = await createSecurity({
      name: "Plan Trust 2035", symbol: "TRUST", securityType: "mutual_fund", fetchPrices: false, promptPrices: false,
    });
    await trade(brokerage.id, statement.id, "buy", 1_000_000, "2026-03-31");
    await createSecurityPrice({ securityId: statement.id, priceDate: "2026-03-31", priceMicros: 50_000_000 });

    expect(pricesDueSchema.parse(await ok(client, "/api/b/1/securities/prices-due"))).toEqual({
      dueDate: "2026-07-02",
      securities: [
        { securityId: umlaut.id, name: "Äpfel", symbol: "APF", lastPriceMicros: 7, lastPriceDate: "2026-06-01" },
        { securityId: never.id, name: "Apple put", symbol: "APP", lastPriceMicros: null, lastPriceDate: null },
        { securityId: stale.id, name: "banana call", symbol: "BAN", lastPriceMicros: 4_350_000, lastPriceDate: "2026-07-01" },
      ],
    });
  });

  it("falls back to the last weekday and returns nothing without manual securities", async () => {
    expect(pricesDueSchema.parse(await ok(client, "/api/b/1/securities/prices-due")))
      .toEqual({ dueDate: null, securities: [] });
    const brokerage = await createAccount({ name: "Brokerage", type: "asset", subtype: "investment" });
    const option = await createSecurity({ name: "Option", symbol: "OPT", securityType: "stock", fetchPrices: false });
    await trade(brokerage.id, option.id, "buy", 1_000_000, "2026-06-01");
    // A price on a security that no longer fetches does not set the due date.
    await createSecurityPrice({ securityId: option.id, priceDate: "2000-01-03", priceMicros: 9 });
    expect(pricesDueSchema.parse(await ok(client, "/api/b/1/securities/prices-due"))).toEqual({
      dueDate: lastWeekday(),
      securities: [{ securityId: option.id, name: "Option", symbol: "OPT", lastPriceMicros: 9, lastPriceDate: "2000-01-03" }],
    });
  });

  it("fetches Tiingo prices per symbol and reports each failure", async () => {
    const symbols = [
      "VTI", "bnd", "ß", "MISS", "EMPTY", "NULLBODY", "NOADJ", "NULLADJ", "NODATE", "NULLDATE", "BADDATE", "OBJ",
      "NULLFIRST", "LENGTHZERO", "BROKE", "BRK B", "X?y=1", "../x",
    ];
    const response = await client.request("/api/b/1/security-prices/tiingo", json("POST", { symbols, bookId: 99 }));
    expect(response.status).toBe(200);
    const body = tiingoResultSchema.parse(await response.json());
    // A symbol that is not a ticker goes into no URL: a `/`, `?` or `..`
    // would reach another Tiingo endpoint with the key.
    const invalid = "Invalid symbol: a ticker has 1 to 20 letters, digits, '.', '-' or '_'. It was not sent to Tiingo";
    expect(body).toEqual({
      prices: [
        { symbol: "VTI", price: 299.123456, date: "2026-07-02" },
        { symbol: "BND", price: 73, date: "2026-07-01" },
        { symbol: "NOADJ", date: "2026-07-02" },
        { symbol: "NULLADJ", price: null, date: "2026-07-02" },
      ],
      errors: [
        { symbol: "ß", error: invalid },
        { symbol: "MISS", error: "Failed to fetch price for MISS: Not Found" },
        { symbol: "EMPTY", error: "No price data available for EMPTY" },
        { symbol: "NULLBODY", error: "No price data available for NULLBODY" },
        { symbol: "NODATE", error: "Cannot read properties of undefined (reading 'split')" },
        { symbol: "NULLDATE", error: "Cannot read properties of null (reading 'split')" },
        { symbol: "BADDATE", error: expect.stringMatching(/^\w+\.date\.split is not a function$/) },
        { symbol: "OBJ", error: "Cannot read properties of undefined (reading 'adjClose')" },
        { symbol: "NULLFIRST", error: "Cannot read properties of null (reading 'adjClose')" },
        { symbol: "LENGTHZERO", error: "No price data available for LENGTHZERO" },
        { symbol: "BROKE", error: "Failed to fetch price for BROKE: Internal Server Error" },
        { symbol: "BRK B", error: invalid },
        { symbol: "X?y=1", error: invalid },
        { symbol: "../x", error: invalid },
      ],
    });
    expect([...tiingo.requests].sort()).toMatchSnapshot();
  });

  it("returns Tiingo prices and per-symbol errors in the contract shape", async () => {
    const body = tiingoResultSchema.parse(await ok(client, "/api/b/1/security-prices/tiingo",
      json("POST", { symbols: ["VTI", "bnd", "MISS", "NOADJ", "NULLADJ", "EMPTY"] })));
    expect(body).toEqual({
      prices: [
        { symbol: "VTI", price: 299.123456, date: "2026-07-02" },
        { symbol: "BND", price: 73, date: "2026-07-01" },
        { symbol: "NOADJ", date: "2026-07-02" },
        { symbol: "NULLADJ", price: null, date: "2026-07-02" },
      ],
      errors: [
        { symbol: "MISS", error: "Failed to fetch price for MISS: Not Found" },
        { symbol: "EMPTY", error: "No price data available for EMPTY" },
      ],
    });
    expect(await rows("SELECT * FROM security_prices")).toEqual([]);
  });

  it("turns off fetching in this book for a symbol that Tiingo does not know", async () => {
    const other = await createBook({ name: "Other" });
    const gone = await createSecurity({ name: "Gone", symbol: "gone", securityType: "stock", fetchPrices: true });
    const goneOther = await createSecurity({ name: "Gone", symbol: "GONE", securityType: "stock", fetchPrices: true, bookId: other.id });
    const broke = await createSecurity({ name: "Broke", symbol: "BROKE", securityType: "stock", fetchPrices: true });
    const empty = await createSecurity({ name: "Empty", symbol: "EMPTY", securityType: "stock", fetchPrices: true });
    const vti = await createSecurity({ name: "Total Market", symbol: "VTI", securityType: "etf", fetchPrices: true });

    const body = await ok(client, "/api/b/1/security-prices/tiingo",
      json("POST", { symbols: ["GONE", "BROKE", "EMPTY", "VTI", "NOSECURITY"] }));
    // Only a 404 for a security of this book turns its fetching off.
    tiingoResultSchema.parse(body);
    expect(body).toMatchObject({ fetchDisabled: ["GONE"] });
    expect(await rows("SELECT id, fetch_prices FROM securities ORDER BY id")).toEqual([
      { id: gone.id, fetchPrices: false },
      { id: goneOther.id, fetchPrices: true },
      { id: broke.id, fetchPrices: true },
      { id: empty.id, fetchPrices: true },
      { id: vti.id, fetchPrices: true },
    ]);
  });

  it("writes an infinite Tiingo price as null", async () => {
    const response = await client.request("/api/b/1/security-prices/tiingo", json("POST", { symbols: ["OVER"] }));
    expect(tiingoResultSchema.parse(await response.json())).toEqual({
      prices: [{ symbol: "OVER", price: null, date: "2026-07-02" }],
      errors: [],
    });
    expect([...tiingo.requests].sort()).toEqual(["/tiingo/daily/OVER/prices"]);
  });

  it("refuses a symbol that is not a string and sends nothing to Tiingo", async () => {
    const path = "/api/b/1/security-prices/tiingo";
    const notString = "symbols: invalid type: number, expected a string";
    for (const [symbols, error] of [
      [["VTI", 5], notString],
      [["VTI", null], "symbols: invalid type: null, expected a string"],
      [["VTI", ["A"]], "symbols: invalid type: sequence, expected a string"],
      [["VTI", { x: 1 }], "symbols: invalid type: map, expected a string"],
      [["VTI", true], "symbols: invalid type: boolean `true`, expected a string"],
    ] as const) {
      await expectError(client, path, json("POST", { symbols }), 400, error);
    }
    await expectError(client, path, {
      method: "POST", headers: { "content-type": "application/json" }, body: '{"symbols":["OVER",1e400]}',
    }, 400, notString);
    expect(tiingo.requests).toEqual([]);
  });

  it("says when Tiingo's request limit is reached", async () => {
    const body = await ok(client, "/api/b/1/security-prices/tiingo", json("POST", { symbols: ["LIMITED"] }));
    expect(tiingoResultSchema.parse(body)).toEqual({
      prices: [],
      errors: [{ symbol: "LIMITED", error: "Failed to fetch price for LIMITED: Too Many Requests" }],
      rateLimited: true,
    });
    // Without a 429 the field is not there.
    const clean = await ok(client, "/api/b/1/security-prices/tiingo", json("POST", { symbols: ["VTI"] }));
    expect(clean).not.toHaveProperty("rateLimited");
  });

  it("validates the Tiingo request", async () => {
    const path = "/api/b/1/security-prices/tiingo";
    for (const [body, error] of [
      [null, "The request body must be a JSON object"],
      [[], "The request body must be a JSON object"],
      ["VTI", "The request body must be a JSON object"],
      [{}, "missing field `symbols`"],
      [{ symbols: [] }, "symbols: must have at least 1 item"],
      [{ symbols: "VTI" }, "symbols: invalid type: string \"VTI\", expected a sequence"],
      [{ symbols: null }, "symbols: invalid type: null, expected a sequence"],
    ] as const) {
      await expectError(client, path, json("POST", body), 400, error);
    }
    const many = Array.from({ length: 51 }, (_, index) => `S${index}`);
    await expectError(client, path, json("POST", { symbols: many }), 400, "symbols must have at most 50 entries");
    await expectError(client, path, { method: "POST", body: "{" }, 400, "Invalid JSON body");
    expect(tiingo.requests).toEqual([]);
  });

  it("answers 404 for a book of which the user is not a member", async () => {
    const other = await createUser({ username: "other" });
    const book = await createBook({ name: "Other Book", userId: other.id });
    const security = await createSecurity({ name: "Held", symbol: "HLD", securityType: "stock", bookId: book.id });
    await createSecurityPrice({ securityId: security.id, priceDate: "2025-01-10", priceMicros: 5, bookId: book.id });
    const prices = `/api/b/${book.id}/securities/${security.id}/prices`;
    for (const path of [prices, `${prices}?startDate=2025-01-01`, `/api/b/${book.id}/securities/prices-due`]) {
      await expectError(client, path, {}, 404, "Book not found");
    }
    await expectError(client, `${prices}/2025-01-10`, json("PUT", { priceDate: "2025-01-10", priceMicros: 1 }), 404, "Book not found");
    await expectError(client, `${prices}/2025-01-10`, { method: "DELETE" }, 404, "Book not found");
    await expectError(client, `/api/b/${book.id}/security-prices/bulk`,
      json("POST", { priceUpdates: [{ securityId: security.id, priceMicros: 1, priceDate: "2025-01-11" }] }), 404, "Book not found");
    await expectError(client, `/api/b/${book.id}/security-prices/tiingo`, json("POST", { symbols: ["VTI"] }), 404, "Book not found");
    expect(await pricesOf(security.id)).toEqual([{ priceDate: "2025-01-10", priceMicros: 5, source: null }]);
    expect(tiingo.requests).toEqual([]);
  });

  it("lets viewers read prices and refuses them every price write", async () => {
    const owner = await createUser({ username: "owner" });
    const shared = await createBook({ name: "Shared", userId: owner.id });
    await addBookMember({ bookId: shared.id, userId: 1, role: "viewer" });
    const held = await createSecurity({ name: "Held", symbol: "HLD", securityType: "stock", bookId: shared.id });
    await createSecurityPrice({ securityId: held.id, priceDate: "2025-01-10", priceMicros: 5, bookId: shared.id });
    const readOnly = "You have read-only access to this book";

    expect(await ok(client, `/api/b/${shared.id}/securities/${held.id}/prices`)).toEqual({
      prices: [{ priceDate: "2025-01-10", priceMicros: 5, source: null }], totalCount: 1, hasMore: false,
    });
    expect(await ok(client, `/api/b/${shared.id}/securities/prices-due`)).toEqual({ dueDate: null, securities: [] });
    const pricePath = `/api/b/${shared.id}/securities/${held.id}/prices/2025-01-10`;
    await expectError(client, pricePath, json("PUT", { priceDate: "2025-01-10", priceMicros: 1 }), 403, readOnly);
    await expectError(client, pricePath, { method: "DELETE" }, 403, readOnly);
    await expectError(client, `/api/b/${shared.id}/security-prices/bulk`, { method: "POST", body: "{" }, 403, readOnly);
    await expectError(client, `/api/b/${shared.id}/security-prices/tiingo`, { method: "POST", body: "{" }, 403, readOnly);
    expect(await rows("SELECT * FROM security_prices WHERE book_id = $1", [shared.id])).toHaveLength(1);
    await expectError(client, "/api/b/999/securities/prices-due", {}, 404, "Book not found");
  });
});

describe("Tiingo route without an API key", () => {
  let baseUrl: string;
  let stop: () => Promise<void>;
  let client: Client;

  beforeAll(async () => {
    ({ baseUrl, stop } = await startHttpTestServer({ TIINGO_API_KEY: "", TIINGO_API_URL: "http://127.0.0.1:9" }));
  }, 120_000);
  beforeEach(async () => {
    await resetTestDatabase();
    client = await sessionHttpClient(baseUrl);
  });
  afterAll(async () => { await stop?.(); });

  it("reports the missing key before it reads the body", async () => {
    for (const init of [json("POST", { symbols: ["VTI"] }), { method: "POST", body: "{" }]) {
      await expectError(client, "/api/b/1/security-prices/tiingo", init, 500,
        "TIINGO_API_KEY environment variable not configured");
    }
  });
});
