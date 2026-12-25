import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  addBookMember, createAccount, createBook, createPayee, createTransactionWithSplits, createUser,
  resetTestDatabase, setupTestDatabase,
} from "../helpers/db-utils";
import { sessionHttpClient, startHttpTestServer } from "../helpers/http-parity";
import { exec, rows, scalar } from "../helpers/sql";

type Client = Awaited<ReturnType<typeof sessionHttpClient>>;
type Reply = { status: number; body: unknown };

const SETTINGS = "/api/b/1/settings/weekly-review";
const REVIEW = "/api/b/1/weekly-review";
const NOTES = "/api/b/1/weekly-review/notes";

function json(method: string, body?: unknown): RequestInit {
  return { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) };
}

/** A local date `offset` days from today (the server runs with TZ=UTC). */
function day(offset: number): string {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
}

function answer(output: Record<string, unknown>): Reply {
  // Each answer names its stale notes. A test that wants some passes them.
  output = { staleNotes: [], ...output };
  return {
    status: 200,
    body: {
      id: "msg_1", type: "message", role: "assistant", model: "claude-opus-5-5",
      content: [{ type: "text", text: JSON.stringify(output) }],
      stop_reason: "end_turn", usage: { input_tokens: 1200, output_tokens: 300 },
    },
  };
}

/** An Anthropic mock. Each test sets `next`. The server may not call the real API. */
async function startAnthropicMock() {
  let next: Reply = answer({ summary: "A quiet week.", items: [], staleNotes: [] });
  const server = createServer((request, response) => {
    request.on("data", () => {});
    request.on("end", () => {
      response.writeHead(next.status, { "content-type": "application/json" });
      response.end(JSON.stringify(next.body));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    reply(value: Reply) { next = value; },
    reset() { next = answer({ summary: "A quiet week.", items: [], staleNotes: [] }); },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

async function settle(client: Client, path = REVIEW) {
  for (let i = 0; i < 100; i += 1) {
    const state = await (await client.request(path)).json();
    if (!state.running) return state;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("the review did not end");
}

async function enable(client: Client, path = SETTINGS) {
  const response = await client.request(path, json("PATCH", { enabled: true }));
  expect(response.status).toBe(200);
}

/** A note row; the times are UTC text like the ones that the server binds. */
async function note(text: string, bookId = 1) {
  const at = "2026-01-01 00:00:00.000";
  await exec(
    `INSERT INTO weekly_review_notes (book_id, text, created_at, updated_at) VALUES (?, ?, ?, ?)`,
    [bookId, text, at, at],
  );
  return Number(await scalar("SELECT MAX(id) FROM weekly_review_notes"));
}

async function listNotes(client: Client, path = NOTES) {
  const response = await client.request(path);
  expect(response.status).toBe(200);
  return (await response.json()).notes as Array<Record<string, unknown>>;
}

const isoTime = expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/);

describe("weekly review notes", () => {
  let baseUrl: string;
  let stop: () => Promise<void>;
  let client: Client;
  let mock: Awaited<ReturnType<typeof startAnthropicMock>>;

  beforeAll(async () => {
    await setupTestDatabase();
    mock = await startAnthropicMock();
    ({ baseUrl, stop } = await startHttpTestServer({
      ANTHROPIC_API_KEY: "test-key", ANTHROPIC_API_URL: mock.url, CRON_SECRET: "test-cron-secret", TZ: "UTC",
    }));
  }, 120_000);

  beforeEach(async () => {
    await resetTestDatabase();
    client = await sessionHttpClient(baseUrl);
    mock.reset();
  });

  afterAll(async () => {
    await stop?.();
    await mock?.close();
  });

  /** Runs a review whose answer has these items, and gives the latest review. */
  async function review(items: unknown[], staleNotes: unknown[] = []) {
    mock.reply(answer({ summary: "s", items, staleNotes }));
    const started = await client.request(`${REVIEW}/run`, json("POST"));
    expect(started.status, await started.clone().text()).toBe(202);
    return (await settle(client)).latest;
  }

  it("an editor adds, lists, edits and deletes a note", async () => {
    expect(await (await client.request(NOTES)).json()).toEqual({ notes: [], today: day(0) });
    expect((await client.request(NOTES)).headers.get("cache-control")).toBe("no-store");

    const before = Date.now() - 1000;
    const created = await client.request(NOTES, json("POST", { text: "  Flights for the trip  ", appliesUntil: day(30) }));
    expect(created.status).toBe(201);
    const first = await created.json();
    expect(first).toEqual({
      note: {
        id: expect.any(Number), text: "Flights for the trip", appliesUntil: day(30), source: null,
        createdAt: isoTime, updatedAt: isoTime, keptAt: null, expired: false,
      },
      dismissedItemId: null,
    });
    const createdAt = Date.parse(first.note.createdAt);
    expect(createdAt).toBeGreaterThanOrEqual(before);
    expect(createdAt).toBeLessThanOrEqual(Date.now() + 1000);
    expect(await scalar("SELECT created_by FROM weekly_review_notes WHERE id = ?", [first.note.id])).toBe(1);

    // A note whose last day is past is expired; a note that ends today is not.
    expect((await client.request(NOTES, json("POST", { text: "Past", appliesUntil: day(-1) }))).status).toBe(400);
    const ended = await (await client.request(NOTES, json("POST", { text: "Ended" }))).json();
    // Existing notes can expire as the app's local date advances.
    await exec("UPDATE weekly_review_notes SET applies_until = ? WHERE id = ?", [day(-1), ended.note.id]);
    expect((await listNotes(client)).find(n => n.id === ended.note.id)?.expired).toBe(true);
    const today = await (await client.request(NOTES, json("POST", { text: "Today", appliesUntil: day(0), }))).json();
    expect(today.note.expired).toBe(false);
    const open = await (await client.request(NOTES, json("POST", { text: "No end", appliesUntil: null }))).json();
    expect(open.note).toMatchObject({ appliesUntil: null, expired: false });

    expect((await listNotes(client)).map((n) => n.id)).toEqual([first.note.id, ended.note.id, today.note.id, open.note.id]);
    expect((await listNotes(client))[0]).toEqual(first.note);

    const edited = await client.request(`${NOTES}/${first.note.id}`, json("PATCH", { text: "Flights, return on the 9th" }));
    expect(edited.status).toBe(200);
    const editedNote = await edited.json();
    expect(editedNote).toMatchObject({ id: first.note.id, text: "Flights, return on the 9th", appliesUntil: day(30), keptAt: isoTime });
    expect(Date.parse(editedNote.updatedAt)).toBeGreaterThanOrEqual(createdAt);

    const noEnd = await (await client.request(`${NOTES}/${first.note.id}`, json("PATCH", { appliesUntil: null }))).json();
    expect(noEnd).toMatchObject({ text: "Flights, return on the 9th", appliesUntil: null });
    const moved = await client.request(`${NOTES}/${first.note.id}`, json("PATCH", { appliesUntil: day(-2) }));
    expect(moved.status).toBe(400);
    expect((await listNotes(client))[0].appliesUntil).toBeNull();

    // The edit form sends the stored date again with the text. An expired
    // note keeps its past date, and its text can still change. A different
    // past date is still refused.
    const kept = await client.request(
      `${NOTES}/${ended.note.id}`,
      json("PATCH", { text: "Ended, edited", appliesUntil: day(-1) }),
    );
    expect(kept.status).toBe(200);
    expect(await kept.json()).toMatchObject({ text: "Ended, edited", appliesUntil: day(-1), expired: true });
    const earlier = await client.request(`${NOTES}/${ended.note.id}`, json("PATCH", { appliesUntil: day(-3) }));
    expect(earlier.status).toBe(400);
    expect((await listNotes(client)).find(n => n.id === ended.note.id)?.appliesUntil).toBe(day(-1));

    const deleted = await client.request(`${NOTES}/${first.note.id}`, json("DELETE"));
    expect(deleted.status).toBe(204);
    expect(await deleted.text()).toBe("");
    expect((await listNotes(client)).map((n) => n.id)).toEqual([ended.note.id, today.note.id, open.note.id]);

    expect((await client.request(`${NOTES}/${first.note.id}`, json("DELETE"))).status).toBe(404);
    const missing = await client.request(`${NOTES}/${first.note.id}`, json("PATCH", { text: "x" }));
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ error: "Note not found" });
    expect((await client.request(`${NOTES}/${first.note.id}/keep`, json("POST"))).status).toBe(404);
    expect((await client.request(`${NOTES}/abc`, json("DELETE"))).status).toBe(400);
    expect((await client.request(`${NOTES}/0/keep`, json("POST"))).status).toBe(400);
  });

  it("a note from an item dismisses the item and copies its alert", async () => {
    const checking = await createAccount({ name: "Checking", type: "asset" });
    const travel = await createAccount({ name: "Travel", type: "expense" });
    const united = await createPayee({ name: "United Airlines" });
    const make = () => createTransactionWithSplits({
      date: day(-3), payeeId: united.id,
      splits: [{ accountId: travel.id, amount: 45000 }, { accountId: checking.id, amount: -45000 }],
    });
    const [first, second, third] = [await make(), await make(), await make()];
    await enable(client);
    const latest = await review([{
      kind: "check", category: "duplicate", title: "United twice", detail: "d",
      transactionIds: [first.id, second.id, third.id], recurringRuleId: null,
    }]);
    const itemId = latest.items[0].id;
    // A transaction that the user deleted gives no payee.
    await exec("DELETE FROM transactions WHERE id = ?", [third.id]);

    const created = await client.request(NOTES, json("POST", { text: "Two seats: one trip", itemId }));
    expect(created.status, await created.clone().text()).toBe(201);
    const body = await created.json();
    expect(body.dismissedItemId).toBe(itemId);
    expect(body.note.source).toEqual({
      kind: "check", category: "duplicate", title: "United twice", payees: ["United Airlines"],
      recurringRuleId: null, periodStart: day(-7),
    });
    expect((await (await client.request(REVIEW)).json()).latest.items).toEqual([]);
    expect(await rows("SELECT dismissed_by FROM weekly_review_items WHERE id = ?", [itemId])).toEqual([{ dismissedBy: 1 }]);

    // Undo in the card: delete the note, then restore the item.
    expect((await client.request(`${NOTES}/${body.note.id}`, json("DELETE"))).status).toBe(204);
    expect((await client.request(`${REVIEW}/items/${itemId}/restore`, json("POST"))).status).toBe(200);
    expect((await (await client.request(REVIEW)).json()).latest.items.map((i: { id: number }) => i.id)).toEqual([itemId]);
    expect(await listNotes(client)).toEqual([]);
  });

  it("a note on an item that is already dismissed gives dismissedItemId null", async () => {
    await enable(client);
    const latest = await review([{ kind: "insight", category: "other", title: "t", detail: "d", transactionIds: [], recurringRuleId: null }]);
    const itemId = latest.items[0].id;
    expect((await client.request(`${REVIEW}/items/${itemId}/dismiss`, json("POST"))).status).toBe(200);
    const dismissedAt = await scalar("SELECT dismissed_at FROM weekly_review_items WHERE id = ?", [itemId]);

    const created = await client.request(NOTES, json("POST", { text: "Seen before", itemId }));
    expect(created.status).toBe(201);
    const body = await created.json();
    // This request did not dismiss the item.
    expect(body.dismissedItemId).toBeNull();
    expect(body.note.source).toMatchObject({ kind: "insight", title: "t" });
    expect(await scalar("SELECT dismissed_at FROM weekly_review_items WHERE id = ?", [itemId])).toEqual(dismissedAt);
  });

  it("a note from an item of another book is 404", async () => {
    await createUser({ username: "owner2" });
    await createBook({ name: "Shared", userId: 2 });
    await addBookMember({ bookId: 2, userId: 1, role: "editor" });
    await enable(client);
    const latest = await review([{ kind: "insight", category: "other", title: "t", detail: "d", transactionIds: [], recurringRuleId: null }]);
    const itemId = latest.items[0].id;

    const foreign = await client.request("/api/b/2/weekly-review/notes", json("POST", { text: "x", itemId }));
    expect(foreign.status).toBe(404);
    expect(await foreign.json()).toEqual({ error: "Review item not found" });
    const unknown = await client.request(NOTES, json("POST", { text: "x", itemId: 987654 }));
    expect(unknown.status).toBe(404);
    expect(await scalar("SELECT COUNT(*) FROM weekly_review_notes")).toBe(0);
    expect(await scalar("SELECT dismissed_at FROM weekly_review_items WHERE id = ?", [itemId])).toBeNull();
  });

  it("refuses blank text, 501 units, a bad date and an unknown field, and accepts exactly 500 units", async () => {
    const refused = async (body: unknown, path = NOTES, method = "POST") => {
      const response = await client.request(path, json(method, body));
      expect(response.status, JSON.stringify(body)).toBe(400);
      expect(await response.json()).toEqual({ error: expect.any(String) });
    };
    await refused({ text: "   " });
    await refused({ text: "" });
    await refused({});
    await refused({ text: 5 });
    await refused({ text: null });
    await refused({ text: "a".repeat(501) });
    const long = await client.request(NOTES, json("POST", { text: "a".repeat(501) }));
    expect(await long.json()).toEqual({ error: "text: must be at most 500 UTF-16 units" });
    // Units are UTF-16 code units: 251 emoji are 502 units.
    await refused({ text: "\u{1F600}".repeat(251) });
    await refused({ text: "x", appliesUntil: "2026-02-30" });
    await refused({ text: "x", appliesUntil: "next week" });
    await refused({ text: "x", appliesUntil: 20261231 });
    await refused({ text: "x", bookId: 2 });
    await refused({ text: "x", itemId: "1" });
    await refused({ text: "x", itemId: 0 });
    await refused({ text: "x", itemId: 1.5 });
    await refused({ text: "x", itemId: null });
    await refused([{ text: "x" }]);
    const bad = await client.request(NOTES, { method: "POST", headers: { "content-type": "application/json" }, body: "{" });
    expect(bad.status).toBe(400);
    expect(await scalar("SELECT COUNT(*) FROM weekly_review_notes")).toBe(0);

    const exact = await client.request(NOTES, json("POST", { text: `  ${"\u{1F600}".repeat(250)}  ` }));
    expect(exact.status).toBe(201);
    const id = (await exact.json()).note.id;
    expect((await client.request(NOTES, json("POST", { text: "a".repeat(500) }))).status).toBe(201);

    const path = `${NOTES}/${id}`;
    await refused({}, path, "PATCH");
    await refused({ text: " " }, path, "PATCH");
    await refused({ text: "b".repeat(501) }, path, "PATCH");
    await refused({ text: null }, path, "PATCH");
    await refused({ appliesUntil: "2026-13-01" }, path, "PATCH");
    await refused({ text: "x", keptAt: null }, path, "PATCH");
    await refused({ itemId: 1 }, path, "PATCH");
    expect(await scalar("SELECT kept_at FROM weekly_review_notes WHERE id = ?", [id])).toBeNull();
  });

  it("refuses the 51st note with 409", async () => {
    await createUser({ username: "owner2" });
    await createBook({ name: "Other", userId: 2 });
    for (let i = 0; i < 50; i += 1) await note(`note ${i}`);
    // The notes of another book do not count.
    await note("theirs", 2);
    const refused = await client.request(NOTES, json("POST", { text: "one more" }));
    expect(refused.status).toBe(409);
    expect(await refused.json()).toEqual({ error: "A book can have at most 50 notes" });
    expect(await scalar("SELECT COUNT(*) FROM weekly_review_notes WHERE book_id = 1")).toBe(50);

    const first = Number(await scalar("SELECT MIN(id) FROM weekly_review_notes WHERE book_id = 1"));
    expect((await client.request(`${NOTES}/${first}`, json("DELETE"))).status).toBe(204);
    expect((await client.request(NOTES, json("POST", { text: "one more" }))).status).toBe(201);
  });

  it("a viewer lists but cannot write", async () => {
    await createUser({ username: "owner2" });
    await createBook({ name: "Shared", userId: 2 });
    await addBookMember({ bookId: 2, userId: 1, role: "viewer" });
    const theirs = await note("Their note", 2);
    const mine = await note("My note", 1);
    const shared = "/api/b/2/weekly-review/notes";

    expect((await listNotes(client, shared)).map((n) => n.text)).toEqual(["Their note"]);
    expect((await client.request(shared, json("POST", { text: "x" }))).status).toBe(403);
    expect((await client.request(`${shared}/${theirs}`, json("PATCH", { text: "x" }))).status).toBe(403);
    expect((await client.request(`${shared}/${theirs}`, json("DELETE"))).status).toBe(403);
    expect((await client.request(`${shared}/${theirs}/keep`, json("POST"))).status).toBe(403);
    expect(await rows("SELECT text, kept_at FROM weekly_review_notes WHERE id = ?", [theirs])).toEqual([{ text: "Their note", keptAt: null }]);

    // With write access to book 2, a note of book 1 is still not found there.
    await exec("UPDATE book_members SET role = 'editor' WHERE book_id = 2 AND user_id = 1");
    expect((await client.request(`${shared}/${mine}`, json("PATCH", { text: "x" }))).status).toBe(404);
    expect((await client.request(`${shared}/${mine}`, json("DELETE"))).status).toBe(404);
    expect((await client.request(`${shared}/${mine}/keep`, json("POST"))).status).toBe(404);
    expect(await rows("SELECT text FROM weekly_review_notes WHERE id = ?", [mine])).toEqual([{ text: "My note" }]);

    // A stranger does not learn that the book exists.
    await exec("DELETE FROM book_members WHERE book_id = 2 AND user_id = 1");
    expect((await client.request(shared)).status).toBe(404);
  });

  it("keep and edit hide a stale note in latest", async () => {
    await enable(client);
    expect((await review([])).staleNotes).toEqual([]);

    const kept = await note("The trip");
    const edited = await note("Lower pay");
    const deleted = await note("Old gym");
    const latest = await review([], [
      { noteId: kept, reason: "The trip ended." },
      { noteId: edited, reason: "The pay is back." },
      { noteId: deleted, reason: "No gym this year." },
    ]);
    expect(latest.staleNotes).toEqual([
      { noteId: kept, text: "The trip", reason: "The trip ended." },
      { noteId: edited, text: "Lower pay", reason: "The pay is back." },
      { noteId: deleted, text: "Old gym", reason: "No gym this year." },
    ]);

    const keep = await client.request(`${NOTES}/${kept}/keep`, json("POST"));
    expect(keep.status).toBe(200);
    expect(await keep.json()).toMatchObject({ id: kept, text: "The trip", keptAt: isoTime });
    expect((await client.request(`${NOTES}/${deleted}`, json("DELETE"))).status).toBe(204);
    expect((await (await client.request(REVIEW)).json()).latest.staleNotes).toEqual([
      { noteId: edited, text: "Lower pay", reason: "The pay is back." },
    ]);
    expect((await client.request(`${NOTES}/${edited}`, json("PATCH", { text: "Lower pay until March" }))).status).toBe(200);
    expect((await (await client.request(REVIEW)).json()).latest.staleNotes).toEqual([]);

    // A note kept before the review completed shows again.
    await exec("UPDATE weekly_review_notes SET kept_at = '2026-01-01 00:00:00.000' WHERE id = ?", [kept]);
    expect((await (await client.request(REVIEW)).json()).latest.staleNotes).toEqual([
      { noteId: kept, text: "The trip", reason: "The trip ended." },
    ]);
  });

  it("clear deletes the notes, and turning off keeps them", async () => {
    await createUser({ username: "owner2" });
    await createBook({ name: "Other", userId: 2 });
    const theirs = await note("Their note", 2);
    await enable(client);
    expect((await client.request(NOTES, json("POST", { text: "Mine" }))).status).toBe(201);

    expect((await client.request(SETTINGS, json("PATCH", { enabled: false }))).status).toBe(200);
    expect((await listNotes(client)).map((n) => n.text)).toEqual(["Mine"]);

    const cleared = await client.request(SETTINGS, json("DELETE"));
    expect(cleared.status).toBe(200);
    expect(await listNotes(client)).toEqual([]);
    expect(await rows("SELECT id FROM weekly_review_notes")).toEqual([{ id: theirs }]);
  });
});
