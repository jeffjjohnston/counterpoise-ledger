import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { WeeklyReviewState } from "@/types";
import { notifyWeeklyReviewSettings } from "@/lib/weekly-review";
import { useBookRole } from "@/components/BookRoleProvider";
import { WeeklyReviewCard } from "@/components/dashboard/WeeklyReviewCard";

vi.mock("@/components/BookRoleProvider", () => ({ useBookRole: vi.fn() }));
vi.mock("@/lib/navigation", async () => {
  const { mockNavigation } = await import("@/tests/helpers/navigation");
  return mockNavigation();
});


const review = {
  id: 7, source: "schedule", periodStart: "2026-10-05", periodEnd: "2026-10-11", status: "complete",
  summary: "Costco was entered twice.", error: null, model: "claude-opus-5-5",
  startedAt: "2026-10-12T05:00:00Z", completedAt: "2026-10-12T05:01:00Z",
  items: [
    { id: 1, kind: "check", category: "duplicate", title: "Costco $142.10 twice", detail: "Two equal rows.", transactionIds: [10, 11, 12], transactions: [{ id: 10, accountId: 3, date: "2026-10-05", payee: "Costco" }, { id: 11, accountId: null, date: "2026-10-06", payee: null }, { id: 12, accountId: null, date: null, payee: null }], recurringRuleId: null, dismissedAt: null },
    { id: 2, kind: "insight", category: "spending_change", title: "Groceries up 30%", detail: "Above your average.", transactionIds: [], transactions: [], recurringRuleId: null, dismissedAt: null },
    { id: 3, kind: "check", category: "missed_payment", title: "Rent not seen", detail: "Expected on the 1st.", transactionIds: [], transactions: [], recurringRuleId: 4, dismissedAt: null },
  ],
  staleNotes: [],
} as const;

const staleNotes = [
  { noteId: 5, text: "United charges each ticket on its own.", reason: "The last two United rows were one ticket." },
  { noteId: 6, text: "Payroll is low until January.", reason: "The deposit is back at the rule amount." },
];

const savedNote = {
  id: 5, text: "Two tickets, one per person.", appliesUntil: "2027-01-31",
  source: { kind: "check", category: "duplicate", title: "Costco $142.10 twice", payees: ["Costco"], recurringRuleId: null, periodStart: "2026-10-05" },
  createdAt: "2026-10-12T06:00:00Z", updatedAt: "2026-10-12T06:00:00Z", keptAt: null, expired: false,
};

function state(overrides: Partial<WeeklyReviewState> = {}): WeeklyReviewState {
  return { configured: true, enabled: true, latest: review as unknown as WeeklyReviewState["latest"], running: null, lastFailure: null, today: "2026-10-13", ...overrides };
}

/** The state as the server gives it: a dismissed item is not in the list. */
function serverState(dismissed: Set<number>, overrides: Partial<WeeklyReviewState> = {}): WeeklyReviewState {
  const latest = { ...review, items: review.items.filter((item) => !dismissed.has(item.id)) };
  return state({ latest: latest as unknown as WeeklyReviewState["latest"], ...overrides });
}

function mockFetch(handler: (url: string, init?: RequestInit) => unknown) {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    const body = handler(url, init);
    return { ok: true, status: 200, json: async () => body, headers: new Headers() } as Response;
  }));
  return calls;
}

describe("WeeklyReviewCard", () => {
  beforeEach(() => {
    vi.mocked(useBookRole).mockReturnValue({ canWrite: true } as ReturnType<typeof useBookRole>);
    localStorage.clear();
  });
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

  it("shows the period, the summary, check items and insights with links", async () => {
    mockFetch(() => state());
    render(<WeeklyReviewCard bookId="1" />);
    expect(await screen.findByRole("heading", { name: /^Weekly review\s*·\s*Oct 5 – 11$/ })).toBeInTheDocument();
    expect(screen.getByText("Costco was entered twice.")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Check" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Insights" })).toBeInTheDocument();
    // The register opens on the account first; without it, it jumps to the favorite account.
    // A link names the payee and the date, never the ID: the ID means nothing to the user.
    expect(screen.getByRole("link", { name: "Costco, Oct 5" })).toHaveAttribute("href", "/b/1/transactions?accountId=3&highlight=10");
    expect(screen.getByRole("link", { name: "Transaction on Oct 6" })).toHaveAttribute("href", "/b/1/transactions?highlight=11");
    // A deleted transaction has nothing to open.
    expect(screen.getByText("Deleted transaction")).toBeInTheDocument();
    expect(screen.getAllByRole("link", { name: /transaction|costco/i })).toHaveLength(2);
  });

  it("renders nothing when the server is not configured", async () => {
    mockFetch(() => state({ configured: false, enabled: false, latest: null }));
    const { container } = render(<WeeklyReviewCard bookId="1" />);
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });

  it("invites an editor to turn it on, and shows a viewer nothing", async () => {
    mockFetch(() => state({ enabled: false, latest: null }));
    const { unmount } = render(<WeeklyReviewCard bookId="1" />);
    // The link opens the Features section of the settings page.
    expect(await screen.findByRole("link", { name: /turn it on/i })).toHaveAttribute("href", "/b/1/settings#features");
    unmount();
    vi.mocked(useBookRole).mockReturnValue({ canWrite: false } as ReturnType<typeof useBookRole>);
    const { container } = render(<WeeklyReviewCard bookId="1" />);
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    expect(container).toBeEmptyDOMElement();
  });

  it("dismisses an item and undoes it", async () => {
    const dismissed = new Set<number>();
    const calls = mockFetch((url) => {
      if (url.endsWith("/dismiss")) dismissed.add(1);
      if (url.endsWith("/restore")) dismissed.delete(1);
      return url.endsWith("/dismiss") || url.endsWith("/restore") ? review.items[0] : serverState(dismissed);
    });
    render(<WeeklyReviewCard bookId="1" />);
    fireEvent.click(await screen.findByRole("button", { name: /dismiss costco/i }));
    await waitFor(() => expect(screen.queryByText("Costco $142.10 twice")).not.toBeInTheDocument());
    expect(calls.some((call) => call.url === "/api/b/1/weekly-review/items/1/dismiss")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: /undo/i }));
    await waitFor(() => expect(screen.getByText("Costco $142.10 twice")).toBeInTheDocument());
    expect(calls.some((call) => call.url === "/api/b/1/weekly-review/items/1/restore")).toBe(true);
  });

  it("starts a review, shows Reviewing… and asks again until it ends", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    let polls = 0;
    mockFetch((url, init) => {
      if (init?.method === "POST") return { id: 8 };
      polls += 1;
      return polls < 3 ? state({ running: { id: 8, periodStart: "2026-10-05", periodEnd: "2026-10-11", startedAt: "x" } }) : state();
    });
    render(<WeeklyReviewCard bookId="1" />);
    fireEvent.click(await screen.findByRole("button", { name: /review now/i }));
    expect(await screen.findByText(/reviewing/i)).toBeInTheDocument();
    await act(async () => { vi.advanceTimersByTime(5000); });
    await act(async () => { vi.advanceTimersByTime(5000); });
    await waitFor(() => expect(screen.queryByText(/reviewing/i)).not.toBeInTheDocument());
  });

  it("shows a failure with Try again", async () => {
    mockFetch(() => state({ latest: null, lastFailure: { id: 3, error: "refusal", completedAt: "x" } }));
    render(<WeeklyReviewCard bookId="1" />);
    expect(await screen.findByText("The model declined to review this week.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /try again/i })).toBeInTheDocument();
  });

  it.each([
    ["invalid_api_key", "Anthropic refused the server's API key. Ask the operator to check ANTHROPIC_API_KEY."],
    ["provider_unavailable", "Anthropic is busy or down. Try again later."],
  ])("shows the text of %s", async (error, text) => {
    mockFetch(() => state({ latest: null, lastFailure: { id: 3, error, completedAt: "x" } }));
    render(<WeeklyReviewCard bookId="1" />);
    expect(await screen.findByText(text)).toBeInTheDocument();
  });

  it("says when the first review runs", async () => {
    mockFetch(() => state({ latest: null }));
    render(<WeeklyReviewCard bookId="1" />);
    expect(await screen.findByText(/first review runs monday at 5:00/i)).toBeInTheDocument();
  });

  it("says Nothing to check when there are no items", async () => {
    mockFetch(() => state({ latest: { ...review, items: [] } as unknown as WeeklyReviewState["latest"] }));
    render(<WeeklyReviewCard bookId="1" />);
    expect(await screen.findByText(/nothing to check this week/i)).toBeInTheDocument();
  });

  it("can be hidden by the viewer", async () => {
    mockFetch(() => state());
    render(<WeeklyReviewCard bookId="1" />);
    fireEvent.click(await screen.findByRole("button", { name: /hide/i }));
    expect(screen.queryByText("Costco was entered twice.")).not.toBeInTheDocument();
    expect(localStorage.getItem("counterpoise.weeklyReview.1.hidden")).toBe("true");
  });
  it("links a rule item to that rule", async () => {
    mockFetch(() => state());
    render(<WeeklyReviewCard bookId="1" />);
    expect(await screen.findByRole("link", { name: /recurring rule/i })).toHaveAttribute("href", "/b/1/recurring/4");
  });

  it("ignores a late answer for the book that was shown before", async () => {
    let releaseBookOne: (value: unknown) => void = () => {};
    vi.stubGlobal("fetch", vi.fn((url: string) => {
      const body = url.startsWith("/api/b/1/")
        ? new Promise((resolve) => { releaseBookOne = resolve; })
        : Promise.resolve(state({ latest: { ...review, summary: "Book two week." } as unknown as WeeklyReviewState["latest"] }));
      return Promise.resolve({ ok: true, status: 200, json: () => body, headers: new Headers() } as Response);
    }));
    const { rerender } = render(<WeeklyReviewCard bookId="1" />);
    rerender(<WeeklyReviewCard bookId="2" />);
    expect(await screen.findByText("Book two week.")).toBeInTheDocument();
    await act(async () => { releaseBookOne(state()); });
    expect(screen.queryByText("Costco was entered twice.")).not.toBeInTheDocument();
    expect(screen.getByText("Book two week.")).toBeInTheDocument();
  });

  it("loads again when the book settings change", async () => {
    let enabled = false;
    mockFetch(() => state({ enabled, latest: null }));
    render(<WeeklyReviewCard bookId="1" />);
    expect(await screen.findByRole("link", { name: /turn it on/i })).toBeInTheDocument();
    enabled = true;
    act(() => { notifyWeeklyReviewSettings("1"); });
    expect(await screen.findByRole("button", { name: /review now/i })).toBeInTheDocument();
  });

  it("drops Undo when a newer review replaces the list", async () => {
    let current = state();
    mockFetch((url) => (url.endsWith("/dismiss") ? review.items[0] : current));
    render(<WeeklyReviewCard bookId="1" />);
    fireEvent.click(await screen.findByRole("button", { name: /dismiss costco/i }));
    expect(await screen.findByRole("button", { name: /undo/i })).toBeInTheDocument();
    current = state({ latest: { ...review, id: 8, items: [] } as unknown as WeeklyReviewState["latest"] });
    act(() => { window.dispatchEvent(new Event("focus")); });
    await waitFor(() => expect(screen.queryByRole("button", { name: /undo/i })).not.toBeInTheDocument());
  });

  it("ignores a read that started before a dismissal", async () => {
    let release: (() => void) | null = null;
    let reads = 0;
    const dismissed = new Set<number>();
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (url.endsWith("/dismiss")) dismissed.add(1);
      // The deferred read is a snapshot from before the dismissal.
      const body = url.endsWith("/dismiss") ? review.items[0] : reads === 1 ? serverState(new Set()) : serverState(dismissed);
      if (!url.endsWith("/dismiss")) {
        reads += 1;
        // The second read (on window focus) answers only after the dismissal.
        if (reads === 2) await new Promise<void>((resolve) => { release = resolve; });
      }
      return { ok: true, status: 200, json: async () => body, headers: new Headers() } as Response;
    }));
    render(<WeeklyReviewCard bookId="1" />);
    expect(await screen.findByText("Costco $142.10 twice")).toBeInTheDocument();
    act(() => { window.dispatchEvent(new Event("focus")); });
    await waitFor(() => expect(reads).toBe(2));
    fireEvent.click(screen.getByRole("button", { name: "Dismiss Costco $142.10 twice" }));
    await waitFor(() => expect(screen.queryByText("Costco $142.10 twice")).toBeNull());
    await act(async () => { release?.(); await Promise.resolve(); });
    expect(screen.queryByText("Costco $142.10 twice")).toBeNull();
  });

  it("shows a run that Review now started, also after a dismissal during the start", async () => {
    let started = false;
    let release: (() => void) | null = null;
    const dismissed = new Set<number>();
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith("/dismiss")) dismissed.add(1);
      let body: unknown = started
        ? serverState(dismissed, { running: { id: 9, periodStart: "2026-10-05", periodEnd: "2026-10-11", startedAt: "x" } })
        : serverState(dismissed);
      if (url.endsWith("/run")) {
        started = true;
        body = { id: 9 };
      } else if (url.endsWith("/dismiss")) {
        body = review.items[0];
      } else if (started && init?.method !== "POST" && release === null) {
        // The read after the start answers only after the dismissal.
        await new Promise<void>((resolve) => { release = resolve; });
      }
      return { ok: true, status: 200, json: async () => body, headers: new Headers() } as Response;
    }));
    render(<WeeklyReviewCard bookId="1" />);
    expect(await screen.findByText("Costco $142.10 twice")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Review now" }));
    await waitFor(() => expect(release).not.toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Dismiss Costco $142.10 twice" }));
    await waitFor(() => expect(screen.queryByText("Costco $142.10 twice")).toBeNull());
    await act(async () => { release?.(); await Promise.resolve(); });
    // The Undo line of the dismissal is a status too.
    await waitFor(() => expect(screen.getAllByRole("status").map((status) => status.textContent)).toContain("Reviewing…"));
  });
  it("Add note posts the text, date and item ID, removes the item and offers Undo", async () => {
    const dismissed = new Set<number>();
    const calls = mockFetch((url, init) => {
      if (url.endsWith("/notes") && init?.method === "POST") {
        dismissed.add(1);
        return { note: savedNote, dismissedItemId: 1 };
      }
      return serverState(dismissed);
    });
    render(<WeeklyReviewCard bookId="1" />);
    fireEvent.click(await screen.findByRole("button", { name: "Add note to Costco $142.10 twice" }));
    const text = screen.getByLabelText("Note for later reviews");
    // The form opens with the focus in the text.
    expect(text).toHaveFocus();
    expect(text).toHaveAttribute("maxLength", "500");
    fireEvent.change(text, { target: { value: "  Two tickets, one per person.  " } });
    fireEvent.change(screen.getByLabelText("Applies until"), { target: { value: "2027-01-31" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.queryByText("Costco $142.10 twice")).not.toBeInTheDocument());
    const post = calls.find((call) => call.url === "/api/b/1/weekly-review/notes");
    expect(post?.init?.method).toBe("POST");
    expect(JSON.parse(String(post?.init?.body))).toEqual({ text: "Two tickets, one per person.", appliesUntil: "2027-01-31", itemId: 1 });
    expect(screen.getByText(/note saved\./i)).toBeInTheDocument();
    // A screen reader hears the result: the line is a live region.
    expect(screen.getByRole("status")).toHaveTextContent("Note saved.");
    expect(screen.getByRole("button", { name: /undo/i })).toBeInTheDocument();
    expect(screen.queryByLabelText("Note for later reviews")).not.toBeInTheDocument();
  });

  it("sends no date when Applies until is empty", async () => {
    const calls = mockFetch((url, init) => (init?.method === "POST" ? { note: { ...savedNote, appliesUntil: null }, dismissedItemId: 1 } : state()));
    render(<WeeklyReviewCard bookId="1" />);
    fireEvent.click(await screen.findByRole("button", { name: "Add note to Costco $142.10 twice" }));
    const save = screen.getByRole("button", { name: "Save" });
    // A note must have text.
    expect(save).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Note for later reviews"), { target: { value: "Two tickets." } });
    fireEvent.click(save);
    await waitFor(() => expect(calls.some((call) => call.init?.method === "POST")).toBe(true));
    const post = calls.find((call) => call.init?.method === "POST");
    expect(JSON.parse(String(post?.init?.body))).toEqual({ text: "Two tickets.", appliesUntil: null, itemId: 1 });
  });

  it("asks before Escape discards a draft", async () => {
    const confirm = vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true);
    vi.stubGlobal("confirm", confirm);
    mockFetch(() => state());
    render(<WeeklyReviewCard bookId="1" />);
    fireEvent.click(await screen.findByRole("button", { name: "Add note to Costco $142.10 twice" }));
    const field = screen.getByLabelText("Note for later reviews");
    fireEvent.change(field, { target: { value: "Keep this" } });
    fireEvent.keyDown(field, { key: "Escape" });
    await waitFor(() => expect(confirm).toHaveBeenCalledOnce());
    expect(field).toHaveValue("Keep this");
    fireEvent.keyDown(field, { key: "Escape" });
    await waitFor(() => expect(field).not.toBeInTheDocument());
  });

  it("takes the first date of a note from the server's today, not the browser's", async () => {
    mockFetch(() => state({ today: "2031-06-15" }));
    render(<WeeklyReviewCard bookId="1" />);
    fireEvent.click(await screen.findByRole("button", { name: "Add note to Costco $142.10 twice" }));
    const date = screen.getByLabelText("Applies until");
    expect(date).toHaveAttribute("min", "2031-06-15");
    fireEvent.change(date, { target: { value: "2031-06-14" } });
    expect(date).toBeInvalid();
  });

  it("asks before Add note on another item or the same item closes a draft", async () => {
    const confirm = vi.fn(() => false);
    vi.stubGlobal("confirm", confirm);
    mockFetch(() => state());
    render(<WeeklyReviewCard bookId="1" />);
    const costco = await screen.findByRole("button", { name: "Add note to Costco $142.10 twice" });
    const rent = screen.getByRole("button", { name: "Add note to Rent not seen" });
    fireEvent.click(costco);
    const field = screen.getByLabelText("Note for later reviews");
    fireEvent.change(field, { target: { value: "Keep this" } });
    fireEvent.click(rent);
    await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
    fireEvent.click(costco);
    await waitFor(() => expect(confirm).toHaveBeenCalledTimes(2));
    expect(field).toHaveValue("Keep this");
    expect(rent).toHaveAttribute("aria-expanded", "false");
    confirm.mockReturnValue(true);
    fireEvent.click(rent);
    await waitFor(() => expect(rent).toHaveAttribute("aria-expanded", "true"));
    expect(field).not.toBeInTheDocument();
    expect(screen.getByLabelText("Note for later reviews")).toHaveValue("");
  });

  it("Cancel and Escape close the form and give the focus back to Add note", async () => {
    mockFetch(() => state());
    render(<WeeklyReviewCard bookId="1" />);
    const add = await screen.findByRole("button", { name: "Add note to Costco $142.10 twice" });
    fireEvent.click(add);
    expect(add).toHaveAttribute("aria-expanded", "true");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByLabelText("Note for later reviews")).not.toBeInTheDocument();
    expect(add).toHaveFocus();
    expect(add).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(add);
    fireEvent.keyDown(screen.getByLabelText("Note for later reviews"), { key: "Escape" });
    expect(screen.queryByLabelText("Note for later reviews")).not.toBeInTheDocument();
    expect(add).toHaveFocus();
  });

  it("keeps the form and shows the error when the save fails", async () => {
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        return { ok: false, status: 409, json: async () => ({ error: "A book can have at most 50 notes." }), headers: new Headers() } as Response;
      }
      return { ok: true, status: 200, json: async () => state(), headers: new Headers() } as Response;
    }));
    render(<WeeklyReviewCard bookId="1" />);
    fireEvent.click(await screen.findByRole("button", { name: "Add note to Costco $142.10 twice" }));
    fireEvent.change(screen.getByLabelText("Note for later reviews"), { target: { value: "Two tickets." } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("A book can have at most 50 notes.");
    expect(screen.getByLabelText("Note for later reviews")).toHaveValue("Two tickets.");
    expect(screen.getByText("Costco $142.10 twice")).toBeInTheDocument();
  });

  it("removes the error of an action when the card shows another book", async () => {
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        return { ok: false, status: 409, json: async () => ({ error: "A book can have at most 50 notes." }), headers: new Headers() } as Response;
      }
      return { ok: true, status: 200, json: async () => state(), headers: new Headers() } as Response;
    }));
    const { rerender } = render(<WeeklyReviewCard bookId="1" />);
    fireEvent.click(await screen.findByRole("button", { name: "Add note to Costco $142.10 twice" }));
    fireEvent.change(screen.getByLabelText("Note for later reviews"), { target: { value: "Two tickets." } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("A book can have at most 50 notes.");
    rerender(<WeeklyReviewCard bookId="2" />);
    expect(await screen.findByRole("button", { name: "Add note to Costco $142.10 twice" })).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Note for later reviews")).not.toBeInTheDocument();
  });

  it("Undo deletes the note, then restores the item", async () => {
    const dismissed = new Set<number>();
    const calls = mockFetch((url, init) => {
      if (url.endsWith("/notes") && init?.method === "POST") {
        dismissed.add(1);
        return { note: savedNote, dismissedItemId: 1 };
      }
      if (url.endsWith("/restore")) {
        dismissed.delete(1);
        return review.items[0];
      }
      if (init?.method === "DELETE") return null;
      return serverState(dismissed);
    });
    render(<WeeklyReviewCard bookId="1" />);
    fireEvent.click(await screen.findByRole("button", { name: "Add note to Costco $142.10 twice" }));
    fireEvent.change(screen.getByLabelText("Note for later reviews"), { target: { value: "Two tickets." } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    fireEvent.click(await screen.findByRole("button", { name: /undo/i }));
    await waitFor(() => expect(screen.getByText("Costco $142.10 twice")).toBeInTheDocument());
    const restore = calls.findIndex((call) => call.url === "/api/b/1/weekly-review/items/1/restore");
    const remove = calls.findIndex((call) => call.url === "/api/b/1/weekly-review/notes/5" && call.init?.method === "DELETE");
    expect(remove).toBeGreaterThan(-1);
    expect(restore).toBeGreaterThan(remove);
    await waitFor(() => expect(screen.queryByRole("button", { name: /undo/i })).not.toBeInTheDocument());
  });

  it("Undo does not restore an item that another tab dismissed before the note", async () => {
    // Another tab dismissed item 1 while the form was open.
    const dismissed = new Set<number>();
    const calls = mockFetch((url, init) => {
      if (url.endsWith("/notes") && init?.method === "POST") {
        dismissed.add(1);
        return { note: savedNote, dismissedItemId: null };
      }
      if (url.endsWith("/restore")) {
        dismissed.delete(1);
        return review.items[0];
      }
      if (init?.method === "DELETE") return null;
      return serverState(dismissed);
    });
    render(<WeeklyReviewCard bookId="1" />);
    fireEvent.click(await screen.findByRole("button", { name: "Add note to Costco $142.10 twice" }));
    fireEvent.change(screen.getByLabelText("Note for later reviews"), { target: { value: "Two tickets." } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    fireEvent.click(await screen.findByRole("button", { name: /undo/i }));
    await waitFor(() =>
      expect(calls.some((call) => call.url === "/api/b/1/weekly-review/notes/5" && call.init?.method === "DELETE")).toBe(true),
    );
    await waitFor(() => expect(screen.queryByRole("button", { name: /undo/i })).not.toBeInTheDocument());
    expect(calls.some((call) => call.url.endsWith("/restore"))).toBe(false);
    expect(screen.queryByText("Costco $142.10 twice")).not.toBeInTheDocument();
  });

  /**
   * A fetch that answers the note POST, and fails the requests that `fail`
   * names. The server state follows the requests that do not fail.
   */
  function undoFetch(fail: { remove?: boolean; restore?: boolean }) {
    const dismissed = new Set<number>();
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      const reply = (status: number, body: unknown) =>
        ({ ok: status < 400, status, json: async () => body, headers: new Headers() }) as Response;
      if (url.endsWith("/notes") && init?.method === "POST") {
        dismissed.add(1);
        return reply(201, { note: savedNote, dismissedItemId: 1 });
      }
      if (init?.method === "DELETE") return fail.remove ? reply(500, { error: "The server failed." }) : reply(204, null);
      if (url.endsWith("/restore")) {
        if (fail.restore) return reply(500, { error: "The server failed." });
        dismissed.delete(1);
        return reply(200, review.items[0]);
      }
      return reply(200, serverState(dismissed));
    }));
    return calls;
  }

  async function saveNoteAndUndo() {
    render(<WeeklyReviewCard bookId="1" />);
    fireEvent.click(await screen.findByRole("button", { name: "Add note to Costco $142.10 twice" }));
    fireEvent.change(screen.getByLabelText("Note for later reviews"), { target: { value: "Two tickets." } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    fireEvent.click(await screen.findByRole("button", { name: /undo/i }));
  }

  it("Undo changes nothing when the delete of the note fails, and keeps the Undo offer", async () => {
    const calls = undoFetch({ remove: true });
    await saveNoteAndUndo();
    expect(await screen.findByRole("alert")).toHaveTextContent("The server failed.");
    expect(calls.some((call) => call.url.endsWith("/restore"))).toBe(false);
    expect(screen.queryByText("Costco $142.10 twice")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /undo/i })).toBeInTheDocument();
  });

  it("Undo says that the note is deleted when only the restore fails", async () => {
    const calls = undoFetch({ restore: true });
    await saveNoteAndUndo();
    expect(await screen.findByRole("alert")).toHaveTextContent("The note is deleted, but the item could not be restored.");
    expect(calls.some((call) => call.url === "/api/b/1/weekly-review/notes/5" && call.init?.method === "DELETE")).toBe(true);
    expect(screen.queryByText("Costco $142.10 twice")).not.toBeInTheDocument();
    // The note is gone, so Undo of "Add note" cannot run again.
    expect(screen.queryByRole("button", { name: /undo/i })).not.toBeInTheDocument();
  });

  it("shows notes that may be out of date with Delete and Keep", async () => {
    let stale = staleNotes;
    const calls = mockFetch((url, init) => {
      if (init?.method === "DELETE") stale = stale.filter((note) => note.noteId !== 5);
      if (url.endsWith("/keep")) stale = stale.filter((note) => note.noteId !== 6);
      if (init?.method === "DELETE") return null;
      if (url.endsWith("/keep")) return { ...savedNote, id: 6, keptAt: "2026-10-12T07:00:00Z" };
      return state({ latest: { ...review, staleNotes: stale } as unknown as WeeklyReviewState["latest"] });
    });
    vi.stubGlobal("confirm", vi.fn(() => true));
    render(<WeeklyReviewCard bookId="1" />);
    const section = (await screen.findByRole("heading", { name: "These notes may be out of date" })).parentElement as HTMLElement;
    const [first, second] = within(section).getAllByRole("listitem");
    expect(first).toHaveTextContent("United charges each ticket on its own.");
    expect(first).toHaveTextContent("The last two United rows were one ticket.");
    expect(second).toHaveTextContent("Payroll is low until January.");
    // Each button names the note that it acts on.
    expect(within(first).getByRole("button", { name: "Delete" })).toHaveAccessibleDescription("United charges each ticket on its own.");
    fireEvent.click(within(first).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(screen.queryByText("United charges each ticket on its own.")).not.toBeInTheDocument());
    expect(calls.some((call) => call.url === "/api/b/1/weekly-review/notes/5" && call.init?.method === "DELETE")).toBe(true);
    fireEvent.click(within(second).getByRole("button", { name: "Keep" }));
    await waitFor(() => expect(screen.queryByRole("heading", { name: "These notes may be out of date" })).not.toBeInTheDocument());
    expect(calls.some((call) => call.url === "/api/b/1/weekly-review/notes/6/keep" && call.init?.method === "POST")).toBe(true);
  });

  it("Delete of a stale note asks for confirmation, and Cancel keeps the note", async () => {
    const confirm = vi.fn(() => false);
    vi.stubGlobal("confirm", confirm);
    const calls = mockFetch(() => state({ latest: { ...review, staleNotes } as unknown as WeeklyReviewState["latest"] }));
    render(<WeeklyReviewCard bookId="1" />);
    const section = (await screen.findByRole("heading", { name: "These notes may be out of date" })).parentElement as HTMLElement;
    const [first] = within(section).getAllByRole("listitem");
    fireEvent.click(within(first).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
    expect(confirm).toHaveBeenCalledWith('Delete the note "United charges each ticket on its own."? Later reviews do not get it.');
    expect(calls.some((call) => call.init?.method === "DELETE")).toBe(false);
    expect(screen.getByText("United charges each ticket on its own.")).toBeInTheDocument();
  });

  it("a viewer sees no Add note, Delete or Keep", async () => {
    vi.mocked(useBookRole).mockReturnValue({ canWrite: false } as ReturnType<typeof useBookRole>);
    mockFetch(() => state({ latest: { ...review, staleNotes } as unknown as WeeklyReviewState["latest"] }));
    render(<WeeklyReviewCard bookId="1" />);
    expect(await screen.findByText("United charges each ticket on its own.")).toBeInTheDocument();
    expect(screen.getByText("Costco $142.10 twice")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /add note/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /delete/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /keep/i })).not.toBeInTheDocument();
  });
});
