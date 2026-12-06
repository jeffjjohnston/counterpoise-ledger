"use client";

import { createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";

interface ModalProps {
  isOpen: boolean;
  onClose: () => void;
  title: string;
  children: React.ReactNode;
  size?: "sm" | "md" | "lg" | "xl";
  /**
   * Ask before Escape, a click on the backdrop or the close button closes a
   * modal in which the user has typed or changed a field. An editor passes
   * it; its own Cancel button still closes at once.
   */
  confirmDiscard?: boolean;
  /**
   * Where focus goes when the modal opens: its first field ("first", the
   * default), or the dialog itself ("dialog"), for a modal that works by
   * keys of its own (the reconciliation queue).
   */
  initialFocus?: "first" | "dialog";
}

type OpenModal = {
  overlay: React.RefObject<HTMLDivElement | null>;
  close: () => void;
};

/**
 * Every Modal currently open, in the order they opened.
 *
 * Modals nest: PlaidBanner's unlink confirmation renders inside
 * TransactionForm, which the transactions page renders inside a Modal of its
 * own. Two things have to be decided across the whole set rather than per
 * instance — which one Escape closes, and when page scroll is safe to unlock —
 * so the set lives at module scope.
 */
const openModals: OpenModal[] = [];

/**
 * The modal Escape belongs to: the innermost one, and among equals the one
 * that opened last.
 *
 * A modal whose overlay contains another open overlay is a parent, never the
 * target. That test settles nesting on its own, without depending on effect
 * ordering — React runs a child's effect before its parent's, so registration
 * order alone would hand Escape to the wrong one when both open in the same
 * commit. Order still decides between two modals that do not contain each
 * other.
 */
function topmostModal(): OpenModal | null {
  const innermost = openModals.filter(
    (candidate) =>
      !openModals.some(
        (other) =>
          other !== candidate &&
          candidate.overlay.current !== null &&
          other.overlay.current !== null &&
          candidate.overlay.current.contains(other.overlay.current)
      )
  );

  return innermost.at(-1) ?? null;
}

/**
 * True while any Modal is open. The keyboard shortcuts stand down then: a
 * key meant for the page must not change the page under an open editor.
 */
export function isModalOpen(): boolean {
  return openModals.length > 0;
}

/**
 * Marks the open Modal as changed. A control that sets its value without a
 * DOM input or change event (an autocomplete's option, a date picker's day)
 * calls it, so `confirmDiscard` sees that change too. Outside a Modal it
 * does nothing.
 */
const ModalTouchContext = createContext<(() => void) | null>(null);

export function useMarkModalTouched(): () => void {
  const mark = useContext(ModalTouchContext);
  return useCallback(() => mark?.(), [mark]);
}

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function focusables(root: HTMLElement): HTMLElement[] {
  // Not by layout: an element that a `hidden` or `inert` ancestor hides is
  // out. (A layout test would also drop every element in a test DOM.)
  // `:disabled` also covers a control that a disabled fieldset turns off.
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
    (element) =>
      !element.matches(":disabled") &&
      !element.closest("[hidden], [inert], [aria-hidden='true']")
  );
}

export function Modal({
  isOpen,
  onClose,
  title,
  children,
  size = "md",
  confirmDiscard = false,
  initialFocus = "first",
}: ModalProps) {
  const overlayRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  // Whether the user has typed or changed a field since the modal opened.
  const touchedRef = useRef(false);
  const [askingToDiscard, setAskingToDiscard] = useState(false);
  // Where focus was when the discard prompt opened, to go back to.
  const focusBeforePromptRef = useRef<HTMLElement | null>(null);
  const markTouched = useCallback(() => {
    touchedRef.current = true;
  }, []);
  const confirmDiscardRef = useRef(confirmDiscard);
  const initialFocusRef = useRef(initialFocus);
  // The refs change in a layout effect, in the same commit as the screen. A
  // passive effect runs later, so an Escape that comes between the two would
  // use the props of the render before.
  useLayoutEffect(() => {
    confirmDiscardRef.current = confirmDiscard;
  }, [confirmDiscard]);

  // Read through a ref so the registration effect depends on `isOpen` alone.
  // A parent that re-renders with a fresh onClose would otherwise re-register
  // itself and jump ahead of the confirmation open on top of it.
  const onCloseRef = useRef(onClose);
  useLayoutEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  // Escape, the backdrop and the close button come here; a modal with
  // changes asks first.
  const requestCloseRef = useRef(() => {
    if (confirmDiscardRef.current && touchedRef.current) {
      focusBeforePromptRef.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setAskingToDiscard(true);
      return;
    }
    onCloseRef.current();
  });

  useEffect(() => {
    if (!isOpen) return;
    touchedRef.current = false;
    setAskingToDiscard(false);

    // Focus moves into the dialog, and back to where it was when it closes.
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const dialog = dialogRef.current;
    if (dialog && !dialog.contains(document.activeElement)) {
      const body = dialog.querySelector<HTMLElement>("[data-modal-body]");
      const first =
        initialFocusRef.current === "first" && body ? focusables(body)[0] : undefined;
      first?.focus();
      // A control that cannot take focus leaves it outside: then the dialog.
      if (!dialog.contains(document.activeElement)) dialog.focus();
    }

    const entry: OpenModal = {
      overlay: overlayRef,
      close: () => requestCloseRef.current(),
    };
    openModals.push(entry);
    document.body.style.overflow = "hidden";

    const handleEscape = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (topmostModal() !== entry) return;
      e.stopPropagation();
      entry.close();
    };

    document.addEventListener("keydown", handleEscape);

    return () => {
      document.removeEventListener("keydown", handleEscape);
      const index = openModals.indexOf(entry);
      if (index !== -1) openModals.splice(index, 1);
      // The page behind a still-open modal must not start scrolling again.
      if (openModals.length === 0) {
        document.body.style.overflow = "";
      }
      if (previous?.isConnected) previous.focus();
    };
  }, [isOpen]);

  // Tab and Shift+Tab stay inside the dialog.
  const trapTab = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Tab" || !dialogRef.current) return;
    const items = focusables(dialogRef.current);
    if (items.length === 0) {
      event.preventDefault();
      return;
    }
    const first = items[0];
    const last = items[items.length - 1];
    if (event.shiftKey && (document.activeElement === first || document.activeElement === dialogRef.current)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  };

  if (!isOpen) return null;

  return (
    <div
      ref={overlayRef}
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/60 backdrop-blur-xs"
      onClick={(e) => {
        if (e.target === overlayRef.current) {
          requestCloseRef.current();
        }
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onKeyDown={trapTab}
        onInputCapture={() => {
          touchedRef.current = true;
        }}
        onChangeCapture={() => {
          touchedRef.current = true;
        }}
        // A button in the body can change the form with no input event
        // (swap the accounts, remove a split). Each click on one counts as
        // a change, unless the button says `data-modal-neutral`: a prompt
        // too many costs a click, a lost edit costs the edit.
        onClickCapture={(event) => {
          const button = (event.target as HTMLElement).closest("button");
          if (
            button &&
            button.closest("[data-modal-body]") &&
            !button.hasAttribute("data-modal-neutral")
          ) {
            touchedRef.current = true;
          }
        }}
        className={cn(
          "outline-none",
          "bg-surface-elevated shadow-xl max-h-[85vh] sm:max-h-[90vh] overflow-auto animate-modal-enter",
          "w-full rounded-t-xl sm:rounded-lg sm:mx-4",
          {
            "sm:max-w-sm": size === "sm",
            "sm:max-w-lg": size === "md",
            "sm:max-w-2xl": size === "lg",
            "sm:max-w-5xl": size === "xl",
          }
        )}
      >
        <div className="flex items-center justify-between px-4 sm:px-6 py-4 border-b border-border">
          <h2 id={titleId} className="text-lg font-semibold text-fg">{title}</h2>
          <button
            type="button"
            onClick={() => requestCloseRef.current()}
            aria-label="Close dialog"
            className="text-fg-tertiary hover:text-fg-secondary transition-colors"
          >
            <svg
              aria-hidden="true"
              className="w-5 h-5"
              fill="none"
              stroke="currentColor"
              viewBox="0 0 24 24"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M6 18L18 6M6 6l12 12"
              />
            </svg>
          </button>
        </div>
        {askingToDiscard && (
          <div
            role="alertdialog"
            aria-label="Discard changes?"
            className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-surface-tertiary px-4 py-3 text-sm text-fg sm:px-6"
          >
            <span>You have changes that are not saved. Discard them?</span>
            <span className="flex gap-2">
              <button
                type="button"
                autoFocus
                onClick={() => {
                  setAskingToDiscard(false);
                  // Back to the field that was being edited, else the dialog.
                  const back = focusBeforePromptRef.current;
                  if (back?.isConnected && dialogRef.current?.contains(back)) back.focus();
                  else dialogRef.current?.focus();
                }}
                className="rounded-md px-3 py-1.5 font-medium text-fg-secondary hover:bg-surface"
              >
                Keep editing
              </button>
              <button
                type="button"
                onClick={() => {
                  setAskingToDiscard(false);
                  onCloseRef.current();
                }}
                className="rounded-md bg-red-600 px-3 py-1.5 font-medium text-white hover:bg-red-700"
              >
                Discard
              </button>
            </span>
          </div>
        )}
        <ModalTouchContext.Provider value={markTouched}>
          <div data-modal-body className="p-4 sm:p-6">
            {children}
          </div>
        </ModalTouchContext.Provider>
      </div>
    </div>
  );
}
