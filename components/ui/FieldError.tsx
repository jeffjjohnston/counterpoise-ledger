"use client";

import { useId } from "react";
import { cn } from "@/lib/utils";

/**
 * The mark of an error that is not a color: an icon, and the words "Error:"
 * for a screen reader. A user who cannot see the red still sees the icon.
 */
export function ErrorMark() {
  return (
    <>
      <svg
        aria-hidden="true"
        className="mt-0.5 h-4 w-4 shrink-0"
        fill="none"
        stroke="currentColor"
        strokeWidth={2}
        viewBox="0 0 24 24"
      >
        <path
          strokeLinecap="round"
          strokeLinejoin="round"
          d="M12 9v3.75m9-.75a9 9 0 11-18 0 9 9 0 0118 0zm-9 3.75h.008v.008H12v-.008z"
        />
      </svg>
      <span className="sr-only">Error:</span>{" "}
    </>
  );
}

type AriaInvalid = boolean | "true" | "false" | "grammar" | "spelling" | undefined;

/**
 * The error state of Input, Select and Textarea. The control is invalid
 * while `error` is set, or while the caller sets `aria-invalid` (a field
 * that a form marks without its own message). The error message gets an id,
 * and that id goes after the caller's `aria-describedby`: the caller's
 * description stays.
 */
export function useFieldError(
  error: string | undefined,
  ariaInvalid: AriaInvalid,
  ariaDescribedBy: string | undefined
) {
  const errorId = useId();
  const invalid = Boolean(error) || (ariaInvalid !== undefined && ariaInvalid !== false && ariaInvalid !== "false");
  const describedBy = [ariaDescribedBy, error ? errorId : null].filter(Boolean).join(" ") || undefined;
  return {
    invalid,
    controlProps: {
      "aria-invalid": error ? true : ariaInvalid,
      "aria-describedby": describedBy,
    },
    message: error ? <FieldError id={errorId} message={error} /> : null,
  };
}

/** The error message under a field. The field names it in aria-describedby. */
export function FieldError({ id, message, className }: { id: string; message: string; className?: string }) {
  return (
    <p id={id} className={cn("mt-1 flex items-start gap-1 text-sm text-fg-danger", className)}>
      <ErrorMark />
      <span>{message}</span>
    </p>
  );
}
