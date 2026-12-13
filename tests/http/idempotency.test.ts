// The Idempotency-Key header of a POST (rust-api/server/src/idempotency.rs):
// a native client that loses the answer to a create sends it again with the
// same key, and gets the first answer instead of a second row.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { addBookMember, createAccount, createBook, createUser, resetTestDatabase, setupTestDatabase } from "../helpers/db-utils";
import { exec, count } from "../helpers/sql";
import { sessionHttpClient, startHttpTestServer } from "../helpers/http-parity";

function post(body: unknown, key?: string): RequestInit {
  return {
    method: "POST",
    headers: { "content-type": "application/json", ...(key ? { "idempotency-key": key } : {}) },
    body: JSON.stringify(body),
  };
}

describe("Idempotency-Key", () => {
  let baseUrl: string;
  let stop: () => Promise<void>;
  let client: Awaited<ReturnType<typeof sessionHttpClient>>;
  let splits: Array<{ accountId: number; amount: number }>;

  beforeAll(async () => {
    await setupTestDatabase();
    ({ baseUrl, stop } = await startHttpTestServer());
  }, 120_000);
  beforeEach(async () => {
    await resetTestDatabase();
    client = await sessionHttpClient(baseUrl);
    const checking = await createAccount({ name: "Checking", type: "asset" });
    const food = await createAccount({ name: "Food", type: "expense" });
    splits = [{ accountId: food.id, amount: 1250 }, { accountId: checking.id, amount: -1250 }];
  });
  afterAll(async () => { await stop?.(); });

  const transactions = () => count("transactions");

  it("stops before claiming the key when the book ID exceeds the database range", async () => {
    const body = { date: "2026-11-20", description: "Groceries", splits };
    const response = await client.request("/api/b/2147483648/transactions", post(body, "range"));
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "Failed to check the Idempotency-Key" });
    expect(await count("idempotency_keys")).toBe(0);
    expect(await transactions()).toBe(0);
  });

  it("answers a repeated create with the first answer and creates one row", async () => {
    const body = { date: "2026-11-20", description: "Groceries", splits };
    const first = await client.request("/api/b/1/transactions", post(body, "create-1"));
    expect(first.status).toBe(200);
    const created = await first.json();
    expect(first.headers.get("idempotent-replayed")).toBeNull();

    const again = await client.request("/api/b/1/transactions", post(body, "create-1"));
    expect(again.status).toBe(200);
    expect(again.headers.get("idempotent-replayed")).toBe("true");
    expect(await again.json()).toEqual(created);
    expect(await transactions()).toBe(1);

    // Another key is another create.
    const other = await client.request("/api/b/1/transactions", post(body, "create-2"));
    expect(other.status).toBe(200);
    expect(await transactions()).toBe(2);
  });

  it("refuses the key for another request, and frees it after a failure", async () => {
    const body = { date: "2026-11-20", description: "Groceries", splits };
    expect((await client.request("/api/b/1/transactions", post(body, "k"))).status).toBe(200);
    const reused = await client.request("/api/b/1/transactions", post({ ...body, description: "Other" }, "k"));
    expect(reused.status).toBe(422);
    expect(await reused.json()).toEqual({
      error: "This Idempotency-Key was used for another request.",
      code: "idempotency_key_reused",
    });

    // A request that fails stores nothing: the corrected request with the
    // same key runs.
    const bad = { date: "2026-11-20", splits: [splits[0]] };
    expect((await client.request("/api/b/1/transactions", post(bad, "retry"))).status).toBe(400);
    const fixed = await client.request("/api/b/1/transactions", post(body, "retry"));
    expect(fixed.status).toBe(200);
    expect(fixed.headers.get("idempotent-replayed")).toBeNull();
    expect(await transactions()).toBe(2);
  });

  it("answers 409 while a request with the key is still running", async () => {
    // The row that a running request holds: claimed, with no answer yet.
    const body = { date: "2026-11-20", description: "Groceries", splits };
    expect((await client.request("/api/b/1/transactions", post(body, "slow"))).status).toBe(200);
    await exec("UPDATE idempotency_keys SET status = NULL, body = NULL");
    const running = await client.request("/api/b/1/transactions", post(body, "slow"));
    expect(running.status).toBe(409);
    expect((await running.json()).code).toBe("idempotency_in_progress");
    expect(await transactions()).toBe(1);
  });

  it("frees a claim that has had no answer for 15 minutes", async () => {
    const body = { date: "2026-11-20", description: "Groceries", splits };
    expect((await client.request("/api/b/1/transactions", post(body, "lost"))).status).toBe(200);
    // The answer was never stored, and the claim is 16 minutes old.
    await exec(
      "UPDATE idempotency_keys SET status = NULL, body = NULL, created_at = datetime('now', '-16 minutes')",
    );
    const retried = await client.request("/api/b/1/transactions", post(body, "lost"));
    expect(retried.status).toBe(200);
    expect(retried.headers.get("idempotent-replayed")).toBeNull();
  });

  // The middleware authenticates as the route does before it answers from a
  // key: an ended session gets the route's 401, not the stored answer.
  it("gives no stored answer to a session that has ended", async () => {
    const body = { date: "2026-11-20", description: "Groceries", splits };
    expect((await client.request("/api/b/1/transactions", post(body, "ended"))).status).toBe(200);
    await exec("DELETE FROM sessions");
    const replay = await client.request("/api/b/1/transactions", post(body, "ended"), { contract: false });
    expect(replay.status).toBe(401);
    expect(replay.headers.get("idempotent-replayed")).toBeNull();
  });

  it("gives no stored answer to a member who lost write access", async () => {
    const body = { date: "2026-11-20", description: "Groceries", splits };
    expect((await client.request("/api/b/1/transactions", post(body, "demoted"))).status).toBe(200);
    await exec("UPDATE book_members SET role = 'viewer' WHERE book_id = 1 AND user_id = 1");
    const replay = await client.request("/api/b/1/transactions", post(body, "demoted"), { contract: false });
    expect(replay.status).toBe(403);
    expect(replay.headers.get("idempotent-replayed")).toBeNull();
  });

  // A ledger create needs write access only. An editor, who is not an
  // owner, keeps the stored answer.
  it("replays a create to an editor", async () => {
    const owner = await createUser({ username: "book-owner" });
    const book = await createBook({ name: "Shared", userId: owner.id });
    await addBookMember({ bookId: book.id, userId: 1, role: "editor" });
    const checking = await createAccount({ name: "Checking", type: "asset", bookId: book.id });
    const food = await createAccount({ name: "Food", type: "expense", bookId: book.id });
    const body = { date: "2026-11-20", description: "Groceries", splits: [
      { accountId: food.id, amount: 1250 }, { accountId: checking.id, amount: -1250 }] };
    const path = `/api/b/${book.id}/transactions`;
    const first = await client.request(path, post(body, "editor-1"));
    expect(first.status).toBe(200);
    const created = await first.json();
    const again = await client.request(path, post(body, "editor-1"));
    expect(again.status).toBe(200);
    expect(again.headers.get("idempotent-replayed")).toBe("true");
    expect(await again.json()).toEqual(created);
    expect(await count("transactions", "book_id = $1", [book.id])).toBe(1);
  });

  // Login is not a book route, so its Set-Cookie answer is never stored.
  it("takes part only on book routes", async () => {
    const response = await client.request("/api/auth/logout", { method: "POST", headers: { "idempotency-key": "x" } }, { contract: false });
    expect(response.status).toBeLessThan(500);
    expect(await count("idempotency_keys")).toBe(0);
  });

  it("leaves a request without the header, and a GET, as they were", async () => {
    const body = { date: "2026-11-20", description: "Groceries", splits };
    await client.request("/api/b/1/transactions", post(body));
    await client.request("/api/b/1/transactions", post(body));
    expect(await transactions()).toBe(2);
    const list = await client.request("/api/b/1/transactions", { headers: { "idempotency-key": "g" } });
    expect(list.status).toBe(200);
    expect(await count("idempotency_keys")).toBe(0);
  });
});
