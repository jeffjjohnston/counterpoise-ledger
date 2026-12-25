import { afterEach, describe, expect, it, vi } from "vitest";
import { apiFetch, apiGet, apiPost } from "@/lib/api-client";
import { apiPayee, apiUser } from "@/tests/helpers/api-fixtures";
import { takeContractErrors } from "@/tests/helpers/mock-contract";

// The check of tests/setup-dom.ts. Each test takes the errors itself, so the
// check of the setup does not fail it.

function answer(body: unknown) {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json(body)));
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the contract check of fetch mocks", () => {
  it("accepts a complete body of an operation of the document", async () => {
    answer([apiPayee({ id: 3, name: "Costco" })]);
    await apiGet("/api/b/1/payees?search=Co");
    expect(takeContractErrors()).toEqual([]);
  });

  it("reports a missing field, with the method, the path and the operation", async () => {
    answer([{ id: 3, name: "Costco" }]);
    await apiGet("/api/b/1/payees");
    const [error, ...rest] = takeContractErrors();
    expect(rest).toEqual([]);
    expect(error).toContain("GET /api/b/1/payees");
    expect(error).toContain("GET /api/b/{bookId}/payees");
    expect(error).toContain("lastTransactionDate");
  });

  it("reports a field that the schema does not have", async () => {
    answer({ ...apiUser(), email: "a@example.com" });
    await apiGet("/api/auth/me");
    expect(takeContractErrors()).toEqual([expect.stringContaining("must NOT have additional properties")]);
  });

  it("checks apiFetch by the method of its init, and apiPost as a POST", async () => {
    answer({ id: 1 });
    await apiFetch("/api/b/1/payees/5", { method: "PATCH", body: { name: "Shop" } });
    await apiPost("/api/books", { name: "Book" });
    const errors = takeContractErrors();
    expect(errors).toHaveLength(2);
    expect(errors[0]).toContain("PATCH /api/b/{bookId}/payees/{id}");
    expect(errors[1]).toContain("POST /api/books");
  });

  it("does not check a route that the document does not have", async () => {
    answer({ anything: true });
    await apiGet("/api/b/1/recurring");
    expect(takeContractErrors()).toEqual([]);
  });

  it("does not check a failed response", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ error: "No" }, { status: 404 })));
    await expect(apiGet("/api/b/1/payees")).rejects.toThrow("No");
    expect(takeContractErrors()).toEqual([]);
  });
});
