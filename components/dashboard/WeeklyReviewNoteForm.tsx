"use client";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { useConfirm } from "@/components/ui/ConfirmProvider";
import { isImeComposing } from "@/lib/ime";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Textarea } from "@/components/ui/Textarea";
import { localToday } from "@/lib/features";
import { NOTE_MAX_LENGTH } from "@/lib/weekly-review";

/**
 * The form of a weekly review note: the text and an optional last date. The
 * dashboard card and the book settings use it. It opens with the focus in the
 * text. Escape closes it. On a failed save it stays open, with the text.
 */
export function WeeklyReviewNoteForm({
  id,
  label,
  initialText = "",
  initialAppliesUntil = null,
  onSave,
  onCancel,
}: {
  id?: string;
  /** The accessible name of the form. */
  label: string;
  initialText?: string;
  initialAppliesUntil?: string | null;
  /** Gets the trimmed text, and null for no date. Returns false on a failure. */
  onSave: (text: string, appliesUntil: string | null) => Promise<boolean>;
  onCancel: () => void;
}) {
  const confirm = useConfirm();
  const [text, setText] = useState(initialText);
  const [appliesUntil, setAppliesUntil] = useState(initialAppliesUntil ?? "");
  const [saving, setSaving] = useState(false);
  // A new date must be today or later. The stored date of an expired note is
  // past, and it must stay valid, so that the owner can still edit the text.
  const [minDate] = useState(() => {
    const today = localToday();
    return initialAppliesUntil && initialAppliesUntil < today ? initialAppliesUntil : today;
  });
  const textRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    textRef.current?.focus();
  }, []);

  async function cancel() {
    if (saving) return;
    const dirty = text !== initialText || appliesUntil !== (initialAppliesUntil ?? "");
    if (dirty && !(await confirm({
      title: "Discard changes?",
      body: "Your changes to this note will be lost.",
      confirmLabel: "Discard",
    }))) return;
    onCancel();
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    const trimmed = text.trim();
    if (!trimmed || saving) return;
    setSaving(true);
    // On success the owner of the form closes it. On a failure it stays, with the text.
    if (!(await onSave(trimmed, appliesUntil || null))) setSaving(false);
  }

  return (
    <form
      id={id}
      aria-label={label}
      className="mt-2 space-y-2"
      onSubmit={(event) => void submit(event)}
      onKeyDown={(event) => {
        if (event.key === "Escape" && !isImeComposing(event)) {
          event.preventDefault();
          void cancel();
        }
      }}
    >
      <Textarea
        ref={textRef}
        label="Note for later reviews"
        disabled={saving}
        maxLength={NOTE_MAX_LENGTH}
        value={text}
        onChange={(event) => setText(event.target.value)}
      />
      <div className="flex flex-wrap items-end gap-2">
        <div className="w-44">
          <Input
            type="date"
            disabled={saving}
            label="Applies until"
            min={minDate}
            value={appliesUntil}
            onChange={(event) => setAppliesUntil(event.target.value)}
          />
        </div>
        <Button type="submit" size="sm" disabled={saving || text.trim() === ""}>
          Save
        </Button>
        <Button type="button" size="sm" variant="secondary" disabled={saving} onClick={() => void cancel()}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
