"use client";

import { memo, useMemo, useState, useEffect, useCallback, useRef } from "react";
import { accountHierarchyNames, buildAccountHierarchyName, buildCategoryLabelMap, getEffectiveDate } from "@/lib/wasm-client";
import { toDateString } from "@/lib/wasm-client";
import { cn } from "@/lib/utils";
import { useIsMobile } from "@/hooks/useIsMobile";
import type { TransactionWithSplits, DisplayTransaction, AccountWithBalance } from "@/types";
import { Skeleton } from "@/components/ui/Skeleton";
import { LoadingRegion } from "@/components/ui/LoadingRegion";
import { EmptyState } from "@/components/ui/EmptyState";
import { useTopVisibleYear } from "./top-visible-year";
import { registerDisplayOrder, runningBalances as computeRunningBalances } from "@/lib/register-order";
import { RegisterCard, RegisterRow, type RegisterRowContext } from "./RegisterRow";
import { RowMenu, type GoToAccount, type RowMenuHandle } from "./RowMenu";

const TRANSACTION_TABLE_COLUMN_WIDTHS = {
  status: "w-[2.25rem]",
  date: "w-[5rem]",
  payee: "w-[32%]",
  accounts: "w-[24%]",
  amount: "w-[8rem]",
  balance: "w-[8rem]",
} as const;

// An investment account's register answers different questions than a bank
// account's: which security, how many shares, at what price. Payee is near-always
// empty on a trade, so its width is given back to Activity and to two numeric
// columns that can be scanned vertically.
// Activity is the only flexible column here, and `table-fixed` satisfies every
// fixed width before it gets anything. Keep the fixed columns lean enough that
// Activity still has room in the narrowest desktop register (~736px: the 1024px
// lg breakpoint, less the sidebar and padding). Left wider, Activity collapses to
// zero and its text paints over Shares.
const INVESTMENT_TABLE_COLUMN_WIDTHS = {
  status: "w-[2.25rem]",
  date: "w-[5rem]",
  activity: "w-[30%]",
  shares: "w-[7rem]",
  price: "w-[6rem]",
  amount: "w-[7.5rem]",
  balance: "w-[7rem]",
} as const;

// The register header pins to the top of the page's scroll container as the
// filter bar and the entry form scroll away above it.
//
// Sticky lives on the `th` cells rather than on `thead` or `tr`: that is the
// widest-supported form, and it is the only one that can carry the bottom
// border. `border-collapse` here is `separate`, and borders set on `thead`/`tr`
// are not painted in that mode -- which is why the header had no rule under it
// to begin with, since `divide-y` on `tbody` only draws *between* tbody rows.
//
// Each cell needs its own opaque background: a sticky cell paints over the rows
// passing beneath it, and a transparent one would let them show through.
const STICKY_HEADER_CELL = "sticky top-0 z-10 bg-surface border-b border-border";

interface TransactionListProps {
  transactions: DisplayTransaction[];
  accounts: AccountWithBalance[];
  selectedAccountId: number | null;
  balanceAccountId?: number | null;
  startingBalance?: number;
  onEdit: (transaction: TransactionWithSplits) => void;
  onProjectedClick?: (recurringRuleId: number) => void;
  onPlaidPendingClick?: () => void;
  onToggleReconciled?: (transactionId: number, isReconciled: boolean) => void;
  onMoveToNextBusinessDay?: (transactionId: number) => void;
  newTransactionId?: number | null;
  onNewTransactionAnimated?: () => void;
  highlightTransactionId?: number | null;
  onHighlightAnimated?: () => void;
  onNavigateToAccount?: (accountId: number, transactionId: number) => void;
  onNavigateToPayee?: (payeeId: number) => void;
  isLoading?: boolean;
}

// Memoized: with the same props, a render of the parent does not sort and
// draw the rows again. A parent must thus keep the identity of each prop
// (useMemo, useCallback) while its inputs do not change. Each row is
// memoized too (RegisterRow, RegisterCard), and the row menu keeps its own
// state (RowMenu), so to open the menu or to move the focus renders only the
// rows that change.
export const TransactionList = memo(function TransactionList({
  transactions,
  accounts,
  selectedAccountId,
  balanceAccountId,
  startingBalance = 0,
  onEdit,
  onProjectedClick,
  onPlaidPendingClick,
  onToggleReconciled,
  onMoveToNextBusinessDay,
  newTransactionId,
  onNewTransactionAnimated,
  highlightTransactionId,
  onHighlightAnimated,
  onNavigateToAccount,
  onNavigateToPayee,
  isLoading = false,
}: TransactionListProps) {
  const isMobile = useIsMobile();
  const highlightRef = useRef<HTMLElement>(null);
  const rowMenuRef = useRef<RowMenuHandle>(null);
  // Whether any per-row action is wired up. Drives the visible overflow (⋯) menu so
  // reconcile / go-to are reachable without right-click (and at all on touch).
  const hasRowActions = !!(
    onNavigateToAccount ||
    onNavigateToPayee ||
    onToggleReconciled ||
    onMoveToNextBusinessDay
  );
  // The page sets balanceAccountId only for an investment account's cash
  // sub-account, so it doubles as "this is an investment register" and selects
  // the Activity / Shares / Price column set below.
  const isInvestmentRegister = balanceAccountId != null;
  const hierarchyNames = useMemo(() => accountHierarchyNames(accounts), [accounts]);
  const accountRowsById = useMemo(() => new Map(accounts.map((account) => [account.id, account])), [accounts]);
  const hierarchyName = useCallback(
    (account: { id: number; name: string; parentId: number | null; isInvestmentCash?: boolean }) => {
      const row = accountRowsById.get(account.id);
      if (row?.name === account.name && row.parentId === account.parentId &&
          row.isInvestmentCash === account.isInvestmentCash) {
        const name = hierarchyNames.get(account.id);
        if (name !== undefined) return name;
      }
      return buildAccountHierarchyName(account, accounts);
    },
    [hierarchyNames, accountRowsById, accounts]
  );
  // One pass over the accounts rather than a tree walk per rendered row.
  const categoryLabels = useMemo(() => buildCategoryLabelMap(accounts), [accounts]);

  const getGoToAccounts = useCallback(
    (transaction: DisplayTransaction) => {
      const targetAccountId = balanceAccountId ?? selectedAccountId;
      const goToAccounts = new Map<number, GoToAccount>();

      const addSplitAccount = (
        split: DisplayTransaction["splits"][number]
      ) => {
        if (split.accountId === targetAccountId || goToAccounts.has(split.accountId)) {
          return;
        }
        goToAccounts.set(split.accountId, {
          accountId: split.accountId,
          accountName: hierarchyName(split.account),
        });
      };

      if (targetAccountId) {
        const targetSplit = transaction.splits.find(
          (split) => split.accountId === targetAccountId && split.amount !== 0
        );

        if (targetSplit) {
          for (const split of transaction.splits) {
            if (split.amount * targetSplit.amount < 0) {
              addSplitAccount(split);
            }
          }
        }
      }

      if (goToAccounts.size === 0) {
        for (const split of transaction.splits) {
          addSplitAccount(split);
        }
      }

      return Array.from(goToAccounts.values());
    },
    [hierarchyName, balanceAccountId, selectedAccountId]
  );

  // Whether the row menu would show anything for this transaction. It agrees
  // with the items that RowMenu shows. The menu does not open for a row
  // without actions, and such a row has no ⋯ trigger, so a button with
  // aria-haspopup always opens a menu.
  const hasRowMenuActions = useCallback(
    (transaction: DisplayTransaction) =>
      (!!onNavigateToAccount && getGoToAccounts(transaction).length > 0) ||
      (!!onNavigateToPayee && !!transaction.payee) ||
      !!onToggleReconciled ||
      (!!onMoveToNextBusinessDay && !transaction.isReconciled),
    [onNavigateToAccount, onNavigateToPayee, onToggleReconciled, onMoveToNextBusinessDay, getGoToAccounts]
  );

  // The keyboard of the register rows. One row is a tab stop (the last one
  // that had the focus, else the first); the arrows move between rows.
  const [activeRowId, setActiveRowId] = useState<number | null>(null);

  useEffect(() => {
    if (highlightTransactionId && highlightRef.current) {
      highlightRef.current.scrollIntoView({ behavior: window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth", block: "center" });
    }
  }, [highlightTransactionId]);

  const onRowClick = useCallback(
    (transaction: DisplayTransaction) => {
      if (transaction.isProjected) {
        if (transaction.recurringRuleId) onProjectedClick?.(transaction.recurringRuleId);
      } else if (transaction.isPlaidPending) {
        onPlaidPendingClick?.();
      } else {
        onEdit(transaction);
      }
    },
    [onEdit, onProjectedClick, onPlaidPendingClick]
  );

  const onRowAnimationEnd = useCallback(
    (animationName: string, isNew: boolean, isHighlight: boolean) => {
      if (animationName !== "row-highlight") return;
      if (isNew) onNewTransactionAnimated?.();
      if (isHighlight) onHighlightAnimated?.();
    },
    [onNewTransactionAnimated, onHighlightAnimated]
  );

  const openMenuAt = useCallback<RegisterRowContext["openMenuAt"]>(
    (rect, transaction, opener) => rowMenuRef.current?.openAt(rect, transaction, opener),
    []
  );
  const openMenuAtPoint = useCallback<RegisterRowContext["openMenuAtPoint"]>(
    (x, y, transaction) => rowMenuRef.current?.openAtPoint(x, y, transaction),
    []
  );

  const registerColumnCount =
    (isInvestmentRegister ? 6 : 5) + (selectedAccountId ? 1 : 0) + (hasRowActions ? 1 : 0);

  // Every row gets this one object. Keep each value stable: a new value here
  // renders every row again.
  const rowContext = useMemo<RegisterRowContext>(
    () => ({
      selectedAccountId,
      balanceAccountId,
      isInvestmentRegister,
      hasRowActions,
      registerColumnCount,
      hierarchyName,
      categoryLabels,
      highlightRef,
      hasRowMenuActions,
      onRowClick,
      onRowFocus: setActiveRowId,
      onRowAnimationEnd,
      onToggleReconciled,
      openMenuAt,
      openMenuAtPoint,
    }),
    [
      selectedAccountId,
      balanceAccountId,
      isInvestmentRegister,
      hasRowActions,
      registerColumnCount,
      hierarchyName,
      categoryLabels,
      hasRowMenuActions,
      onRowClick,
      onRowAnimationEnd,
      onToggleReconciled,
      openMenuAt,
      openMenuAtPoint,
    ]
  );

  // The balance of the selected account after each row (lib/register-order.ts).
  const runningBalances = useMemo(
    () => computeRunningBalances(transactions, balanceAccountId ?? selectedAccountId, startingBalance),
    [transactions, selectedAccountId, balanceAccountId, startingBalance]
  );
  const displayTransactions = useMemo(() => registerDisplayOrder(transactions), [transactions]);

  // The row that Tab reaches: the last focused one while it is shown, else
  // the first.
  const tabbableRowId = displayTransactions.some((row) => row.id === activeRowId)
    ? activeRowId
    : (displayTransactions[0]?.id ?? null);

  // The year in the sticky Date header. Only the first row of a year prints
  // its year, and that row scrolls away, so the header keeps the year of the
  // top visible row on screen. Before the first measurement, the top visible
  // row is the first row.
  const { headerRef: dateHeaderRef, bodyRef: registerBodyRef, year: measuredYear } =
    useTopVisibleYear(displayTransactions);
  const headerYear =
    measuredYear ??
    (displayTransactions.length > 0 ? getEffectiveDate(displayTransactions[0]).slice(0, 4) : null);

  if (isLoading) {
    return (
      <LoadingRegion label="Loading transactions">
        <table aria-label="Transactions" className="w-full table-fixed">
          <colgroup>
            {isInvestmentRegister ? (
              <>
                <col className={INVESTMENT_TABLE_COLUMN_WIDTHS.date} />
                <col className={INVESTMENT_TABLE_COLUMN_WIDTHS.activity} />
                <col className={INVESTMENT_TABLE_COLUMN_WIDTHS.shares} />
                <col className={INVESTMENT_TABLE_COLUMN_WIDTHS.price} />
                <col className={INVESTMENT_TABLE_COLUMN_WIDTHS.amount} />
                {selectedAccountId && <col className={INVESTMENT_TABLE_COLUMN_WIDTHS.balance} />}
                <col className={INVESTMENT_TABLE_COLUMN_WIDTHS.status} />
              </>
            ) : (
              <>
                <col className={TRANSACTION_TABLE_COLUMN_WIDTHS.date} />
                <col className={TRANSACTION_TABLE_COLUMN_WIDTHS.payee} />
                <col className={TRANSACTION_TABLE_COLUMN_WIDTHS.accounts} />
                <col className={TRANSACTION_TABLE_COLUMN_WIDTHS.amount} />
                {selectedAccountId && <col className={TRANSACTION_TABLE_COLUMN_WIDTHS.balance} />}
                <col className={TRANSACTION_TABLE_COLUMN_WIDTHS.status} />
              </>
            )}
          </colgroup>
          <thead>
            <tr className="text-left text-xs font-medium text-fg-tertiary uppercase tracking-wider">
              <th className={cn(STICKY_HEADER_CELL, "px-4 py-3 whitespace-nowrap")}>Date</th>
              {isInvestmentRegister ? (
                <>
                  <th className={cn(STICKY_HEADER_CELL, "px-4 py-3")}>Activity</th>
                  <th className={cn(STICKY_HEADER_CELL, "px-4 py-3 text-right")}>Shares</th>
                  <th className={cn(STICKY_HEADER_CELL, "px-4 py-3 text-right")}>Price</th>
                </>
              ) : (
                <>
                  <th className={cn(STICKY_HEADER_CELL, "px-4 py-3")}>Payee</th>
                  <th className={cn(STICKY_HEADER_CELL, "px-4 py-3")}>Accounts</th>
                </>
              )}
              <th className={cn(STICKY_HEADER_CELL, "px-4 py-3 text-right")}>Amount</th>
              {selectedAccountId && <th className={cn(STICKY_HEADER_CELL, "px-4 py-3 text-right")}>Balance</th>}
              <th className={cn(STICKY_HEADER_CELL, "pl-0 pr-3 py-3")} aria-label="Reconciled" />
              {hasRowActions && <th className={cn(STICKY_HEADER_CELL, "px-2 py-2")} aria-label="Actions" />}
            </tr>
          </thead>
          <tbody className="divide-y divide-border-secondary">
            {Array.from({ length: 8 }).map((_, i) => (
              <tr key={i} data-testid="transaction-skeleton-row">
                <td className="px-4 py-3">
                  <Skeleton className="h-4 w-16" />
                </td>
                <td className="px-4 py-3">
                  <Skeleton className="h-4 w-28" />
                </td>
                <td className="px-4 py-3">
                  <Skeleton className={cn("h-4", isInvestmentRegister ? "w-12 ml-auto" : "w-36")} />
                </td>
                {isInvestmentRegister && (
                  <td className="px-4 py-3">
                    <Skeleton className="h-4 w-14 ml-auto" />
                  </td>
                )}
                <td className="px-4 py-3">
                  <Skeleton className="h-4 w-16 ml-auto" />
                </td>
                {selectedAccountId && (
                  <td className="px-4 py-3">
                    <Skeleton className="h-4 w-16 ml-auto" />
                  </td>
                )}
                <td className="pl-0 pr-3 py-3">
                  <Skeleton className="h-3.5 w-3.5 rounded-full" />
                </td>
                {hasRowActions && (
                  <td className="px-2 py-2">
                    <Skeleton className="h-4 w-4 ml-auto" />
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </LoadingRegion>
    );
  }

  if (transactions.length === 0) {
    return selectedAccountId ? (
      <EmptyState
        title="No transactions found"
        description="Try adjusting your filters or date range."
      />
    ) : (
      <EmptyState
        title="No transactions yet"
        description="Your transactions will appear here once you add them."
      />
    );
  }

  // Get today's date in YYYY-MM-DD format for comparison
  const today = toDateString(new Date());

  // The shared actions menu, opened by right-click, the ⋯ trigger or the
  // keyboard. It is the second child in both layouts, so a change of layout
  // keeps its state.
  const rowMenu = (
    <RowMenu
      ref={rowMenuRef}
      getGoToAccounts={getGoToAccounts}
      hasRowMenuActions={hasRowMenuActions}
      onNavigateToAccount={onNavigateToAccount}
      onNavigateToPayee={onNavigateToPayee}
      onToggleReconciled={onToggleReconciled}
      onMoveToNextBusinessDay={onMoveToNextBusinessDay}
    />
  );

  if (isMobile) {
    return (
      <>
        <div className="divide-y divide-border-secondary">
          {displayTransactions.map((transaction) => (
            <RegisterCard
              key={transaction.id}
              transaction={transaction}
              ctx={rowContext}
              balance={runningBalances.get(transaction.id) || 0}
              today={today}
              isNew={transaction.id === newTransactionId}
              isHighlight={transaction.id === highlightTransactionId}
            />
          ))}
        </div>
        {rowMenu}
      </>
    );
  }

  return (
    <>
      <table aria-label="Transactions" className="w-full table-fixed">
        <colgroup>
          {isInvestmentRegister ? (
            <>
              <col className={INVESTMENT_TABLE_COLUMN_WIDTHS.date} />
              <col className={INVESTMENT_TABLE_COLUMN_WIDTHS.activity} />
              <col className={INVESTMENT_TABLE_COLUMN_WIDTHS.shares} />
              <col className={INVESTMENT_TABLE_COLUMN_WIDTHS.price} />
              <col className={INVESTMENT_TABLE_COLUMN_WIDTHS.amount} />
              {selectedAccountId && <col className={INVESTMENT_TABLE_COLUMN_WIDTHS.balance} />}
              <col className={INVESTMENT_TABLE_COLUMN_WIDTHS.status} />
            </>
          ) : (
            <>
              <col className={TRANSACTION_TABLE_COLUMN_WIDTHS.date} />
              <col className={TRANSACTION_TABLE_COLUMN_WIDTHS.payee} />
              <col className={TRANSACTION_TABLE_COLUMN_WIDTHS.accounts} />
              <col className={TRANSACTION_TABLE_COLUMN_WIDTHS.amount} />
              {selectedAccountId && <col className={TRANSACTION_TABLE_COLUMN_WIDTHS.balance} />}
              <col className={TRANSACTION_TABLE_COLUMN_WIDTHS.status} />
            </>
          )}
          {hasRowActions && <col className="w-12" />}
        </colgroup>
        <thead>
          <tr className="text-left text-xs font-medium text-fg-tertiary uppercase tracking-wider">
            {/* No right padding: the year uses that space. The year is hidden
                from assistive technology because it follows the scroll
                position, not the row that a screen reader reads. */}
            <th ref={dateHeaderRef} className={cn(STICKY_HEADER_CELL, "pl-4 pr-0 py-3 whitespace-nowrap")}>
              Date
              {headerYear && (
                <span
                  aria-hidden
                  data-testid="register-header-year"
                  className="ml-1 font-normal tracking-normal tabular-nums"
                >
                  {headerYear}
                </span>
              )}
            </th>
            {isInvestmentRegister ? (
              <>
                <th className={cn(STICKY_HEADER_CELL, "px-4 py-3")}>Activity</th>
                <th className={cn(STICKY_HEADER_CELL, "px-4 py-3 text-right")}>Shares</th>
                <th className={cn(STICKY_HEADER_CELL, "px-4 py-3 text-right")}>Price</th>
              </>
            ) : (
              <>
                <th className={cn(STICKY_HEADER_CELL, "px-4 py-3")}>Payee</th>
                <th className={cn(STICKY_HEADER_CELL, "px-4 py-3")}>Accounts</th>
              </>
            )}
            <th className={cn(STICKY_HEADER_CELL, "px-4 py-3 text-right")}>Amount</th>
            {selectedAccountId && (
              <th className={cn(STICKY_HEADER_CELL, "px-4 py-3 text-right")}>Balance</th>
            )}
            <th className={cn(STICKY_HEADER_CELL, "pl-0 pr-3 py-3")} aria-label="Reconciled" />
            {hasRowActions && <th className={cn(STICKY_HEADER_CELL, "px-2 py-2")} aria-label="Actions" />}
          </tr>
        </thead>
        <tbody ref={registerBodyRef} className="divide-y divide-border-secondary">
          {displayTransactions.map((transaction, index) => (
            <RegisterRow
              key={transaction.id}
              transaction={transaction}
              ctx={rowContext}
              balance={runningBalances.get(transaction.id) || 0}
              today={today}
              isNew={transaction.id === newTransactionId}
              isHighlight={transaction.id === highlightTransactionId}
              previousEffectiveDate={index > 0 ? getEffectiveDate(displayTransactions[index - 1]) : null}
              isTabStop={transaction.id === tabbableRowId}
            />
          ))}
        </tbody>
      </table>
      {rowMenu}
    </>
  );
});
