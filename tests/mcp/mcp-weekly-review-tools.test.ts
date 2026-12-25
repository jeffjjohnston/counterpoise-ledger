import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest";
import { setupTestDatabase, resetTestDatabase } from "@/tests/helpers/db-utils";
import { callMcpTool } from "@/tests/helpers/mcp";
import { exec } from "@/tests/helpers/sql";
import { connectMcpTestClient, type McpTestClient } from "@/tests/helpers/mcp-client";

let mcp: McpTestClient;

const callTool = (name: string, args: Record<string, unknown> = {}) =>
  callMcpTool(mcp.client, name, args);

describe("MCP weekly review tool", () => {
  const bookId = 1;

  beforeAll(async () => {
    await setupTestDatabase();
    // No ANTHROPIC_API_KEY: the tool reads the state and never calls Claude.
    mcp = await connectMcpTestClient({ env: { ANTHROPIC_API_KEY: "" } });
  }, 120_000);

  beforeEach(async () => {
    await resetTestDatabase();
  });

  afterAll(async () => {
    await mcp.close();
  });

  describe("get_weekly_review", () => {
    it("returns the state of a book that has not opted in", async () => {
      const { data, isError } = await callTool("get_weekly_review", { bookId });
      expect(isError).toBe(false);
      // today: the date in the app's zone, against which a note expires.
      expect(data).toEqual({ configured: false, enabled: false, latest: null, running: null, lastFailure: null, today: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/), notes: [] });
    });

    it("lists the notes of the book", async () => {
      await exec(
        "INSERT INTO weekly_review_notes (book_id, text, applies_until, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
        [bookId, "Rent is paid by hand.", "2999-01-01", "2026-12-01 10:00:00", "2026-12-01 10:00:00"],
      );
      const { data, isError } = await callTool("get_weekly_review", { bookId });
      expect(isError).toBe(false);
      const notes = (data as { notes: Array<Record<string, unknown>> }).notes;
      expect(notes).toHaveLength(1);
      expect(notes[0]).toMatchObject({ text: "Rent is paid by hand.", appliesUntil: "2999-01-01", source: null, expired: false });
    });

    it("refuses a book that the key cannot read", async () => {
      const { isError } = await callTool("get_weekly_review", { bookId: 999 });
      expect(isError).toBe(true);
    });
  });
});
