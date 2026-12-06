"use client";

import { useCallback, useState } from "react";
import { AreaChart } from "@/components/charts/AreaChart";
import { ChartCard } from "@/components/charts/ChartCard";
import { ChartLegend } from "@/components/charts/ChartLegend";
import { LineChart } from "@/components/charts/LineChart";
import { RangeGroup } from "@/components/charts/RangeGroup";
import { useIsMobile } from "@/hooks/useIsMobile";
import { useBookResource } from "@/hooks/useBookResource";
import { apiGet } from "@/lib/api-client";
import { type ChartRange, rangeStart } from "@/lib/chart-range";
import {
  type GroupedNetWorthPoint, type NetWorthGroup, type NetWorthGroupChart, toNetWorthGroupChart,
} from "@/lib/net-worth-chart";
import { cn } from "@/lib/utils";
import { formatCurrency, formatDate, toDateString } from "@/lib/wasm-client";

// The tables that the net worth history reads: the accounts, their splits,
// and the market values of investment accounts.
const NET_WORTH_TABLES = new Set([
  "accounts", "transactions", "transaction_splits",
  "investment_splits", "investment_lots", "securities", "security_prices",
]);

type NetWorthPoint = { date: string; netWorthCents: number };

type View = "total" | "group";

const VIEWS: { view: View; label: string }[] = [
  { view: "total", label: "Total" },
  { view: "group", label: "By group" },
];

/** The response, with the view that asked for it. */
type Loaded =
  | { view: "total"; points: NetWorthPoint[] }
  | { view: "group"; groups: NetWorthGroup[]; points: GroupedNetWorthPoint[] };

function summary(points: NetWorthPoint[]): string {
  const first = points[0];
  const last = points[points.length - 1];
  return `Net worth from ${formatDate(first.date)} to ${formatDate(last.date)}: `
    + `${formatCurrency(first.netWorthCents)} to ${formatCurrency(last.netWorthCents)}`;
}

/** The Total / By group buttons. The choice is not stored. */
function ViewGroup({ view, onChange }: { view: View; onChange: (view: View) => void }) {
  return (
    <div role="group" aria-label="View" className="flex gap-1 whitespace-nowrap">
      {VIEWS.map((option) => (
        <button
          key={option.view}
          type="button"
          aria-pressed={option.view === view}
          onClick={() => onChange(option.view)}
          className={cn(
            "rounded px-2 py-0.5 text-xs font-medium",
            option.view === view ? "bg-accent text-fg-on-accent" : "text-fg-tertiary hover:text-fg",
          )}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

function TotalChart({ points, height }: { points: NetWorthPoint[]; height: number }) {
  return (
    <>
      <LineChart
        height={height}
        ariaLabel={summary(points)}
        series={[{
          key: "netWorth",
          label: "Net worth",
          color: "var(--chart-1)",
          points: points.map((point) => ({ date: point.date, value: point.netWorthCents })),
        }]}
      />
      {/* The accessible form of the chart data. It is not visible. */}
      <div className="sr-only">
        <table>
          <caption>Net worth by date</caption>
          <thead>
            <tr>
              <th scope="col">Date</th>
              <th scope="col">Net worth</th>
            </tr>
          </thead>
          <tbody>
            {points.map((point) => (
              <tr key={point.date}>
                <td>{formatDate(point.date)}</td>
                <td>{formatCurrency(point.netWorthCents)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

function GroupChart({ chart, height }: { chart: NetWorthGroupChart; height: number }) {
  return (
    <>
      <AreaChart height={height} ariaLabel={chart.ariaLabel} series={chart.series} total={chart.total} totalLabel="Net worth" />
      <ChartLegend series={[...chart.series, chart.total]} />
      {/* The accessible form of the chart data, with one column for each shown group. It is not visible.
          A table does not get narrower than its columns, so the div clips it. Without the div, the
          wide table makes the page scroll sideways on a phone. */}
      <div className="sr-only">
        <table>
          <caption>Net worth by date</caption>
          <thead>
            <tr>
              <th scope="col">Date</th>
              <th scope="col">Net worth</th>
              {chart.series.map((item) => <th key={item.key} scope="col">{item.label}</th>)}
            </tr>
          </thead>
          <tbody>
            {chart.total.points.map((point, index) => (
              <tr key={point.date}>
                <td>{formatDate(point.date)}</td>
                <td>{formatCurrency(point.value)}</td>
                {chart.series.map((item) => <td key={item.key}>{formatCurrency(item.points[index].value)}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

/**
 * The chart and its states. It mounts only while the card shows the chart, so a hidden chart sends no request.
 * The card gives it a new key for each book, range and view. The chart then starts again with the placeholder,
 * and does not show the points of the old range or view while the new points load.
 */
function NetWorthChart({ bookId, range, view }: { bookId: string; range: ChartRange; view: View }) {
  const isMobile = useIsMobile();
  const height = isMobile ? 160 : 200;

  const load = useCallback(async (): Promise<Loaded> => {
    // The end date is the browser-local date, as the other dashboard requests use.
    // Without it, the server uses the date in its own TZ.
    const today = new Date();
    const start = rangeStart(range, today);
    const params = new URLSearchParams();
    if (start) params.set("startDate", start);
    params.set("endDate", toDateString(today));
    if (view === "group") params.set("groupBy", "account");
    // Only a groupBy=account response has `groups`. The total view reads `points` only.
    const data = await apiGet<{ groups: NetWorthGroup[]; points: GroupedNetWorthPoint[] }>(
      `/api/b/${bookId}/reports/net-worth-history?${params}`,
    );
    return view === "group" ? { view, groups: data.groups, points: data.points } : { view, points: data.points };
  }, [bookId, range, view]);
  // A reload after a change by another client keeps the chart on the screen
  // until the new points come. A failed reload keeps the chart and shows no
  // toast: each change that reloads the chart also reloads the dashboard,
  // which shows a toast when its own reload fails.
  const { data: loaded, error } = useBookResource<Loaded | null>({
    initial: null,
    load,
    tables: NET_WORTH_TABLES,
    loadError: "Could not load net worth history.",
  });

  if (error) return <p className="text-sm text-fg-danger">{error}</p>;
  if (loaded === null) {
    return <div data-testid="net-worth-placeholder" className="animate-pulse rounded bg-surface-tertiary" style={{ height }} />;
  }
  const notEnough = <p className="text-sm text-fg-tertiary">Not enough history to chart yet.</p>;
  if (loaded.view === "total") {
    return loaded.points.length < 2 ? notEnough : <TotalChart points={loaded.points} height={height} />;
  }
  const chart = toNetWorthGroupChart(loaded.groups, loaded.points);
  return chart ? <GroupChart chart={chart} height={height} /> : notEnough;
}

/** The net worth chart under the KPI cards on the dashboard: one line, or stacked areas by group. */
export function NetWorthCard({ bookId }: { bookId: string }) {
  const [range, setRange] = useState<ChartRange>("1Y");
  const [view, setView] = useState<View>("total");

  return (
    <ChartCard
      storageKey="counterpoise.netWorthChart.hidden"
      title="Net worth"
      actions={(
        <>
          <ViewGroup view={view} onChange={setView} />
          <RangeGroup range={range} onChange={setRange} />
        </>
      )}
    >
      <NetWorthChart key={`${bookId}|${range}|${view}`} bookId={bookId} range={range} view={view} />
    </ChartCard>
  );
}
