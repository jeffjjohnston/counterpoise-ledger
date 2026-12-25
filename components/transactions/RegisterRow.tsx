"use client";

import { Fragment, memo, type RefObject } from "react";
import { buildCategoryLabelMap, formatCurrency, formatDate, formatDateShort, getEffectiveDate } from "@/lib/wasm-client";
import { cn } from "@/lib/utils";
import type { TransactionWithSplits, DisplayTransaction } from "@/types";
import { CategoryIcon } from "@/components/ui/CategoryIcon";
import { NoteIndicator } from "./NoteIndicator";
import { ROW_YEAR_ATTRIBUTE } from "./top-visible-year";

type Account = TransactionWithSplits["splits"][number]["account"];

/**
 * What every row of one register shares: the view, the account names and the
 * handlers. The register makes it with useMemo, so its identity changes only
 * when one of these values changes. A row is memoized: a new context renders
 * every row again, a new prop of one row renders only that row.
 */
export interface RegisterRowContext {
  selectedAccountId: number | null;
  balanceAccountId: number | null | undefined;
  isInvestmentRegister: boolean;
  hasRowActions: boolean;
  /** The column count of the desktop table, for the year divider. */
  registerColumnCount: number;
  hierarchyName: (account: { id: number; name: string; parentId: number | null; isInvestmentCash?: boolean }) => string;
  categoryLabels: ReturnType<typeof buildCategoryLabelMap>;
  /** The element of the highlight target, to scroll it into view. */
  highlightRef: RefObject<HTMLElement | null>;
  hasRowMenuActions: (transaction: DisplayTransaction) => boolean;
  onRowClick: (transaction: DisplayTransaction) => void;
  onRowFocus: (transactionId: number) => void;
  onRowAnimationEnd: (animationName: string, isNew: boolean, isHighlight: boolean) => void;
  onToggleReconciled?: (transactionId: number, isReconciled: boolean) => void;
  openMenuAt: (rect: DOMRect, transaction: DisplayTransaction, opener?: HTMLElement) => void;
  openMenuAtPoint: (x: number, y: number, transaction: DisplayTransaction) => void;
}

/**
 * What a register row prints in its date column.
 *
 * The register is sorted by effective date, so same-day rows are adjacent and
 * every row after the first of a day repeats a date the eye has just read. Only
 * the first row of each day prints one.
 *
 * The year is not printed: the sticky Date header shows the year of the top
 * visible row (`useTopVisibleYear`), and a divider row with the year comes
 * before the first row of each subsequent year. A full date is also wider than
 * the column, and it touched the payee text.
 *
 * A row gives its full date to assistive technology when the eye does not get
 * one from the row: a repeat (the cell is blank), the first row, and the row
 * where the year changes. The header year is hidden from assistive technology,
 * so these rows are where a screen reader gets the year.
 */
function dateCellFor(effectiveDate: string, previousEffectiveDate: string | null) {
  if (effectiveDate === previousEffectiveDate) {
    return { visible: null, screenReaderOnly: formatDate(effectiveDate), dividerYear: null };
  }
  const yearChanged =
    previousEffectiveDate === null ||
    effectiveDate.slice(0, 4) !== previousEffectiveDate.slice(0, 4);
  return {
    visible: formatDateShort(effectiveDate),
    screenReaderOnly: yearChanged ? formatDate(effectiveDate) : null,
    // The header gives the year of the first row, so that row has no divider.
    dividerYear:
      yearChanged && previousEffectiveDate !== null ? effectiveDate.slice(0, 4) : null,
  };
}

// Widest tag is CAPGAIN; every tag reserves the same box so the symbols beside
// them form a straight column.
const ACTIVITY_TAG_WIDTH = "w-[3.5rem]";

// The sign in front of a register amount. A row with no change to the
// account (for example a reinvested dividend with no cash rest) has none.
function signOf(selectedAccountId: number | null | undefined, amount: number, isPositive: boolean): string {
  if (!selectedAccountId || amount === 0) return "";
  return isPositive ? "+" : "−";
}

// Both layouts use the same direction and date-state cues. Keep these choices
// separate from the cell/card markup so a change cannot drift between them.
function amountTextClass(isProjected: boolean, hasSelectedAccount: boolean, isPositive: boolean): string {
  if (!hasSelectedAccount) return isProjected ? "text-fg-tertiary italic" : "text-fg";
  if (isProjected) return isPositive ? "text-fg-success-muted italic" : "text-fg-danger-muted italic";
  return isPositive ? "text-fg-success" : "text-fg-danger";
}

function balanceTextClass(isProjected: boolean, isPlaidPending: boolean, isFuture: boolean, balance: number, mobile: boolean): string {
  if (isProjected || isPlaidPending) return "text-fg-tertiary italic";
  if (isFuture) return "text-fg-tertiary";
  if (balance >= 0) return mobile ? "text-fg-tertiary" : "text-fg";
  return "text-fg-danger";
}

const renderCheckNumberPill = (checkNumber: string) => (
  <span className="inline-flex shrink-0 items-center rounded-full bg-warning-subtle px-2 py-0.5 text-xs font-medium text-fg-warning">
    CHK #{checkNumber}
  </span>
);

const renderUpcomingPill = () => (
  <span className="inline-flex items-center rounded-full bg-future px-2 py-0.5 text-xs font-medium text-fg-accent">
    Recurring
  </span>
);

const renderScheduledPill = () => (
  <span className="inline-flex items-center rounded-full bg-future px-2 py-0.5 text-xs font-medium text-fg-accent">
    Scheduled
  </span>
);

// Floating is a date state, like Recurring and Scheduled, so it takes the same
// pill they do. It used to be a bare "~" jammed against the date with no
// separating space, explained only by a title attribute.
const renderFloatPill = () => (
  <span
    title="Floating — date advances to today until reconciled"
    className="inline-flex shrink-0 items-center rounded-full bg-future px-2 py-0.5 text-xs font-medium text-fg-accent"
  >
    Float
  </span>
);

// Teal to match Plaid's identity and stay distinct from the blue
// Recurring/Scheduled pills
const renderPlaidPill = () => (
  <span className="inline-flex shrink-0 items-center rounded-full bg-teal-500/15 px-2 py-0.5 text-xs font-medium text-teal-700 dark:text-teal-400">
    Plaid
  </span>
);

const renderDateStatePills = (transaction: DisplayTransaction, isFuture: boolean) => (
  <>
    {transaction.isProjected && renderUpcomingPill()}
    {transaction.isPlaidPending && renderPlaidPill()}
    {!transaction.isProjected && !transaction.isPlaidPending && isFuture && renderScheduledPill()}
    {!transaction.isProjected && !transaction.isPlaidPending && transaction.isFloating && renderFloatPill()}
  </>
);

function getDisplayAmount(ctx: RegisterRowContext, transaction: TransactionWithSplits) {
  const targetAccountId = ctx.balanceAccountId ?? ctx.selectedAccountId;
  if (targetAccountId) {
    const split = transaction.splits.find((s) => s.accountId === targetAccountId);
    return split?.amount || 0;
  }
  // For "all accounts" view, show the largest absolute amount
  const amounts = transaction.splits.map((s) => Math.abs(s.amount));
  return Math.max(...amounts);
}

type TransactionCategory = "simple" | "transfer" | "multi_split" | "investment";

function categorizeTransaction(transaction: TransactionWithSplits): TransactionCategory {
  // Investment transactions already handled
  if (transaction.investmentSplits.length > 0) {
    return "investment";
  }

  // 2-split transactions
  if (transaction.splits.length === 2) {
    const [split1, split2] = transaction.splits;
    const type1 = split1.account.type;
    const type2 = split2.account.type;

    // Both balance sheet accounts (asset/liability) = Transfer
    const isBalanceSheet1 = type1 === "asset" || type1 === "liability";
    const isBalanceSheet2 = type2 === "asset" || type2 === "liability";

    if (isBalanceSheet1 && isBalanceSheet2) {
      return "transfer";
    }

    // One income/expense + one asset/liability = Simple
    return "simple";
  }

  // 3+ splits = Multi-split
  return "multi_split";
}

// An account with no entry — any asset, liability, or equity account — keeps
// its existing display. That is what scopes this to categories without a
// branch: a lookup miss is the fallback.
function renderAccountLabel(ctx: RegisterRowContext, account: Account) {
  const label = ctx.categoryLabels.get(account.id);

  if (!label) {
    return <span>{ctx.hierarchyName(account)}</span>;
  }

  return (
    <span title={label.title}>
      <CategoryIcon icon={label.icon} />
      {label.text}
    </span>
  );
}

function renderSimpleTransaction(ctx: RegisterRowContext, transaction: TransactionWithSplits) {
  const categorySplit = transaction.splits.find(
    (s) => s.account.type === "income" || s.account.type === "expense"
  );
  const assetLibSplit = transaction.splits.find(
    (s) => s.account.type === "asset" || s.account.type === "liability"
  );

  if (!categorySplit || !assetLibSplit) {
    return renderMultiSplitTransaction(ctx, transaction);
  }

  const assetLibName = ctx.hierarchyName(assetLibSplit.account);

  // Keep account/category names neutral and the arrow a quiet connector — the
  // colored, signed amount carries direction. Avoids the ledger turning into a
  // wall of red/green (finding #10).
  return (
    <div className="flex items-center gap-1.5">
      <span>{assetLibName}</span>
      <span className="text-fg-tertiary">→</span>
      {renderAccountLabel(ctx, categorySplit.account)}
    </div>
  );
}

function renderTransferTransaction(ctx: RegisterRowContext, transaction: TransactionWithSplits) {
  const [split1, split2] = transaction.splits;

  // Determine direction: from account that decreased to account that increased
  const [fromSplit, toSplit] =
    split1.amount < 0 ? [split1, split2] : [split2, split1];

  const fromName = ctx.hierarchyName(fromSplit.account);
  const toName = ctx.hierarchyName(toSplit.account);

  return (
    <div className="flex items-center gap-2">
      <span>{fromName}</span>
      <span className="text-fg-tertiary">→</span>
      <span>{toName}</span>
    </div>
  );
}

function renderMultiSplitTransaction(ctx: RegisterRowContext, transaction: TransactionWithSplits) {
  const sortedSplits = transaction.splits.toSorted(
    (a, b) => Math.abs(b.amount) - Math.abs(a.amount)
  );

  const maxDisplay = 3;
  const displaySplits = sortedSplits.slice(0, maxDisplay);
  const remainingCount = sortedSplits.length - maxDisplay;

  return (
    <ul className="space-y-0.5">
      {displaySplits.map((split) => {
        const isPositive = split.amount > 0;

        return (
          <li key={split.id} className="flex items-center gap-1.5">
            <span className={cn(
              "text-xs font-medium w-3 text-right shrink-0",
              isPositive ? "text-fg-success" : "text-fg-danger"
            )}>
              {isPositive ? "+" : "−"}
            </span>
            {renderAccountLabel(ctx, split.account)}
          </li>
        );
      })}
      {remainingCount > 0 && (
        <li className="flex items-center gap-1.5 text-sm text-fg-tertiary">
          <span className="w-3 shrink-0" aria-hidden="true" />
          + {remainingCount} more {remainingCount === 1 ? "account" : "accounts"}
        </li>
      )}
    </ul>
  );
}

function renderAccountsForAllView(ctx: RegisterRowContext, transaction: TransactionWithSplits): React.ReactNode {
  const category = categorizeTransaction(transaction);

  switch (category) {
    case "simple":
      return renderSimpleTransaction(ctx, transaction);
    case "transfer":
      return renderTransferTransaction(ctx, transaction);
    case "multi_split":
      return renderMultiSplitTransaction(ctx, transaction);
    case "investment":
      return renderInvestmentAccounts(ctx, transaction);
  }
}

const formatShares = (sharesMicros: number) =>
  (sharesMicros / 1_000_000).toLocaleString("en-US", {
    maximumFractionDigits: 6,
  });

const formatSharesLabel = (sharesMicros: number) => {
  const text = formatShares(sharesMicros);
  return `${text} ${sharesMicros === 1_000_000 ? "share" : "shares"}`;
};

const formatSplitRatio = (split: TransactionWithSplits["investmentSplits"][number]) => {
  const numerator = split.splitNumerator ?? 0;
  const denominator = split.splitDenominator ?? 0;
  if (numerator <= 0 || denominator <= 0) return null;
  return `${numerator}-for-${denominator}`;
};

// A price is stored in micros; formatCurrency takes cents.
const formatPrice = (priceMicros: number) =>
  formatCurrency(Math.round(priceMicros / 10_000));

type ActivityTone = "positive" | "negative" | "neutral";

type ActivityRow = {
  id: number;
  tag: string;
  subject: string;
  tone: ActivityTone;
  /** null renders an em-dash — the action has no meaningful quantity. */
  sharesText: string | null;
  priceText: string | null;
  hasUnknownSymbol: boolean;
};

/**
 * Decompose a transaction's investment splits into per-action rows for the
 * investment register, keeping symbol, quantity, and price as separate fields
 * so each can occupy its own aligned column.
 */
const buildActivityRows = (transaction: TransactionWithSplits): ActivityRow[] =>
  transaction.investmentSplits
    .map((split): ActivityRow | null => {
      const symbol = split.security?.symbol ?? "???";
      const hasUnknownSymbol = !split.security?.symbol;
      const sharesText =
        split.sharesMicros > 0 ? formatShares(split.sharesMicros) : null;
      const priceText =
        split.priceMicros > 0 ? formatPrice(split.priceMicros) : null;
      const base = { id: split.id, subject: symbol, hasUnknownSymbol };

      switch (split.action) {
        // A buy or a sell swaps cash for an asset (or back). Neither is a gain
        // or a loss, so neither is tinted — see the amount cell below.
        case "buy":
          return { ...base, tag: "BUY", tone: "neutral", sharesText, priceText };
        case "sell":
          return { ...base, tag: "SELL", tone: "neutral", sharesText, priceText };
        case "dividend":
          return { ...base, tag: "DIV", tone: "positive", sharesText, priceText };
        case "capGain":
          return { ...base, tag: "CAPGAIN", tone: "positive", sharesText, priceText };
        case "split": {
          const ratio = formatSplitRatio(split);
          return {
            ...base,
            tag: "SPLIT",
            subject: ratio ? `${symbol} ${ratio}` : symbol,
            tone: "neutral",
            sharesText: null,
            priceText: null,
          };
        }
        default:
          return null;
      }
    })
    .filter((row): row is ActivityRow => !!row);

const activityToneClass = (tone: ActivityTone) =>
  tone === "positive"
    ? "text-fg-success"
    : tone === "negative"
      ? "text-fg-danger"
      : "text-fg";

/**
 * A quiet uppercase action tag. Deliberately not a filled pill: every row in
 * this register carries one, and the filled style is reserved for exceptional
 * row states (Recurring, Scheduled, Plaid, CHK). Its width is fixed so the
 * symbols beside it line up down the column whatever the tag says.
 */
const renderActivityTag = (tag: string, tone: ActivityTone) => (
  <span
    className={cn(
      ACTIVITY_TAG_WIDTH,
      "shrink-0 text-10 font-semibold uppercase tracking-wider",
      tone === "positive" ? "text-fg-success" : "text-fg-tertiary"
    )}
  >
    {tag}
  </span>
);

/** Stack one line per investment split so Shares and Price stay row-aligned. */
const renderQuantityCell = (
  values: (string | null)[],
  muted: boolean
) => (
  <td
    className={cn(
      "px-4 py-3 text-sm text-right tabular-nums",
      muted ? "text-fg-tertiary italic" : "text-fg-secondary"
    )}
  >
    {values.length === 0 ? (
      <span className="text-fg-tertiary">—</span>
    ) : (
      <ul className="space-y-0.5">
        {values.map((value, index) => (
          <li key={index}>
            {value ?? <span className="text-fg-tertiary">—</span>}
          </li>
        ))}
      </ul>
    )}
  </td>
);

type ActivityLine = {
  key: string;
  /** null reserves the tag box so the subject still starts on the column. */
  tag: string | null;
  subject: string;
  tone: ActivityTone;
  isUncertain: boolean;
  /** A pending Plaid row is not a local transaction — render it quietly. */
  isMuted?: boolean;
};

/**
 * A register row with no investment splits is pure cash movement. Its lines
 * name the counterparty account, without the bank register's +/− glyph: the
 * tag column has to stay aligned across every row, and the signed amount
 * already carries direction.
 */
function buildCashLines(ctx: RegisterRowContext, transaction: TransactionWithSplits): ActivityLine[] {
  const targetAccountId = ctx.balanceAccountId ?? ctx.selectedAccountId;
  const selectedSplit = transaction.splits.find(
    (split) => split.accountId === targetAccountId
  );
  if (!selectedSplit) return [];

  const relatedSplits = transaction.splits.filter(
    (split) => split.amount * selectedSplit.amount < 0
  );
  const isTransfer = categorizeTransaction(transaction) === "transfer";

  return relatedSplits.map((split, index) => ({
    key: `split-${split.id}`,
    tag: index === 0 && isTransfer ? "XFER" : null,
    subject: ctx.hierarchyName(split.account),
    tone: "neutral" as const,
    isUncertain: false,
  }));
}

const toActivityLine = (row: ActivityRow): ActivityLine => ({
  key: `inv-${row.id}`,
  tag: row.tag,
  subject: row.subject,
  tone: row.tone,
  isUncertain: row.hasUnknownSymbol,
});

/**
 * Render the activity lines, hanging a trailing note off the LAST one. The
 * note has to live inside a line's <li>: as a sibling of the <ul> it wraps
 * onto a line of its own and indents to neither the tag nor the subject
 * column. Both subject and note truncate — the Activity column is a fixed
 * 30%, so an unbounded label would spill into Shares and Price.
 */
const renderActivityLines = (lines: ActivityLine[], note: string | null) => (
  <ul className="space-y-0.5">
    {lines.map((line, index) => (
      <li key={line.key} className="flex items-center gap-1.5 min-w-0">
        {line.tag ? (
          renderActivityTag(line.tag, line.tone)
        ) : (
          <span className={cn(ACTIVITY_TAG_WIDTH, "shrink-0")} aria-hidden="true" />
        )}
        <span
          className={cn(
            "truncate",
            line.isMuted
              ? "text-fg-tertiary italic"
              : activityToneClass(line.tone),
            line.isUncertain && "italic opacity-70"
          )}
        >
          {line.subject}
        </span>
        {index === lines.length - 1 && note && (
          // Capped at half the line so a long note cannot crush the subject,
          // and shrinkable so it ellipsizes rather than overflowing the cell.
          <span className="min-w-0 max-w-[50%] truncate text-xs text-fg-tertiary">
            · {note}
          </span>
        )}
      </li>
    ))}
  </ul>
);

/**
 * What a row of the investment register says: one activity line for each
 * investment split (or the counterparty accounts of a cash row), and the
 * payee as a trailing note. The desktop Activity cell and the mobile card
 * both show it.
 */
function investmentActivity(ctx: RegisterRowContext, transaction: DisplayTransaction) {
  const isPlaidPending = !!transaction.isPlaidPending;
  const rows = isPlaidPending ? [] : buildActivityRows(transaction);
  // Investment splits describe the row when present; otherwise it is cash
  // movement and the counterparty accounts do. A pending Plaid row is neither:
  // the sync route puts the merchant in `payee` and only a generic bucket in
  // `plaidCategory`, so the merchant leads and the category trails it —
  // dropping the merchant would leave rows identified as "Food And Drink".
  const lines: ActivityLine[] = isPlaidPending
    ? [
        {
          key: "plaid-pending",
          tag: null,
          subject: transaction.payee?.name ?? "Unmatched bank transaction",
          tone: "neutral",
          isUncertain: false,
          isMuted: true,
        },
      ]
    : rows.length > 0
      ? rows.map(toActivityLine)
      : buildCashLines(ctx, transaction);
  // Payee is a trailing note here, not a column: on a trade it is almost
  // always absent, and rendering "Unassigned" filler was the single largest
  // source of noise in this view.
  const note = isPlaidPending
    ? transaction.plaidCategory ?? null
    : transaction.payee?.name ?? null;
  return { rows, lines, note };
}

function renderInvestmentRegisterCells(
  ctx: RegisterRowContext,
  transaction: DisplayTransaction,
  state: { isProjected: boolean; isPlaidPending: boolean; isFuture: boolean }
) {
  const { isProjected, isPlaidPending, isFuture } = state;
  const muted = isProjected || isPlaidPending;
  const { rows, lines, note } = investmentActivity(ctx, transaction);

  return (
    <>
      <td
        className={cn(
          // overflow-hidden so nothing in this cell can reach the fixed-width
          // Shares and Price columns beside it.
          "px-4 py-3 text-sm overflow-hidden",
          muted ? "text-fg-tertiary italic" : "text-fg-secondary"
        )}
      >
        <div className="flex items-center gap-2 min-w-0">
          {isProjected && renderUpcomingPill()}
          {isPlaidPending && renderPlaidPill()}
          {!isProjected && !isPlaidPending && isFuture && renderScheduledPill()}
          <div className="min-w-0 flex-1">
            {lines.length > 0 ? (
              renderActivityLines(lines, note)
            ) : (
              // No split names the counterparty (a multi-split, say) — fall
              // back to the shared renderer rather than showing an empty cell.
              renderAccounts(ctx, transaction)
            )}
          </div>
          {transaction.checkNumber && renderCheckNumberPill(transaction.checkNumber)}
          {transaction.notes && <NoteIndicator notes={transaction.notes} />}
        </div>
      </td>
      {renderQuantityCell(rows.map((row) => row.sharesText), muted)}
      {renderQuantityCell(rows.map((row) => row.priceText), muted)}
    </>
  );
}

function renderInvestmentAccounts(ctx: RegisterRowContext, transaction: TransactionWithSplits, showAccountName = true) {
  const rows = transaction.investmentSplits
    .map((split) => {
      const symbol = split.security?.symbol ?? null;
      const accountName = split.account
        ? ctx.hierarchyName(split.account)
        : null;
      const hasUnknownSymbol = !symbol;

      switch (split.action) {
        case "buy":
          return {
            id: split.id,
            sign: "-",
            accountName,
            hasUnknownSymbol,
            label: `Buy ${symbol ?? "???"} (${formatSharesLabel(split.sharesMicros)})`,
          };
        case "sell":
          return {
            id: split.id,
            sign: "+",
            accountName,
            hasUnknownSymbol,
            label: `Sell ${symbol ?? "???"} (${formatSharesLabel(split.sharesMicros)})`,
          };
        case "dividend":
          return {
            id: split.id,
            sign: "+",
            accountName,
            hasUnknownSymbol,
            label: `${symbol ?? "???"} Dividend`,
          };
        case "capGain":
          return {
            id: split.id,
            sign: "+",
            accountName,
            hasUnknownSymbol,
            label: `${symbol ?? "???"} Capital Gain Distribution`,
          };
        case "split": {
          const ratio = formatSplitRatio(split);
          return {
            id: split.id,
            sign: "neutral",
            accountName,
            hasUnknownSymbol,
            label: `Split ${symbol ?? "???"}${ratio ? ` (${ratio})` : ""}`,
          };
        }
        default:
          return null;
      }
    })
    .filter(
      (
        row
      ): row is { id: number; sign: "+" | "-" | "neutral"; accountName: string | null; hasUnknownSymbol: boolean; label: string } =>
        !!row
    );

  if (rows.length === 0) {
    return renderAccountsForAllView(ctx, transaction);
  }

  return (
    <ul className="space-y-0.5">
      {rows.map((row) => (
        <li key={row.id} className="flex items-center gap-1.5">
          {showAccountName && (
            <>
              {row.accountName ? (
                <span>{row.accountName}</span>
              ) : (
                <span className="text-fg-tertiary italic">Unknown account</span>
              )}
              <span className={cn(
                row.sign === "neutral"
                  ? "text-fg-tertiary"
                  : row.sign === "+"
                    ? "text-fg-success"
                    : "text-fg-danger"
              )}>→</span>
            </>
          )}
          {!showAccountName && (
            <span className={cn(
              "text-xs font-medium w-3 text-right shrink-0",
              row.sign === "neutral"
                ? "text-fg-tertiary"
                : row.sign === "+"
                  ? "text-fg-success"
                  : "text-fg-danger"
            )}>
              {row.sign === "neutral" ? "•" : row.sign === "+" ? "+" : "−"}
            </span>
          )}
          <span className={cn(
            row.sign === "neutral"
              ? "text-fg-tertiary"
              : row.sign === "+"
                ? "text-fg-success"
                : "text-fg-danger",
            row.hasUnknownSymbol && "italic opacity-70"
          )}>
            {row.label}
          </span>
        </li>
      ))}
    </ul>
  );
}

function renderAccounts(ctx: RegisterRowContext, transaction: TransactionWithSplits) {
  const { selectedAccountId, balanceAccountId } = ctx;
  const targetAccountId = balanceAccountId ?? selectedAccountId;

  // When "All Accounts" is selected, use new categorization logic
  if (!targetAccountId) {
    return renderAccountsForAllView(ctx, transaction);
  }

  const isInvestmentView =
    selectedAccountId !== null &&
    balanceAccountId != null &&
    transaction.investmentSplits.length > 0;
  if (isInvestmentView) {
    return renderInvestmentAccounts(ctx, transaction, false);
  }

  const selectedSplit = transaction.splits.find(
    (split) => split.accountId === targetAccountId
  );
  if (!selectedSplit || selectedSplit.amount === 0) {
    return renderAccountsForAllView(ctx, transaction);
  }

  const relatedSplits = transaction.splits.filter(
    (split) => split.amount * selectedSplit.amount < 0
  );

  if (relatedSplits.length === 0) {
    return renderAccountsForAllView(ctx, transaction);
  }

  // No +/- glyph here, unlike renderMultiSplitTransaction and
  // renderInvestmentAccounts. Those two show splits whose signs differ from
  // each other, so the glyph tells them apart. These are `relatedSplits` —
  // filtered to the splits opposing the selected account — so every glyph
  // would be the same one, computed once from selectedSplit and printed on
  // every line. That is the single bit the signed, colored amount already
  // carries. renderSimpleTransaction keeps its names neutral for the same
  // reason (finding #10); this path now agrees with it.
  return (
    <ul className="space-y-0.5">
      {relatedSplits.map((split) => (
        <li key={split.id} className="flex items-center gap-1.5">
          {renderAccountLabel(ctx, split.account)}
        </li>
      ))}
    </ul>
  );
}

/**
 * The name of a row's ⋯ trigger. It has the row in it, so that a screen
 * reader moving from trigger to trigger, or a voice command, can tell the
 * rows apart: "Actions for Corner Store, January 5, 2026, -$12.00".
 */
export function rowActionsLabel(transaction: DisplayTransaction, amount: number): string {
  return `Actions for ${rowDescription(transaction, amount)}`;
}

/**
 * The row in words, for the name of a control in it: the payee (or, on a
 * trade with no payee, its first action), the date and the amount.
 */
function rowDescription(transaction: DisplayTransaction, amount: number): string {
  const activity = transaction.payee?.name ? null : buildActivityRows(transaction)[0];
  const subject =
    transaction.payee?.name || (activity ? `${activity.tag} ${activity.subject}` : "Unassigned");
  return `${subject}, ${formatDate(getEffectiveDate(transaction))}, ${formatCurrency(amount)}`;
}

/** The name of the button that opens a mobile card: what it opens, and the row. */
function rowOpenLabel(transaction: DisplayTransaction, amount: number): string {
  const action = transaction.isProjected
    ? "Open recurring rule"
    : transaction.isPlaidPending
      ? "Review bank transaction"
      : "Edit transaction";
  return `${action}, ${rowDescription(transaction, amount)}`;
}

// Visible per-row trigger for the actions menu — the affordance the right-click
// menu lacked, and the only way to reach these actions on touch (finding #6).
// RowMenu sets aria-expanded while the menu it opened is open: the row does not
// render again when the menu opens (see TransactionList).
function renderOverflowButton(
  ctx: RegisterRowContext,
  transaction: DisplayTransaction,
  amount: number
) {
  return (
    <button
      type="button"
      aria-label={rowActionsLabel(transaction, amount)}
      aria-haspopup="menu"
      aria-expanded="false"
      onMouseDown={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        ctx.openMenuAt(e.currentTarget.getBoundingClientRect(), transaction, e.currentTarget);
      }}
      className={cn(
        "inline-flex h-7 w-7 items-center justify-center rounded-md text-fg-tertiary",
        "transition-[color,background-color,opacity] hover:bg-surface-tertiary hover:text-fg-secondary",
        // Hidden until the row is hovered or the trigger is focused. Opacity
        // rather than display, so the cell keeps its size and the row does not
        // reflow on hover. pointer-events follows the opacity so an invisible
        // trigger cannot swallow a click meant to open the transaction; the
        // keyboard path is unaffected, since focus and Enter ignore it.
        "opacity-0 pointer-events-none",
        "group-hover/row:opacity-100 group-hover/row:pointer-events-auto",
        "focus-visible:opacity-100 focus-visible:pointer-events-auto",
        // A touch screen has no hover (Tailwind applies hover: only where the
        // device can hover), so there the trigger is always shown: on a phone
        // card and on a tablet that gets the desktop table.
        "[@media(hover:none)]:opacity-100 [@media(hover:none)]:pointer-events-auto"
      )}
    >
      <svg className="h-4 w-4" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
        <circle cx="5" cy="12" r="1.6" />
        <circle cx="12" cy="12" r="1.6" />
        <circle cx="19" cy="12" r="1.6" />
      </svg>
    </button>
  );
}

// Reconciled status indicator. When a toggle handler is wired, it's a tappable
// button with a visible hollow state when unreconciled (so a row reads as
// "actionable", not "empty"); otherwise it's a static dot. Projected and
// pending Plaid rows keep an invisible placeholder to reserve the slot.
function renderReconciledIndicator(
  ctx: RegisterRowContext,
  transaction: DisplayTransaction,
  amount: number,
  isPlaceholder: boolean
) {
  const { onToggleReconciled } = ctx;
  const testId = `transaction-reconciled-indicator-${transaction.id}`;
  // A 20px box holding a 14px dot. The box is the hit target -- the dot alone
  // used to be 10px, which is a small thing to ask anyone to hit.
  //
  // `flex`, not `inline-flex`, and the distinction is load-bearing. An
  // inline-level box shares its line with the strut -- the invisible box the
  // cell's own font metrics contribute -- and the line grows to fit both, so a
  // 20px inline-flex in a 20px line box measures 24px and the status column
  // silently becomes what decides the row height (49px rows instead of 44px,
  // measured). Block-level means no inline formatting context, no strut, and
  // exactly 20px. In the mobile card it is a flex item either way.
  const base = "flex h-5 w-5 items-center justify-center shrink-0";
  const dot = "block h-3.5 w-3.5 rounded-full";
  if (isPlaceholder) {
    return (
      <span data-testid={testId} aria-hidden className={cn(base, "invisible")} />
    );
  }
  const reconciled = !!transaction.isReconciled;
  const visual = reconciled
    ? "bg-fg-success"
    : "border border-fg-tertiary bg-transparent";
  if (!onToggleReconciled) {
    return (
      <span
        data-testid={testId}
        title={reconciled ? "Reconciled" : "Not reconciled"}
        className={base}
      >
        <span className={cn(dot, visual)} />
      </span>
    );
  }
  return (
    <button
      type="button"
      data-testid={testId}
      // The row is in the name, so that a screen reader or a voice command
      // can tell the rows apart. aria-pressed says whether it is reconciled.
      aria-label={`Reconciled, ${rowDescription(transaction, amount)}`}
      aria-pressed={reconciled}
      title={
        reconciled ? "Reconciled — click to unreconcile" : "Click to mark reconciled"
      }
      onMouseDown={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.stopPropagation();
        onToggleReconciled(transaction.id, !reconciled);
      }}
      className={cn(base, "cursor-pointer transition-transform duration-150 hover:scale-125")}
    >
      <span className={cn(dot, visual)} />
    </button>
  );
}

/** The values that both layouts of a row print. */
function rowFigures(ctx: RegisterRowContext, transaction: DisplayTransaction, today: string) {
  const { selectedAccountId, balanceAccountId } = ctx;
  const isProjected = !!transaction.isProjected;
  const isPlaidPending = !!transaction.isPlaidPending;
  const targetAccountId = balanceAccountId ?? selectedAccountId;
  const selectedSplitAmount = targetAccountId
    ? transaction.splits.find((s) => s.accountId === targetAccountId)?.amount ?? 0
    : 0;
  const amount = selectedAccountId ? selectedSplitAmount : getDisplayAmount(ctx, transaction);
  const isPositive = selectedAccountId ? selectedSplitAmount > 0 : true;
  // Use the effective date. A floating row is dated today, even when its
  // stored date is in the future, so it is not a Scheduled row.
  const isFuture = getEffectiveDate(transaction) > today;
  // Whether the row shows the ⋯ trigger.
  const showMenuTrigger =
    ctx.hasRowActions && !isProjected && !isPlaidPending && ctx.hasRowMenuActions(transaction);
  return { isProjected, isPlaidPending, amount, isPositive, isFuture, showMenuTrigger };
}

/**
 * The props of one row. Each is a primitive or an object that keeps its
 * identity while it does not change, so that the memo can skip the row.
 */
interface RowProps {
  transaction: DisplayTransaction;
  ctx: RegisterRowContext;
  /** The running balance after this row. */
  balance: number;
  /** Today, YYYY-MM-DD, in the app's zone. */
  today: string;
  isNew: boolean;
  isHighlight: boolean;
}

function handleRowMouseDown(e: React.MouseEvent) {
  if (e.button !== 2) return;
  e.preventDefault();
}

/** One row of the desktop register table, with the year divider above it. */
export const RegisterRow = memo(function RegisterRow({
  transaction,
  ctx,
  balance,
  today,
  isNew,
  isHighlight,
  previousEffectiveDate,
  isTabStop,
}: RowProps & {
  /** The effective date of the row above, or null for the first row. */
  previousEffectiveDate: string | null;
  /** Whether Tab reaches this row. */
  isTabStop: boolean;
}) {
  const { selectedAccountId, onToggleReconciled } = ctx;
  const { isProjected, isPlaidPending, amount, isPositive, isFuture, showMenuTrigger } =
    rowFigures(ctx, transaction, today);
  const effectiveDate = getEffectiveDate(transaction);
  const dateCell = dateCellFor(effectiveDate, previousEffectiveDate);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTableRowElement>) => {
    // A key on a control in the row (the ⋯ button) is that control's, and a
    // key that a page shortcut took (the second key of "g r") is not ours.
    if (e.target !== e.currentTarget || e.defaultPrevented) return;
    const plain = !e.metaKey && !e.ctrlKey && !e.altKey;
    const editable = !isProjected && !isPlaidPending;
    switch (e.key) {
      case "ArrowDown":
      case "ArrowUp":
      case "Home":
      case "End": {
        if (!plain) return;
        e.preventDefault();
        const rows = Array.from(
          e.currentTarget.parentElement?.querySelectorAll<HTMLElement>("tr[data-row-id]") ?? []
        );
        const index = rows.indexOf(e.currentTarget);
        const next =
          e.key === "Home" ? 0
            : e.key === "End" ? rows.length - 1
              : e.key === "ArrowDown" ? Math.min(index + 1, rows.length - 1)
                : Math.max(index - 1, 0);
        rows[next]?.focus();
        rows[next]?.scrollIntoView?.({ block: "nearest" });
        break;
      }
      case "Enter":
        e.preventDefault();
        ctx.onRowClick(transaction);
        break;
      case "r":
      case "R":
        if (!plain || !editable || !onToggleReconciled) return;
        e.preventDefault();
        onToggleReconciled(transaction.id, !transaction.isReconciled);
        break;
      case "ContextMenu":
      case "F10":
        if (e.key === "F10" && !e.shiftKey) return;
        e.preventDefault();
        ctx.openMenuAt(e.currentTarget.getBoundingClientRect(), transaction, e.currentTarget);
        break;
    }
  };

  return (
    <Fragment>
      {/* The year divider. It has no year attribute, thus the header
          measurement uses the transaction row below it. */}
      {dateCell.dividerYear && (
        <tr data-testid="register-year-divider" className="bg-surface-secondary">
          <td
            colSpan={ctx.registerColumnCount}
            className="px-4 py-1 text-xs font-medium text-fg-tertiary tabular-nums"
          >
            {dateCell.dividerYear}
          </td>
        </tr>
      )}
      <tr
        {...{ [ROW_YEAR_ATTRIBUTE]: effectiveDate.slice(0, 4) }}
        ref={isHighlight ? (ctx.highlightRef as RefObject<HTMLTableRowElement | null>) : undefined}
        data-row-id={transaction.id}
        tabIndex={isTabStop ? 0 : -1}
        aria-keyshortcuts={isProjected || isPlaidPending ? "Enter" : "Enter R Shift+F10"}
        onFocus={(e) => {
          if (e.target === e.currentTarget) ctx.onRowFocus(transaction.id);
        }}
        onKeyDown={handleKeyDown}
        onClick={() => ctx.onRowClick(transaction)}
        onMouseDown={isProjected || isPlaidPending ? undefined : handleRowMouseDown}
        onContextMenu={
          isProjected || isPlaidPending
            ? undefined
            : (e) => {
                e.preventDefault();
                ctx.openMenuAtPoint(e.clientX, e.clientY, transaction);
              }
        }
        className={cn(
          // Named group so the row-actions trigger can reveal itself on
          // hover without colliding with any other group in the tree.
          "group/row transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-border-focus",
          // The sticky header (TransactionList, 40.5px high) covers the top
          // of the scroll area. Without this margin, `scrollIntoView` on
          // ArrowUp puts the focused row behind the header.
          "scroll-mt-11",
          isProjected
            ? "cursor-pointer bg-future hover:bg-future-hover"
            : isPlaidPending
              ? "cursor-pointer border-l-2 border-dashed border-teal-500/50 bg-teal-500/5 hover:bg-teal-500/10"
              : "cursor-pointer",
          !isProjected && !isPlaidPending && isFuture
            ? "bg-future hover:bg-future-hover"
            : !isProjected && !isPlaidPending && "hover:bg-surface-tertiary",
          isNew && "animate-new-row",
          isHighlight && "animate-highlight-row"
        )}
        onAnimationEnd={(e) => ctx.onRowAnimationEnd(e.animationName, isNew, isHighlight)}
      >
        <td className={cn(
          "px-4 py-3 text-sm whitespace-nowrap",
          isProjected ? "text-fg-tertiary italic" : "text-fg-secondary"
        )}>
          {/* With a full date for the screen reader, the short date
              is for the eye only. If not, a reader hears two dates. */}
          {dateCell.visible && dateCell.screenReaderOnly ? (
            <span aria-hidden>{dateCell.visible}</span>
          ) : (
            dateCell.visible
          )}
          {dateCell.screenReaderOnly && (
            <span className="sr-only">{dateCell.screenReaderOnly}</span>
          )}
        </td>
        {ctx.isInvestmentRegister ? (
          renderInvestmentRegisterCells(ctx, transaction, {
            isProjected,
            isPlaidPending,
            isFuture,
          })
        ) : (
          <>
            <td className={cn(
              "px-4 py-3 text-sm",
              isProjected ? "text-fg-tertiary italic" : "text-fg-secondary"
            )}>
              <div className="flex items-center gap-2 min-w-0">
                {renderDateStatePills(transaction, isFuture)}
                <span className="truncate">
                  {transaction.payee?.name ? (
                    transaction.payee.name
                  ) : (
                    <span className="text-fg-tertiary">Unassigned</span>
                  )}
                </span>
                {transaction.checkNumber && renderCheckNumberPill(transaction.checkNumber)}
                {transaction.notes && <NoteIndicator notes={transaction.notes} />}
              </div>
            </td>
            <td className={cn(
              "px-4 py-3 text-sm",
              isProjected ? "text-fg-tertiary italic" : "text-fg-secondary"
            )}>
              {isPlaidPending ? (
                <span className="text-fg-tertiary italic">
                  {transaction.plaidCategory ?? "Unmatched bank transaction"}
                </span>
              ) : (
                renderAccounts(ctx, transaction)
              )}
            </td>
          </>
        )}
        <td
          data-testid={`transaction-amount-${transaction.id}`}
          className={cn(
            "px-4 py-3 text-sm font-medium text-right tabular-nums whitespace-nowrap",
            amountTextClass(isProjected, !!selectedAccountId && amount !== 0, isPositive)
          )}
        >
          {signOf(selectedAccountId, amount, isPositive)}
          {formatCurrency(Math.abs(amount))}
        </td>
        {selectedAccountId && (
          <td
            className={cn(
              "px-4 py-3 text-sm text-right font-medium whitespace-nowrap tabular-nums",
              balanceTextClass(isProjected, isPlaidPending, isFuture, balance, false)
            )}
          >
            {isPlaidPending ? "—" : formatCurrency(balance)}
          </td>
        )}
        {/* Cleared status trails the money rather than leading the row.
            It still gets its own column, so it reads as a vertical run
            the way a chequebook register's does -- but the run now sits
            against Amount and Balance, which is what anyone checking
            whether a figure has cleared is already looking at. The
            mobile card has always put the dot beside the amount; this
            is the register agreeing with it.

            It stops one column short of the row's end on purpose: the
            actions trigger keeps the last column, so reaching for the
            ⋯ menu cannot land on a toggle that writes on one click. */}
        <td className="pl-0 pr-3 py-3">
          {renderReconciledIndicator(ctx, transaction, amount, isProjected || isPlaidPending)}
        </td>
        {/* py-2, not py-3: the trigger is h-7 (28px) while every text
            cell beside it is a 20px line box, so at py-3 the button set
            the row height -- 52px against the 44px the type asks for,
            on every row. */}
        {ctx.hasRowActions && (
          <td className="px-2 py-2 text-right">
            {showMenuTrigger && renderOverflowButton(ctx, transaction, amount)}
          </td>
        )}
      </tr>
    </Fragment>
  );
});

/** One card of the mobile register. */
export const RegisterCard = memo(function RegisterCard({
  transaction,
  ctx,
  balance,
  today,
  isNew,
  isHighlight,
}: RowProps) {
  const { selectedAccountId } = ctx;
  const { isProjected, isPlaidPending, amount, isPositive, isFuture, showMenuTrigger } =
    rowFigures(ctx, transaction, today);
  // In an investment register a trade almost never has a payee: the card
  // shows what the desktop Activity cell shows (BUY VTI, DIV VXUS), not
  // "Unassigned" on every row.
  const activity = ctx.isInvestmentRegister ? investmentActivity(ctx, transaction) : null;
  // One trade: its shares and price, which the desktop gives their own columns.
  const quantity =
    activity && activity.rows.length === 1 && activity.rows[0].sharesText
      ? `${activity.rows[0].sharesText} sh${activity.rows[0].priceText ? ` @ ${activity.rows[0].priceText}` : ""}`
      : null;
  const muted = isProjected || isPlaidPending;

  return (
    <div
      ref={isHighlight ? (ctx.highlightRef as RefObject<HTMLDivElement | null>) : undefined}
      onClick={() => ctx.onRowClick(transaction)}
      className={cn(
        "relative px-3 py-3 cursor-pointer transition-colors",
        isProjected
          ? "bg-future"
          : isPlaidPending
            ? "border-l-2 border-dashed border-teal-500/50 bg-teal-500/5"
            : isFuture
              ? "bg-future"
              : "active:bg-surface-tertiary",
        isNew && "animate-new-row",
        isHighlight && "animate-highlight-row"
      )}
      onAnimationEnd={(e) => ctx.onRowAnimationEnd(e.animationName, isNew, isHighlight)}
    >
      {/* The card opens from the keyboard and names itself to a screen
          reader through this button. It covers the card, so a tap anywhere
          opens it too; the controls in the card sit above it (z-10). */}
      <button
        type="button"
        aria-label={rowOpenLabel(transaction, amount)}
        onClick={(e) => {
          e.stopPropagation();
          ctx.onRowClick(transaction);
        }}
        className="absolute inset-0 w-full cursor-pointer focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-border-focus"
      />
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 min-w-0">
            {renderDateStatePills(transaction, isFuture)}
            {activity ? (
              <div
                className={cn(
                  "min-w-0 flex-1 text-sm",
                  muted ? "text-fg-tertiary italic" : "text-fg-secondary"
                )}
              >
                {activity.lines.length > 0
                  ? renderActivityLines(activity.lines, activity.note)
                  : renderAccounts(ctx, transaction)}
              </div>
            ) : (
              <span className={cn(
                "text-sm font-medium truncate",
                isProjected ? "text-fg-tertiary italic" : "text-fg"
              )}>
                {transaction.payee?.name || <span className="text-fg-tertiary">Unassigned</span>}
              </span>
            )}
            {transaction.checkNumber && renderCheckNumberPill(transaction.checkNumber)}
            {transaction.notes && (
              <span className="relative z-10 inline-flex">
                <NoteIndicator notes={transaction.notes} />
              </span>
            )}
          </div>
          {!activity && (
            // The category (the other side of the transaction), as the
            // desktop's Category column shows it.
            <div
              data-testid={`transaction-card-category-${transaction.id}`}
              className={cn(
                "text-xs mt-0.5 min-w-0 overflow-hidden",
                muted ? "text-fg-tertiary italic" : "text-fg-secondary"
              )}
            >
              {isPlaidPending
                ? transaction.plaidCategory ?? "Unmatched bank transaction"
                : renderAccounts(ctx, transaction)}
            </div>
          )}
          <div className={cn(
            "text-xs mt-0.5",
            isProjected ? "text-fg-tertiary italic" : "text-fg-tertiary"
          )}>
            {formatDate(getEffectiveDate(transaction))}
            {quantity && <span className="tabular-nums"> · {quantity}</span>}
          </div>
        </div>
        <div className="flex items-start gap-1 shrink-0">
          <div className="text-right">
            <div className={cn(
              "flex items-center justify-end gap-1.5 text-sm font-medium tabular-nums whitespace-nowrap",
              amountTextClass(isProjected, !!selectedAccountId && amount !== 0, isPositive)
            )}>
              <span>
                {signOf(selectedAccountId, amount, isPositive)}
                {formatCurrency(Math.abs(amount))}
              </span>
              <span className="relative z-10">
                {renderReconciledIndicator(ctx, transaction, amount, isProjected || isPlaidPending)}
              </span>
            </div>
            {selectedAccountId && (
              <div className={cn(
                "text-xs tabular-nums",
                balanceTextClass(isProjected, isPlaidPending, isFuture, balance, true)
              )}>
                {isPlaidPending ? "—" : formatCurrency(balance)}
              </div>
            )}
          </div>
          {showMenuTrigger && (
            <span className="relative z-10">{renderOverflowButton(ctx, transaction, amount)}</span>
          )}
        </div>
      </div>
    </div>
  );
});
