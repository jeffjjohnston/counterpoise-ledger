"use client";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { apiFetch, apiGet, toMessage } from "@/lib/api-client";
import { useBookRole } from "@/components/BookRoleProvider";
import { DISCARD_NOTE_CHANGES, WeeklyReviewNoteForm } from "@/components/dashboard/WeeklyReviewNoteForm";
import { Button } from "@/components/ui/Button";
import { useConfirm } from "@/components/ui/ConfirmProvider";
import { formatDate } from "@/lib/wasm-client";
import { notifyWeeklyReviewSettings } from "@/lib/weekly-review";
import type { WeeklyReviewNote } from "@/types";
import type { WeeklyReviewSettings as Settings } from "@/types";

export function WeeklyReviewSettings({ bookId, bookName }: { bookId: string; bookName: string }) {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [saving, setSaving] = useState(false);
  const [confirming, setConfirming] = useState(false);
  // Remount the notes list after a clear so old drafts and responses cannot return.
  const [clears, setClears] = useState(0);
  // A read error and a save error are separate: a later read must not
  // hide that a save failed.
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const version = useRef(0);
  // A read during a save can return the old state after the save: skip it.
  const savePending = useRef(false);
  // A read that a save skipped runs when the save ends.
  const reloadAfterSave = useRef(false);
  const loadRef = useRef<() => void>(() => {});
  const url = `/api/b/${bookId}/settings/weekly-review`;

  useEffect(() => {
    let active = true;
    const load = () => {
      if (savePending.current) {
        reloadAfterSave.current = true;
        return;
      }
      const current = ++version.current;
      apiGet<Settings>(url, { cache: "no-store" })
        .then((value) => {
          if (active && current === version.current) {
            setSettings(value);
            setLoadError(null);
          }
        })
        .catch(() => {
          if (active && current === version.current) setLoadError("Could not load the weekly review setting.");
        });
    };
    loadRef.current = load;
    load();
    window.addEventListener("focus", load);
    return () => {
      active = false;
      window.removeEventListener("focus", load);
    };
  }, [url]);

  async function save(enabled: boolean, clear = false) {
    savePending.current = true;
    version.current++;
    setSaving(true);
    setSaveError(null);
    try {
      const saved = await apiFetch<Settings>(url, clear ? { method: "DELETE" } : { method: "PATCH", body: { enabled } });
      // A read that started before the save ended is older than this answer.
      version.current++;
      setSettings(saved);
      // The answer is the current state, so an earlier read error is old.
      setLoadError(null);
      setConfirming(false);
      if (clear) setClears((count) => count + 1);
      notifyWeeklyReviewSettings(bookId);
    } catch (err) {
      setSaveError(toMessage(err, "Could not save the setting. Your previous setting is still in effect."));
    } finally {
      savePending.current = false;
      setSaving(false);
      if (reloadAfterSave.current) {
        reloadAfterSave.current = false;
        loadRef.current();
      }
    }
  }

  return (
    <section className="pt-4 border-t border-border space-y-3">
      <div>
        <h3 className="text-sm font-semibold text-fg">Weekly review</h3>
        <p className="mt-1 text-xs text-fg-tertiary">Applies to {bookName}.</p>
      </div>
      <label className="flex items-start gap-2 text-sm text-fg">
        <input
          type="checkbox"
          checked={settings?.enabled ?? false}
          disabled={!settings || saving || (!settings.configured && !settings.enabled)}
          onChange={(e) => void save(e.target.checked)}
          className="mt-1"
        />
        Weekly review on the dashboard
      </label>
      <p className="text-xs text-fg-secondary">
        Each Monday, the transactions of the past week, including memos and account names, the monthly totals of
        the 13 months before, the recurring rules and the review notes go to Anthropic. Claude returns a short summary and items to
        check. Nothing in the book changes.
      </p>
      {settings && !settings.configured && (
        <p className="text-xs text-fg-tertiary">The weekly review is not available on this installation.</p>
      )}
      {saving && <p role="status" className="text-xs text-fg-secondary">Saving…</p>}
      {(saveError ?? loadError) && (
        <p role="alert" className="text-xs text-fg-danger">
          {saveError ?? loadError}
        </p>
      )}
      {settings?.configured && <ReviewNotes key={`${bookId}:${clears}`} bookId={bookId} />}
      {confirming ? (
        <div className="space-y-2">
          <p className="text-xs text-fg-secondary">
            Turn off the weekly review and delete the reviews and the notes of this book? This does not recall data
            already sent.
          </p>
          <div className="flex gap-2">
            <Button size="sm" variant="secondary" disabled={saving} onClick={() => void save(false, true)}>
              Delete reviews and notes
            </Button>
            <Button size="sm" variant="secondary" disabled={saving} onClick={() => setConfirming(false)}>
              Cancel
            </Button>
          </div>
        </div>
      ) : (
        <Button size="sm" variant="secondary" disabled={!settings || saving} onClick={() => setConfirming(true)}>
          Turn off and delete reviews
        </Button>
      )}
    </section>
  );
}

/**
 * The notes that each weekly review sends to the model. An editor can add,
 * edit and delete a note. The component renders read-only for a viewer, but
 * the settings page does not show it to a viewer (`BookFeaturesSettings`
 * hides the Features section).
 */
function ReviewNotes({ bookId }: { bookId: string }) {
  const { canWrite } = useBookRole();
  const confirm = useConfirm();
  const [notes, setNotes] = useState<WeeklyReviewNote[] | null>(null);
  // Today in the app's zone, from the list. Undefined before the first read.
  const [today, setToday] = useState<string | undefined>(undefined);
  // A read error and an action error are separate: a later read must not
  // hide that an action failed.
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const headingId = useId();
  const addFormId = useId();
  const addButton = useRef<HTMLButtonElement>(null);
  // True when the open form (add or edit; only one is open) holds a change.
  const draftDirty = useRef(false);
  const setDraftDirty = useCallback((dirty: boolean) => {
    draftDirty.current = dirty;
  }, []);
  /** Runs `then`, after a confirmation when the open form holds a change. */
  const leaveDraft = (then: () => void) => {
    if (!draftDirty.current) then();
    else void confirm(DISCARD_NOTE_CHANGES).then((discard) => discard && then());
  };
  const url = `/api/b/${bookId}/weekly-review/notes`;
  // Only the newest read may publish a list or an error. During a write
  // the final reload replaces any focus refresh that would see old data.
  const version = useRef(0);
  const writing = useRef(false);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    if (writing.current) return;
    const started = ++version.current;
    try {
      const value = await apiGet<{ notes: WeeklyReviewNote[]; today: string }>(url, { cache: "no-store" });
      if (version.current !== started) return;
      if (!Array.isArray(value.notes)) throw new Error("Invalid review notes response");
      setNotes(value.notes);
      setToday(value.today);
      setEditingId(id => value.notes.some(note => note.id === id) ? id : null);
      setLoadError(null);
    } catch {
      if (version.current === started) setLoadError("Could not load the review notes.");
    }
  }, [url]);

  useEffect(() => {
    const invalidate = () => { version.current++; };
    void load();
    const onFocus = () => void load();
    window.addEventListener("focus", onFocus);
    return () => {
      invalidate();
      window.removeEventListener("focus", onFocus);
    };
  }, [load]);

  async function change<T>(request: () => Promise<T>, apply: (answer: T) => void, failure: string) {
    if (writing.current) return false;
    const started = ++version.current;
    writing.current = true;
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const answer = await request();
      notifyWeeklyReviewSettings(bookId);
      if (version.current !== started) return false;
      apply(answer);
      return true;
    } catch (err) {
      if (version.current === started) setError(toMessage(err, failure));
      return false;
    } finally {
      writing.current = false;
      setBusy(false);
      if (version.current === started) void load();
    }
  }

  function closeAdd() {
    setAdding(false);
    addButton.current?.focus();
  }

  const addNote = (text: string, appliesUntil: string | null) =>
    change(
      () => apiFetch<{ note: WeeklyReviewNote }>(url, { method: "POST", body: { text, appliesUntil } }),
      ({ note }) => {
        setNotes((current) => [...(current ?? []), note]);
        setMessage("Note added.");
        closeAdd();
      },
      "Could not add the note."
    );

  const editNote = (id: number, text: string, appliesUntil: string | null) =>
    change(
      () => apiFetch<WeeklyReviewNote>(`${url}/${id}`, { method: "PATCH", body: { text, appliesUntil } }),
      (saved) => {
        setNotes((current) => current?.map((note) => (note.id === id ? saved : note)) ?? null);
        setEditingId(null);
        setMessage("Note saved.");
      },
      "Could not save the note."
    );

  async function deleteNote(note: WeeklyReviewNote) {
    const confirmed = await confirm({
      title: "Delete note?",
      body: `Delete the note "${note.text}"? Later reviews do not get it.`,
      confirmLabel: "Delete note",
    });
    if (!confirmed) return;
    await change(
      () => apiFetch(`${url}/${note.id}`, { method: "DELETE" }),
      () => {
        setNotes((current) => current?.filter((other) => other.id !== note.id) ?? null);
        if (editingId === note.id) setEditingId(null);
        setMessage("Note deleted.");
        // The row of the note is gone: put the focus on "Add note".
        addButton.current?.focus();
      },
      "Could not delete the note."
    );
  }

  return (
    <div className="space-y-2">
      <h4 id={headingId} className="text-sm font-medium text-fg">
        Review notes
      </h4>
      <p className="text-xs text-fg-secondary">
        Each review gets the unexpired notes. Tell the review why an item is correct, so that it does not flag it again.
      </p>
      {!notes && !loadError && <p className="text-xs text-fg-tertiary">Loading notes…</p>}
      {notes && notes.length === 0 && <p className="text-xs text-fg-tertiary">No notes yet.</p>}
      {notes && notes.length > 0 && (
        <ul aria-labelledby={headingId} className="space-y-3 text-sm">
          {notes.map((note) => (
            <NoteRow
              key={note.id}
              note={note}
              canWrite={canWrite}
              busy={busy}
              editing={editingId === note.id}
              today={today}
              onDirtyChange={setDraftDirty}
              onLeaveDraft={leaveDraft}
              onEdit={() => {
                setError(null);
                setMessage(null);
                setAdding(false);
                setEditingId(note.id);
              }}
              onCloseEdit={() => setEditingId(null)}
              onSave={(text, appliesUntil) => editNote(note.id, text, appliesUntil)}
              onDelete={() => void deleteNote(note)}
            />
          ))}
        </ul>
      )}
      {canWrite && (
        <div>
          <Button
            ref={addButton}
            size="sm"
            variant="secondary"
            aria-disabled={busy}
            aria-expanded={adding}
            aria-controls={adding ? addFormId : undefined}
            onClick={() => {
              if (busy) return;
              // An open add or edit form may hold a draft.
              leaveDraft(() => {
                setError(null);
                setMessage(null);
                if (adding) {
                  closeAdd();
                } else {
                  setEditingId(null);
                  setAdding(true);
                }
              });
            }}
          >
            Add note
          </Button>
          {adding && (
            <WeeklyReviewNoteForm
              id={addFormId}
              label="New note"
              today={today}
              onSave={addNote}
              onCancel={closeAdd}
              onDirtyChange={setDraftDirty}
            />
          )}
        </div>
      )}
      {message && (
        <p role="status" className="text-xs text-fg-secondary">
          {message}
        </p>
      )}
      {(error ?? loadError) && (
        <p role="alert" className="text-xs text-fg-danger">
          {error ?? loadError}
        </p>
      )}
    </div>
  );
}

/** One note. Edit and Delete are described by the text of the note. */
function NoteRow({
  note,
  canWrite,
  editing,
  busy,
  today,
  onDirtyChange,
  onLeaveDraft,
  onEdit,
  onCloseEdit,
  onSave,
  onDelete,
}: {
  note: WeeklyReviewNote;
  canWrite: boolean;
  editing: boolean;
  busy: boolean;
  today: string | undefined;
  onDirtyChange: (dirty: boolean) => void;
  onLeaveDraft: (then: () => void) => void;
  onEdit: () => void;
  onCloseEdit: () => void;
  onSave: (text: string, appliesUntil: string | null) => Promise<boolean>;
  onDelete: () => void;
}) {
  const textId = useId();
  const formId = useId();
  const editButton = useRef<HTMLButtonElement>(null);

  function closeEdit() {
    onCloseEdit();
    editButton.current?.focus();
  }

  return (
    <li>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p id={textId} className="text-fg whitespace-pre-wrap wrap-anywhere">
            {note.text}
          </p>
          <p className="text-xs text-fg-tertiary">
            {note.appliesUntil ? `Applies until ${formatDate(note.appliesUntil)}` : "No end date"}
            {note.expired && <span className="text-fg-danger"> · expired</span>}
          </p>
          {note.source && <p className="text-xs text-fg-tertiary">From the alert: {note.source.title}</p>}
        </div>
        {canWrite && (
          <div className="flex shrink-0 gap-3 whitespace-nowrap">
            <button
              ref={editButton}
              type="button"
              aria-disabled={busy}
              aria-describedby={textId}
              aria-expanded={editing}
              aria-controls={editing ? formId : undefined}
              className="text-xs text-fg-tertiary hover:text-fg"
              onClick={() => {
                if (!busy) onLeaveDraft(() => (editing ? closeEdit() : onEdit()));
              }}
            >
              Edit
            </button>
            <button
              type="button"
              aria-disabled={busy}
              aria-describedby={textId}
              className="text-xs text-fg-tertiary hover:text-fg"
              onClick={() => { if (!busy) onDelete(); }}
            >
              Delete
            </button>
          </div>
        )}
      </div>
      {canWrite && editing && (
        <WeeklyReviewNoteForm
          id={formId}
          label="Edit note"
          today={today}
          onDirtyChange={onDirtyChange}
          initialText={note.text}
          initialAppliesUntil={note.appliesUntil}
          onSave={async (text, appliesUntil) => {
            const saved = await onSave(text, appliesUntil);
            if (saved) editButton.current?.focus();
            return saved;
          }}
          onCancel={closeEdit}
        />
      )}
    </li>
  );
}
