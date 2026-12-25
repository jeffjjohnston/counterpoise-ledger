import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  addBookMember, createAccount, createBook, createInvestmentSplit, createSecurity, createTransactionWithSplits,
  createUser, resetTestDatabase, setupTestDatabase,
} from "../helpers/db-utils";
import { count, row, rows } from "../helpers/sql";
import type { Account } from "../../types/db";
import { onWorker, sessionHttpClient, startHttpTestServer } from "../helpers/http-parity";
import { contract, type Contract } from "../helpers/contract";
import { changeHint, openSocket } from "../helpers/book-socket";

const accountNodeSchema = contract("AccountNode");
const accountWithChildrenSchema = contract("AccountWithChildren");

type Client = Awaited<ReturnType<typeof sessionHttpClient>>;

function expectShape(schema: Contract<unknown>, body: unknown): void {
  schema.parse(body);
}

function json(method: string, body: unknown): RequestInit {
  return { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) };
}

describe("account write HTTP parity", () => {
  let baseUrl: string;
  let stop: () => Promise<void>;
  let client: Client;
  let socket: ReturnType<typeof openSocket> | undefined;

  beforeAll(async () => {
    await setupTestDatabase();
    ({ baseUrl, stop } = await startHttpTestServer());
  }, 120_000);

  // Each test reads the live-update socket of book 1. A fixture write sends
  // a hint too, so a test calls `quiet()` after its fixtures. The next hint
  // then comes from the write that the test checks. The Worker's object sees
  // the fixtures' writes only at its next request, so there the tests check
  // the writes only.
  beforeEach(async () => {
    await resetTestDatabase();
    client = await sessionHttpClient(baseUrl);
    if (onWorker) return;
    socket = openSocket(`${baseUrl.replace(/^http/, "ws")}/api/b/1/socket`, { cookie: client.cookie });
    expect(await socket.next()).toEqual({ type: "ready" });
  });

  afterEach(() => {
    socket?.close();
    socket = undefined;
  });

  afterAll(async () => { await stop?.(); });

  /** Waits until the hints of the earlier writes have arrived. */
  async function quiet() {
    await socket?.settle();
  }

  /** The next frame is one hint for the accounts table of book 1. */
  async function expectAccountsHint() {
    if (socket) expect(await socket.next()).toEqual(changeHint("accounts"));
  }

  async function expectError(path: string, init: RequestInit, status: number, error: string) {
    const response = await client.request(path, init);
    expect(response.status).toBe(status);
    expect(await response.json()).toEqual({ error });
  }

  it("creates a book-scoped account with an empty node shape and notifies the book", async () => {
    await quiet();
    const response = await client.request("/api/b/1/accounts", json("POST", {
      name: "Groceries", type: "expense", icon: " 🛒 ", bookId: 999, id: 888, isFavorite: true,
    }));
    expect(response.status).toBe(200);
    const body = await response.json();
    expectShape(accountNodeSchema, body);
    expect(body).toMatchObject({
      bookId: 1, name: "Groceries", type: "expense", subtype: null, parentId: null, icon: "🛒",
      isActive: true, isFavorite: false, isInvestmentCash: false,
      balance: 0, hasTransactions: false, children: [],
    });
    expect(body.id).not.toBe(888);
    expect(body.createdAt).toBe(body.updatedAt);
    expect(Math.abs(Date.parse(body.createdAt) - Date.now())).toBeLessThan(60_000);
    await expectAccountsHint();
  });

  it("creates the paired cash sub-account for an investment account in one write", async () => {
    const parent = await createAccount({ name: "Assets", type: "asset" });
    const response = await client.request("/api/b/1/accounts", json("POST", {
      name: "Brokerage", type: "asset", subtype: "investment", parentId: parent.id,
    }));
    expect(response.status).toBe(200);
    const body = await response.json();
    expectShape(accountNodeSchema, body);
    expect(body).toMatchObject({ parentId: parent.id, subtype: "investment", children: [] });
    const cash = await rows<Account>("SELECT * FROM accounts WHERE parent_id = $1", [body.id]);
    expect(cash).toMatchObject([{
      name: "Brokerage Cash", type: "asset", subtype: "cash", isActive: true,
      isInvestmentCash: true, bookId: 1,
    }]);
  });

  it("rejects account-create input with a 400 that names the field", async () => {
    const otherBook = await createBook({ name: "Other" });
    const foreign = await createAccount({ name: "Foreign", type: "asset", bookId: otherBook.id });
    await createAccount({ name: "Taken", type: "asset" });
    const types = "type: must be one of: asset, liability, equity, income, expense";
    const subtypes = "subtype: must be one of: bank, credit_card, loan, investment, cash, other";
    for (const [body, status, error] of [
      [[], 400, "The request body must be a JSON object"],
      [{ type: "asset" }, 400, "missing field `name`"],
      [{ name: "A" }, 400, "missing field `type`"],
      [{ name: "", type: "asset" }, 400, "name: must not be empty"],
      [{ name: 5, type: "asset" }, 400, "name: invalid type: number, expected a string"],
      [{ name: "A", type: "banana" }, 400, types],
      [{ name: "A", type: "asset", subtype: "bad" }, 400, subtypes],
      [{ name: "A", type: "asset", parentId: "1" }, 400, "parentId: must be a positive integer"],
      [{ name: "A", type: "asset", parentId: 1.5 }, 400, "parentId: must be a positive integer"],
      [{ name: "A", type: "asset", parentId: 0 }, 400, "parentId: must be a positive integer"],
      [{ name: "A", type: "asset", icon: 5 }, 400, "icon: must be a string or null"],
      [{ name: "A", type: "asset", icon: "🚗🚙" }, 400, "icon: must be a single character"],
      [{ name: "A", type: "asset", owner: 5 }, 400, "owner: must be a string or null"],
      [{ name: "A", type: "asset", owner: "x".repeat(41) }, 400, "owner: must be at most 40 characters"],
      [{ name: "A", type: "asset", parentId: foreign.id }, 400, "Invalid parentId"],
      [{ name: "A", type: "asset", parentId: 3_000_000_000 }, 500, "Failed to create account"],
      [{ name: "Taken", type: "asset" }, 500, "Failed to create account"],
    ] as const) {
      await expectError("/api/b/1/accounts", json("POST", body), status, error);
    }
    await expectError("/api/b/1/accounts", { method: "POST", body: "{" }, 400, "Invalid JSON body");
    await expectError("/api/b/1/accounts", { method: "POST" }, 400, "Invalid JSON body");
    expect(await rows("SELECT * FROM accounts WHERE book_id = $1", [1])).toHaveLength(1);
  });

  it("updates only the sent fields and returns the row with raw children", async () => {
    const account = await createAccount({ name: "Checking", type: "asset", subtype: "bank", isFavorite: true });
    const child = await createAccount({ name: "Envelope", type: "asset", parentId: account.id });
    await quiet();
    const response = await client.request(`/api/b/${1}/accounts/${account.id}`, json("PUT", {
      name: "Main Checking", subtype: null, icon: "", type: "expense", bookId: 999,
    }));
    expect(response.status).toBe(200);
    const body = await response.json();
    expectShape(accountWithChildrenSchema, body);
    expect(body).toMatchObject({
      id: account.id, bookId: 1, name: "Main Checking", type: "asset", subtype: null, icon: null,
      isFavorite: true, isActive: true,
    });
    expect(body.children.map((row: { id: number }) => row.id)).toEqual([child.id]);
    expect(Date.parse(body.updatedAt)).toBeGreaterThan(account.updatedAt.getTime());
    expect(body.createdAt).toBe(account.createdAt.toISOString());
    await expectAccountsHint();
  });

  it("stores the owner label: trimmed, kept when not sent, cleared by null or blank text", async () => {
    const created = await client.request("/api/b/1/accounts", json("POST", {
      name: "Rollover IRA", type: "asset", subtype: "investment", owner: "  Sarah ",
    }));
    expect(created.status).toBe(200);
    const body = await created.json();
    expectShape(accountNodeSchema, body);
    expect(body.owner).toBe("Sarah");
    // The paired cash sub-account has no owner of its own: it shows its parent's.
    expect(await rows("SELECT name, owner FROM accounts WHERE parent_id = $1", [body.id]))
      .toEqual([{ name: "Rollover IRA Cash", owner: null }]);

    const put = async (update: Record<string, unknown>) => {
      const response = await client.request(`/api/b/1/accounts/${body.id}`, json("PUT", update));
      expect(response.status).toBe(200);
      const updated = await response.json();
      expectShape(accountWithChildrenSchema, updated);
      return updated.owner;
    };
    const changes = () =>
      count("transaction_changes", "kind = 'account' AND transaction_id = $1", [body.id]);

    const before = await changes();
    expect(await put({ owner: "Joint" })).toBe("Joint");
    // An owner change goes in the change log, so a native client sees it.
    expect(await changes()).toBe(before + 1);
    expect(await put({ name: "Rollover IRA (old)" })).toBe("Joint");
    expect(await put({ owner: "   " })).toBeNull();
    expect(await put({ owner: "Michael" })).toBe("Michael");
    expect(await put({ owner: null })).toBeNull();

    await put({ owner: "Michael" });
    const list = await client.request("/api/b/1/accounts");
    const accounts = await list.json();
    expect(accounts.find((account: { id: number }) => account.id === body.id).owner).toBe("Michael");
  });

  it("keeps the investment cash sub-account in step on rename and deactivation", async () => {
    const created = await client.request("/api/b/1/accounts", json("POST", {
      name: "Brokerage", type: "asset", subtype: "investment",
    }));
    const { id } = await created.json();
    const response = await client.request(`/api/b/1/accounts/${id}`, json("PUT", {
      name: "Retirement", isActive: false,
    }));
    expect(response.status).toBe(200);
    const body = await response.json();
    expectShape(accountWithChildrenSchema, body);
    expect(body.children).toMatchObject([{ name: "Retirement Cash", isActive: false, isInvestmentCash: true }]);

    // Node applies the pair rule with `??`, so a null subtype still counts as
    // the stored "investment" for this request and the cash row follows.
    const cleared = await client.request(`/api/b/1/accounts/${id}`, json("PUT", {
      name: "Taxable", subtype: null, isActive: true,
    }));
    const clearedBody = await cleared.json();
    expect(clearedBody).toMatchObject({ subtype: null, isActive: true });
    expect(clearedBody.children).toMatchObject([{ name: "Taxable Cash", isActive: true }]);
  });

  it("creates a missing cash sub-account when an account becomes an investment", async () => {
    const account = await createAccount({ name: "Brokerage", type: "asset", subtype: "bank" });
    const response = await client.request(`/api/b/1/accounts/${account.id}`, json("PUT", { subtype: "investment" }));
    expect(response.status).toBe(200);
    expect((await response.json()).children).toMatchObject([
      { name: "Brokerage Cash", subtype: "cash", isInvestmentCash: true, isActive: true },
    ]);
  });

  it("rejects account-update input with a 400 that names the field", async () => {
    const account = await createAccount({ name: "Checking", type: "asset" });
    const otherBook = await createBook({ name: "Other" });
    const foreign = await createAccount({ name: "Foreign", type: "asset", bookId: otherBook.id });
    await createAccount({ name: "Taken", type: "asset" });
    const path = `/api/b/1/accounts/${account.id}`;
    for (const [body, status, error] of [
      [null, 400, "The request body must be a JSON object"],
      [[], 400, "The request body must be a JSON object"],
      [{ name: 5 }, 400, "name: invalid type: number, expected a string"],
      [{ name: null }, 400, "name: invalid type: null, expected a string"],
      [{ isActive: null }, 400, "isActive: invalid type: null, expected a boolean"],
      [{ subtype: 5 }, 400, "subtype: must be one of: bank, credit_card, loan, investment, cash, other"],
      [{ parentId: true }, 400, "parentId: must be a positive integer"],
      [{ isActive: "yes" }, 400, "isActive: invalid type: string \"yes\", expected a boolean"],
      [{ isFavorite: 1 }, 400, "isFavorite: invalid type: number, expected a boolean"],
      [{ icon: [] }, 400, "icon: must be a string or null"],
      [{ owner: false }, 400, "owner: must be a string or null"],
      [{ icon: "🚗🚙" }, 400, "icon: must be a single character"],
      [{ parentId: foreign.id }, 400, "Invalid parentId"],
      [{ parentId: 3_000_000_000 }, 500, "Failed to update account"],
      [{ name: "Taken" }, 500, "Failed to update account"],
    ] as const) {
      await expectError(path, json("PUT", body), status, error);
    }
    await expectError(path, { method: "PUT", body: "not json" }, 400, "Invalid JSON body");
    await expectError(path, { method: "PUT" }, 400, "Invalid JSON body");
    await expectError("/api/b/1/accounts/999999", json("PUT", { name: "X" }), 404, "Account not found");
    await expectError(`/api/b/1/accounts/${foreign.id}`, json("PUT", { name: "X" }), 404, "Account not found");
    await expectError("/api/b/1/accounts/abc", json("PUT", { name: "X" }), 400, "Invalid account id");
    // The ID is read before the body; the row is looked up after it.
    await expectError("/api/b/1/accounts/abc", { method: "PUT" }, 400, "Invalid account id");
    await expectError("/api/b/1/accounts/99999999999", { method: "PUT" }, 404, "Account not found");
    await expectError("/api/b/1/accounts/999999", { method: "PUT" }, 400, "Invalid JSON body");
    await expectError("/api/b/1/accounts/999999", json("PUT", { name: "X" }), 404, "Account not found");
    await expectError("/api/b/1/accounts/abc", json("PUT", { name: 5 }), 400, "Invalid account id");
    const unchanged = await row<Account>("SELECT * FROM accounts WHERE id = $1", [account.id]);
    expect(unchanged).toMatchObject({ name: "Checking", parentId: null });
  });

  it("deletes an unused account and refuses one with transactions or sub-accounts", async () => {
    const used = await createAccount({ name: "Checking", type: "asset" });
    const expense = await createAccount({ name: "Food", type: "expense" });
    await createAccount({ name: "Child", type: "expense", parentId: expense.id });
    const unused = await createAccount({ name: "Unused", type: "asset" });
    const otherBook = await createBook({ name: "Other" });
    const foreign = await createAccount({ name: "Foreign", type: "asset", bookId: otherBook.id });
    await createTransactionWithSplits({
      date: "2025-01-01",
      splits: [{ accountId: used.id, amount: -100 }, { accountId: expense.id, amount: 100 }],
    });
    await expectError(`/api/b/1/accounts/${used.id}`, { method: "DELETE" }, 400, "Cannot delete account with transactions");
    // An investment account whose only history is a dividend: an investment
    // split on it, and the ledger splits on other accounts. A delete would
    // cascade to the investment split.
    const brokerage = await createAccount({ name: "Brokerage", type: "asset" });
    const vti = await createSecurity({ name: "VTI", symbol: "VTI", securityType: "etf" });
    const dividend = await createTransactionWithSplits({
      date: "2025-02-01",
      splits: [{ accountId: used.id, amount: 50 }, { accountId: expense.id, amount: -50 }],
    });
    await createInvestmentSplit({
      transactionId: dividend.id, accountId: brokerage.id, securityId: vti.id, action: "dividend",
      sharesMicros: 0, priceMicros: 0,
    });
    await expectError(`/api/b/1/accounts/${brokerage.id}`, { method: "DELETE" }, 400, "Cannot delete account with transactions");
    expect(await rows("SELECT id FROM investment_splits WHERE account_id = $1", [brokerage.id])).toHaveLength(1);
    const parentOnly = await createAccount({ name: "Parent", type: "asset" });
    await createAccount({ name: "Sub", type: "asset", parentId: parentOnly.id });
    await expectError(`/api/b/1/accounts/${parentOnly.id}`, { method: "DELETE" }, 400, "Cannot delete account with sub-accounts");
    await expectError(`/api/b/1/accounts/${foreign.id}`, { method: "DELETE" }, 404, "Account not found");
    await expectError("/api/b/1/accounts/abc", { method: "DELETE" }, 400, "Invalid account id");
    await expectError("/api/b/1/accounts/3000000000", { method: "DELETE" }, 404, "Account not found");
    await quiet();

    const response = await client.request(`/api/b/1/accounts/${unused.id}`, { method: "DELETE" });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ success: true });
    expect(await rows("SELECT * FROM accounts WHERE id = $1", [unused.id])).toEqual([]);
    expect(await rows("SELECT * FROM accounts WHERE id = $1", [foreign.id])).toHaveLength(1);
    await expectAccountsHint();
  });

  it("reads path IDs with JavaScript parseInt, including hex and its whitespace set", async () => {
    const account = await createAccount({ name: "Checking", type: "asset" });
    const hex = `0x${account.id.toString(16)}`;
    // U+FEFF is JavaScript whitespace and U+0085 is not; Rust's own trim
    // treats them the other way round.
    const bom = `%EF%BB%BF${account.id}`;
    const nel = `%C2%85${account.id}`;

    const read = await client.request(`/api/b/1/accounts/${hex}`);
    expect(read.status).toBe(200);
    expect((await read.json()).id).toBe(account.id);
    expect((await client.request(`/api/b/1/accounts/${bom}`)).status).toBe(200);
    await expectError(`/api/b/1/accounts/${nel}`, {}, 400, "Invalid account id");
    await expectError("/api/b/1/accounts/99999999999", {}, 404, "Account not found");

    const renamed = await client.request(`/api/b/1/accounts/${hex}`, json("PUT", { name: "Hex" }));
    expect(renamed.status).toBe(200);
    expect((await renamed.json()).name).toBe("Hex");
    expect((await client.request(`/api/b/1/accounts/${bom}`, json("PUT", { name: "Bom" }))).status).toBe(200);
    await expectError(`/api/b/1/accounts/${nel}`, json("PUT", { name: "Nel" }), 400, "Invalid account id");
    await expectError("/api/b/1/accounts/0x", json("PUT", { name: "Nel" }), 400, "Invalid account id");
    await expectError(`/api/b/1/accounts/${nel}`, { method: "DELETE" }, 400, "Invalid account id");
    const stored = await row<Account>("SELECT * FROM accounts WHERE id = $1", [account.id]);
    expect(stored.name).toBe("Bom");

    // Book IDs use parseInt(id, 10): hex reads as 0, and U+0085 is NaN.
    expect((await client.request("/api/b/%EF%BB%BF1/accounts")).status).toBe(200);
    await expectError("/api/b/0x1/accounts", {}, 404, "Book not found");
    await expectError("/api/b/%C2%851/accounts", {}, 400, "Invalid book ID");
    await expectError("/api/b/%C2%851/accounts", json("POST", { name: "A", type: "asset" }), 400, "Invalid book ID");

    const deleted = await client.request(`/api/b/1/accounts/${hex}`, { method: "DELETE" });
    expect(deleted.status).toBe(200);
    expect(await rows("SELECT * FROM accounts WHERE id = $1", [account.id])).toEqual([]);
  });

  it("denies viewers and non-members before reading the body", async () => {
    const owner = await createUser({ username: "owner" });
    const shared = await createBook({ name: "Shared", userId: owner.id });
    await addBookMember({ bookId: shared.id, userId: 1, role: "viewer" });
    const account = await createAccount({ name: "Checking", type: "asset", bookId: shared.id });
    const readOnly = "You have read-only access to this book";
    await expectError(`/api/b/${shared.id}/accounts`, { method: "POST", body: "{" }, 403, readOnly);
    await expectError(`/api/b/${shared.id}/accounts/${account.id}`, json("PUT", { name: "X" }), 403, readOnly);
    await expectError(`/api/b/${shared.id}/accounts/${account.id}`, { method: "DELETE" }, 403, readOnly);
    await expectError("/api/b/999999/accounts", json("POST", { name: "A", type: "asset" }), 404, "Book not found");
    const anonymous = await client.anonymous("/api/b/1/accounts", json("POST", { name: "A", type: "asset" }));
    expect(anonymous.status).toBe(401);
  });
});
