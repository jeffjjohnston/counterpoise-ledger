import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { StaleSyncBanner } from "@/components/transactions/StaleSyncBanner";

vi.mock("@/lib/navigation", async () => (await import("@/tests/helpers/navigation")).mockNavigation());

function stub(body: unknown) {
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => body }) as Response));
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("StaleSyncBanner", () => {
  it("lists each linked transaction whose amount is different from the bank", async () => {
    stub({
      totalCount: 0,
      accounts: [],
      mismatchedLinks: [{ transactionId: 12, accountId: 3, bankAmount: -450, linkedAmount: -453 }],
    });
    render(<StaleSyncBanner bookId="1" />);
    expect(await screen.findByText(/1 linked transaction has a different amount from the bank/)).toBeInTheDocument();
    const link = screen.getByRole("link");
    expect(link).toHaveAttribute("href", "/b/1/transactions?accountId=3&highlight=12");
    expect(link.textContent).toContain("→");
  });

  it("keeps the compact panel open for a click in it and closes it for a press outside", async () => {
    stub({
      totalCount: 0,
      accounts: [],
      mismatchedLinks: [{ transactionId: 12, accountId: 3, bankAmount: -450, linkedAmount: -453 }],
    });
    render(
      <>
        <StaleSyncBanner bookId="1" compact />
        <button type="button">Outside</button>
      </>,
    );
    const summary = await screen.findByText(/warning/);
    const panel = summary.closest("details")!;
    summary.focus();
    fireEvent.click(summary);
    expect(panel.open).toBe(true);
    // The browser fires "toggle" in a later task. The panel listens from then.
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    // A click on text in the panel gives no new focus target.
    const text = screen.getByText(/1 linked transaction has a different amount from the bank/);
    fireEvent.pointerDown(text);
    fireEvent.blur(summary, { relatedTarget: null });
    expect(panel.open).toBe(true);
    fireEvent.pointerDown(screen.getByRole("button", { name: "Outside" }));
    expect(panel.open).toBe(false);
  });

  it("shows nothing when there is nothing to report", async () => {
    stub({ totalCount: 0, accounts: [], mismatchedLinks: [] });
    const { container } = render(<StaleSyncBanner bookId="1" />);
    await vi.waitFor(() => expect(fetch).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });
});
