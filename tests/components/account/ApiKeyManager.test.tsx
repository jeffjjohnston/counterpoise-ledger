import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { ApiKeyManager } from "@/components/account/ApiKeyManager";
import { apiBook, apiKeyCreated } from "@/tests/helpers/api-fixtures";

const mockKeys = [
  {
    id: 1,
    name: "Claude Desktop",
    keyPrefix: "cpk_abcd",
    lastUsedAt: null,
    createdAt: "2024-01-15T00:00:00.000Z",
    bookIds: null,
    readOnly: false,
    expiresAt: null,
  },
  {
    id: 2,
    name: "My Integration",
    keyPrefix: "cpk_efgh",
    lastUsedAt: "2024-02-01T00:00:00.000Z",
    createdAt: "2024-01-20T00:00:00.000Z",
    bookIds: null,
    readOnly: false,
    expiresAt: null,
  },
];

const BOOKS = [
  apiBook({ id: 1, name: "Household", role: "owner" }),
  apiBook({ id: 2, name: "LLC", role: "owner" }),
];

describe("ApiKeyManager", () => {
  let originalFetch: typeof global.fetch | undefined;
  // The calls of the key routes. The book list, which the form loads at
  // the same time, is answered apart, so the order of these stays fixed.
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    originalFetch = global.fetch;
    fetchMock = vi.fn();
    global.fetch = vi.fn((url: RequestInfo | URL, init?: RequestInit) =>
      url === "/api/books"
        ? Promise.resolve({ ok: true, json: async () => BOOKS } as Response)
        : (fetchMock as unknown as typeof fetch)(url, init)
    ) as typeof global.fetch;
  });

  afterEach(() => {
    if (originalFetch) {
      global.fetch = originalFetch;
    } else {
      // @ts-expect-error - test cleanup
      delete global.fetch;
    }
    vi.restoreAllMocks();
  });

  it("shows loading state then displays fetched API keys", async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => mockKeys,
    });

    render(<ApiKeyManager />);

    expect(screen.getByText("Loading API keys...")).toBeInTheDocument();

    await waitFor(() => {
      expect(screen.getByText("Claude Desktop")).toBeInTheDocument();
    });

    expect(screen.getByText("My Integration")).toBeInTheDocument();
    expect(screen.getByText(/cpk_abcd/)).toBeInTheDocument();
    expect(screen.getByText(/cpk_efgh/)).toBeInTheDocument();
  });

  it("shows last used date when available", async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => mockKeys,
    });

    render(<ApiKeyManager />);

    await waitFor(() => {
      expect(screen.getByText("My Integration")).toBeInTheDocument();
    });

    expect(screen.getByText(/Last used/)).toBeInTheDocument();
  });

  it("shows empty state when no keys exist", async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => [],
    });

    render(<ApiKeyManager />);

    await waitFor(() => {
      expect(
        screen.getByText("No API keys yet. Create one to use with the MCP server.")
      ).toBeInTheDocument();
    });
  });

  it("shows the server's error message when fetch fails", async () => {
    fetchMock.mockResolvedValueOnce({
      ok: false,
      json: async () => ({ error: "Not authenticated" }),
    });

    render(<ApiKeyManager />);

    await waitFor(() => {
      expect(screen.getByText("Not authenticated")).toBeInTheDocument();
    });
  });

  it("falls back to a generic message when fetch fails without a server error", async () => {
    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 500,
      json: async () => ({}),
    });

    render(<ApiKeyManager />);

    await waitFor(() => {
      expect(screen.getByText("Request failed (500)")).toBeInTheDocument();
    });
  });

  it("creates a new key and displays the raw value", async () => {
    // First fetch: load keys (empty)
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => [],
    });
    // POST: create key
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => apiKeyCreated({ id: 3, name: "New Key", key: "cpk_newkeyvalue1234567890abcdef", keyPrefix: "cpk_newk" }),
    });
    // Second GET: refresh keys after creation
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => [
        {
          id: 3,
          name: "New Key",
          keyPrefix: "cpk_newk",
          lastUsedAt: null,
          createdAt: new Date().toISOString(),
          bookIds: null,
          readOnly: false,
          expiresAt: null,
        },
      ],
    });

    render(<ApiKeyManager />);

    await waitFor(() => {
      expect(
        screen.getByText("No API keys yet. Create one to use with the MCP server.")
      ).toBeInTheDocument();
    });

    const input = screen.getByPlaceholderText("e.g., Claude Desktop");
    fireEvent.change(input, { target: { value: "New Key" } });

    fireEvent.click(screen.getByRole("button", { name: "Create key" }));

    await waitFor(() => {
      expect(
        screen.getByText("Copy your API key now. It will not be shown again.")
      ).toBeInTheDocument();
    });

    expect(screen.getByText("cpk_newkeyvalue1234567890abcdef")).toBeInTheDocument();

    // Verify POST was called with correct payload
    const postCall = fetchMock.mock.calls[1];
    expect(postCall[0]).toBe("/api/auth/api-keys");
    expect(postCall[1]).toMatchObject({ method: "POST" });
    // apiFetch normalizes headers through the Headers constructor (see
    // lib/api-client.ts), not a plain object — toMatchObject can't see into
    // it, since Headers stores entries in an internal slot rather than as
    // own enumerable properties.
    expect((postCall[1].headers as Headers).get("Content-Type")).toBe("application/json");
    expect(JSON.parse(postCall[1].body as string)).toEqual({
      name: "New Key",
      bookIds: null,
      readOnly: false,
      expiresInDays: null,
    });
  });

  it("sends the chosen books, read-only and expiry, and lists the limits", async () => {
    fetchMock.mockResolvedValueOnce({ ok: true, json: async () => [] });
    fetchMock.mockResolvedValueOnce({ ok: true, json: async () => apiKeyCreated({ id: 3, name: "iPhone", key: "cpk_limited", keyPrefix: "cpk_limi" }) });
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => [
        {
          id: 3,
          name: "iPhone",
          keyPrefix: "cpk_limi",
          lastUsedAt: null,
          createdAt: "2026-11-24T00:00:00.000Z",
          bookIds: [1],
          readOnly: true,
          expiresAt: "2099-02-22T00:00:00.000Z",
        },
      ],
    });

    render(<ApiKeyManager />);
    await screen.findByText("No API keys yet. Create one to use with the MCP server.");

    fireEvent.change(screen.getByPlaceholderText("e.g., Claude Desktop"), {
      target: { value: "iPhone" },
    });
    fireEvent.click(screen.getByLabelText("Only these books"));
    // No book chosen yet: the form refuses before it sends.
    fireEvent.click(screen.getByRole("button", { name: "Create key" }));
    expect(await screen.findByText("Choose at least one book")).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    fireEvent.click(await screen.findByLabelText("Household"));
    fireEvent.click(screen.getByLabelText("Read only (cannot change data)"));
    fireEvent.change(screen.getByLabelText("Expires"), { target: { value: "90" } });
    fireEvent.click(screen.getByRole("button", { name: "Create key" }));

    expect(await screen.findByText("Household, read only")).toBeInTheDocument();
    expect(screen.getByText(/Expires/, { selector: "p" })).toBeInTheDocument();
    expect(JSON.parse(fetchMock.mock.calls[1][1].body as string)).toEqual({
      name: "iPhone",
      bookIds: [1],
      readOnly: true,
      expiresInDays: 90,
    });
  });

  it("shows error when key name is empty", async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => [],
    });

    render(<ApiKeyManager />);

    await waitFor(() => {
      expect(
        screen.getByText("No API keys yet. Create one to use with the MCP server.")
      ).toBeInTheDocument();
    });

    // Submit without entering a name
    fireEvent.click(screen.getByRole("button", { name: "Create key" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Key name is required");
    const name = screen.getByLabelText("New API key");
    expect(name).toHaveAttribute("aria-invalid", "true");
    expect(document.activeElement).toBe(name);

    // Should not have made a POST request
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("shows error when create fails", async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => [],
    });
    fetchMock.mockResolvedValueOnce({
      ok: false,
      json: async () => ({ error: "Server error creating key" }),
    });

    render(<ApiKeyManager />);

    await waitFor(() => {
      expect(
        screen.getByText("No API keys yet. Create one to use with the MCP server.")
      ).toBeInTheDocument();
    });

    const input = screen.getByPlaceholderText("e.g., Claude Desktop");
    fireEvent.change(input, { target: { value: "My Key" } });
    fireEvent.click(screen.getByRole("button", { name: "Create key" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Server error creating key");
    // A server error names no field.
    expect(screen.getByLabelText("New API key")).not.toHaveAttribute("aria-invalid");
  });

  it("deletes a key and removes it from the list", async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => mockKeys,
    });
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ success: true }),
    });

    render(<ApiKeyManager />);

    await waitFor(() => {
      expect(screen.getByText("Claude Desktop")).toBeInTheDocument();
    });

    const revokeButtons = screen.getAllByRole("button", { name: "Revoke" });
    fireEvent.click(revokeButtons[0]);

    await waitFor(() => {
      expect(screen.queryByText("Claude Desktop")).not.toBeInTheDocument();
    });

    // Verify DELETE was called with correct URL
    const deleteCall = fetchMock.mock.calls[1];
    expect(deleteCall[0]).toBe("/api/auth/api-keys/1");
    expect(deleteCall[1]).toMatchObject({ method: "DELETE" });

    // The second key should still be present
    expect(screen.getByText("My Integration")).toBeInTheDocument();
  });

  it("shows the server's error message when delete fails", async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => mockKeys,
    });
    fetchMock.mockResolvedValueOnce({
      ok: false,
      json: async () => ({ error: "Key already revoked" }),
    });

    render(<ApiKeyManager />);

    await waitFor(() => {
      expect(screen.getByText("Claude Desktop")).toBeInTheDocument();
    });

    const revokeButtons = screen.getAllByRole("button", { name: "Revoke" });
    fireEvent.click(revokeButtons[0]);

    await waitFor(() => {
      expect(screen.getByText("Key already revoked")).toBeInTheDocument();
    });

    // Key should still be in the list
    expect(screen.getByText("Claude Desktop")).toBeInTheDocument();
  });

  it("copy button is present after key creation", async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => [],
    });
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => apiKeyCreated({ key: "cpk_testkey" }),
    });
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => [],
    });

    // Mock clipboard
    const clipboardWriteMock = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: clipboardWriteMock },
      writable: true,
      configurable: true,
    });

    render(<ApiKeyManager />);

    await waitFor(() => {
      expect(
        screen.getByText("No API keys yet. Create one to use with the MCP server.")
      ).toBeInTheDocument();
    });

    const input = screen.getByPlaceholderText("e.g., Claude Desktop");
    fireEvent.change(input, { target: { value: "Test Key" } });
    fireEvent.click(screen.getByRole("button", { name: "Create key" }));

    await waitFor(() => {
      expect(screen.getByText("cpk_testkey")).toBeInTheDocument();
    });

    const copyButton = screen.getByRole("button", { name: "Copy" });
    expect(copyButton).toBeInTheDocument();

    fireEvent.click(copyButton);

    await waitFor(() => {
      expect(clipboardWriteMock).toHaveBeenCalledWith("cpk_testkey");
    });
    expect(await screen.findByText("Copied")).toHaveAttribute("role", "status");
    clipboardWriteMock.mockRejectedValueOnce(new Error("Denied"));
    fireEvent.click(copyButton);
    expect(await screen.findByText(/Copy failed/)).toHaveAttribute("role", "status");
  });
});
