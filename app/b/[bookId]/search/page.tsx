"use client";

import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import { Link, useRouter, useSearchParams } from "@/lib/navigation";
import { useBookId } from "@/hooks/useBookId";
import { DateRangeFilter } from "@/components/ui/DateRangeFilter";
import { Button } from "@/components/ui/Button";
import { FormError } from "@/components/ui/FormError";
import { formatCurrency, formatDate } from "@/lib/wasm-client";
import { getOccurrenceDate } from "@/lib/wasm-client";
import { cn } from "@/lib/utils";
import { apiGet } from "@/lib/api-client";
import { useLiveReload } from "@/components/BookChangesProvider";
import { useLatestRequest } from "@/hooks/useLatestRequest";
import { usePageTitle } from "@/hooks/usePageTitle";
import { Skeleton } from "@/components/ui/Skeleton";
import { LoadingRegion } from "@/components/ui/LoadingRegion";

// The tables that a search reads: the transactions with their splits and
// payees, and the accounts, payees and recurring rules that match by name.
const SEARCH_TABLES = [
  "transactions", "transaction_splits", "payees", "accounts", "recurring_rules",
];

type SearchSplit = {
  accountId: number;
  accountName: string;
  amount: number;
  isFavorite: boolean;
  subtype: string | null;
  isInvestmentCash: boolean;
};

type SearchTransaction = {
  id: number;
  date: string;
  description: string | null;
  checkNumber: string | null;
  payee: { id: number; name: string } | null;
  splits: SearchSplit[];
};

type SearchAccount = {
  id: number;
  name: string;
  type: string;
  subtype: string | null;
  isFavorite: boolean;
};

type SearchPayee = {
  id: number;
  name: string;
};

type SearchRecurringRule = {
  id: number;
  name: string;
  frequency: string;
  nextDate: string;
  businessDaysOnly: boolean;
  isActive: boolean;
};

type SearchBucket<T> = {
  items: T[];
  total: number;
  truncated: boolean;
};

type SearchResults = {
  transactions: SearchTransaction[];
  accounts: SearchBucket<SearchAccount>;
  payees: SearchBucket<SearchPayee>;
  recurringRules: SearchBucket<SearchRecurringRule>;
};

/** "Accounts (5)", or "Accounts (25 of 112)" when the LIMIT cut the list. */
function bucketHeading(label: string, bucket: SearchBucket<unknown>): string {
  return bucket.truncated
    ? `${label} (${bucket.items.length} of ${bucket.total})`
    : `${label} (${bucket.items.length})`;
}

function pickBestAccount(splits: SearchSplit[]): number | null {
  if (splits.length === 0) return null;

  // Priority: favorite > bank/credit_card > not investment cash > first
  const favorite = splits.find((s) => s.isFavorite);
  if (favorite) return favorite.accountId;

  const bankOrCC = splits.find(
    (s) => s.subtype === "bank" || s.subtype === "credit_card"
  );
  if (bankOrCC) return bankOrCC.accountId;

  const nonInvestmentCash = splits.find((s) => !s.isInvestmentCash);
  if (nonInvestmentCash) return nonInvestmentCash.accountId;

  return splits[0].accountId;
}

function SearchPageInner() {
  const bookId = useBookId();
  const searchParams = useSearchParams();
  const router = useRouter();
  const prefix = `/b/${bookId}`;

  const initialQuery = searchParams.get("q") || "";
  const [query, setQuery] = useState(initialQuery);
  const [startDate, setStartDate] = useState(
    searchParams.get("startDate") || ""
  );
  const [endDate, setEndDate] = useState(searchParams.get("endDate") || "");
  const [results, setResults] = useState<SearchResults | null>(null);
  const [loading, setLoading] = useState(false);
  const [hasSearched, setHasSearched] = useState(false);
  // The search that the user started failed. Its results are unknown, so the
  // page says so instead of "No results found" or the last query's results.
  const [failed, setFailed] = useState(false);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  // A live update can start a search while another is in flight. Only the
  // latest request may publish.
  const latestRequest = useLatestRequest();
  // The last search that the user started, which a live reload runs again.
  // Null when the query is empty.
  const lastSearch = useRef<{ q: string; sd: string; ed: string } | null>(null);

  // `background` is true for a live reload. It runs the same search again,
  // and keeps the results and the scroll position: it does not show
  // "Searching...", and it does not change the URL.
  const doSearch = useCallback(
    async (q: string, sd: string, ed: string, background = false) => {
      const trimmed = q.trim();

      if (background) {
        if (!trimmed) return;
      } else {
        lastSearch.current = trimmed ? { q: trimmed, sd, ed } : null;
      }

      // Update URL
      const params = new URLSearchParams();
      if (trimmed) params.set("q", trimmed);
      if (sd) params.set("startDate", sd);
      if (ed) params.set("endDate", ed);
      const qs = params.toString();
      if (!background) {
        router.replace(`${prefix}/search${qs ? `?${qs}` : ""}`, {
          scroll: false,
        });
      }

      // Cancel previous request
      abortRef.current?.abort();
      const isLatest = latestRequest();

      if (!trimmed) {
        abortRef.current = null;
        setLoading(false);
        setResults(null);
        setHasSearched(false);
        setFailed(false);
        return;
      }

      const controller = new AbortController();
      abortRef.current = controller;

      if (!background) {
        setLoading(true);
        setHasSearched(true);
        setFailed(false);
      }
      try {
        const searchParams = new URLSearchParams({ q: trimmed });
        if (sd) searchParams.set("startDate", sd);
        if (ed) searchParams.set("endDate", ed);

        const data = await apiGet<SearchResults>(
          `/api/b/${bookId}/search?${searchParams.toString()}`,
          { signal: controller.signal }
        );
        if (!isLatest()) return;
        setResults(data);
        setFailed(false);
      } catch (e) {
        // The controller's own signal is the authoritative answer to "was this
        // cancelled?". Name matching alone misses a Firefox abort and a body
        // truncated mid-stream, both of which reject with TypeError.
        if (controller.signal.aborted) return;
        if (e instanceof DOMException && e.name === "AbortError") return;
        if (!isLatest()) return;
        // A failed live reload keeps the results that are on the screen.
        if (background) return;
        setResults(null);
        setFailed(true);
      } finally {
        // A later request owns the loading state.
        if (isLatest()) setLoading(false);
      }
    },
    [bookId, latestRequest, prefix, router]
  );

  // Another client (an MCP tool, another tab, a scheduled job) changed the
  // book. Run the last search again. The query and the date range in the
  // fields stay as the user left them.
  const reload = useCallback(() => {
    const last = lastSearch.current;
    if (last) void doSearch(last.q, last.sd, last.ed, true);
  }, [doSearch]);
  useLiveReload(SEARCH_TABLES, reload);

  // Debounced search on query/date changes
  useEffect(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => {
      // doSearch already catches its own errors (including abort) in a
      // try/finally; it cannot reject.
      void doSearch(query, startDate, endDate);
    }, 300);
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, [query, startDate, endDate, doSearch]);

  // Autofocus
  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (debounceRef.current) clearTimeout(debounceRef.current);
    // doSearch already catches its own errors (including abort) in a
    // try/finally; it cannot reject.
    void doSearch(query, startDate, endDate);
  };

  const totalResults = results
    ? results.transactions.length +
      results.accounts.items.length +
      results.payees.items.length +
      results.recurringRules.items.length
    : 0;

  return (
    <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
      <h1 className="text-2xl font-bold text-fg mb-6">Search</h1>

      <form onSubmit={handleSubmit} className="space-y-4 mb-8">
        <div className="relative">
          <svg
            className="absolute left-3 top-1/2 -translate-y-1/2 w-5 h-5 text-fg-tertiary"
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={2}
              d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z"
            />
          </svg>
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            aria-label="Search this book"
            placeholder="Search transactions, accounts, payees, recurring rules..."
            spellCheck={false}
            autoComplete="off"
            className="block w-full rounded-lg border border-border bg-surface-inset text-fg pl-10 pr-4 py-2.5 text-sm focus:border-border-focus focus:outline-hidden focus:ring-1 focus:ring-border-focus"
          />
        </div>
        <DateRangeFilter
          startDate={startDate}
          endDate={endDate}
          onStartDateChange={setStartDate}
          onEndDateChange={setEndDate}
          onClear={() => {
            setStartDate("");
            setEndDate("");
          }}
        />
      </form>

      {loading && (
        <div className="text-center py-8 text-fg-tertiary">Searching...</div>
      )}

      {!loading && failed && (
        <div className="flex flex-col items-center gap-3 py-12">
          <FormError message="Search failed. Try again." />
          <Button variant="secondary" onClick={() => void doSearch(query, startDate, endDate)}>
            Try again
          </Button>
        </div>
      )}

      {!loading && hasSearched && !failed && totalResults === 0 && (
        <div className="text-center py-12 text-fg-tertiary">
          No results found for &ldquo;{query.trim()}&rdquo;
        </div>
      )}

      {!loading && results && totalResults > 0 && (
        <div className="space-y-8">
          {/* Transactions */}
          {results.transactions.length > 0 && (
            <section>
              <h2 className="text-sm font-semibold text-fg-tertiary uppercase tracking-wide mb-3">
                Transactions ({results.transactions.length})
              </h2>
              <div className="bg-surface rounded-lg border border-border shadow-soft overflow-hidden">
                <table className="min-w-full divide-y divide-border">
                  <thead className="bg-surface-secondary">
                    <tr>
                      <th className="px-4 py-2.5 text-left text-xs font-medium text-fg-tertiary uppercase">
                        Date
                      </th>
                      <th className="px-4 py-2.5 text-left text-xs font-medium text-fg-tertiary uppercase">
                        Description / Payee
                      </th>
                      <th className="px-4 py-2.5 text-left text-xs font-medium text-fg-tertiary uppercase">
                        Account(s)
                      </th>
                      <th className="px-4 py-2.5 text-right text-xs font-medium text-fg-tertiary uppercase">
                        Amount
                      </th>
                      <th className="px-4 py-2.5 text-left text-xs font-medium text-fg-tertiary uppercase">
                        Check #
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border-secondary">
                    {results.transactions.map((txn) => {
                      const bestAccountId = pickBestAccount(txn.splits);
                      const maxAmount = txn.splits.reduce(
                        (max, s) => Math.max(max, Math.abs(s.amount)),
                        0
                      );
                      return (
                        <tr key={txn.id} className="hover:bg-surface-tertiary">
                          <td className="px-4 py-2.5 text-sm text-fg-secondary whitespace-nowrap">
                            <Link
                              href={`${prefix}/transactions?accountId=${bestAccountId}&highlight=${txn.id}`}
                              className="hover:text-fg-accent"
                            >
                              {formatDate(txn.date)}
                            </Link>
                          </td>
                          <td className="px-4 py-2.5 text-sm text-fg">
                            <Link
                              href={`${prefix}/transactions?accountId=${bestAccountId}&highlight=${txn.id}`}
                              className="hover:text-fg-accent"
                            >
                              {txn.payee?.name || txn.description || "—"}
                              {txn.payee && txn.description && (
                                <span className="text-fg-tertiary ml-1">
                                  — {txn.description}
                                </span>
                              )}
                            </Link>
                          </td>
                          <td className="px-4 py-2.5 text-sm text-fg-tertiary max-w-48 truncate">
                            {txn.splits
                              .map((s) => shortName(s.accountName))
                              .join(", ")}
                          </td>
                          <td className="px-4 py-2.5 text-sm text-right font-medium text-fg whitespace-nowrap tabular-nums">
                            {formatCurrency(maxAmount)}
                          </td>
                          <td className="px-4 py-2.5 text-sm text-fg-tertiary">
                            {txn.checkNumber || ""}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {/* Accounts */}
          {results.accounts.items.length > 0 && (
            <section>
              <h2 className="text-sm font-semibold text-fg-tertiary uppercase tracking-wide mb-3">
                {bucketHeading("Accounts", results.accounts)}
              </h2>
              <div className="bg-surface rounded-lg border border-border shadow-soft overflow-hidden">
                <table className="min-w-full divide-y divide-border">
                  <thead className="bg-surface-secondary">
                    <tr>
                      <th className="px-4 py-2.5 text-left text-xs font-medium text-fg-tertiary uppercase">
                        Name
                      </th>
                      <th className="px-4 py-2.5 text-left text-xs font-medium text-fg-tertiary uppercase">
                        Type
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border-secondary">
                    {results.accounts.items.map((acct) => (
                      <tr key={acct.id} className="hover:bg-surface-tertiary">
                        <td className="px-4 py-2.5 text-sm text-fg">
                          <Link
                            href={`${prefix}/accounts?highlight=${acct.id}`}
                            className="hover:text-fg-accent"
                          >
                            {acct.name}
                          </Link>
                        </td>
                        <td className="px-4 py-2.5 text-sm text-fg-tertiary capitalize">
                          {acct.type}
                          {acct.subtype && ` (${acct.subtype.replace("_", " ")})`}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {/* Payees */}
          {results.payees.items.length > 0 && (
            <section>
              <h2 className="text-sm font-semibold text-fg-tertiary uppercase tracking-wide mb-3">
                {bucketHeading("Payees", results.payees)}
              </h2>
              <div className="bg-surface rounded-lg border border-border shadow-soft overflow-hidden">
                <table className="min-w-full divide-y divide-border">
                  <thead className="bg-surface-secondary">
                    <tr>
                      <th className="px-4 py-2.5 text-left text-xs font-medium text-fg-tertiary uppercase">
                        Name
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border-secondary">
                    {results.payees.items.map((payee) => (
                      <tr key={payee.id} className="hover:bg-surface-tertiary">
                        <td className="px-4 py-2.5 text-sm text-fg">
                          <Link
                            href={`${prefix}/transactions?payeeId=${payee.id}`}
                            className="hover:text-fg-accent"
                          >
                            {payee.name}
                          </Link>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {/* Recurring Rules */}
          {results.recurringRules.items.length > 0 && (
            <section>
              <h2 className="text-sm font-semibold text-fg-tertiary uppercase tracking-wide mb-3">
                {bucketHeading("Recurring Rules", results.recurringRules)}
              </h2>
              <div className="bg-surface rounded-lg border border-border shadow-soft overflow-hidden">
                <table className="min-w-full divide-y divide-border">
                  <thead className="bg-surface-secondary">
                    <tr>
                      <th className="px-4 py-2.5 text-left text-xs font-medium text-fg-tertiary uppercase">
                        Name
                      </th>
                      <th className="px-4 py-2.5 text-left text-xs font-medium text-fg-tertiary uppercase">
                        Frequency
                      </th>
                      <th className="px-4 py-2.5 text-left text-xs font-medium text-fg-tertiary uppercase">
                        Next Date
                      </th>
                      <th className="px-4 py-2.5 text-left text-xs font-medium text-fg-tertiary uppercase">
                        Status
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border-secondary">
                    {results.recurringRules.items.map((rule) => (
                      <tr key={rule.id} className="hover:bg-surface-tertiary">
                        <td className="px-4 py-2.5 text-sm text-fg">
                          <Link
                            href={`${prefix}/recurring/${rule.id}`}
                            className="hover:text-fg-accent"
                          >
                            {rule.name}
                          </Link>
                        </td>
                        <td className="px-4 py-2.5 text-sm text-fg-tertiary capitalize">
                          {rule.frequency}
                        </td>
                        <td className="px-4 py-2.5 text-sm text-fg-tertiary">
                          {formatDate(
                            getOccurrenceDate(
                              rule.nextDate,
                              rule.businessDaysOnly
                            )
                          )}
                        </td>
                        <td className="px-4 py-2.5 text-sm">
                          <span
                            className={cn(
                              "px-2 py-0.5 rounded-full text-xs",
                              rule.isActive
                                ? "bg-success-subtle text-fg-success"
                                : "bg-surface-tertiary text-fg-tertiary"
                            )}
                          >
                            {rule.isActive ? "Active" : "Inactive"}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}
        </div>
      )}
    </div>
  );
}

function shortName(fullName: string): string {
  const lastColon = fullName.lastIndexOf(":");
  return lastColon === -1 ? fullName : fullName.substring(lastColon + 1);
}

export default function SearchPage() {
  usePageTitle("Search");
  return (
    <Suspense
      fallback={
        <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
          <LoadingRegion label="Loading search" className="space-y-4">
            {[1, 2, 3].map((i) => (
              <Skeleton key={i} className="h-24 rounded-lg" />
            ))}
          </LoadingRegion>
        </div>
      }
    >
      <SearchPageInner />
    </Suspense>
  );
}
