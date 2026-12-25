import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createAccount, createBook, createPayee, createSecurity, resetTestDatabase, setupTestDatabase } from "../helpers/db-utils";
import { exec } from "../helpers/sql";
import { sessionHttpClient, startHttpTestServer } from "../helpers/http-parity";
import { contract } from "../helpers/contract";

type Record = { id: number; name: string; [field: string]: unknown };
type Body = {
  cursor: number;
  accounts: Record[];
  payees: Record[];
  securities: Record[];
  deleted: { accounts: number[]; payees: number[]; securities: number[] };
};
const schema = contract<Body>("RecordChanges");
const errorSchema = contract<{ error: string; code?: string }>("ApiError");

function json(method: string, body: unknown): RequestInit {
  return { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) };
}

// GET /records/changes: the delta sync of accounts, payees and securities,
// from the change log of migrations 0003 and 0025.
describe("record changes HTTP contract", () => {
  let baseUrl: string;
  let stop: () => Promise<void>;
  let client: Awaited<ReturnType<typeof sessionHttpClient>>;

  beforeAll(async () => {
    await setupTestDatabase();
    ({ baseUrl, stop } = await startHttpTestServer());
  }, 120_000);
  beforeEach(async () => {
    await resetTestDatabase();
    client = await sessionHttpClient(baseUrl);
  });
  afterAll(async () => { await stop?.(); });

  const read = async (query = "") => {
    const response = await client.request(`/api/b/1/records/changes${query}`);
    expect(response.status).toBe(200);
    return schema.parse(await response.json());
  };
  const ids = (rows: Record[]) => rows.map((row) => row.id);

  it("gives every record of the book without since", async () => {
    const checking = await createAccount({ name: "Checking", type: "asset", subtype: "bank" });
    const shop = await createPayee({ name: "Shop" });
    const vti = await createSecurity({ name: "Total Market", symbol: "VTI", securityType: "etf" });
    const other = await createBook({ name: "Other" });
    await createAccount({ name: "Elsewhere", type: "asset", bookId: other.id });

    const body = await read();
    expect(ids(body.accounts)).toEqual([checking.id]);
    expect(body.accounts[0]).toMatchObject({ name: "Checking", type: "asset", subtype: "bank", parentId: null, isActive: true });
    expect(body.payees).toEqual([{ id: shop.id, name: "Shop", createdAt: expect.any(String) }]);
    expect(body.securities[0]).toMatchObject({ id: vti.id, symbol: "VTI", securityType: "etf", fixedPriceMicros: null });
    expect(body.deleted).toEqual({ accounts: [], payees: [], securities: [] });
    expect(body.cursor).toBeGreaterThan(0);
  });

  it("gives the records that changed after a cursor, and the deleted IDs", async () => {
    const checking = await createAccount({ name: "Checking", type: "asset" });
    const savings = await createAccount({ name: "Savings", type: "asset" });
    const shop = await createPayee({ name: "Shop" });
    const gone = await createPayee({ name: "Gone" });
    const vti = await createSecurity({ name: "Total Market", symbol: "VTI", securityType: "etf" });
    const { cursor } = await read();
    expect(await read(`?since=${cursor}`)).toMatchObject({ accounts: [], payees: [], securities: [] });

    await client.request(`/api/b/1/accounts/${savings.id}`, json("PUT", { name: "Rainy Day" }));
    await client.request(`/api/b/1/payees/${gone.id}`, { method: "DELETE" });
    await exec("UPDATE securities SET fixed_price_micros = 1000000 WHERE id = $1", [vti.id]);
    // A fold is not a change that a client sees.
    await exec("UPDATE payees SET name_fold = name_fold WHERE id = $1", [shop.id]);
    const delta = await read(`?since=${cursor}`);
    expect(ids(delta.accounts)).toEqual([savings.id]);
    expect(delta.accounts[0].name).toBe("Rainy Day");
    expect(delta.payees).toEqual([]);
    expect(delta.securities).toMatchObject([{ id: vti.id, fixedPriceMicros: 1000000 }]);
    expect(delta.deleted).toEqual({ accounts: [], payees: [gone.id], securities: [] });
    expect(delta.cursor).toBeGreaterThan(cursor);
    expect(ids(delta.accounts)).not.toContain(checking.id);

    await exec("UPDATE securities SET prompt_prices = 0 WHERE id = $1", [vti.id]);
    expect((await read(`?since=${delta.cursor}`)).securities).toMatchObject([{ id: vti.id, promptPrices: false }]);

    // The transaction feed shares the cursor and does not show these rows.
    const transactions = await client.request(`/api/b/1/transactions/changes?since=${cursor}`);
    expect(await transactions.json()).toMatchObject({ transactions: [], deletedIds: [] });
  });

  it("answers 410 for a cursor newer than the log or from before a restore, and 400 for a bad query", async () => {
    const { cursor } = await read();
    const refused = async (query: string, status: number) => {
      const response = await client.request(`/api/b/1/records/changes${query}`);
      expect(response.status).toBe(status);
      const body = errorSchema.parse(await response.json());
      if (status === 410) expect(body.code).toBe("resync_required");
    };
    await refused(`?since=${cursor + 1}`, 410);
    await exec("INSERT INTO transaction_changes (seq, book_id, transaction_id) VALUES ($1, 0, 0)", [cursor + 10]);
    await refused(`?since=${cursor}`, 410);
    await refused("?since=abc", 400);
    await refused("?limit=5", 400);
  });
});
