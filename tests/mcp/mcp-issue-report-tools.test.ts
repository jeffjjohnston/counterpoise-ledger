import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest";
import { setupTestDatabase, resetTestDatabase, createUser } from "@/tests/helpers/db-utils";
import { onWorker } from "@/tests/helpers/http-parity";
import { callMcpTool } from "@/tests/helpers/mcp";
import { connectMcpTestClient, type McpTestClient } from "@/tests/helpers/mcp-client";
import { count, insert, rows } from "@/tests/helpers/sql";
import type { IssueReport } from "@/types/db";

let mcp: McpTestClient;

/** An issue report row, as the create route writes it. */
async function createIssueReport(
  userId: number,
  input: { description: string; type: "bug" | "improvement" | "other"; page: string }
) {
  return insert<IssueReport>("issue_reports", { userId, ...input });
}

const callTool = (name: string, args: Record<string, unknown> = {}) =>
  callMcpTool(mcp.client, name, args);

describe("MCP Issue Report Tools", () => {
  const userId = 1; // the user of the test client's key

  beforeAll(async () => {
    await setupTestDatabase();

    mcp = await connectMcpTestClient();
  }, 120_000);

  beforeEach(async () => {
    await resetTestDatabase();
  });

  afterAll(async () => {
    await mcp.close();
  });

  describe("create_issue_report", () => {
    it("creates a report owned by the authenticated user", async () => {
      const { data, isError } = await callTool("create_issue_report", {
        description: "The register scrolls sideways on iPad",
        type: "bug",
        page: "/b/1/transactions",
      });

      expect(isError).toBe(false);
      expect(data.userId).toBe(userId);
      expect(data.status).toBe("new");
      expect(data.description).toBe("The register scrolls sideways on iPad");
    });

    // The issue-sync job labels such a report from-assistant, and the
    // issue-fix workflow does not act on it alone (guides/issue-sync.md).
    it("marks a report that a person filed as an assistant's once a tool changes it", async () => {
      const report = await createIssueReport(userId, { description: "From the app", type: "bug", page: "/b/1" });
      expect(await rows("SELECT origin FROM issue_reports WHERE id = $1", [report.id])).toEqual([{ origin: "app" }]);
      const { isError } = await callTool("update_issue_report", { id: report.id, description: "Text from a tool" });
      expect(isError).toBe(false);
      expect(await rows("SELECT origin FROM issue_reports WHERE id = $1", [report.id])).toEqual([{ origin: "mcp" }]);
    });

    it("records that an MCP tool filed the report", async () => {
      const { data } = await callTool("create_issue_report", { description: "Filed by a tool", page: "/b/1" });
      expect(await rows("SELECT origin FROM issue_reports WHERE id = $1", [data.id])).toEqual([{ origin: "mcp" }]);
    });

    it("defaults type to bug when omitted", async () => {
      const { data, isError } = await callTool("create_issue_report", {
        description: "Something is off",
        page: "/b/1",
      });

      expect(isError).toBe(false);
      expect(data.type).toBe("bug");
    });

    it("refuses a description of only whitespace at the schema boundary", async () => {
      // The zod schema trims before min(1); the JSON Schema that Rust
      // validates has no trim. The error is the SDK's plain text.
      const result = await mcp.client.callTool({
        name: "create_issue_report",
        arguments: { description: "   ", page: "/b/1" },
      });

      expect(result.isError).toBe(true);
      const [content] = result.content as Array<{ type: string; text: string }>;
      expect(content.text).toMatch(/^MCP error -32602: Input validation error: .*Description is required/s);
      expect(await count("issue_reports")).toBe(0);
    });

    it("stores the description trimmed", async () => {
      const { data } = await callTool("create_issue_report", {
        description: "  Padded  ",
        page: "/b/1",
      });

      expect(data.description).toBe("Padded");
    });
  });

  describe("list_issue_reports", () => {
    it("lists only the authenticated user's reports", async () => {
      const otherUser = await createUser({ username: "someone-else" });
      await createIssueReport(userId, { description: "Mine", type: "bug", page: "/b/1" });
      await createIssueReport(otherUser.id, {
        description: "Theirs",
        type: "bug",
        page: "/b/1",
      });

      const { data, isError } = await callTool("list_issue_reports");

      expect(isError).toBe(false);
      expect(data).toHaveLength(1);
      expect(data[0].description).toBe("Mine");
    });
  });

  describe("update_issue_report", () => {
    it("updates a report the user owns", async () => {
      const report = await createIssueReport(userId, {
        description: "Mine",
        type: "bug",
        page: "/b/1",
      });

      const { data, isError } = await callTool("update_issue_report", {
        id: report.id,
        status: "resolved",
      });

      expect(isError).toBe(false);
      expect(data.status).toBe("resolved");
    });

    it("returns an error for another user's report", async () => {
      const otherUser = await createUser({ username: "someone-else" });
      const theirs = await createIssueReport(otherUser.id, {
        description: "Theirs",
        type: "bug",
        page: "/b/1",
      });

      const { data, isError } = await callTool("update_issue_report", {
        id: theirs.id,
        status: "resolved",
      });

      expect(isError).toBe(true);
      // The library names the ID; the HTTP route does not.
      expect(data.error).toBe(`Issue report ${theirs.id} not found`);

      // The guard actually guards: the other user's report is unchanged.
      const stored = await rows<IssueReport>("SELECT * FROM issue_reports WHERE id = $1", [theirs.id]);
      expect(stored[0].status).toBe("new");
    });

    it("returns an error when no fields are given", async () => {
      const report = await createIssueReport(userId, {
        description: "Mine",
        type: "bug",
        page: "/b/1",
      });

      const { data, isError } = await callTool("update_issue_report", { id: report.id });

      expect(isError).toBe(true);
      expect(data.error).toBe("No valid fields to update");
    });

    it("refuses a description of only whitespace at the schema boundary", async () => {
      const report = await createIssueReport(userId, {
        description: "Mine",
        type: "bug",
        page: "/b/1",
      });

      const result = await mcp.client.callTool({
        name: "update_issue_report",
        arguments: { id: report.id, description: " " },
      });

      expect(result.isError).toBe(true);
      const [content] = result.content as Array<{ type: string; text: string }>;
      expect(content.text).toMatch(/^MCP error -32602: Input validation error: .*Description cannot be empty/s);
    });
  });

  describe("delete_issue_report", () => {
    it("deletes a report the user owns", async () => {
      const report = await createIssueReport(userId, {
        description: "Mine",
        type: "bug",
        page: "/b/1",
      });

      const { data, isError } = await callTool("delete_issue_report", { id: report.id });

      expect(isError).toBe(false);
      expect(data).toEqual({ success: true, id: report.id });

      expect(await count("issue_reports", "id = $1", [report.id])).toBe(0);
    });

    it("returns an error for another user's report and leaves it intact", async () => {
      const otherUser = await createUser({ username: "someone-else" });
      const theirs = await createIssueReport(otherUser.id, {
        description: "Theirs",
        type: "bug",
        page: "/b/1",
      });

      const { data, isError } = await callTool("delete_issue_report", { id: theirs.id });

      expect(isError).toBe(true);
      expect(data.error).toBe(`Issue report ${theirs.id} not found`);

      expect(await count("issue_reports", "id = $1", [theirs.id])).toBe(1);
    });
  });

  describe("get_system_status", () => {
    it("reports unknown before any job has run", async () => {
      const { data, isError } = await callTool("get_system_status");

      expect(isError).toBe(false);
      expect(data.overall).toBe("unknown");
      expect(data.jobs.every((j: { state: string }) => j.state === "unknown")).toBe(true);
      expect(data.jobs.map((j: { job: string }) => j.job)).toEqual(
        expect.arrayContaining([
          "backup",
          "prune",
          "recurring",
          "plaid-sync",
          "price-sync",
          // A Durable Object has no file to reindex.
          ...(onWorker ? [] : ["reindex"]),
        ])
      );
      expect(data.jobs.some((j: { job: string }) => j.job === "reindex")).toBe(!onWorker);
    });
  });
});
