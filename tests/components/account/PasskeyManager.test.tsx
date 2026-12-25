import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { PasskeyManager, usePasskeys } from "@/components/account/PasskeyManager";
import type { Passkey } from "@/types/openapi";

const PASSKEYS: Passkey[] = [
  { id: 7, name: "iPhone", createdAt: "2026-10-01T12:00:00.000Z", lastUsedAt: "2026-10-03T12:00:00.000Z" },
  { id: 8, name: "iPad", createdAt: "2026-10-02T12:00:00.000Z", lastUsedAt: null },
];

const day = (text: string) => new Date(text).toLocaleDateString();

/** Shows the list as the settings page does: only while passkeys are on. */
function Harness() {
  const passkeys = usePasskeys();
  return passkeys.status === "on" ? <PasskeyManager {...passkeys} /> : <p>{passkeys.status}</p>;
}

function stubFetch(answer: (method: string, url: string) => Response) {
  const mock = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => answer(init?.method ?? "GET", String(url)));
  vi.stubGlobal("fetch", mock);
  return mock;
}

const deletes = (mock: ReturnType<typeof stubFetch>) =>
  mock.mock.calls.filter(([, init]) => init?.method === "DELETE").map(([url]) => url);

describe("PasskeyManager", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("lists each passkey with the day it was made and last used", async () => {
    stubFetch(() => Response.json(PASSKEYS));
    render(<Harness />);
    const [iphone, ipad] = await screen.findAllByRole("listitem");
    expect(iphone).toHaveTextContent(
      `iPhoneCreated ${day(PASSKEYS[0].createdAt)} · Last used ${day(PASSKEYS[0].lastUsedAt!)}`
    );
    expect(ipad).toHaveTextContent(`iPadCreated ${day(PASSKEYS[1].createdAt)} · Never used`);
  });

  it("deletes a passkey after a confirmation", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    const mock = stubFetch((method) => Response.json(method === "DELETE" ? { success: true } : PASSKEYS));
    render(<Harness />);
    fireEvent.click(await screen.findByRole("button", { name: "Delete passkey iPhone" }));
    await waitFor(() => expect(screen.queryByText("iPhone")).toBeNull());
    expect(screen.getByText("iPad")).toBeInTheDocument();
    expect(deletes(mock)).toEqual(["/api/auth/passkeys/7"]);
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining("change your password, then revoke its API key"));
  });

  it("keeps the passkey when the confirmation is cancelled", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const mock = stubFetch(() => Response.json(PASSKEYS));
    render(<Harness />);
    fireEvent.click(await screen.findByRole("button", { name: "Delete passkey iPhone" }));
    await waitFor(() => expect(confirm).toHaveBeenCalled());
    expect(deletes(mock)).toEqual([]);
    expect(screen.getByText("iPhone")).toBeInTheDocument();
  });

  it("keeps the passkey and shows the error when the delete fails", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    stubFetch((method) =>
      method === "DELETE" ? Response.json({ error: "Passkey not found" }, { status: 404 }) : Response.json(PASSKEYS)
    );
    render(<Harness />);
    fireEvent.click(await screen.findByRole("button", { name: "Delete passkey iPhone" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Passkey not found");
    expect(screen.getByText("iPhone")).toBeInTheDocument();
  });

  it("says when there is no passkey", async () => {
    stubFetch(() => Response.json([]));
    render(<Harness />);
    expect(await screen.findByText("No passkeys.")).toBeInTheDocument();
  });

  it("is off when the server answers 404", async () => {
    stubFetch(() => Response.json({ error: "Passkeys are off" }, { status: 404 }));
    render(<Harness />);
    expect(await screen.findByText("off")).toBeInTheDocument();
  });

  it("shows the error of any other failure, and does not say that there is no passkey", async () => {
    stubFetch(() => Response.json({ error: "Failed to fetch passkeys" }, { status: 500 }));
    render(<Harness />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Failed to fetch passkeys");
    expect(screen.queryByText("No passkeys.")).not.toBeInTheDocument();
  });
});
