"use client";

import { ToastHost } from "./ToastHost";

import { createContext, useCallback, useContext, useId, useLayoutEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { isImeComposing } from "@/lib/ime";
import { useBackdropDismiss } from "@/components/ui/useBackdropDismiss";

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
  overlay: React.RefObject<HTMLDialogElement | null>;
  close: () => void;
};

/**
 * Every Modal currently open, in the order they opened.
 *
 * Modals nest: PlaidBanner's unlink confirmation renders inside
 * TransactionForm, which the transactions page renders inside a Modal of its
 * own. Only the innermost modal should act on Escape.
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

/**
 * Calls `onTouch` for each pick that a control below it reports with
 * `useMarkModalTouched()`, and gives the pick to the enclosing Modal too.
 * A form that must know each change of the user (not only in a Modal) uses
 * it, together with an input and a change listener on its own element.
 */
export function TouchListener({ onTouch, children }: { onTouch: () => void; children: React.ReactNode }) {
  const outer = useContext(ModalTouchContext);
  const mark = useCallback(() => {
    outer?.();
    onTouch();
  }, [outer, onTouch]);
  return <ModalTouchContext.Provider value={mark}>{children}</ModalTouchContext.Provider>;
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

// An ancestor can be opened before its own effect runs. Remember the
// opener at the first showModal call, including across forced reopenings.
const openers = new WeakMap<HTMLDialogElement, Element | null>();

// Layout effects run child first. Enter the top layer outside-in even when
// an editor and its confirmation mount in the same commit.
function showInOrder(dialog: HTMLDialogElement) {
  const parent = dialog.parentElement?.closest<HTMLDialogElement>("dialog[data-modal]");
  if (parent && !parent.open) showInOrder(parent);
  if (!openers.has(dialog)) openers.set(dialog, document.activeElement);
  dialog.showModal();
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
  const dialogRef = useRef<HTMLDialogElement>(null);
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

  useLayoutEffect(() => {
    if (!isOpen) return;
    touchedRef.current = false;
    setAskingToDiscard(false);

    // A child may already have opened this dialog. Leave focus in the child.
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) {
      showInOrder(dialog);
      const body = dialog.querySelector<HTMLElement>("[data-modal-body]");
      const first =
        initialFocusRef.current === "first" && body ? focusables(body)[0] : undefined;
      first?.focus();
      // A control that cannot take focus leaves it outside: then the dialog.
      if (!first || !dialog.contains(document.activeElement)) dialog.focus();
    }

    const entry: OpenModal = {
      overlay: dialogRef,
      close: () => requestCloseRef.current(),
    };
    openModals.push(entry);

    const handleEscape = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      // A control in the modal used the key (an open list or calendar closed
      // on it), or the key cancels an IME composition. React handlers run at
      // the root container, before this listener on `document`.
      if (e.defaultPrevented || isImeComposing(e)) return;
      if (topmostModal() !== entry) return;
      e.preventDefault();
      e.stopPropagation();
      entry.close();
    };

    document.addEventListener("keydown", handleEscape);

    return () => {
      document.removeEventListener("keydown", handleEscape);
      const index = openModals.indexOf(entry);
      if (index !== -1) openModals.splice(index, 1);
      if (dialog) {
        // React may already have detached the dialog, in which case close()
        // will not return focus to the opener.
        const opener = openers.get(dialog);
        openers.delete(dialog);
        dialog.close();
        if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
      }
    };
  }, [isOpen]);

  const backdropProps = useBackdropDismiss(() => requestCloseRef.current());

  if (!isOpen) return null;

  return (
    <dialog
      ref={dialogRef}
      data-modal=""
      onClose={event => {
        // A repeated platform dismissal can bypass preventDefault. React
        // owns visibility, so keep a still-mounted editor and its draft alive.
        const dialog = event.currentTarget;
        if (event.target === dialog && dialog.isConnected && !dialog.open && dialogRef.current === dialog) {
          showInOrder(dialog);
        }
      }}
      aria-labelledby={titleId}
      onCancel={event => {
        event.preventDefault();
        event.stopPropagation();
        requestCloseRef.current();
      }}
      className="fixed inset-0 m-0 h-dvh max-h-none w-screen max-w-none items-end justify-center overflow-hidden border-0 bg-transparent p-0 text-fg outline-none open:flex backdrop:bg-black/60 backdrop:backdrop-blur-xs sm:items-center"
      {...backdropProps}
    >
      <div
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
          "bg-surface-elevated shadow-xl max-h-[85vh] sm:max-h-[90vh] overflow-auto overscroll-contain animate-modal-enter",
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
        <ToastHost />
      </div>
    </dialog>
  );
}
