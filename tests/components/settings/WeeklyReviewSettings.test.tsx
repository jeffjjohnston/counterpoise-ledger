import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { WeeklyReviewSettings } from "@/components/settings/WeeklyReviewSettings";
import { useBookRole } from "@/components/BookRoleProvider";
import { WEEKLY_REVIEW_SETTINGS_EVENT } from "@/lib/weekly-review";
import type { WeeklyReviewNote } from "@/types";

vi.mock("@/components/BookRoleProvider", () => ({ useBookRole: vi.fn() }));

type Call = { url: string; init?: RequestInit };

const answer = (body: unknown, status = 200) =>
  ({ ok: status < 400, status, json: async () => body, headers: new Headers() }) as Response;

/** The read of the notes list. The tests of the setting get an empty list. */
function isNotesRead(url: string, init?: RequestInit) {
  return url.endsWith("/weekly-review/notes") && (init?.method ?? "GET") === "GET";
}

const noNotes = () => answer({ notes: [] });

function mockFetch(responses: Array<{ status?: number; body: unknown }>) {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    if (isNotesRead(url, init)) return noNotes();
    const next = responses.length > 1 ? responses.shift()! : responses[0];
    const status = next.status ?? 200;
    return { ok: status < 400, status, json: async () => next.body, headers: new Headers() } as Response;
  }));
  return calls;
}

describe("WeeklyReviewSettings", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.mocked(useBookRole).mockReturnValue({ canWrite: true } as ReturnType<typeof useBookRole>);
  });
  afterEach(() => { vi.unstubAllGlobals(); });

  it("turns the review on with a PATCH", async () => {
    const calls = mockFetch([
      { body: { enabled: false, revision: 0, configured: true } },
      { body: { enabled: true, revision: 1, configured: true } },
    ]);
    render(<WeeklyReviewSettings bookId="1" bookName="Family" />);
    const toggle = await screen.findByRole("checkbox", { name: /weekly review/i });
    await waitFor(() => expect(toggle).not.toBeDisabled());
    fireEvent.click(toggle);
    await waitFor(() => expect(toggle).toBeChecked());
    const patch = calls.find((call) => call.init?.method === "PATCH");
    expect(patch?.url).toBe("/api/b/1/settings/weekly-review");
    expect(JSON.parse(String(patch?.init?.body))).toEqual({ enabled: true });
  });

  it("says what goes to Anthropic", async () => {
    mockFetch([{ body: { enabled: false, revision: 0, configured: true } }]);
    render(<WeeklyReviewSettings bookId="1" bookName="Family" />);
    expect(await screen.findByText(/memos and account names/i)).toBeInTheDocument();
  });

  it("is disabled when the server has no key", async () => {
    mockFetch([{ body: { enabled: false, revision: 0, configured: false } }]);
    render(<WeeklyReviewSettings bookId="1" bookName="Family" />);
    expect(await screen.findByText(/not available on this installation/i)).toBeInTheDocument();
    expect(screen.queryByText("Review notes")).toBeNull();
    expect(screen.getByRole("checkbox", { name: /weekly review/i })).toBeDisabled();
  });

  it("turns off and deletes the reviews after a confirmation", async () => {
    const calls = mockFetch([
      { body: { enabled: true, revision: 1, configured: true } },
      { body: { enabled: false, revision: 2, configured: true } },
    ]);
    render(<WeeklyReviewSettings bookId="1" bookName="Family" />);
    fireEvent.click(await screen.findByRole("button", { name: /turn off and delete reviews/i }));
    fireEvent.click(screen.getByRole("button", { name: /^delete reviews and notes$/i }));
    await waitFor(() => expect(calls.some((call) => call.init?.method === "DELETE")).toBe(true));
  });
  it("keeps the saved state when a focus during the save could read the old state", async () => {
    let releasePatch: (value: unknown) => void = () => {};
    let serverEnabled = false;
    vi.stubGlobal("fetch", vi.fn((url: string, init?: RequestInit) => {
      if (isNotesRead(url, init)) return Promise.resolve(noNotes());
      const answer = (body: unknown) => ({ ok: true, status: 200, json: async () => body, headers: new Headers() }) as Response;
      if (init?.method === "PATCH") {
        return new Promise((resolve) => {
          releasePatch = () => { serverEnabled = true; resolve(answer({ enabled: true, revision: 1, configured: true })); };
        });
      }
      // A read sees the server state when it starts, and answers late.
      const snapshot = { enabled: serverEnabled, revision: serverEnabled ? 1 : 0, configured: true };
      return new Promise((resolve) => setTimeout(() => resolve(answer(snapshot)), 50));
    }));
    render(<WeeklyReviewSettings bookId="1" bookName="Family" />);
    const toggle = await screen.findByRole("checkbox", { name: /weekly review/i });
    await waitFor(() => expect(toggle).not.toBeDisabled());
    fireEvent.click(toggle);
    act(() => { window.dispatchEvent(new Event("focus")); });
    await act(async () => { releasePatch(null); });
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(toggle).toBeChecked();
  });

  it("tells the dashboard card after a save", async () => {
    mockFetch([
      { body: { enabled: false, revision: 0, configured: true } },
      { body: { enabled: true, revision: 1, configured: true } },
    ]);
    const heard: string[] = [];
    const listener = (event: Event) => heard.push((event as CustomEvent<{ bookId: string }>).detail.bookId);
    window.addEventListener(WEEKLY_REVIEW_SETTINGS_EVENT, listener);
    render(<WeeklyReviewSettings bookId="1" bookName="Family" />);
    const toggle = await screen.findByRole("checkbox", { name: /weekly review/i });
    await waitFor(() => expect(toggle).not.toBeDisabled());
    fireEvent.click(toggle);
    await waitFor(() => expect(heard).toEqual(["1"]));
    window.removeEventListener(WEEKLY_REVIEW_SETTINGS_EVENT, listener);
  });
  it("loads again after a save when the window got the focus during it", async () => {
    let releasePatch: (value: unknown) => void = () => {};
    let gets = 0;
    vi.stubGlobal("fetch", vi.fn((url: string, init?: RequestInit) => {
      if (isNotesRead(url, init)) return Promise.resolve(noNotes());
      const answer = (body: unknown) => ({ ok: true, status: 200, json: async () => body, headers: new Headers() }) as Response;
      if (init?.method === "PATCH") {
        return new Promise((resolve) => { releasePatch = () => resolve(answer({ enabled: true, revision: 1, configured: true })); });
      }
      gets += 1;
      // After the save, another editor turned it off again (revision 2).
      return Promise.resolve(answer(gets === 1 ? { enabled: false, revision: 0, configured: true } : { enabled: false, revision: 2, configured: true }));
    }));
    render(<WeeklyReviewSettings bookId="1" bookName="Family" />);
    const toggle = await screen.findByRole("checkbox", { name: /weekly review/i });
    await waitFor(() => expect(toggle).not.toBeDisabled());
    fireEvent.click(toggle);
    act(() => { window.dispatchEvent(new Event("focus")); });
    await act(async () => { releasePatch(null); });
    await waitFor(() => expect(toggle).not.toBeChecked());
    expect(gets).toBe(2);
  });
  it("keeps a save error when the reload after the save succeeds", async () => {
    let rejectPatch: () => void = () => {};
    vi.stubGlobal("fetch", vi.fn((url: string, init?: RequestInit) => {
      if (isNotesRead(url, init)) return Promise.resolve(noNotes());
      if (init?.method === "PATCH") {
        return new Promise((resolve) => {
          rejectPatch = () => resolve({ ok: false, status: 403, json: async () => ({ error: "Forbidden" }), headers: new Headers() } as Response);
        });
      }
      return Promise.resolve({ ok: true, status: 200, json: async () => ({ enabled: false, revision: 0, configured: true }), headers: new Headers() } as Response);
    }));
    render(<WeeklyReviewSettings bookId="1" bookName="Family" />);
    const toggle = await screen.findByRole("checkbox", { name: /weekly review/i });
    await waitFor(() => expect(toggle).not.toBeDisabled());
    fireEvent.click(toggle);
    act(() => { window.dispatchEvent(new Event("focus")); });
    await act(async () => { rejectPatch(); });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.getByRole("alert")).toHaveTextContent("Forbidden");
  });
  it("a successful save clears an earlier read error", async () => {
    let gets = 0;
    vi.stubGlobal("fetch", vi.fn((url: string, init?: RequestInit) => {
      if (isNotesRead(url, init)) return Promise.resolve(noNotes());
      const answer = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body, headers: new Headers() }) as Response;
      if (init?.method === "PATCH") return Promise.resolve(answer(200, { enabled: true, revision: 1, configured: true }));
      gets += 1;
      return Promise.resolve(gets === 1 ? answer(200, { enabled: false, revision: 0, configured: true }) : answer(500, { error: "boom" }));
    }));
    render(<WeeklyReviewSettings bookId="1" bookName="Family" />);
    const toggle = await screen.findByRole("checkbox", { name: /weekly review/i });
    await waitFor(() => expect(toggle).not.toBeDisabled());
    act(() => { window.dispatchEvent(new Event("focus")); });
    expect(await screen.findByRole("alert")).toHaveTextContent(/could not load/i);
    fireEvent.click(toggle);
    await waitFor(() => expect(toggle).toBeChecked());
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  describe("review notes", () => {
    const note = (fields: Partial<WeeklyReviewNote>): WeeklyReviewNote => ({
      id: 1,
      text: "A note.",
      appliesUntil: null,
      source: null,
      createdAt: "2026-12-01T10:00:00.000Z",
      updatedAt: "2026-12-01T10:00:00.000Z",
      keptAt: null,
      expired: false,
      ...fields,
    });
    const united = note({
      id: 1,
      text: "Two people travel together. United charges each ticket.",
      source: {
        kind: "check",
        category: "duplicate",
        title: "United Airlines charged twice",
        payees: ["United Airlines"],
        recurringRuleId: null,
        periodStart: "2026-11-23",
      },
    });
    const expiredPayrollNote = note({ id: 2, text: "Payroll recovers a tax underpayment.", appliesUntil: "2026-11-30", expired: true });
    const settings = { enabled: true, revision: 1, configured: true };
    // Today in the app's zone, as the list gives it. It is far from the
    // browser's today, so a form that reads the browser's clock fails.
    const APP_TODAY = "2031-06-15";

    it("ignores an older list that arrives after a focus refresh", async () => {
      const first = Promise.withResolvers<Response>();
      let reads = 0;
      vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
        if (!isNotesRead(url, init)) return answer(settings);
        return ++reads === 1 ? first.promise : answer({ notes: [united] });
      }));
      render(<WeeklyReviewSettings bookId="1" bookName="Family" />);
      await waitFor(() => expect(reads).toBe(1));
      act(() => { window.dispatchEvent(new Event("focus")); });
      await findRow(united.text);
      await act(async () => { first.resolve(noNotes()); });
      expect(screen.getByText(united.text)).toBeVisible();
    });

    /** A server with a notes list. Each write changes the list as the server does. */
    function mockNotes(start: WeeklyReviewNote[], fail?: { method: string; status: number; error: string }) {
      let notes = [...start];
      const calls: Call[] = [];
      vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
        calls.push({ url, init });
        const method = init?.method ?? "GET";
        if (fail && method === fail.method) return answer({ error: fail.error }, fail.status);
        if (url.endsWith("/settings/weekly-review")) {
          if (method === "DELETE") {
            notes = [];
            return answer({ enabled: false, revision: 2, configured: true });
          }
          return answer(settings);
        }
        if (isNotesRead(url, init)) return answer({ notes, today: APP_TODAY });
        const body = init?.body ? JSON.parse(String(init.body)) : {};
        if (method === "POST") {
          const created = note({ id: 9, text: body.text, appliesUntil: body.appliesUntil ?? null });
          notes = [...notes, created];
          return answer({ note: created, dismissedItemId: null }, 201);
        }
        const id = Number(url.split("/").pop());
        if (method === "PATCH") {
          const changed = { ...notes.find((n) => n.id === id)!, ...body };
          notes = notes.map((n) => (n.id === id ? changed : n));
          return answer(changed);
        }
        if (method === "DELETE") {
          notes = notes.filter((n) => n.id !== id);
          return answer(null, 204);
        }
        throw new Error(`unexpected ${method} ${url}`);
      }));
      return calls;
    }

    async function findRow(text: string) {
      return (await screen.findByText(text)).closest("li") as HTMLElement;
    }

    it("lists the notes with their alert and 'expired'", async () => {
      mockNotes([united, expiredPayrollNote]);
      render(<WeeklyReviewSettings bookId="1" bookName="Family" />);
      const list = await screen.findByRole("list", { name: /review notes/i });
      expect(within(list).getAllByRole("listitem")).toHaveLength(2);
      const unitedRow = await findRow(united.text);
      expect(unitedRow).toHaveTextContent("From the alert: United Airlines charged twice");
      expect(unitedRow).toHaveTextContent(/no end date/i);
      expect(unitedRow).not.toHaveTextContent(/expired/i);
      const expiredPayrollRow = await findRow(expiredPayrollNote.text);
      expect(expiredPayrollRow).toHaveTextContent("Applies until Nov 30, 2026");
      expect(expiredPayrollRow).toHaveTextContent(/expired/i);
      expect(expiredPayrollRow).not.toHaveTextContent(/from the alert/i);
    });

    it("says when the book has no notes", async () => {
      mockNotes([]);
      render(<WeeklyReviewSettings bookId="1" bookName="Family" />);
      expect(await screen.findByText(/no notes yet/i)).toBeInTheDocument();
    });

    it("adds a note with no alert", async () => {
      const calls = mockNotes([]);
      const heard: string[] = [];
      const listener = (event: Event) => heard.push((event as CustomEvent<{ bookId: string }>).detail.bookId);
      window.addEventListener(WEEKLY_REVIEW_SETTINGS_EVENT, listener);
      render(<WeeklyReviewSettings bookId="1" bookName="Family" />);
      const add = await screen.findByRole("button", { name: /^add note$/i });
      fireEvent.click(add);
      const text = screen.getByLabelText("Note for later reviews");
      expect(text).toHaveFocus();
      fireEvent.change(text, { target: { value: "  Card fees offset rewards.  " } });
      fireEvent.click(screen.getByRole("button", { name: /^save$/i }));
      expect(await screen.findByRole("status")).toHaveTextContent("Note added.");
      const post = calls.find((call) => call.init?.method === "POST");
      expect(post?.url).toBe("/api/b/1/weekly-review/notes");
      expect(JSON.parse(String(post?.init?.body))).toEqual({ text: "Card fees offset rewards.", appliesUntil: null });
      expect(await findRow("Card fees offset rewards.")).toBeInTheDocument();
      expect(screen.queryByLabelText("Note for later reviews")).not.toBeInTheDocument();
      expect(screen.getByRole("button", { name: /^add note$/i })).toHaveFocus();
      expect(heard).toEqual(["1"]);
      window.removeEventListener(WEEKLY_REVIEW_SETTINGS_EVENT, listener);
    });

    it("keeps the form and the text when the save fails", async () => {
      mockNotes([], { method: "POST", status: 409, error: "A book can have at most 50 notes." });
      render(<WeeklyReviewSettings bookId="1" bookName="Family" />);
      // "Add note" shows before the list loads. The list gives today in the
      // app's zone; before it, the form uses the browser's today. So wait
      // for the list.
      expect(await screen.findByText(/no notes yet/i)).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: /^add note$/i }));
      // A new note cannot end before today in the app's zone.
      expect(screen.getByLabelText("Applies until")).toHaveAttribute("min", APP_TODAY);
      fireEvent.change(screen.getByLabelText("Note for later reviews"), { target: { value: "One more." } });
      fireEvent.click(screen.getByRole("button", { name: /^save$/i }));
      expect(await screen.findByRole("alert")).toHaveTextContent("A book can have at most 50 notes.");
      expect(screen.getByLabelText("Note for later reviews")).toHaveValue("One more.");
    });

    it("edits a note", async () => {
      const calls = mockNotes([united, expiredPayrollNote]);
      render(<WeeklyReviewSettings bookId="1" bookName="Family" />);
      const row = await findRow(expiredPayrollNote.text);
      const edit = within(row).getByRole("button", { name: /^edit$/i });
      expect(edit).toHaveAccessibleDescription(expiredPayrollNote.text);
      fireEvent.click(edit);
      const text = within(row).getByLabelText("Note for later reviews");
      expect(text).toHaveValue(expiredPayrollNote.text);
      expect(within(row).getByLabelText("Applies until")).toHaveValue("2026-11-30");
      // The note is expired. Its past date stays valid, so the text can change.
      expect(within(row).getByLabelText("Applies until")).toHaveAttribute("min", "2026-11-30");
      fireEvent.change(text, { target: { value: "Payroll recovers it until March." } });
      fireEvent.change(within(row).getByLabelText("Applies until"), { target: { value: "" } });
      fireEvent.click(within(row).getByRole("button", { name: /^save$/i }));
      expect(await screen.findByRole("status")).toHaveTextContent("Note saved.");
      const patch = calls.find((call) => call.init?.method === "PATCH");
      expect(patch?.url).toBe("/api/b/1/weekly-review/notes/2");
      expect(JSON.parse(String(patch?.init?.body))).toEqual({ text: "Payroll recovers it until March.", appliesUntil: null });
      const changed = await findRow("Payroll recovers it until March.");
      expect(changed).toHaveTextContent(/no end date/i);
      expect(within(changed).getByRole("button", { name: /^edit$/i })).toHaveFocus();
    });

    it("Cancel closes the edit and gives the focus back to Edit", async () => {
      const calls = mockNotes([united]);
      render(<WeeklyReviewSettings bookId="1" bookName="Family" />);
      const row = await findRow(united.text);
      fireEvent.click(within(row).getByRole("button", { name: /^edit$/i }));
      fireEvent.keyDown(within(row).getByLabelText("Note for later reviews"), { key: "Escape" });
      expect(screen.queryByLabelText("Note for later reviews")).not.toBeInTheDocument();
      expect(within(row).getByRole("button", { name: /^edit$/i })).toHaveFocus();
      expect(calls.some((call) => call.init?.method === "PATCH")).toBe(false);
    });

    it("deletes a note after confirmation", async () => {
      const confirm = vi.fn(() => false);
      vi.stubGlobal("confirm", confirm);
      const calls = mockNotes([united, expiredPayrollNote]);
      render(<WeeklyReviewSettings bookId="1" bookName="Family" />);
      const row = await findRow(united.text);
      fireEvent.click(within(row).getByRole("button", { name: /^delete$/i }));
      await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
      expect(calls.some((call) => call.init?.method === "DELETE")).toBe(false);
      expect(screen.getByText(united.text)).toBeInTheDocument();
      confirm.mockReturnValue(true);
      fireEvent.click(within(row).getByRole("button", { name: /^delete$/i }));
      expect(await screen.findByRole("status")).toHaveTextContent("Note deleted.");
      const del = calls.find((call) => call.init?.method === "DELETE");
      expect(del?.url).toBe("/api/b/1/weekly-review/notes/1");
      expect(screen.queryByText(united.text)).not.toBeInTheDocument();
      expect(screen.getByText(expiredPayrollNote.text)).toBeInTheDocument();
    });

    it("a viewer sees the list with no buttons", async () => {
      vi.mocked(useBookRole).mockReturnValue({ canWrite: false } as ReturnType<typeof useBookRole>);
      mockNotes([united, expiredPayrollNote]);
      render(<WeeklyReviewSettings bookId="1" bookName="Family" />);
      const list = await screen.findByRole("list", { name: /review notes/i });
      expect(within(list).getAllByRole("listitem")).toHaveLength(2);
      expect(within(list).queryAllByRole("button")).toHaveLength(0);
      expect(screen.queryByRole("button", { name: /add note/i })).not.toBeInTheDocument();
    });

    it("the Clear confirmation says the notes are deleted too", async () => {
      mockNotes([united]);
      render(<WeeklyReviewSettings bookId="1" bookName="Family" />);
      expect(await screen.findByText(united.text)).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: /turn off and delete reviews/i }));
      expect(screen.getByText(/delete the reviews and the notes of this book/i)).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: /^delete reviews and notes$/i }));
      await waitFor(() => expect(screen.queryByText(united.text)).not.toBeInTheDocument());
      expect(await screen.findByText(/no notes yet/i)).toBeInTheDocument();
    });

    it("an expired note keeps its stored date, but a changed date must be today or later", async () => {
      const calls = mockNotes([expiredPayrollNote]);
      render(<WeeklyReviewSettings bookId="1" bookName="Family" />);
      const row = await findRow(expiredPayrollNote.text);
      fireEvent.click(within(row).getByRole("button", { name: /^edit$/i }));
      const date = within(row).getByLabelText("Applies until");
      // A date after the stored one but before today: the server refuses it.
      fireEvent.change(date, { target: { value: "2026-12-05" } });
      expect(date).toHaveAttribute("min", APP_TODAY);
      expect(date).toBeInvalid();
      fireEvent.click(within(row).getByRole("button", { name: /^save$/i }));
      expect(calls.some((call) => call.init?.method === "PATCH")).toBe(false);
      // The stored date again is valid, so the text stays editable.
      fireEvent.change(date, { target: { value: "2026-11-30" } });
      expect(date).toBeValid();
      fireEvent.change(date, { target: { value: APP_TODAY } });
      expect(date).toBeValid();
      fireEvent.click(within(row).getByRole("button", { name: /^save$/i }));
      expect(await screen.findByRole("status")).toHaveTextContent("Note saved.");
      const patch = calls.find((call) => call.init?.method === "PATCH");
      expect(JSON.parse(String(patch?.init?.body))).toEqual({ text: expiredPayrollNote.text, appliesUntil: APP_TODAY });
    });

    it("asks before Edit or Add note closes a changed form", async () => {
      const confirm = vi.fn(() => false);
      vi.stubGlobal("confirm", confirm);
      mockNotes([united, expiredPayrollNote]);
      render(<WeeklyReviewSettings bookId="1" bookName="Family" />);
      const unitedRow = await findRow(united.text);
      const add = screen.getByRole("button", { name: /^add note$/i });
      fireEvent.click(add);
      fireEvent.change(screen.getByLabelText("Note for later reviews"), { target: { value: "A draft." } });

      // Edit on another note, then Add note again: each asks, and No keeps the draft.
      fireEvent.click(within(unitedRow).getByRole("button", { name: /^edit$/i }));
      await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
      fireEvent.click(add);
      await waitFor(() => expect(confirm).toHaveBeenCalledTimes(2));
      expect(screen.getByLabelText("Note for later reviews")).toHaveValue("A draft.");
      expect(within(unitedRow).queryByLabelText("Note for later reviews")).not.toBeInTheDocument();

      // Yes discards the draft and opens the edit.
      confirm.mockReturnValue(true);
      fireEvent.click(within(unitedRow).getByRole("button", { name: /^edit$/i }));
      const edit = await within(unitedRow).findByLabelText("Note for later reviews");
      expect(screen.getAllByLabelText("Note for later reviews")).toEqual([edit]);

      // A changed edit form is protected the same way: from Edit on another note and from Add note.
      confirm.mockReturnValue(false);
      fireEvent.change(edit, { target: { value: "Changed." } });
      const payrollRow = await findRow(expiredPayrollNote.text);
      fireEvent.click(within(payrollRow).getByRole("button", { name: /^edit$/i }));
      await waitFor(() => expect(confirm).toHaveBeenCalledTimes(4));
      fireEvent.click(add);
      await waitFor(() => expect(confirm).toHaveBeenCalledTimes(5));
      expect(edit).toHaveValue("Changed.");
      expect(screen.getAllByLabelText("Note for later reviews")).toEqual([edit]);
    });

    it("does not ask when the open form has no change", async () => {
      const confirm = vi.fn(() => false);
      vi.stubGlobal("confirm", confirm);
      mockNotes([united]);
      render(<WeeklyReviewSettings bookId="1" bookName="Family" />);
      const row = await findRow(united.text);
      fireEvent.click(screen.getByRole("button", { name: /^add note$/i }));
      fireEvent.click(within(row).getByRole("button", { name: /^edit$/i }));
      expect(within(row).getByLabelText("Note for later reviews")).toHaveValue(united.text);
      expect(confirm).not.toHaveBeenCalled();
    });

    it("removes an action error and the open form when the book changes", async () => {
      mockNotes([united], { method: "PATCH", status: 400, error: "Bad note." });
      const { rerender } = render(<WeeklyReviewSettings bookId="1" bookName="Family" />);
      const row = await findRow(united.text);
      fireEvent.click(within(row).getByRole("button", { name: /^edit$/i }));
      fireEvent.click(within(row).getByRole("button", { name: /^save$/i }));
      expect(await screen.findByRole("alert")).toHaveTextContent("Bad note.");
      rerender(<WeeklyReviewSettings bookId="2" bookName="Other" />);
      await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
      expect(screen.queryByLabelText("Note for later reviews")).not.toBeInTheDocument();
    });
  });
});
