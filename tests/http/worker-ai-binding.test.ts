import { createServer, type Server } from "node:http";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  createAccount, createPayee, createTransactionWithSplits, resetTestDatabase, setupTestDatabase,
} from "../helpers/db-utils";
import { onWorker, sessionHttpClient, startHttpTestServer } from "../helpers/http-parity";
import { exec, scalar } from "../helpers/sql";
import { typesafeReply } from "../helpers/typesafe";

type Call = { model: string; input: Record<string, unknown>; options: unknown };
type Reply = { status: number; body: string };

/** The local date `offset` days from today (the server runs with TZ=UTC). */
function day(offset: number): string {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
}

// Workers AI has no local form: the real binding always calls Cloudflare. The
// test Worker gets a second Worker as its binding, which sends each call of
// `run` to the mock below and hands back its answer. So this suite checks
// what the server gives to the binding and how it reads the answer. It does
// not check that Cloudflare answers in the same form.
describe.runIf(onWorker)("Clef through the AI binding of the Worker", () => {
  const calls: Call[] = [];
  const replies: Reply[] = [];
  let mock: Server;
  let stop: (() => Promise<void>) | undefined;
  let client: Awaited<ReturnType<typeof sessionHttpClient>>;
  let baseUrl: string;

  beforeAll(async () => {
    await setupTestDatabase();
    mock = createServer((request, response) => {
      let body = "";
      request.on("data", (chunk) => { body += chunk; });
      request.on("end", () => {
        const call = JSON.parse(body) as Call;
        calls.push(call);
        void typesafeReply({ body: JSON.stringify(call.input) }).json().then(({ result }) => {
          // The binding answers with the output itself, without the envelope.
          const reply = replies.shift() ?? { status: 200, body: JSON.stringify(result) };
          response.writeHead(reply.status, { "content-type": "application/json" });
          response.end(reply.body);
        });
      });
    });
    await new Promise<void>((resolve) => mock.listen(0, "127.0.0.1", () => resolve()));
    const address = mock.address();
    if (!address || typeof address === "string") throw new Error("No mock port");
    // No account and no token: the binding needs neither.
    ({ baseUrl, stop } = await startHttpTestServer(
      { TYPESAFE_ENABLED: "true", TYPESAFE_CLEF_ACCOUNT_ID: "", TYPESAFE_CLEF_API_TOKEN: "", TZ: "UTC" },
      { ai: `http://127.0.0.1:${address.port}` }
    ));
  }, 120_000);
  beforeEach(async () => {
    await resetTestDatabase();
    client = await sessionHttpClient(baseUrl);
    calls.length = 0;
    replies.length = 0;
  });
  afterAll(async () => {
    await stop?.();
    await new Promise<void>((resolve) => mock ? mock.close(() => resolve()) : resolve());
  });

  /** Asks for an entry suggestion in an opted-in book whose payee has two patterns. */
  async function suggest() {
    await exec("UPDATE books SET typesafe_entry_enabled = 1, typesafe_revision = 3 WHERE id = 1");
    const checking = await createAccount({ name: "Checking", type: "asset", subtype: "bank", bookId: 1 });
    const groceries = await createAccount({ name: "Groceries", type: "expense", bookId: 1 });
    const household = await createAccount({ name: "Household", type: "expense", bookId: 1 });
    const payee = await createPayee({ name: "Costco", bookId: 1 });
    for (const [offset, to] of [[-30, groceries.id], [-20, household.id], [-10, groceries.id]]) {
      await createTransactionWithSplits({
        date: day(offset), payeeId: payee.id, bookId: 1,
        splits: [{ accountId: to, amount: 4210 }, { accountId: checking.id, amount: -4210 }],
      });
    }
    const response = await client.request("/api/b/1/entry-suggestion", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ accountId: checking.id, payeeId: payee.id, date: day(0), amount: null }),
    });
    return response.json();
  }

  it("is configured with no account and no token", async () => {
    const settings = await (await client.request("/api/b/1/settings/typesafe")).json();
    expect(settings.configured).toBe(true);
  });

  it("gives the model its input as a plain object and reads the bare output", async () => {
    expect(await suggest()).toMatchObject({ status: "ready", confidence: 1 });
    expect(calls).toHaveLength(1);
    expect(calls[0].model).toBe("@cf/cloudflare/clef-2");
    expect(calls[0].options).toEqual({ returnRawResponse: true });
    expect(calls[0].input).toMatchObject({
      model: "clef-2",
      state: expect.any(Object),
      questions: { pattern: { type: "choice", criteria: { P1: expect.anything(), P2: expect.anything() } } },
    });
    expect(await scalar("SELECT status FROM typesafe_entry_evaluations")).toBe("ready");
  });

  it.each([
    ["a rate limit", { status: 429, body: '{"internalCode":3040}' }, "rate_limited"],
    ["an error of the service", { status: 500, body: "{}" }, "provider_error"],
    ["an answer that is not JSON", { status: 200, body: "busy" }, "invalid_response_json"],
    ["an answer of another model", { status: 200, body: '{"model":"clef","answers":{}}' }, "invalid_response_model"],
  ])("refuses %s", async (_name, reply, code) => {
    replies.push(reply);
    expect(await suggest()).toMatchObject({ status: "failed", error: code });
    expect(await scalar("SELECT error_code FROM typesafe_entry_evaluations")).toBe(code);
  });
});
