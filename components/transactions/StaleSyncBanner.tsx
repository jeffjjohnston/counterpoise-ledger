"use client";

import { useEffect, useRef, useState } from "react";
import { Link } from "@/lib/navigation";
import { cn } from "@/lib/utils";
import { formatCurrency, formatDateShort } from "@/lib/wasm-client";
import { apiGet } from "@/lib/api-client";

type StaleAccount = {
  accountId: number;
  accountName: string;
  count: number;
  oldestDate: string;
};

/** A bank link whose amounts are different (from before the server refused one). */
type MismatchedLink = {
  transactionId: number;
  accountId: number;
  bankAmount: number;
  linkedAmount: number | null;
};

type StaleUnmatchedResponse = {
  totalCount: number;
  accounts: StaleAccount[];
  mismatchedLinks?: MismatchedLink[];
};

/**
 * Warn when a Plaid-synced account has manually entered transactions more
 * than 9 days old (within a 60-day lookback) that no bank transaction has
 * matched — the local entry is either a mistake or its posting is unusually
 * delayed. Marking a transaction reconciled acknowledges it and clears it
 * from the banner.
 */
export function StaleSyncBanner({
  bookId,
  refreshKey,
  compact = false,
  className,
}: {
  bookId: string;
  /** Changing this value re-checks for stale transactions. */
  refreshKey?: unknown;
  compact?: boolean;
  className?: string;
}) {
  const [data, setData] = useState<StaleUnmatchedResponse | null>(null);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const payload = await apiGet<StaleUnmatchedResponse>(
          `/api/b/${bookId}/sync/stale-unmatched`
        );
        if (!cancelled) setData(payload);
      } catch {
        // Banner is best-effort; a failed check leaves current state as is
      }
    };
    // load already catches its own errors (best-effort banner); it cannot
    // reject.
    void load();
    // A sync can match transactions while the page sits open. The page
    // changes refreshKey after each refresh of its data, and it refreshes on
    // each change of the book and each return to the tab, so the banner has
    // no listener of its own: one would load it a second time.
    return () => {
      cancelled = true;
    };
  }, [bookId, refreshKey]); // refreshKey exists only to retrigger the check

  // The compact panel closes when a pointer press or the focus goes outside
  // it. A blur cannot tell this: a click on text in the panel, and in Safari
  // a click on a button, gives no new focus target.
  const panelRef = useRef<HTMLDetailsElement>(null);
  const [panelOpen, setPanelOpen] = useState(false);
  useEffect(() => {
    if (!panelOpen) return;
    const close = (event: Event) => {
      const panel = panelRef.current;
      if (panel && event.target instanceof Node && !panel.contains(event.target)) panel.open = false;
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("focusin", close);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("focusin", close);
    };
  }, [panelOpen]);

  if (!data) return null;
  const mismatched = data.mismatchedLinks ?? [];
  const stale = data.totalCount > 0 && data.accounts.length > 0;
  if (!stale && mismatched.length === 0) return null;
  const warnings = (
    <>
      {mismatched.length > 0 && <MismatchBanner bookId={bookId} links={mismatched} className={className} />}
      {stale && <StaleBanner bookId={bookId} data={data} className={className} />}
    </>
  );
  if (!compact) return warnings;
  // A late sync check must not move the entry form or rows under the pointer.
  const count = (stale ? data.totalCount : 0) + mismatched.length;
  return (
    <details
      ref={panelRef}
      className="ml-2 shrink-0"
      onToggle={event => setPanelOpen(event.currentTarget.open)}
      onKeyDown={event => {
        if (event.key === "Escape") {
          event.currentTarget.open = false;
          event.currentTarget.querySelector("summary")?.focus();
          event.stopPropagation();
        }
      }}
    >
      <summary className="cursor-pointer rounded-md bg-warning-subtle px-2 py-1 text-xs font-medium text-(--fg-warning)">
        {count} <span className="max-sm:sr-only">bank </span>{count === 1 ? "warning" : "warnings"}
      </summary>
      <div className="absolute inset-x-3 top-full z-30 max-h-[50dvh] space-y-2 overflow-auto rounded-lg bg-surface shadow-lg">
        {warnings}
      </div>
    </details>
  );
}

/**
 * Lists the transactions whose amount on the linked account is different from
 * the bank amount. Each one links to the transaction in the register, where
 * the user changes the amount or unlinks.
 */
function MismatchBanner({ bookId, links, className }: { bookId: string; links: MismatchedLink[]; className?: string }) {
  return (
    <div
      className={cn(
        "flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border border-border-warning bg-warning-subtle p-3",
        className
      )}
    >
      <span className="inline-block h-2 w-2 flex-none rounded-full bg-(--fg-warning)" />
      <div className="min-w-0 text-sm font-medium">
        {links.length} linked {links.length === 1 ? "transaction has" : "transactions have"} a different amount from the bank
        <span className="block text-xs font-normal text-fg-tertiary">
          change the amount to the bank amount, or unlink
        </span>
      </div>
      <div className="ml-auto flex flex-wrap items-center gap-2">
        {links.map((link) => (
          <Link
            key={`${link.transactionId}-${link.accountId}`}
            href={`/b/${bookId}/transactions?accountId=${link.accountId}&highlight=${link.transactionId}`}
            className="rounded-full bg-surface px-2.5 py-1 text-xs text-fg-secondary transition-colors hover:text-fg"
          >
            {link.linkedAmount === null ? "no split" : formatCurrency(link.linkedAmount)} → {formatCurrency(link.bankAmount)}
          </Link>
        ))}
      </div>
    </div>
  );
}

function StaleBanner({ bookId, data, className }: { bookId: string; data: StaleUnmatchedResponse; className?: string }) {

  const oldestDate = data.accounts.reduce(
    (oldest, a) => (a.oldestDate < oldest ? a.oldestDate : oldest),
    data.accounts[0].oldestDate
  );

  return (
    <div
      className={cn(
        "flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border border-border-warning bg-warning-subtle p-3",
        className
      )}
    >
      <span className="inline-block h-2 w-2 flex-none rounded-full bg-(--fg-warning)" />
      <div className="min-w-0 text-sm font-medium">
        {data.totalCount}{" "}
        {data.totalCount === 1 ? "transaction" : "transactions"} older than 9
        days with no matching bank transaction
        <span className="block text-xs font-normal text-fg-tertiary">
          oldest {formatDateShort(oldestDate)} · mark reconciled to dismiss
        </span>
      </div>
      <div className="ml-auto flex flex-wrap items-center gap-2">
        {data.accounts.map((a) => (
          <Link
            key={a.accountId}
            href={`/b/${bookId}/transactions?accountId=${a.accountId}`}
            className="rounded-full bg-surface px-2.5 py-1 text-xs text-fg-secondary transition-colors hover:text-fg"
          >
            {a.accountName}
            {data.accounts.length > 1 || a.count > 1 ? ` (${a.count})` : ""}
          </Link>
        ))}
      </div>
    </div>
  );
}
