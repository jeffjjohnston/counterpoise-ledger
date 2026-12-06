import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { addBookMember, createBook, createUser, resetTestDatabase, setupTestDatabase } from "../helpers/db-utils";
import { exec } from "../helpers/sql";
import { sessionHttpClient, startHttpTestServer } from "../helpers/http-parity";

/**
 * The limits of an API key (migration 0024, credential_limits.rs): the books
 * it may reach, read-only, and an expiry. The OAuth grant has the same book
 * and read-only limits; tests/http/mcp-oauth.test.ts covers them.
 */
describe("API key limits", () => {
  let baseUrl: string;
  let stop: () => Promise<void>;
  let session: Awaited<ReturnType<typeof sessionHttpClient>>;
  let llcId: number;

  beforeAll(async () => {
    await setupTestDatabase();
    ({ baseUrl, stop } = await startHttpTestServer());
  }, 120_000);
  beforeEach(async () => {
    await resetTestDatabase();
    session = await sessionHttpClient(baseUrl);
    // The creator of a book becomes its owner (trigger book_creator_owner).
    llcId = (await createBook({ name: "LLC" })).id;
  });
  afterAll(async () => { await stop?.(); });

  type Minted = { id: number; key: string; bookIds: number[] | null; readOnly: boolean; expiresAt: string | null };
  const mint = async (limits: Record<string, unknown> = {}) => {
    const response = await session.request("/api/auth/api-keys", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Phone", ...limits }),
    });
    return { status: response.status, body: (await response.json()) as Minted & { error?: string } };
  };
  const withKey = (key: string, path: string, init: RequestInit = {}) =>
    fetch(new URL(path, baseUrl), {
      ...init,
      headers: { "content-type": "application/json", ...init.headers, authorization: `Bearer ${key}` },
    });
  const outcome = async (response: Response) => [response.status, await response.json()];

  it("keeps a key to its books and to reading", async () => {
    const { status, body: key } = await mint({ bookIds: [1, 1], readOnly: true, expiresInDays: 30 });
    expect(status).toBe(200);
    expect(key).toMatchObject({ bookIds: [1], readOnly: true });
    const days = (new Date(key.expiresAt!).getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(29.9);
    expect(days).toBeLessThan(30.1);

    const books = (await (await withKey(key.key, "/api/books")).json()) as { id: number }[];
    expect(books.map((book) => book.id)).toEqual([1]);
    expect((await withKey(key.key, "/api/b/1/accounts")).status).toBe(200);
    expect(await outcome(await withKey(key.key, `/api/b/${llcId}/accounts`))).toEqual([404, { error: "Book not found" }]);
    expect(await outcome(await withKey(key.key, `/api/books/${llcId}`, { method: "DELETE" }))).toEqual([404, { error: "Book not found" }]);

    const readOnly = [403, { error: "This key or connection can only read" }];
    expect(await outcome(await withKey(key.key, "/api/b/1/payees", { method: "POST", body: JSON.stringify({ name: "Shop" }) }))).toEqual(readOnly);
    expect(await outcome(await withKey(key.key, "/api/issue-reports", { method: "POST", body: JSON.stringify({ description: "x", page: "/", type: "bug" }) }))).toEqual(readOnly);
    expect(await outcome(await withKey(key.key, "/api/books", { method: "POST", body: JSON.stringify({ name: "New" }) }))).toEqual([403, { error: "This key or connection cannot make a book" }]);

    // A removal of a member checks the Read level (any member can leave),
    // and still is a change.
    const member = await createUser({ username: "member" });
    await addBookMember({ bookId: 1, userId: member.id, role: "viewer" });
    expect(await outcome(await withKey(key.key, `/api/books/1/members/${member.id}`, { method: "DELETE" }))).toEqual(readOnly);
    expect(await outcome(await withKey(key.key, "/api/books/1/members/1", { method: "DELETE" }))).toEqual(readOnly);

    const listed = (await (await session.request("/api/auth/api-keys")).json()) as Minted[];
    expect(listed).toMatchObject([{ id: key.id, bookIds: [1], readOnly: true, expiresAt: key.expiresAt }]);
  });

  it("lets a key with no limits reach every book and write", async () => {
    const { body: key } = await mint();
    expect(key).toMatchObject({ bookIds: null, readOnly: false, expiresAt: null });
    expect((await withKey(key.key, `/api/b/${llcId}/accounts`)).status).toBe(200);
    expect((await withKey(key.key, "/api/b/1/payees", { method: "POST", body: JSON.stringify({ name: "Shop" }) })).status).toBe(200);
    // A key that may write in only some books still cannot make a book.
    const { body: some } = await mint({ bookIds: [llcId] });
    expect((await withKey(some.key, `/api/b/${llcId}/payees`, { method: "POST", body: JSON.stringify({ name: "Shop" }) })).status).toBe(200);
    expect((await withKey(some.key, "/api/books", { method: "POST", body: JSON.stringify({ name: "New" }) })).status).toBe(403);
  });

  it("refuses a book list that is empty or names a book of another user, and a bad expiry", async () => {
    const other = await createUser({ username: "other" });
    const theirs = (await createBook({ name: "Theirs", userId: other.id })).id;
    expect(await mint({ bookIds: [theirs] })).toEqual({ status: 400, body: { error: "bookIds names a book that you are not a member of" } });
    expect((await mint({ bookIds: [] })).status).toBe(400);
    expect((await mint({ expiresInDays: 0 })).status).toBe(400);
    // A member who is not the creator can name the book.
    await addBookMember({ bookId: theirs, userId: 1, role: "viewer" });
    expect((await mint({ bookIds: [theirs] })).status).toBe(200);
  });

  it("stops a key when its expiry passes, also a key that the server has cached", async () => {
    const { body: used } = await mint({ expiresInDays: 30 });
    const { body: unused } = await mint({ expiresInDays: 30 });
    expect((await withKey(used.key, "/api/auth/me")).status).toBe(200);
    await exec("UPDATE api_keys SET expires_at = '2000-01-01 00:00:00.000'");
    expect((await withKey(used.key, "/api/auth/me")).status).toBe(401);
    expect((await withKey(unused.key, "/api/auth/me")).status).toBe(401);
  });
});
