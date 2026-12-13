"use client";

import { useCallback, useId, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { ErrorMark } from "@/components/ui/FieldError";

/**
 * The error of a form or a panel: a failed submit, a failed load. It is a
 * `role="alert"` that mounts with its message, so a screen reader says the
 * message at once. Clear the message when the next submit starts: the
 * element then mounts again, and the same message is said again.
 */
export function FormError({ message, id, className }: { message: string | null | undefined; id?: string; className?: string }) {
  if (!message) return null;
  return (
    <div
      id={id}
      role="alert"
      className={cn(
        "flex items-start gap-2 bg-danger-subtle border border-border text-fg-danger px-4 py-3 rounded-lg text-sm",
        className
      )}
    >
      <ErrorMark />
      <span>{message}</span>
    </div>
  );
}

/**
 * The error state of a form with one error block (`FormError`). `show()`
 * sets the message. When the message is about one field, `show()` also
 * marks that field invalid, names the message in its `aria-describedby`,
 * and moves the focus to it. The mark stays until `changed(field)`; the
 * message stays until the next `show()` or `clear()`.
 *
 * Give `props` to `FormError`, and `field(name)` to the `Input`,
 * `Select` or `Textarea` of each field that a check can name.
 */
export function useFormError<Field extends string>() {
  const id = useId();
  const [error, setError] = useState<{ message: string; field: Field | null }>({ message: "", field: null });
  const elements = useRef(new Map<Field, HTMLElement>());

  // Stable, so that an effect can name them in its dependencies.
  const show = useCallback((message: string, field?: Field) => {
    setError({ message, field: field ?? null });
    if (field) elements.current.get(field)?.focus();
  }, []);
  const clear = useCallback(() => setError({ message: "", field: null }), []);
  const changed = useCallback(
    (field: Field) => setError((current) => (current.field === field ? { ...current, field: null } : current)),
    []
  );
  const field = (name: Field) => {
    const marked = error.field === name;
    return {
      ref: (element: HTMLElement | null) => {
        if (element) elements.current.set(name, element);
        else elements.current.delete(name);
      },
      "aria-invalid": marked || undefined,
      "aria-describedby": marked ? id : undefined,
    };
  };

  return { message: error.message, show, clear, changed, field, props: { id, message: error.message } };
}
