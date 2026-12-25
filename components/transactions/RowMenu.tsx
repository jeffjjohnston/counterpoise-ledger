"use client";

import { useEffect, useImperativeHandle, useRef, useState, type Ref } from "react";
import { cn } from "@/lib/utils";
import type { DisplayTransaction } from "@/types";

// Geometry for the row actions menu. The estimate constants mirror the menu's
// Tailwind classes (py-1 container, px-3 py-1.5 text-sm items, my-1 separator)
// closely enough to keep the menu on-screen; pixel-perfection isn't required.
const ROW_MENU_MARGIN = 8;
const ROW_MENU_GAP = 4;
const ROW_MENU_ITEM_HEIGHT = 32;
const ROW_MENU_VERTICAL_PADDING = 8;
const ROW_MENU_SEPARATOR_HEIGHT = 9;
const ROW_MENU_WIDTH = 200;

function estimateRowMenuHeight(itemCount: number, hasSeparator: boolean): number {
  return (
    ROW_MENU_VERTICAL_PADDING +
    itemCount * ROW_MENU_ITEM_HEIGHT +
    (hasSeparator ? ROW_MENU_SEPARATOR_HEIGHT : 0)
  );
}

/**
 * Clamp the row actions menu so it stays fully within the viewport on both axes.
 * Anchored below and right-aligned to the trigger, then pulled in from any edge.
 * Exported for unit testing (jsdom can't measure real layout geometry).
 */
export function computeRowMenuPosition({
  triggerRect,
  menuWidth,
  menuHeight,
  viewportWidth,
  viewportHeight,
}: {
  triggerRect: { right: number; bottom: number };
  menuWidth: number;
  menuHeight: number;
  viewportWidth: number;
  viewportHeight: number;
}): { x: number; y: number } {
  const x = Math.max(
    ROW_MENU_MARGIN,
    Math.min(
      triggerRect.right - menuWidth,
      viewportWidth - menuWidth - ROW_MENU_MARGIN
    )
  );
  const y = Math.max(
    ROW_MENU_MARGIN,
    Math.min(
      triggerRect.bottom + ROW_MENU_GAP,
      viewportHeight - menuHeight - ROW_MENU_MARGIN
    )
  );
  return { x, y };
}

export interface GoToAccount {
  accountId: number;
  accountName: string;
}

/** The ways to open the row menu. The register gets them through a ref. */
export interface RowMenuHandle {
  /** Open under a trigger (the ⋯ button, or the row for Shift+F10). */
  openAt: (rect: DOMRect, transaction: DisplayTransaction, opener?: HTMLElement) => void;
  /** Open at the mouse pointer (a right-click on the row). */
  openAtPoint: (x: number, y: number, transaction: DisplayTransaction) => void;
}

interface RowMenuProps {
  ref: Ref<RowMenuHandle>;
  getGoToAccounts: (transaction: DisplayTransaction) => GoToAccount[];
  hasRowMenuActions: (transaction: DisplayTransaction) => boolean;
  onNavigateToAccount?: (accountId: number, transactionId: number) => void;
  onNavigateToPayee?: (payeeId: number) => void;
  onToggleReconciled?: (transactionId: number, isReconciled: boolean) => void;
  onMoveToNextBusinessDay?: (transactionId: number) => void;
}

interface OpenMenu {
  x: number;
  y: number;
  transaction: DisplayTransaction;
}

/**
 * The actions menu of a register row, opened by a right-click, the ⋯ trigger
 * or the keyboard. It keeps its open state and its position itself, so to
 * open or close it renders only the menu, not the rows of the register.
 */
export function RowMenu({
  ref,
  getGoToAccounts,
  hasRowMenuActions,
  onNavigateToAccount,
  onNavigateToPayee,
  onToggleReconciled,
  onMoveToNextBusinessDay,
}: RowMenuProps) {
  const [menu, setMenu] = useState<OpenMenu | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  // The element that had the focus when the menu opened, to give the focus
  // back when it closes.
  const openerRef = useRef<HTMLElement | null>(null);

  useImperativeHandle(
    ref,
    () => {
      // A menu that renders nothing would leave open state behind: the
      // document listeners stay on, and a click outside cannot close it,
      // because the menu ref is empty. Thus a row with no action opens no menu.
      const canOpen = (transaction: DisplayTransaction) =>
        !transaction.isProjected && !transaction.isPlaidPending && hasRowMenuActions(transaction);
      return {
        openAt(rect, transaction, opener) {
          if (!canOpen(transaction)) return;
          if (opener) openerRef.current = opener;
          // The height of the menu changes with the number of go-to actions,
          // so estimate it to know how far up to pull it near the bottom edge.
          const goToCount =
            (onNavigateToAccount ? getGoToAccounts(transaction).length : 0) +
            (onNavigateToPayee && transaction.payee ? 1 : 0);
          const reconcileCount = onToggleReconciled ? 1 : 0;
          const moveDateCount = onMoveToNextBusinessDay && !transaction.isReconciled ? 1 : 0;
          const menuHeight = estimateRowMenuHeight(
            goToCount + reconcileCount + moveDateCount,
            goToCount > 0 && reconcileCount + moveDateCount > 0
          );
          const { x, y } = computeRowMenuPosition({
            triggerRect: rect,
            menuWidth: ROW_MENU_WIDTH,
            menuHeight,
            viewportWidth: typeof window !== "undefined" ? window.innerWidth : 1024,
            viewportHeight: typeof window !== "undefined" ? window.innerHeight : 768,
          });
          window.getSelection()?.removeAllRanges();
          setMenu({ x, y, transaction });
        },
        openAtPoint(x, y, transaction) {
          if (!canOpen(transaction)) return;
          window.getSelection()?.removeAllRanges();
          setMenu({ x, y, transaction });
        },
      };
    },
    [getGoToAccounts, hasRowMenuActions, onNavigateToAccount, onNavigateToPayee, onToggleReconciled, onMoveToNextBusinessDay]
  );

  // The ⋯ trigger that opened the menu says so with aria-expanded. The rows do
  // not render when the menu opens or closes, so the attribute is set here, on
  // the element. A ⋯ press on another row while the menu is open moves the
  // menu without closing it, so the previous trigger is set back first. The
  // row itself (Shift+F10) has no aria-haspopup and gets no attribute.
  const expandedRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const opener = openerRef.current;
    const trigger = menu && opener?.hasAttribute("aria-haspopup") ? opener : null;
    if (expandedRef.current && expandedRef.current !== trigger) {
      expandedRef.current.setAttribute("aria-expanded", "false");
    }
    trigger?.setAttribute("aria-expanded", "true");
    expandedRef.current = trigger;
  }, [menu]);

  // The menu takes the focus when it opens, and gives it back when it closes.
  useEffect(() => {
    if (menu) {
      if (!openerRef.current && document.activeElement instanceof HTMLElement) {
        openerRef.current = document.activeElement;
      }
      menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
      return;
    }
    const opener = openerRef.current;
    openerRef.current = null;
    // Only when the focus has nowhere else to be: a menu item that went to
    // another page, or a click elsewhere, moved it on already.
    if (opener?.isConnected && (document.activeElement === document.body || document.activeElement === null)) {
      opener.focus();
    }
  }, [menu]);

  useEffect(() => {
    if (!menu) return;
    const handleClick = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenu(null);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenu(null);
    };
    document.addEventListener("mousedown", handleClick);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleClick);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [menu]);

  const handleMenuKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const items = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]'));
    const index = items.indexOf(document.activeElement as HTMLElement);
    let next: number | null = null;
    if (e.key === "ArrowDown") next = (index + 1) % items.length;
    else if (e.key === "ArrowUp") next = (index - 1 + items.length) % items.length;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = items.length - 1;
    else if (e.key === "Tab") {
      e.preventDefault();
      setMenu(null);
      return;
    }
    if (next === null) return;
    e.preventDefault();
    items[next]?.focus();
  };

  if (!menu) return null;
  const { transaction } = menu;
  // Only render actions whose handlers are actually wired — a no-op item that
  // just closes the menu reads as broken. If nothing is actionable, render
  // nothing rather than an empty floating box.
  const goToAccounts = onNavigateToAccount ? getGoToAccounts(transaction) : [];
  const showGoToAccounts = goToAccounts.length > 0;
  const payee = onNavigateToPayee ? transaction.payee : null;
  const showGoTo = showGoToAccounts || !!payee;
  const showReconcile = !!onToggleReconciled;
  // Only for unreconciled transactions — a reconciled date is the cleared date
  // and shouldn't be nudged. Handles scheduled ACH payments that miss their day.
  const showMoveDate = !!onMoveToNextBusinessDay && !transaction.isReconciled;
  if (!showGoTo && !showReconcile && !showMoveDate) return null;
  const itemClass =
    "flex w-full items-center gap-2 px-3 py-1.5 text-sm text-fg-secondary hover:bg-surface-tertiary";
  return (
    <div
      ref={menuRef}
      role="menu"
      aria-label="Transaction actions"
      onKeyDown={handleMenuKeyDown}
      className="fixed z-50 min-w-[160px] rounded-md border border-border bg-surface-elevated py-1 shadow-lg"
      style={{ top: menu.y, left: menu.x }}
    >
      {showGoToAccounts &&
        goToAccounts.map((account) => (
          <button
            key={`goto-${account.accountId}`}
            type="button"
            role="menuitem"
            tabIndex={-1}
            className={itemClass}
            onClick={() => {
              onNavigateToAccount!(account.accountId, transaction.id);
              setMenu(null);
            }}
          >
            Go to {account.accountName}
          </button>
        ))}
      {payee && (
        <button
          type="button"
          role="menuitem"
          tabIndex={-1}
          className={itemClass}
          onClick={() => {
            onNavigateToPayee!(payee.id);
            setMenu(null);
          }}
        >
          Go to payee {payee.name}
        </button>
      )}
      {showGoTo && (showReconcile || showMoveDate) && (
        <div className="my-1 border-t border-border-secondary" />
      )}
      {showReconcile && (
        <button
          type="button"
          role="menuitem"
          tabIndex={-1}
          className={itemClass}
          onClick={() => {
            onToggleReconciled!(transaction.id, !transaction.isReconciled);
            setMenu(null);
          }}
        >
          <span
            className={cn(
              "inline-block h-2.5 w-2.5 rounded-full shrink-0",
              transaction.isReconciled ? "border border-border bg-surface" : "bg-fg-success"
            )}
          />
          {transaction.isReconciled ? "Unreconciled" : "Reconciled"}
        </button>
      )}
      {showMoveDate && (
        <button
          type="button"
          role="menuitem"
          tabIndex={-1}
          className={itemClass}
          onClick={() => {
            onMoveToNextBusinessDay!(transaction.id);
            setMenu(null);
          }}
        >
          Move to next business day
        </button>
      )}
    </div>
  );
}
