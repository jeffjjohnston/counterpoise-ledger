import { describe, it, expect, vi, afterEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { Passkeys } from "@/components/account/PasskeyManager";
import { AccountSettings } from "@/components/settings/AccountSettings";

vi.mock("@/lib/navigation", async () =>
  (await import("@/tests/helpers/navigation")).mockNavigation()
);

const PASSKEYS_OFF: Passkeys = { status: "off", passkeys: [], error: "", remove: async () => {} };

describe("AccountSettings", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("submits a password change request", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();

      if (url === "/api/auth/me") {
        return {
          ok: true,
          json: async () => ({ id: 1, username: "alice" }),
        } as Response;
      }

      if (url === "/api/auth/password" && init?.method === "PUT") {
        return {
          ok: true,
          json: async () => ({ success: true }),
        } as Response;
      }

      throw new Error(`Unexpected fetch url: ${url}`);
    });

    vi.stubGlobal("fetch", fetchMock);

    render(<AccountSettings passkeys={PASSKEYS_OFF} />);

    await waitFor(() => {
      expect(screen.getByText("Signed in as alice")).toBeInTheDocument();
    });

    fireEvent.change(screen.getByLabelText("Current password"), {
      target: { value: "old-password-123" },
    });
    fireEvent.change(screen.getByLabelText("New password"), {
      target: { value: "new-password-123" },
    });
    fireEvent.change(screen.getByLabelText("Confirm new password"), {
      target: { value: "new-password-123" },
    });

    fireEvent.click(screen.getByRole("button", { name: "Change password" }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith("/api/auth/password", {
        method: "PUT",
        redirect: "manual",
        // apiFetch normalizes headers through the Headers constructor (see
        // lib/api-client.ts) rather than a plain object, so it can accept
        // any HeadersInit shape from a caller without silently dropping it.
        headers: expect.any(Headers),
        body: JSON.stringify({
          currentPassword: "old-password-123",
          newPassword: "new-password-123",
        }),
      });
    });

    const putCall = fetchMock.mock.calls.find(([, init]) => init?.method === "PUT");
    expect((putCall?.[1]?.headers as Headers).get("Content-Type")).toBe("application/json");

    expect(screen.getByText("Password updated successfully")).toBeInTheDocument();
  });

  it("shows validation errors when passwords do not match", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "/api/auth/me") {
        return {
          ok: true,
          json: async () => ({ id: 1, username: "alice" }),
        } as Response;
      }
      throw new Error(`Unexpected fetch url: ${url}`);
    });

    vi.stubGlobal("fetch", fetchMock);

    render(<AccountSettings passkeys={PASSKEYS_OFF} />);

    await waitFor(() => {
      expect(screen.getByText("Signed in as alice")).toBeInTheDocument();
    });

    fireEvent.change(screen.getByLabelText("Current password"), {
      target: { value: "old-password-123" },
    });
    fireEvent.change(screen.getByLabelText("New password"), {
      target: { value: "new-password-123" },
    });
    fireEvent.change(screen.getByLabelText("Confirm new password"), {
      target: { value: "different-password-123" },
    });

    fireEvent.click(screen.getByRole("button", { name: "Change password" }));

    // The API key list of this page fails to load in this test and shows its
    // own alert. So the test finds the alert by its text.
    expect(screen.getByText("New password and confirmation do not match").closest("[role='alert']")).not.toBeNull();
    const confirm = screen.getByLabelText("Confirm new password");
    expect(confirm).toHaveAttribute("aria-invalid", "true");
    expect(confirm).toHaveAccessibleDescription("Error: New password and confirmation do not match");
    expect(document.activeElement).toBe(confirm);
    expect(fetchMock).not.toHaveBeenCalledWith(
      "/api/auth/password",
      expect.objectContaining({ method: "PUT" })
    );
  });

  it("submits a username change and shows the new name", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "/api/auth/me") {
        return { ok: true, json: async () => ({ id: 1, username: "admin" }) } as Response;
      }
      if (url === "/api/auth/username" && init?.method === "PUT") {
        return { ok: true, json: async () => ({ id: 1, username: "jeff" }) } as Response;
      }
      throw new Error(`Unexpected fetch url: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<AccountSettings passkeys={PASSKEYS_OFF} />);
    await waitFor(() => {
      expect(screen.getByText("Signed in as admin")).toBeInTheDocument();
    });

    fireEvent.change(screen.getByLabelText("New username"), { target: { value: "jeff" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "my-password-123" } });
    fireEvent.click(screen.getByRole("button", { name: "Change username" }));

    await waitFor(() => {
      expect(screen.getByText("Username changed to jeff")).toBeInTheDocument();
    });
    const putCall = fetchMock.mock.calls.find(([url, init]) => url === "/api/auth/username" && init?.method === "PUT");
    expect(putCall?.[1]?.body).toBe(JSON.stringify({ username: "jeff", currentPassword: "my-password-123" }));
    expect(screen.getByText("Signed in as jeff")).toBeInTheDocument();
  });

  it("refuses the current username without a request", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "/api/auth/me") {
        return { ok: true, json: async () => ({ id: 1, username: "admin" }) } as Response;
      }
      throw new Error(`Unexpected fetch url: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<AccountSettings passkeys={PASSKEYS_OFF} />);
    await waitFor(() => {
      expect(screen.getByText("Signed in as admin")).toBeInTheDocument();
    });

    fireEvent.change(screen.getByLabelText("New username"), { target: { value: "admin" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "my-password-123" } });
    fireEvent.click(screen.getByRole("button", { name: "Change username" }));

    expect(
      screen.getByText("New username must be different from current username").closest("[role='alert']")
    ).not.toBeNull();
    const username = screen.getByLabelText("New username");
    expect(username).toHaveAttribute("aria-invalid", "true");
    expect(document.activeElement).toBe(username);
    expect(fetchMock).not.toHaveBeenCalledWith("/api/auth/username", expect.anything());
  });
});
