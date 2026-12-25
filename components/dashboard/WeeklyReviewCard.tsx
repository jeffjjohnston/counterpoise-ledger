"use client";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Link } from "@/lib/navigation";
import { useBookRole } from "@/components/BookRoleProvider";
import { Card, CardHeader } from "@/components/ui/Card";
import { Button } from "@/components/ui/Button";
import { useConfirm } from "@/components/ui/ConfirmProvider";
import { DISCARD_NOTE_CHANGES, WeeklyReviewNoteForm } from "@/components/dashboard/WeeklyReviewNoteForm";
import { apiFetch, apiGet, toMessage } from "@/lib/api-client";
import {
  WEEKLY_REVIEW_SETTINGS_EVENT,
  errorText,
  formatPeriod,
  readHidden,
  transactionLabel,
  writeHidden,
} from "@/lib/weekly-review";
import type { WeeklyReviewNote, WeeklyReview, WeeklyReviewItem, WeeklyReviewState } from "@/types";

const POLL_MS = 5000;
const LOAD_ERROR = "Could not load the weekly review.";

export function WeeklyReviewCard({ bookId }: { bookId: string }) {
  const { canWrite } = useBookRole();
  const confirm = useConfirm();
  const [state, setState] = useState<WeeklyReviewState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  // Undo belongs to the review that held the item. noteId is the note that
  // "Add note" made: Undo also deletes it. restore is true when that request
  // dismissed the item. When another tab dismissed it first, Undo does not
  // restore it, because that dismissal is not ours to undo.
  const [undo, setUndo] = useState<{
    item: WeeklyReviewItem;
    reviewId: number;
    noteId: number | null;
    restore: boolean;
  } | null>(null);
  // The item whose "Add note" form is open.
  const [noteItemId, setNoteItemId] = useState<number | null>(null);
  // True when the open "Add note" form holds text that a switch would lose.
  const noteDirty = useRef(false);
  const setNoteDirty = useCallback((dirty: boolean) => {
    noteDirty.current = dirty;
  }, []);
  const [hidden, setHidden] = useState(() => readHidden(bookId));
  const url = `/api/b/${bookId}/weekly-review`;
  // The book that the card shows now. An answer for another book is late
  // and must not replace it.
  const currentUrl = useRef(url);
  // Counts dismissals and restores. A read that started before one is older
  // than the list the card shows, and must not replace it.
  const mutations = useRef(0);

  const load = useCallback(async () => {
    try {
      const started = mutations.current;
      const value = await apiGet<WeeklyReviewState>(url, { cache: "no-store" });
      if (currentUrl.current !== url || mutations.current !== started) return;
      setState(value);
      setNoteItemId(id => value.configured && value.enabled && value.latest?.items.some(item => item.id === id)
        ? id : null);
      // A read removes only its own error. The error of an action stays: the
      // read in its finally block must not hide it.
      setError((current) => (current === LOAD_ERROR ? null : current));
    } catch {
      if (currentUrl.current === url) setError(LOAD_ERROR);
    }
  }, [url]);

  useEffect(() => {
    currentUrl.current = url;
    setState(null);
    setUndo(null);
    setNoteItemId(null);
    setError(null);
    setHidden(readHidden(bookId));
    void load();
    const onFocus = () => void load();
    const onSettings = (event: Event) => {
      if ((event as CustomEvent<{ bookId: string }>).detail?.bookId === bookId) void load();
    };
    window.addEventListener("focus", onFocus);
    window.addEventListener(WEEKLY_REVIEW_SETTINGS_EVENT, onSettings);
    return () => {
      window.removeEventListener("focus", onFocus);
      window.removeEventListener(WEEKLY_REVIEW_SETTINGS_EVENT, onSettings);
    };
  }, [load, bookId, url]);

  useEffect(() => {
    if (!canWrite) setNoteItemId(null);
  }, [canWrite]);

  const running = state?.running != null;
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => void load(), POLL_MS);
    return () => window.clearInterval(timer);
  }, [running, load]);

  async function start() {
    setStarting(true);
    setError(null);
    try {
      await apiFetch(`${url}/run`, { method: "POST" });
      await load();
    } catch (err) {
      setError(toMessage(err, "Could not start a review."));
    } finally {
      setStarting(false);
    }
  }

  /** Changes the list of the review reviewId. A newer review may now show: do not change it. */
  function changeLatest(reviewId: number, change: (latest: WeeklyReview) => WeeklyReview) {
    setState((current) => {
      if (!current?.latest || current.latest.id !== reviewId) return current;
      return { ...current, latest: change(current.latest) };
    });
  }

  function removeItem(item: WeeklyReviewItem, reviewId: number) {
    setNoteItemId(id => id === item.id ? null : id);
    changeLatest(reviewId, (latest) => ({ ...latest, items: latest.items.filter((other) => other.id !== item.id) }));
  }

  function returnItem(item: WeeklyReviewItem, reviewId: number) {
    changeLatest(reviewId, (latest) => ({ ...latest, items: [...latest.items, item].sort((a, b) => a.id - b.id) }));
  }

  async function setDismissed(item: WeeklyReviewItem, dismissed: boolean, reviewId: number) {
    mutations.current += 1;
    setError(null);
    try {
      await apiFetch(`${url}/items/${item.id}/${dismissed ? "dismiss" : "restore"}`, { method: "POST" });
      setUndo(dismissed ? { item, reviewId, noteId: null, restore: true } : null);
      if (dismissed) removeItem(item, reviewId);
      else returnItem(item, reviewId);
    } catch (err) {
      setError(toMessage(err, "Could not change the item."));
    } finally {
      // A read dropped above may have been the one that shows a new run; read
      // again, after the change.
      void load();
    }
  }

  /** Saves a note from the item. The server also dismisses the item. Returns false on a failure. */
  async function saveNote(item: WeeklyReviewItem, text: string, appliesUntil: string | null, reviewId: number) {
    mutations.current += 1;
    setError(null);
    try {
      const answer = await apiFetch<{ note: WeeklyReviewNote; dismissedItemId: number | null }>(`${url}/notes`, {
        method: "POST",
        body: { text, appliesUntil, itemId: item.id },
      });
      setUndo({ item, reviewId, noteId: answer.note.id, restore: answer.dismissedItemId === item.id });
      removeItem(item, reviewId);
      return true;
    } catch (err) {
      setError(toMessage(err, "Could not save the note."));
      return false;
    } finally {
      void load();
    }
  }

  /**
   * Undo of "Add note": delete the note, then restore the item if the note
   * request dismissed it. When the delete fails, nothing changed and the Undo
   * offer stays. When only the restore fails, the note is gone: the error
   * says so.
   */
  async function undoNote(item: WeeklyReviewItem, reviewId: number, noteId: number, restore: boolean) {
    mutations.current += 1;
    setError(null);
    try {
      try {
        await apiFetch(`${url}/notes/${noteId}`, { method: "DELETE" });
      } catch (err) {
        setError(toMessage(err, "Could not undo the note."));
        return;
      }
      setUndo(null);
      if (!restore) return;
      try {
        await apiFetch(`${url}/items/${item.id}/restore`, { method: "POST" });
        returnItem(item, reviewId);
      } catch {
        setError("The note is deleted, but the item could not be restored.");
      }
    } finally {
      void load();
    }
  }

  /** Delete or Keep of a note that may be out of date. Delete asks for a confirmation first. */
  async function resolveStale(noteId: number, text: string, keep: boolean, reviewId: number) {
    if (!keep) {
      const confirmed = await confirm({
        title: "Delete note?",
        body: `Delete the note "${text}"? Later reviews do not get it.`,
        confirmLabel: "Delete note",
      });
      if (!confirmed) return;
    }
    mutations.current += 1;
    setError(null);
    try {
      await apiFetch(`${url}/notes/${noteId}${keep ? "/keep" : ""}`, { method: keep ? "POST" : "DELETE" });
      changeLatest(reviewId, (latest) => ({
        ...latest,
        staleNotes: latest.staleNotes.filter((note) => note.noteId !== noteId),
      }));
    } catch (err) {
      setError(toMessage(err, keep ? "Could not keep the note." : "Could not delete the note."));
    } finally {
      void load();
    }
  }

  function toggleHidden() {
    writeHidden(bookId, !hidden);
    setNoteItemId(null);
    setHidden(!hidden);
  }

  if (!state || !state.configured) return null;
  if (!state.enabled) {
    if (!canWrite) return null;
    return (
      <Card className="mb-6 md:mb-8 px-4 md:px-6 py-3 text-sm text-fg-secondary">
        A weekly AI review can check this book for duplicates and missed payments.{" "}
        <Link href={`/b/${bookId}/settings#features`} className="text-fg-accent font-medium">
          Turn it on
        </Link>
      </Card>
    );
  }

  const latest = state.latest;
  // A newer review replaced the list: its items cannot take the old Undo.
  const undoItem = undo && latest?.id === undo.reviewId ? undo : null;
  const period = state.running ?? latest;
  const range = period ? formatPeriod(period.periodStart, period.periodEnd) : null;
  const checks = latest?.items.filter((item) => item.kind === "check") ?? [];
  const insights = latest?.items.filter((item) => item.kind === "insight") ?? [];
  const staleNotes = latest?.staleNotes ?? [];
  const itemProps: { bookId: string } & ItemActions = {
    bookId,
    canWrite,
    noteItemId,
    onDismiss: (item) => latest && void setDismissed(item, true, latest.id),
    today: state.today,
    onNoteDirty: setNoteDirty,
    onLeaveNote: (then) => {
      if (!noteDirty.current) then();
      else void confirm(DISCARD_NOTE_CHANGES).then((discard) => discard && then());
    },
    onOpenNote: (item) => setNoteItemId(item.id),
    onCloseNote: () => setNoteItemId(null),
    onSaveNote: async (item, text, appliesUntil) => (latest ? saveNote(item, text, appliesUntil, latest.id) : false),
  };

  return (
    <Card className="mb-6 md:mb-8">
      <CardHeader
        action={
          <div className="flex shrink-0 items-center gap-2 whitespace-nowrap">
            {canWrite && !hidden && (
              <Button size="sm" variant="secondary" disabled={starting || running} onClick={() => void start()}>
                Review now
              </Button>
            )}
            <Button size="sm" variant="secondary" onClick={toggleHidden}>
              {hidden ? "Show" : "Hide"}
            </Button>
          </div>
        }
      >
        <h2 className="text-base font-semibold text-fg">
          Weekly review
          {range && <span className="whitespace-nowrap"> · {range}</span>}
        </h2>
      </CardHeader>
      {!hidden && (
        <div className="px-4 md:px-6 py-4 space-y-4 text-sm">
          {running && <p role="status" className="text-fg-secondary">Reviewing…</p>}
          {!running && state.lastFailure && (
            <p className="text-fg-danger">
              {errorText(state.lastFailure.error)}{" "}
              {canWrite && (
                <button type="button" className="text-fg-accent font-medium" onClick={() => void start()}>
                  Try again
                </button>
              )}
            </p>
          )}
          {!running && !latest && !state.lastFailure && (
            <p className="text-fg-secondary">Your first review runs Monday at 5:00.</p>
          )}
          {latest?.summary && <p className="text-fg">{latest.summary}</p>}
          {latest && checks.length === 0 && insights.length === 0 && (
            <p className="text-fg-secondary">Nothing to check this week.</p>
          )}
          <ItemGroup heading="Check" items={checks} {...itemProps} />
          <ItemGroup heading="Insights" items={insights} {...itemProps} />
          {latest && staleNotes.length > 0 && (
            <div>
              <h3 className="text-xs font-semibold uppercase tracking-wide text-fg-tertiary mb-2">These notes may be out of date</h3>
              <ul className="space-y-3">
                {staleNotes.map((note) => (
                  <StaleNoteRow
                    key={note.noteId}
                    text={note.text}
                    reason={note.reason}
                    canWrite={canWrite}
                    onResolve={(keep) => void resolveStale(note.noteId, note.text, keep, latest.id)}
                  />
                ))}
              </ul>
            </div>
          )}
          {undoItem && (
            <p role="status" className="text-xs text-fg-secondary">
              {undoItem.noteId === null ? "Item dismissed." : "Note saved."}{" "}
              <button
                type="button"
                className="text-fg-accent font-medium"
                onClick={() =>
                  void (undoItem.noteId === null
                    ? setDismissed(undoItem.item, false, undoItem.reviewId)
                    : undoNote(undoItem.item, undoItem.reviewId, undoItem.noteId, undoItem.restore))
                }
              >
                Undo
              </button>
            </p>
          )}
          {error && <p role="alert" className="text-fg-danger">{error}</p>}
        </div>
      )}
    </Card>
  );
}

type ItemActions = {
  canWrite: boolean;
  noteItemId: number | null;
  /** Today in the app's zone, for the first date of a note. */
  today: string;
  onNoteDirty: (dirty: boolean) => void;
  /** Runs `then`, after a confirmation when an open note form holds a change. */
  onLeaveNote: (then: () => void) => void;
  onDismiss: (item: WeeklyReviewItem) => void;
  onOpenNote: (item: WeeklyReviewItem) => void;
  onCloseNote: () => void;
  onSaveNote: (item: WeeklyReviewItem, text: string, appliesUntil: string | null) => Promise<boolean>;
};

function ItemGroup({
  heading,
  items,
  bookId,
  ...actions
}: { heading: string; items: WeeklyReviewItem[]; bookId: string } & ItemActions) {
  if (items.length === 0) return null;
  return (
    <div>
      <h3 className="text-xs font-semibold uppercase tracking-wide text-fg-tertiary mb-2">{heading}</h3>
      <ul className="space-y-3">
        {items.map((item) => (
          <ItemRow key={item.id} item={item} bookId={bookId} {...actions} />
        ))}
      </ul>
    </div>
  );
}

function ItemRow({
  item,
  bookId,
  canWrite,
  noteItemId,
  today,
  onNoteDirty,
  onLeaveNote,
  onDismiss,
  onOpenNote,
  onCloseNote,
  onSaveNote,
}: { item: WeeklyReviewItem; bookId: string } & ItemActions) {
  const formId = useId();
  const addNote = useRef<HTMLButtonElement>(null);
  const noteOpen = noteItemId === item.id;

  function closeNote() {
    onCloseNote();
    addNote.current?.focus();
  }

  return (
    <li>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="font-medium text-fg">{item.title}</p>
          <p className="text-fg-secondary">{item.detail}</p>
          <p className="mt-1 flex flex-wrap gap-x-3 text-xs">
            {item.transactions.map(({ id, accountId, date, payee }) =>
              date === null ? (
                <span key={id} className="text-fg-tertiary">Deleted transaction</span>
              ) : (
                <Link
                  key={id}
                  href={`/b/${bookId}/transactions?${accountId === null ? "" : `accountId=${accountId}&`}highlight=${id}`}
                  className="text-fg-accent"
                >
                  {transactionLabel(date, payee)}
                </Link>
              ),
            )}
            {item.recurringRuleId !== null && (
              <Link href={`/b/${bookId}/recurring/${item.recurringRuleId}`} className="text-fg-accent">
                Recurring rule
              </Link>
            )}
          </p>
        </div>
        {canWrite && (
          <div className="flex shrink-0 gap-3 whitespace-nowrap">
            <button
              ref={addNote}
              type="button"
              aria-label={`Add note to ${item.title}`}
              aria-expanded={noteOpen}
              aria-controls={noteOpen ? formId : undefined}
              className="text-xs text-fg-tertiary hover:text-fg"
              // Another item's form, or this one, may hold a draft.
              onClick={() => onLeaveNote(() => (noteOpen ? closeNote() : onOpenNote(item)))}
            >
              Add note
            </button>
            <button
              type="button"
              aria-label={`Dismiss ${item.title}`}
              className="text-xs text-fg-tertiary hover:text-fg"
              onClick={() => onDismiss(item)}
            >
              Dismiss
            </button>
          </div>
        )}
      </div>
      {canWrite && noteOpen && (
        <WeeklyReviewNoteForm
          id={formId}
          label={`Note on ${item.title}`}
          today={today}
          onDirtyChange={onNoteDirty}
          onSave={(text, appliesUntil) => onSaveNote(item, text, appliesUntil)}
          onCancel={closeNote}
        />
      )}
    </li>
  );
}

/** A note that the review thinks is out of date. Each button is described by the text of the note. */
function StaleNoteRow({
  text,
  reason,
  canWrite,
  onResolve,
}: {
  text: string;
  reason: string;
  canWrite: boolean;
  onResolve: (keep: boolean) => void;
}) {
  const textId = useId();
  return (
    <li className="flex items-start justify-between gap-3">
      <div className="min-w-0">
        <p id={textId} className="text-fg">{text}</p>
        <p className="text-fg-secondary">{reason}</p>
      </div>
      {canWrite && (
        <div className="flex shrink-0 gap-3 whitespace-nowrap">
          <button
            type="button"
            aria-describedby={textId}
            className="text-xs text-fg-tertiary hover:text-fg"
            onClick={() => onResolve(false)}
          >
            Delete
          </button>
          <button
            type="button"
            aria-describedby={textId}
            className="text-xs text-fg-tertiary hover:text-fg"
            onClick={() => onResolve(true)}
          >
            Keep
          </button>
        </div>
      )}
    </li>
  );
}
