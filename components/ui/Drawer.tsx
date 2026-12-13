"use client";

import { ToastHost } from "./ToastHost";

import { useLayoutEffect, useRef, type ReactNode } from "react";
import { cn } from "@/lib/utils";

interface DrawerProps {
  open: boolean;
  onClose: () => void;
  /** The accessible name of the drawer, such as "Menu". */
  label: string;
  /** The name of the close button. */
  closeLabel: string;
  /** The classes of the panel: its side, width, border and animation. */
  panelClassName: string;
  children: ReactNode;
}

let openDrawers = 0;

/**
 * True while a Drawer is open. The keyboard shortcuts stand down then, as
 * they do for a Modal: the page is inert, and a shortcut would open or
 * change something that the user cannot reach.
 */
export function isDrawerOpen(): boolean {
  return openDrawers > 0;
}

/**
 * A panel that slides in from a side of the screen, on the phone layout. It
 * is a native modal dialog: `showModal()` makes the page behind it inert,
 * moves the focus into the panel, keeps Tab in it, closes on Escape and
 * gives the focus back to the control that opened it.
 *
 * The dialog fills the screen and is transparent. The scrim and the panel
 * are its children, so a press on the scrim is a press in the dialog and the
 * handler there closes it. The panel starts below the top bar.
 *
 * The caller closes the drawer when the layout is no longer the phone
 * layout. Do not hide an open drawer with a breakpoint class: the page stays
 * inert behind a dialog that nobody can see.
 */
export function Drawer({ open, onClose, label, closeLabel, panelClassName, children }: DrawerProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);

  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!open || !dialog) return;
    dialog.showModal();
    openDrawers += 1;
    // showModal() gives the focus to the first focusable element. A panel
    // that scrolls is focusable itself in some browsers, and it is before
    // the close button, so the focus is set here.
    closeRef.current?.focus();
    const { overflow } = document.body.style;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = overflow;
      openDrawers -= 1;
      dialog.close();
    };
  }, [open]);

  // The <dialog> stays in the document while the drawer is closed, and only
  // its content mounts and unmounts. close() must run on a dialog that is in
  // the document: only then does the browser give the focus back to the
  // opener. A closed dialog has no box.
  return (
    <dialog
      ref={ref}
      aria-label={label}
      // Escape. The state of the caller is the one source: the dialog closes
      // when the caller unmounts it.
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      className="fixed inset-0 m-0 h-dvh max-h-none w-screen max-w-none overflow-hidden border-0 bg-transparent p-0 text-fg backdrop:bg-transparent"
    >
      {open && (
        <>
          {/* The scrim is not a control: the close button is the keyboard path. */}
          <div className="fixed inset-0 bg-black/40" aria-hidden="true" onClick={onClose} />
          <div className={cn("fixed top-[calc(3.5rem+env(safe-area-inset-top))] bottom-0 pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)] overflow-y-auto bg-surface shadow-xl", panelClassName)}>
            {/* The first control, so it gets the focus when the drawer opens. It
                shows only for a keyboard user. On a touch screen, a screen
                reader finds it and the scrim closes the drawer for the others. */}
            <button
              ref={closeRef}
              type="button"
              onClick={onClose}
              className="sr-only focus-visible:not-sr-only focus-visible:m-2 focus-visible:block focus-visible:rounded-md focus-visible:px-3 focus-visible:py-1.5 focus-visible:text-sm focus-visible:font-medium focus-visible:text-fg-secondary"
            >
              {closeLabel}
            </button>
            {children}
          </div>
          <ToastHost />
        </>
      )}
    </dialog>
  );
}
