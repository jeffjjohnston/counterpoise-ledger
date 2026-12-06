import { readFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { API_CONTRACT } from "../../lib/api-contract";
import {
  createAccount,
  createInvestmentSplit,
  createSecurity,
  createTransactionWithSplits,
  resetTestDatabase,
  setupTestDatabase,
} from "../helpers/db-utils";
import { sessionHttpClient, startHttpTestServer } from "../helpers/http-parity";
import { contract, type Contract } from "../helpers/contract";
import { insertRows } from "../helpers/sql";

const accountDetailSchema = contract("AccountDetail");
const accountNodeListSchema = contract("AccountNodeList");
const versionSchema = contract("Version");
const packageVersion = (JSON.parse(readFileSync("package.json", "utf8")) as { version: string }).version;

type Client = Awaited<ReturnType<typeof sessionHttpClient>>;

function expectShape(schema: Contract<unknown>, body: unknown): void {
  schema.parse(body);
}

describe("account HTTP parity", () => {
  let baseUrl: string;
  let stop: () => Promise<void>;
  let client: Client;

  beforeAll(async () => {
    await setupTestDatabase();
    ({ baseUrl, stop } = await startHttpTestServer());
  }, 120_000);

  beforeEach(async () => {
    await resetTestDatabase();
    client = await sessionHttpClient(baseUrl);
  });

  afterAll(async () => { await stop?.(); });

  async function accounts(query = "") {
    const response = await client.request(`/api/b/1/accounts${query}`);
    expect(response.status).toBe(200);
    const body = await response.json();
    expectShape(accountNodeListSchema, body);
    return body as Array<{
      id: number;
      name: string;
      type: string;
      balance: number;
      hasTransactions: boolean;
      createdAt: string;
      children: Array<{ name: string; balance: number }>;
    }>;
  }

  it("serves the public version with its strict response shape", async () => {
    const response = await client.anonymous("/api/version");
    expect(response.status).toBe(200);
    const body = await response.json();
    expectShape(versionSchema, body);
    // The server reads both values from the source tree when it is built.
    // A native client compares them, so the exact values are the contract.
    expect(body).toEqual({ version: packageVersion, apiContract: API_CONTRACT, minClientContract: 1 });
  });

  // An installed app below the server's minimum gets a clear 426 rather than
  // a body it cannot decode.
  it("answers 426 to a client built for a contract below the minimum", async () => {
    const tooOld = { headers: { "x-counterpoise-contract": "0" } };
    const refused = await client.request("/api/books", tooOld);
    expect(refused.status).toBe(426);
    expect(await refused.json()).toEqual({
      error: "This version of the app is too old for the server. Update the app.",
      code: "client_too_old",
    });
    // The client reads the minimum where it is not refused.
    const version = await client.anonymous("/api/version", tooOld);
    expect(version.status).toBe(200);
    expect((await version.json()).minClientContract).toBe(1);
    // A current client, no header, and a header that is not a number pass.
    for (const value of [String(API_CONTRACT), undefined, "latest"]) {
      const response = await client.request("/api/books", value ? { headers: { "x-counterpoise-contract": value } } : {});
      expect(response.status, String(value)).toBe(200);
    }
  });

  // Commits between releases share a version, so a deploy names its commit
  // (BUILD_COMMIT), and an open page compares it with its own build.
  it("names the deployed commit in the version", async () => {
    const deployed = await startHttpTestServer({ BUILD_COMMIT: "0123abc" });
    try {
      const response = await fetch(`${deployed.baseUrl}/api/version`);
      const body = await response.json();
      expectShape(versionSchema, body);
      expect(body).toEqual({ version: packageVersion, apiContract: API_CONTRACT, minClientContract: 1, commit: "0123abc" });
    } finally {
      await deployed.stop();
    }
  }, 120_000);

  it("probes the owning server's database connection", async () => {
    const probe = await client.anonymous("/health");
    expect(probe.status).toBe(200);
    expect(await probe.text()).toBe("");
    // The deploy check reads this one. The container healthcheck reads /health.
    const response = await client.anonymous("/api/health");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, db: true });
  });

  it("returns a strict empty account list", async () => {
    expect(await accounts()).toEqual([]);
  });

  it("returns a book-scoped account detail with raw children and split balance", async () => {
    const parent = await createAccount({ name: "Checking", type: "asset" });
    const child = await createAccount({ name: "Savings", type: "asset", parentId: parent.id });
    const expense = await createAccount({ name: "Groceries", type: "expense" });
    await createTransactionWithSplits({
      date: "2025-01-01",
      splits: [{ accountId: parent.id, amount: -750 }, { accountId: expense.id, amount: 750 }],
    });
    const response = await client.request(`/api/b/1/accounts/${parent.id}`);
    expect(response.status).toBe(200);
    const body = await response.json();
    expectShape(accountDetailSchema, body);
    expect(body).toMatchObject({ id: parent.id, balance: -750, hasTransactions: true });
    expect(body.children.map((row: { id: number }) => row.id)).toEqual([child.id]);
    expect(body.children[0]).not.toHaveProperty("balance");
    const missing = await client.request("/api/b/1/accounts/999999");
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ error: "Account not found" });
  });

  // One split holds at most 2,147,483,647 cents. A total of splits has no
  // such limit: two deposits of 2,000,000,000 cents total 4,000,000,000.
  describe("a total above the 32-bit range", () => {
    const BIG = 2_000_000_000;

    async function json(path: string) {
      const response = await client.request(path);
      expect(response.status, path).toBe(200);
      return response.json();
    }

    async function deposits() {
      const checking = await createAccount({ name: "Checking", type: "asset" });
      const salary = await createAccount({ name: "Salary", type: "income" });
      for (const date of ["2025-01-01", "2025-02-01", "2025-03-01"]) {
        await createTransactionWithSplits({ date, splits: [{ accountId: checking.id, amount: BIG }, { accountId: salary.id, amount: -BIG }] });
      }
      return { checking, salary };
    }

    it("is the balance of the account in the list and in the detail", async () => {
      const { checking } = await deposits();
      expect((await accounts()).find((account) => account.id === checking.id)).toMatchObject({ balance: 3 * BIG });
      expect((await accounts("?asOfDate=2025-02-15")).find((account) => account.id === checking.id)).toMatchObject({ balance: 2 * BIG });
      const detail = await json(`/api/b/1/accounts/${checking.id}`);
      expectShape(accountDetailSchema, detail);
      expect(detail.balance).toBe(3 * BIG);
    });

    it("is the starting balance below a register page", async () => {
      const { checking } = await deposits();
      const page = await json(`/api/b/1/transactions?includeMeta=true&accountId=${checking.id}&limit=1`);
      expect(page.startingBalance).toBe(2 * BIG);
    });

    it("is the balance of an account in the income statement", async () => {
      const { salary } = await deposits();
      const statement = await json("/api/b/1/reports/income-statement");
      expect(JSON.stringify(statement)).toContain(String(-3 * BIG));
      expect(JSON.stringify(statement)).toContain(`"accountId":${salary.id}`);
    });

    it("is the cost basis of a position", async () => {
      const cash = await createAccount({ name: "Cash", type: "asset" });
      const brokerage = await createAccount({ name: "Brokerage", type: "asset", subtype: "investment" });
      const security = await createSecurity({ name: "Fund", symbol: "FND", securityType: "stock" });
      for (const date of ["2025-01-01", "2025-02-01"]) {
        const buy = await createTransactionWithSplits({ date, splits: [{ accountId: cash.id, amount: -BIG }, { accountId: brokerage.id, amount: BIG }] });
        await createInvestmentSplit({ transactionId: buy.id, accountId: brokerage.id, securityId: security.id, action: "buy", sharesMicros: 1_000_000, priceMicros: BIG * 10_000 });
        await insertRows("investment_lots", [{
          book_id: 1, security_id: security.id, account_id: brokerage.id, opened_transaction_id: buy.id, created_at: "2025-01-01 00:00:00",
          acquired_date: date, original_shares_micros: 1_000_000, original_basis_cents: BIG, remaining_shares_micros: 1_000_000, remaining_basis_cents: BIG,
        }]);
      }
      const positions = await json("/api/b/1/investments/positions");
      expect(positions).toHaveLength(1);
      expect(positions[0].costBasisCents).toBe(2 * BIG);
      const detail = await json(`/api/b/1/securities/${security.id}/detail`);
      expect(detail.positionsByAccount).toMatchObject([{ accountId: brokerage.id, costBasisCents: 2 * BIG }]);
    });
  });

  it("orders roots and nests child accounts", async () => {
    const parent = await createAccount({ name: "Checking", type: "asset" });
    await createAccount({ name: "Savings Sub", type: "asset", parentId: parent.id });
    await createAccount({ name: "Groceries", type: "expense" });
    const list = await accounts();
    expect(list.map((account) => account.name)).toEqual(["Checking", "Groceries"]);
    expect(list[0].children.map((child) => child.name)).toEqual(["Savings Sub"]);
    expect(list[0]).toMatchObject({ balance: 0, hasTransactions: false });
    expect(list[0].children[0]).toMatchObject({ balance: 0, hasTransactions: false });
    // The timestamp is a UTC instant with milliseconds and a Z suffix.
    expect(list[0].createdAt).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
  });

  it("sums split balances and applies the asOfDate boundary", async () => {
    const checking = await createAccount({ name: "Checking", type: "asset" });
    const groceries = await createAccount({ name: "Groceries", type: "expense" });
    await createTransactionWithSplits({
      date: "2025-01-01",
      splits: [{ accountId: checking.id, amount: -1000 }, { accountId: groceries.id, amount: 1000 }],
    });
    await createTransactionWithSplits({
      date: "2025-06-01",
      splits: [{ accountId: checking.id, amount: -2000 }, { accountId: groceries.id, amount: 2000 }],
    });
    expect((await accounts()).find((account) => account.id === checking.id)).toMatchObject({
      balance: -3000, hasTransactions: true,
    });
    expect((await accounts("?asOfDate=2025-03-01")).find((account) => account.id === checking.id)).toMatchObject({
      balance: -1000, hasTransactions: true,
    });
    // Before the first split, hasTransactions follows asOfDate too.
    expect((await accounts("?asOfDate=2024-12-31")).find((account) => account.id === checking.id)).toMatchObject({
      balance: 0, hasTransactions: false,
    });
  });

  it("filters type and inactive rows", async () => {
    await createAccount({ name: "Checking", type: "asset" });
    await createAccount({ name: "Closed", type: "asset", isActive: false });
    await createAccount({ name: "Groceries", type: "expense" });
    expect((await accounts("?type=asset")).map((account) => account.name)).toEqual(["Checking"]);
    expect((await accounts("?type=asset&includeInactive=true")).map((account) => account.name)).toEqual(["Checking", "Closed"]);
    expect((await accounts("?type=asset&type=banana&ignored=anything")).map((account) => account.name)).toEqual(["Checking"]);
  });

  it("rejects invalid filters and inaccessible books with the same bodies", async () => {
    for (const [path, status, body] of [
      ["/api/b/1/accounts?asOfDate=2025-02-30", 400, { error: "Invalid ISO date" }],
      // The decoded value "2025-01- 1" is not in canonical form.
      ["/api/b/1/accounts?asOfDate=2025-01-%201", 400, { error: "Invalid ISO date" }],
      ["/api/b/1/accounts?type=banana", 400, { error: 'Invalid option: expected one of "asset"|"liability"|"equity"|"income"|"expense"' }],
      ["/api/b/999999/accounts", 404, { error: "Book not found" }],
      ["/api/b/not-a-book/accounts", 400, { error: "Invalid book ID" }],
      ["/api/b/99999999999/accounts", 500, { error: "Failed to fetch accounts" }],
      [`/api/b/${"9".repeat(400)}/accounts`, 500, { error: "Failed to fetch accounts" }],
    ] as const) {
      const response = await client.request(path);
      expect(response.status).toBe(status);
      expect(await response.json()).toEqual(body);
    }
    const anonymous = await client.anonymous("/api/b/1/accounts");
    expect(anonymous.status).toBe(401);
  });
});
