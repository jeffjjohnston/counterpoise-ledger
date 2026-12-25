"use client";

import { ChartValues } from "@/components/charts/ChartValues";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChartCard } from "@/components/charts/ChartCard";
import { ReportBars } from "@/components/reports/ReportChart";
import { useIsMobile } from "@/hooks/useIsMobile";
import { apiGet } from "@/lib/api-client";
import {
  type CategoryRow,
  toCategoryChart,
  toMonthlyChart,
} from "@/lib/income-statement-chart";
import type { ReportAccount, ReportSplit } from "@/lib/reports";
import { formatCurrency } from "@/lib/wasm-client";
import { Skeleton } from "@/components/ui/Skeleton";
import { LoadingRegion } from "@/components/ui/LoadingRegion";

/** The dates of the page period. No date means all time. */
type MonthlyRange = { startDate?: string; endDate?: string };

/** Chart heights as [below the breakpoint, above it]. */
const MONTHLY_HEIGHT: [number, number] = [160, 200];

/**
 * The monthly chart and its states. It mounts only while the card shows the
 * chart, so a hidden chart sends no request.
 */
function MonthlyBars({ bookId, range, revision, activeAccountIds, onTooShort }: {
  bookId: string;
  range: MonthlyRange;
  revision: number;
  activeAccountIds: ReadonlySet<number>;
  onTooShort: (tooShort: boolean) => void;
}) {
  const [splits, setSplits] = useState<ReportSplit[] | null>(null);
  const [failed, setFailed] = useState(false);
  const isMobile = useIsMobile();
  const height = MONTHLY_HEIGHT[isMobile ? 0 : 1];
  const { startDate, endDate } = range;
  // The range that the shown splits belong to. A new revision of the same
  // range is a live reload: the chart stays on the screen while it loads, and
  // stays if the reload fails.
  const shownKey = useRef<string | null>(null);

  useEffect(() => {
    let current = true;
    const key = `${bookId}|${startDate ?? ""}|${endDate ?? ""}`;
    const reload = shownKey.current === key;
    if (!reload) {
      shownKey.current = null;
      setSplits(null);
      setFailed(false);
    }
    const params = new URLSearchParams({ accountTypes: "income,expense" });
    if (startDate) params.set("startDate", startDate);
    if (endDate) params.set("endDate", endDate);
    apiGet<{ splits?: ReportSplit[] }>(`/api/b/${bookId}/reports/data?${params.toString()}`)
      .then((data) => {
        if (!current) return;
        shownKey.current = key;
        setSplits(Array.isArray(data.splits) ? data.splits : []);
        setFailed(false);
      })
      .catch(() => {
        if (current && !reload) setFailed(true);
      });
    return () => {
      current = false;
    };
  }, [bookId, startDate, endDate, revision]);

  // The route also returns the splits of inactive accounts. The page totals leave them out, so the chart does too.
  const data = useMemo(
    () => (splits ? toMonthlyChart(splits.filter((split) => activeAccountIds.has(split.accountId))) : null),
    [splits, activeAccountIds],
  );
  const tooShort = splits !== null && data === null;
  // The card goes away when the range has fewer than 2 months.
  useEffect(() => {
    onTooShort(tooShort);
  }, [tooShort, onTooShort]);

  if (failed) return <p className="text-sm text-fg-danger">Could not load income and expense.</p>;
  if (splits === null) {
    return (
      <LoadingRegion label="Loading income and expense">
        <Skeleton data-testid="income-monthly-placeholder" style={{ height }} />
      </LoadingRegion>
    );
  }
  if (!data) return null;
  return (
    <>
      <ReportBars data={data} verticalHeight={MONTHLY_HEIGHT} />
      <ChartValues>
        <table>
          <caption>Income and expense by {data.unit}</caption>
          <thead>
            <tr>
              <th scope="col">{data.unit === "year" ? "Year" : "Month"}</th>
              <th scope="col">Income</th>
              <th scope="col">Expense</th>
              <th scope="col">Net</th>
            </tr>
          </thead>
          <tbody>
            {data.groups.map((group) => (
              <tr key={group.key}>
                <td>{group.label}</td>
                {group.bars.map((bar) => (
                  <td key={bar.key}>{formatCurrency(bar.segments[0].value)}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </ChartValues>
    </>
  );
}

/**
 * The two charts above the account cards of the income statement.
 * `monthlyRange` is `null` while a custom period has no dates. `expenseRows`
 * are the expense balances that the page shows, one for each account.
 * `activeAccountIds` holds the ids of the active accounts, which the page totals
 * use. The monthly chart leaves out the splits of all other accounts. The
 * account cards below are the visible table of the category chart.
 */
export function IncomeStatementCharts({ bookId, monthlyRange, revision = 0, expenseRows, accounts, activeAccountIds }: {
  bookId: string;
  monthlyRange: MonthlyRange | null;
  /** A new value loads the monthly chart again, for example after a change by another client. */
  revision?: number;
  expenseRows: CategoryRow[];
  accounts: ReportAccount[];
  activeAccountIds: ReadonlySet<number>;
}) {
  const period = monthlyRange?.startDate && monthlyRange.endDate
    ? `${monthlyRange.startDate} to ${monthlyRange.endDate}`
    : "all time";
  const category = toCategoryChart(expenseRows, accounts, period);
  // The range that the "too short" answer belongs to. A new range clears the answer.
  const rangeKey = monthlyRange ? `${bookId}|${monthlyRange.startDate ?? ""}|${monthlyRange.endDate ?? ""}` : "";
  const [tooShortKey, setTooShortKey] = useState<string | null>(null);
  const onTooShort = useCallback(
    (tooShort: boolean) => setTooShortKey(tooShort ? rangeKey : null),
    [rangeKey],
  );
  const showMonthly = monthlyRange !== null && tooShortKey !== rangeKey;
  if (!showMonthly && !category) return null;

  return (
    <div className="mb-8 grid grid-cols-1 gap-6">
      {showMonthly && (
        <ChartCard title="Income and expense" storageKey="counterpoise.incomeByMonthChart.hidden">
          <MonthlyBars bookId={bookId} range={monthlyRange} revision={revision} activeAccountIds={activeAccountIds} onTooShort={onTooShort} />
        </ChartCard>
      )}
      {category && (
        <ChartCard title="Expense by category" storageKey="counterpoise.expenseBreakdownChart.hidden">
          <ReportBars data={category} />
        </ChartCard>
      )}
    </div>
  );
}
