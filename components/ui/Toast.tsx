"use client";

import { useEffect, useState } from "react";
import { cn } from "@/lib/utils";

export type ToastVariant = "error" | "success";

/** A button in a toast, such as Undo. A click runs it and closes the toast. */
export interface ToastAction {
  label: string;
  onAction: () => void;
}

interface ToastProps {
  message: string;
  action?: ToastAction;
  isVisible: boolean;
  onDismiss: () => void;
  duration?: number;
  variant?: ToastVariant;
}

export function Toast({
  message,
  action,
  isVisible,
  onDismiss,
  duration = 2000,
  variant = "success",
}: ToastProps) {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  useEffect(() => {
    if (!isVisible || variant === "error" || hovered || focused) return;
    const timer = setTimeout(onDismiss, duration);
    return () => clearTimeout(timer);
  }, [isVisible, onDismiss, duration, variant, hovered, focused]);

  return (
    // Positioning lives in ToastProvider's stack container, not here: a
    // `fixed` root would pile every stacked toast at the same spot.
    <div
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      className={cn(
        "transition-all duration-300",
        isVisible
          ? "opacity-100 translate-y-0"
          : "opacity-0 translate-y-2 pointer-events-none"
      )}
    >
      <div
        className={cn(
          "flex items-center gap-3 text-sm px-4 py-2 rounded-lg shadow-lg max-w-md wrap-break-word whitespace-pre-line",
          // bg-danger + text-fg-on-accent is this codebase's established pairing
          // for a solid danger surface — see app/page.tsx:505.
          variant === "error"
            ? "bg-danger text-fg-on-accent"
            : "bg-fg text-surface"
        )}
      >
        {action ? (
          <span className="flex items-center gap-3">
            <span>{message}</span>
            <button
              type="button"
              className="font-semibold underline underline-offset-2 hover:no-underline"
              onClick={() => {
                onDismiss();
                action.onAction();
              }}
            >
              {action.label}
            </button>
          </span>
        ) : (
          message
        )}
        {variant === "error" && (
          <button
            type="button"
            data-modal-neutral
            aria-label="Dismiss notification"
            onClick={onDismiss}
            className="shrink-0 size-7 rounded text-lg hover:underline"
          >
            ×
          </button>
        )}
      </div>
    </div>
  );
}
