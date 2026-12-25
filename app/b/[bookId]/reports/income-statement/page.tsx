"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useBookId } from "@/hooks/useBookId";
import { useBookResource } from "@/hooks/useBookResource";
import { useLiveReload } from "@/components/BookChangesProvider";
import { AccountCard } from "@/components/accounts/AccountCard";
import { IncomeStatementCharts } from "@/components/reports/IncomeStatementCharts";
import { Button } from "@/components/ui/Button";
import { FormError } from "@/components/ui/FormError";
import { Input } from "@/components/ui/Input";
import { Select } from "@/components/ui/Select";
import { formatCurrency } from "@/lib/wasm-client";
import { getDisplayBalance, flattenAccounts } from "@/lib/wasm-client";
import { csvEscape, datedCsvFilename, triggerDownload } from "@/lib/csv";
import { apiGet } from "@/lib/api-client";
import { choiceParam, dateParam, useQueryUpdate } from "@/lib/url-state";
import { useSearchParams } from "@/lib/navigation";
import type { AccountWithBalance } from "@/types";
import { usePageTitle } from "@/hooks/usePageTitle";
import { Skeleton } from "@/components/ui/Skeleton";
import { LoadingRegion } from "@/components/ui/LoadingRegion";

// The tables that the page reads: the accounts with their all-time balances,
// and the splits and their transactions (the dates) for a period.
const STATEMENT_TABLES = new Set(["accounts", "transaction_splits", "transactions"]);

interface AccountSummary {
  type: string;
  accounts: AccountWithBalance[];
  total: number;
}

type IncomePeriod =
  | "all"
  | "current_month"
  | "last_month"
  | "current_year"
  | "last_year"
  | "custom";

const INCOME_PERIODS: readonly IncomePeriod[] = [
  "all",
  "current_month",
  "last_month",
  "current_year",
  "last_year",
  "custom",
];

type IncomeStatementAccountSummary = {
  accountId: number;
  name: string;
  type: "income" | "expense";
  balance: number;
};

const INCOME_PERIOD_OPTIONS = [
  { value: "all", label: "All time" },
  { value: "current_month", label: "Current month" },
  { value: "last_month", label: "Last month" },
  { value: "current_year", label: "Current year" },
  { value: "last_year", label: "Last year" },
  { value: "custom", label: "Custom" },
];

const formatDateInput = (date: Date) => {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
};

const getIncomePeriodRange = (
  period: IncomePeriod,
  customStartDate: string,
  customEndDate: string
) => {
  const now = new Date();

  switch (period) {
    case "current_month": {
      const start = new Date(now.getFullYear(), now.getMonth(), 1);
      return {
        startDate: formatDateInput(start),
        endDate: formatDateInput(now),
      };
    }
    case "last_month": {
      const start = new Date(now.getFullYear(), now.getMonth() - 1, 1);
      const end = new Date(now.getFullYear(), now.getMonth(), 0);
      return {
        startDate: formatDateInput(start),
        endDate: formatDateInput(end),
      };
    }
    case "current_year": {
      const start = new Date(now.getFullYear(), 0, 1);
      return {
        startDate: formatDateInput(start),
        endDate: formatDateInput(now),
      };
    }
    case "last_year": {
      const start = new Date(now.getFullYear() - 1, 0, 1);
      const end = new Date(now.getFullYear() - 1, 11, 31);
      return {
        startDate: formatDateInput(start),
        endDate: formatDateInput(end),
      };
    }
    case "custom": {
      if (!customStartDate || !customEndDate) {
        return { startDate: null, endDate: null };
      }
      return { startDate: customStartDate, endDate: customEndDate };
    }
    default:
      return { startDate: null, endDate: null };
  }
};

export default function IncomeStatementPage() {
  usePageTitle("Income Statement");
  const bookId = useBookId();
  const loadAccounts = useCallback(async () => {
    try {
      return flattenAccounts(await apiGet<AccountWithBalance[]>(
        `/api/b/${bookId}/accounts?includeInactive=true`
      ));
    } catch (err) {
      console.error("Failed to load accounts:", err);
      throw err;
    }
  }, [bookId]);
  // A reload after a change by another client (an MCP tool, another tab, a
  // scheduled job) keeps the period and the custom dates. A failed reload
  // keeps the accounts on the screen and writes only to the console.
  const { data: accounts, loading, error } = useBookResource<AccountWithBalance[]>({
    initial: [],
    load: loadAccounts,
    tables: STATEMENT_TABLES,
    loadError: "Could not load accounts.",
  });
  // The period lives in the URL, so a reload and Back keep it.
  const searchParams = useSearchParams();
  const updateQuery = useQueryUpdate();
  const incomePeriod = choiceParam(searchParams, "period", INCOME_PERIODS, "current_year");
  const customStartDate = dateParam(searchParams, "from");
  const customEndDate = dateParam(searchParams, "to");
  const setIncomePeriod = (period: IncomePeriod) =>
    updateQuery({ period: period === "current_year" ? null : period });
  const setCustomStartDate = (date: string) => updateQuery({ from: date });
  const setCustomEndDate = (date: string) => updateQuery({ to: date });
  const [incomeStatementAccounts, setIncomeStatementAccounts] = useState<
    IncomeStatementAccountSummary[]
  >([]);
  const [incomeStatementLoading, setIncomeStatementLoading] = useState(false);
  // The period request failed (not a background reload). The statement is
  // then unknown: without this, every account would read $0.00.
  const [periodError, setPeriodError] = useState(false);
  // Each live update adds one. The period request runs again on a change.
  const [statementRevision, setStatementRevision] = useState(0);

  // The period (book and dates) of the period totals on the screen. A
  // request for the same period is a background reload: it does not show the
  // loading text, and if it fails, the old totals stay.
  const shownPeriod = useRef<string | null>(null);

  // The same change makes the period totals old. They load again in the
  // effect below.
  useLiveReload(STATEMENT_TABLES, () => {
    setStatementRevision((revision) => revision + 1);
  });

  useEffect(() => {
    if (incomePeriod !== "custom") return;

    const now = new Date();
    if (!customStartDate || !customEndDate) {
      updateQuery({
        from: customStartDate || formatDateInput(new Date(now.getFullYear(), now.getMonth(), 1)),
        to: customEndDate || formatDateInput(now),
      });
    }
  }, [incomePeriod, customStartDate, customEndDate, updateQuery]);

  const incomePeriodRange = useMemo(
    () => getIncomePeriodRange(incomePeriod, customStartDate, customEndDate),
    [incomePeriod, customStartDate, customEndDate]
  );

  useEffect(() => {
    if (incomePeriod === "all") {
      shownPeriod.current = null;
      setIncomeStatementAccounts([]);
      setIncomeStatementLoading(false);
      setPeriodError(false);
      return;
    }

    if (!incomePeriodRange.startDate || !incomePeriodRange.endDate) {
      shownPeriod.current = null;
      setIncomeStatementAccounts([]);
      setIncomeStatementLoading(false);
      setPeriodError(false);
      return;
    }

    const period = `${bookId}|${incomePeriodRange.startDate}|${incomePeriodRange.endDate}`;
    const background = shownPeriod.current === period;

    const params = new URLSearchParams({
      startDate: incomePeriodRange.startDate,
      endDate: incomePeriodRange.endDate,
    });

    // The abort on cleanup also makes the latest request win when a live
    // update starts a new request while one is in flight.
    const controller = new AbortController();
    if (!background) {
      // The totals on the screen are now for another period.
      shownPeriod.current = null;
      setIncomeStatementLoading(true);
      setPeriodError(false);
    }
    apiGet<{ accounts?: IncomeStatementAccountSummary[] }>(
      `/api/b/${bookId}/reports/income-statement?${params.toString()}`,
      { signal: controller.signal }
    )
      .then((data) => {
        // apiGet now throws on a non-ok response instead of resolving one,
        // so this fallback is only reachable on a malformed 2xx body — kept
        // rather than restructured around, per the migration plan.
        setIncomeStatementAccounts(data.accounts || []);
        setIncomeStatementLoading(false);
        setPeriodError(false);
        shownPeriod.current = period;
      })
      .catch((error) => {
        // The controller's own signal is the authoritative answer to "was this
        // cancelled?". Name matching alone misses a Firefox abort and a body
        // truncated mid-stream, both of which reject with TypeError.
        if (controller.signal.aborted) return;
        if ((error as { name?: string })?.name === "AbortError") return;
        console.error("Failed to load income statement:", error);
        // A background reload failed. The totals on the screen stay.
        if (background) return;
        setIncomeStatementAccounts([]);
        setIncomeStatementLoading(false);
        setPeriodError(true);
      });

    return () => controller.abort();
  }, [bookId, incomePeriod, incomePeriodRange.startDate, incomePeriodRange.endDate, statementRevision]);

  const activeAccounts = accounts.filter((a) => a.isActive);

  // Build account groups from account balances (all-time) or API data (filtered)
  const accountsByType = activeAccounts.reduce(
    (acc, account) => {
      if (account.type !== "income" && account.type !== "expense") return acc;
      if (!acc[account.type]) {
        acc[account.type] = {
          type: account.type,
          accounts: [],
          total: 0,
        };
      }
      acc[account.type].accounts.push(account);
      acc[account.type].total += account.balance;
      return acc;
    },
    {} as Record<string, AccountSummary>
  );

  const incomeStatementGroups = (() => {
    if (incomePeriod === "all") {
      return accountsByType;
    }

    const balances = new Map<number, number>(
      incomeStatementAccounts.map((account) => [account.accountId, account.balance])
    );

    const groups: Record<string, AccountSummary> = {};
    for (const account of activeAccounts) {
      if (account.type !== "income" && account.type !== "expense") continue;
      const balance = balances.get(account.id) ?? 0;
      if (!groups[account.type]) {
        groups[account.type] = {
          type: account.type,
          accounts: [],
          total: 0,
        };
      }
      groups[account.type].accounts.push({ ...account, balance });
      groups[account.type].total += balance;
    }

    return groups;
  })();

  const incomeStatementTypes = ["income", "expense"].filter(
    (t) => incomeStatementGroups[t]
  );

  // Calculate summary values
  const totalIncome = incomeStatementGroups["income"]
    ? getDisplayBalance(incomeStatementGroups["income"].total, "income")
    : 0;
  const totalExpenses = incomeStatementGroups["expense"]
    ? getDisplayBalance(incomeStatementGroups["expense"].total, "expense")
    : 0;
  const netIncome = totalIncome - totalExpenses;

  // The inputs of the charts. A balance is the own balance of one account.
  const expenseRows = incomeStatementLoading
    ? []
    : (incomeStatementGroups["expense"]?.accounts ?? []).map((account) => ({
        accountId: account.id,
        balance: account.balance,
      }));
  const activeAccountIds = useMemo(
    () => new Set(accounts.filter((account) => account.isActive).map((account) => account.id)),
    [accounts],
  );
  const reportAccounts = useMemo(
    () =>
      accounts.map((account) => ({
        id: account.id,
        name: account.name,
        type: account.type,
        parentId: account.parentId ?? null,
      })),
    [accounts],
  );

  const handleDownloadCsv = () => {
    const periodLabel =
      INCOME_PERIOD_OPTIONS.find((o) => o.value === incomePeriod)?.label ??
      "All time";
    const { startDate, endDate } = incomePeriodRange;
    const rangeSuffix = startDate && endDate ? ` (${startDate} to ${endDate})` : "";

    const sectionLabels: Record<string, string> = {
      income: "Income",
      expense: "Expense",
    };

    const toAmount = (cents: number) => (cents / 100).toFixed(2);

    const lines: string[] = [
      csvEscape("Income Statement"),
      csvEscape(`Period: ${periodLabel}${rangeSuffix}`),
      "",
      ["Section", "Account", "Amount"].map(csvEscape).join(","),
    ];

    for (const type of incomeStatementTypes) {
      const group = incomeStatementGroups[type];
      if (!group) continue;
      const label = sectionLabels[type] ?? type;
      for (const account of group.accounts) {
        lines.push(
          [
            csvEscape(label),
            csvEscape(account.name),
            csvEscape(toAmount(getDisplayBalance(account.balance, type))),
          ].join(",")
        );
      }
      lines.push(
        [
          csvEscape(label),
          csvEscape(`Total ${label}`),
          csvEscape(toAmount(getDisplayBalance(group.total, type))),
        ].join(",")
      );
    }

    lines.push(
      [csvEscape("Summary"), csvEscape("Net Income"), csvEscape(toAmount(netIncome))].join(
        ","
      )
    );

    triggerDownload(datedCsvFilename("income-statement"), lines.join("\n"));
  };

  if (error) {
    return (
      <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        <p className="text-danger">{error}</p>
      </div>
    );
  }

  if (loading) {
    return (
      <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        <LoadingRegion label="Loading the income statement" className="space-y-8">
          <Skeleton className="h-8 w-48 rounded" />
          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            {[1, 2, 3].map((i) => (
              <Skeleton key={i} className="h-24 rounded-lg" />
            ))}
          </div>
          <Skeleton className="h-64 rounded-lg" />
        </LoadingRegion>
      </div>
    );
  }

  return (
    <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
      <div className="flex flex-wrap items-center justify-between gap-3 mb-6">
        <h1 className="text-2xl font-bold text-fg">Income Statement</h1>
        <div className="flex items-center gap-3">
          <Button
            variant="secondary"
            onClick={handleDownloadCsv}
            disabled={incomeStatementLoading || periodError || incomeStatementTypes.length === 0}
          >
            Download CSV
          </Button>
          <div className="w-44">
            <Select
              id="incomePeriod"
              label="Period"
              labelHidden
              value={incomePeriod}
              onChange={(e) => setIncomePeriod(e.target.value as IncomePeriod)}
              options={INCOME_PERIOD_OPTIONS}
            />
          </div>
        </div>
      </div>

      {incomePeriod === "custom" && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-6 max-w-md">
          <Input
            id="incomeStartDate"
            type="date"
            label="Start date"
            value={customStartDate}
            onChange={(e) => setCustomStartDate(e.target.value)}
          />
          <Input
            id="incomeEndDate"
            type="date"
            label="End date"
            value={customEndDate}
            onChange={(e) => setCustomEndDate(e.target.value)}
          />
        </div>
      )}

      {periodError ? (
        <div className="mb-8 space-y-3">
          <FormError message="Could not load the income statement for this period." />
          <Button variant="secondary" onClick={() => setStatementRevision((revision) => revision + 1)}>
            Try again
          </Button>
        </div>
      ) : (
      /* Summary cards */
      <div className="grid grid-cols-1 md:grid-cols-3 gap-6 mb-8">
        <div className="bg-surface rounded-lg border border-border shadow-soft p-6 border-l-4 border-l-fg-success">
          <p className="text-sm font-medium text-fg-tertiary mb-1">Total Income</p>
          <p className="text-2xl font-bold text-fg-success tabular-nums">
            {formatCurrency(totalIncome)}
          </p>
        </div>
        <div className="bg-surface rounded-lg border border-border shadow-soft p-6 border-l-4 border-l-fg-danger">
          <p className="text-sm font-medium text-fg-tertiary mb-1">Total Expenses</p>
          <p className="text-2xl font-bold text-fg-danger tabular-nums">
            {formatCurrency(totalExpenses)}
          </p>
        </div>
        <div className="bg-linear-to-r from-accent to-accent-hover rounded-lg shadow-soft p-6">
          <p className="text-sm font-medium text-fg-on-accent/70 mb-1">Net Income</p>
          <p className="text-2xl font-bold text-fg-on-accent tabular-nums">
            {formatCurrency(netIncome)}
          </p>
        </div>
      </div>
      )}

      <IncomeStatementCharts
        bookId={bookId}
        revision={statementRevision}
        monthlyRange={
          incomePeriod === "all"
            ? {}
            : incomePeriodRange.startDate && incomePeriodRange.endDate
              ? { startDate: incomePeriodRange.startDate, endDate: incomePeriodRange.endDate }
              : null
        }
        expenseRows={expenseRows}
        accounts={reportAccounts}
        activeAccountIds={activeAccountIds}
      />

      {periodError ? null : incomeStatementLoading ? (
        <div className="text-sm text-fg-tertiary">Loading income statement...</div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {incomeStatementTypes.map((type) => {
            const group = incomeStatementGroups[type];
            if (!group) return null;
            return (
              <AccountCard
                key={type}
                type={type}
                accounts={group.accounts}
                total={group.total}
                basePath={`/b/${bookId}/transactions`}
                linkParams={{
                  startDate: incomePeriodRange.startDate ?? undefined,
                  endDate: incomePeriodRange.endDate ?? undefined,
                }}
              />
            );
          })}
          {incomeStatementTypes.length === 0 && (
            <p className="text-fg-tertiary text-sm">
              No income or expense accounts found.
            </p>
          )}
        </div>
      )}
    </div>
  );
}
