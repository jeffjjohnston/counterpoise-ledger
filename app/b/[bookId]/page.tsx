"use client";

import { useCallback } from "react";
import { Link } from "@/lib/navigation";
import { useBookId } from "@/hooks/useBookId";
import { useBookResource } from "@/hooks/useBookResource";
import { AccountCard } from "@/components/accounts/AccountCard";
import { NetWorthCard } from "@/components/dashboard/NetWorthCard";
import { WeeklyReviewCard } from "@/components/dashboard/WeeklyReviewCard";
import { Card, CardHeader } from "@/components/ui/Card";
import { formatCurrency, formatDate, getAccountShortName, getEffectiveDate, toDateString } from "@/lib/wasm-client";
import { cn } from "@/lib/utils";
import { flattenAccounts } from "@/lib/wasm-client";
import { computeNetWorth, effectiveBalance } from "@/lib/net-worth";
import { apiGet } from "@/lib/api-client";
import type { AccountWithBalance, TransactionWithSplits } from "@/types";
import type { AccountMarketValue } from "@/lib/investments";
import { usePageTitle } from "@/hooks/usePageTitle";
import { Skeleton } from "@/components/ui/Skeleton";
import { LoadingRegion } from "@/components/ui/LoadingRegion";

// The tables whose rows the dashboard shows: the accounts and their balances
// (the splits), the recent transactions with their payees, and the market
// values of investment accounts.
const DASHBOARD_TABLES = new Set([
  "accounts", "transactions", "transaction_splits", "payees",
  "investment_splits", "investment_lots", "securities", "security_prices",
]);

// The three lists go on the screen together, so they are one resource.
interface DashboardData {
  accounts: AccountWithBalance[];
  transactions: TransactionWithSplits[];
  marketValues: AccountMarketValue[];
}

const EMPTY_DASHBOARD: DashboardData = { accounts: [], transactions: [], marketValues: [] };

interface AccountSummary {
  type: string;
  accounts: AccountWithBalance[];
  total: number;
}

// The register without accountId opens the favorite account and drops
// highlight. Open the first asset or liability account of the transaction, the
// rule of the weekly review card; else its first account.
function registerHref(bookId: string, transaction: TransactionWithSplits): string {
  const register = transaction.splits.find(
    (split) => split.account.type === "asset" || split.account.type === "liability"
  );
  const accountId = (register ?? transaction.splits[0])?.account.id;
  const account = accountId === undefined ? "" : `accountId=${accountId}&`;
  return `/b/${bookId}/transactions?${account}highlight=${transaction.id}`;
}

export default function HomePage() {
  usePageTitle("Dashboard");
  const bookId = useBookId();
  const loadDashboard = useCallback(async (): Promise<DashboardData> => {
    const today = toDateString(new Date());
    // apiGet throws on a non-2xx response, so a failure of one of the three
    // requests makes the load fail. A JSON error body thus cannot go on the
    // screen as a list.
    const [accountsData, transactionsData, marketValuesData] = await Promise.all([
      apiGet<AccountWithBalance[]>(
        `/api/b/${bookId}/accounts?includeInactive=true&asOfDate=${today}`
      ),
      apiGet<TransactionWithSplits[]>(
        `/api/b/${bookId}/transactions?limit=5&endDate=${today}`
      ),
      apiGet<AccountMarketValue[]>(
        `/api/b/${bookId}/investments/account-values?asOfDate=${today}`
      ),
    ]);
    return {
      accounts: flattenAccounts(accountsData),
      transactions: Array.isArray(transactionsData) ? transactionsData : [],
      marketValues: Array.isArray(marketValuesData) ? marketValuesData : [],
    };
  }, [bookId]);
  // A reload after a change by another client (an MCP tool, another tab, a
  // scheduled job) keeps the page on the screen: it does not show the
  // loading skeleton.
  const { data: { accounts, transactions, marketValues }, loading, error } = useBookResource({
    initial: EMPTY_DASHBOARD,
    load: loadDashboard,
    tables: DASHBOARD_TABLES,
    loadError: "Could not load dashboard data.",
    refreshError: "Could not refresh the dashboard.",
  });

  const activeAccounts = accounts.filter((a) => a.isActive);

  // Create market value map for investment accounts
  const marketValueMap = new Map(
    marketValues.map((mv) => [mv.accountId, mv.marketValueCents])
  );

  // For an investment account, the balance is market value plus the cash child
  const getEffectiveBalance = (account: AccountWithBalance): number =>
    effectiveBalance(account, accounts, marketValueMap);

  const accountsByType = activeAccounts.reduce(
    (acc, account) => {
      if (!acc[account.type]) {
        acc[account.type] = {
          type: account.type,
          accounts: [],
          total: 0,
        };
      }
      acc[account.type].accounts.push(account);
      // Only add to total if not an investment cash account (its balance is
      // already included in the parent investment account's effective balance)
      if (!account.isInvestmentCash) {
        acc[account.type].total += getEffectiveBalance(account);
      }
      return acc;
    },
    {} as Record<string, AccountSummary>
  );

  const { assets, liabilities, netWorth } = computeNetWorth(accounts, marketValues);

  // Split balance sheet into left (assets) and right (liabilities + equity)
  const leftTypes = ["asset"].filter((t) => accountsByType[t]);
  const rightTypes = ["liability", "equity"].filter((t) => accountsByType[t]);

  if (error) {
    return (
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        <p className="text-danger">{error}</p>
      </div>
    );
  }

  if (loading) {
    return (
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        <LoadingRegion label="Loading the dashboard" className="space-y-8">
          <Skeleton className="h-32 rounded-lg" />
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            {[1, 2, 3].map((i) => (
              <Skeleton key={i} className="h-48 rounded-lg" />
            ))}
          </div>
        </LoadingRegion>
      </div>
    );
  }

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
      <div className="mb-8">
        <h1 className="text-xl md:text-2xl font-bold text-fg mb-4 md:mb-6">Dashboard</h1>

        {/* Three KPI cards as one matched set: identical white fill, distinguished
            only by a colored left border (category cue). Figures stay neutral so
            red/green is reserved for genuinely signed values — e.g. a negative net
            worth. (Findings #1 and #5.) */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 md:gap-6 mb-6 md:mb-8">
          <div className="bg-surface rounded-lg border border-border shadow-soft p-4 md:p-6 border-l-4 border-l-fg-success">
            <p className="text-xs md:text-sm font-medium text-fg-tertiary mb-1">Assets</p>
            <p className="text-xl md:text-2xl font-bold text-fg tabular-nums">
              {formatCurrency(assets)}
            </p>
          </div>
          <div className="bg-surface rounded-lg border border-border shadow-soft p-4 md:p-6 border-l-4 border-l-fg-danger">
            <p className="text-xs md:text-sm font-medium text-fg-tertiary mb-1">Liabilities</p>
            <p className="text-xl md:text-2xl font-bold text-fg tabular-nums">
              {formatCurrency(liabilities)}
            </p>
          </div>
          <div className="bg-surface rounded-lg border border-border shadow-soft p-4 md:p-6 border-l-4 border-l-accent">
            <p className="text-xs md:text-sm font-medium text-fg-tertiary mb-1">Net Worth</p>
            <p
              className={cn(
                "text-xl md:text-2xl font-bold tabular-nums",
                netWorth >= 0 ? "text-fg" : "text-fg-danger"
              )}
            >
              {formatCurrency(netWorth)}
            </p>
          </div>
        </div>
        <WeeklyReviewCard bookId={bookId} />
        <NetWorthCard bookId={bookId} />
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 md:gap-8 mb-6 md:mb-8">
        <div>
          <h2 className="text-lg font-semibold text-fg mb-4">Assets</h2>
          <div className="space-y-4">
            {leftTypes.map((type) => (
              <AccountCard
                key={type}
                type={type}
                accounts={accountsByType[type].accounts}
                total={accountsByType[type].total}
                marketValueMap={marketValueMap}
                basePath={`/b/${bookId}/transactions`}
              />
            ))}
            {leftTypes.length === 0 && (
              <p className="text-fg-tertiary text-sm">No asset accounts</p>
            )}
          </div>
        </div>

        <div>
          <h2 className="text-lg font-semibold text-fg mb-4">
            Liabilities & Equity
          </h2>
          <div className="space-y-4">
            {rightTypes.map((type) => (
              <AccountCard
                key={type}
                type={type}
                accounts={accountsByType[type].accounts}
                total={accountsByType[type].total}
                marketValueMap={marketValueMap}
                basePath={`/b/${bookId}/transactions`}
              />
            ))}
            {rightTypes.length === 0 && (
              <p className="text-fg-tertiary text-sm">No liability or equity accounts</p>
            )}
          </div>
        </div>
      </div>

      <Card>
        <CardHeader
          action={
            <Link
              href={`/b/${bookId}/transactions`}
              className="text-sm text-fg-accent hover:text-fg-accent font-medium"
            >
              View All
            </Link>
          }
        >
          <h2 className="text-base md:text-lg font-semibold text-fg">
            Recent Transactions
          </h2>
        </CardHeader>
        <div className="divide-y divide-border-secondary">
          {transactions.length === 0 ? (
            <div className="px-6 py-8 text-center text-fg-tertiary">
              No transactions yet.{" "}
              <Link
                href={`/b/${bookId}/transactions`}
                className="text-fg-accent hover:underline"
              >
                Add your first transaction
              </Link>
            </div>
          ) : (
            transactions.map((transaction) => {
              const amount =
                transaction.splits.length > 0
                  ? Math.max(...transaction.splits.map((s) => Math.abs(s.amount)))
                  : 0;
              // A floating transaction is dated today until it clears: the
              // server sorts it by that date, so show the same date.
              const date = formatDate(getEffectiveDate(transaction));

              return (
                <Link
                  key={transaction.id}
                  href={registerHref(bookId, transaction)}
                  className="px-3 md:px-6 py-3 md:py-4 flex items-center justify-between hover:bg-surface-tertiary transition-colors gap-3"
                >
                  <div className="flex items-center gap-3 md:gap-4 min-w-0">
                    <div className="hidden sm:block text-sm text-fg-tertiary w-20 tabular-nums shrink-0">
                      {date}
                    </div>
                    <div className="min-w-0">
                      <p className={cn(
                        "text-sm font-medium truncate",
                        (transaction.payee?.name || transaction.description) ? "text-fg" : "text-fg-tertiary italic"
                      )}>
                        {transaction.payee?.name || transaction.description || "No description"}
                      </p>
                      <p className="text-13 text-fg-tertiary truncate">
                        <span className="sm:hidden">{date} &middot; </span>
                        {transaction.splits
                          .map((s) => getAccountShortName(s.account.name))
                          .join(" / ")}
                      </p>
                    </div>
                  </div>
                  <div className="text-sm font-medium text-fg tabular-nums shrink-0">
                    {formatCurrency(amount)}
                  </div>
                </Link>
              );
            })
          )}
        </div>
      </Card>
    </div>
  );
}
