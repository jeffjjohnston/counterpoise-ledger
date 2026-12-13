"use client";

import { useEffect, useMemo, useRef, useState, useCallback } from "react";
import { useBookId } from "@/hooks/useBookId";
import { useLatestRequest } from "@/hooks/useLatestRequest";
import { useLiveReload } from "@/components/BookChangesProvider";
import { ReportConfigPanel, type ReportConfig } from "@/components/reports/ReportConfigPanel";
import { ReportChart } from "@/components/reports/ReportChart";
import { ReportTable } from "@/components/reports/ReportTable";
import {
  groupSplits,
  computeGrandTotal,
  isMixedReport,
  type ReportSplit,
  type ReportAccount,
  type GroupDimension,
} from "@/lib/reports";
import { apiGet } from "@/lib/api-client";
import { dateParam, useQueryUpdate } from "@/lib/url-state";
import { useSearchParams, type SearchParams } from "@/lib/navigation";
import { useBookAccounts } from "@/components/BookAccountsProvider";
import { usePageTitle } from "@/hooks/usePageTitle";

// The tables that the report data reads: the splits, their transactions (date
// and description), the accounts and the payees.
const REPORT_TABLES = new Set(["transaction_splits", "transactions", "accounts", "payees"]);

function getDefaultConfig(): ReportConfig {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return {
    startDate: `${year}-01-01`,
    endDate: `${year}-${month}-${day}`,
    accountTypes: ["income", "expense"],
    accountIds: [],
    groupings: ["month"],
    collapseToParent: false,
  };
}

const ACCOUNT_TYPES = ["income", "expense", "asset", "liability", "equity"];
const GROUPINGS: readonly GroupDimension[] = ["week", "month", "year", "payee", "account"];

/**
 * The value of a parameter that the user emptied: no account type, no
 * grouping, no date boundary. A missing parameter means the default, so an
 * empty choice needs its own text to survive a reload.
 */
const NONE = "none";

/** A comma list parameter, kept to `allowed`, or null when it is missing. */
function listParam(params: SearchParams, name: string, allowed: readonly string[]): string[] | null {
  const value = params.get(name);
  if (value === null) return null;
  if (value === NONE) return [];
  return value.split(",").filter((item) => allowed.includes(item));
}

/** A date parameter: the date, "" for one that the user cleared, or the default. */
function boundaryParam(params: SearchParams, name: string, fallback: string): string {
  if (params.get(name) === NONE) return "";
  return dateParam(params, name) || fallback;
}

/**
 * The config of the URL, with the defaults for what it does not name. A
 * reload and Back thus show the report that was on the screen.
 */
function configFromQuery(params: SearchParams): ReportConfig {
  const defaults = getDefaultConfig();
  const ids = params.get("accounts");
  return {
    startDate: boundaryParam(params, "from", defaults.startDate),
    endDate: boundaryParam(params, "to", defaults.endDate),
    accountTypes: listParam(params, "types", ACCOUNT_TYPES) ?? defaults.accountTypes,
    accountIds:
      ids === null
        ? defaults.accountIds
        : ids.split(",").filter((id) => /^[1-9]\d{0,9}$/.test(id)).map(Number),
    groupings: (listParam(params, "group", GROUPINGS) as GroupDimension[] | null) ?? defaults.groupings,
    collapseToParent: params.get("parent") === "1",
  };
}

function configQuery(config: ReportConfig): Record<string, string | null> {
  return {
    from: config.startDate || NONE,
    to: config.endDate || NONE,
    types: config.accountTypes.join(",") || NONE,
    // No account means every account, which is also the default.
    accounts: config.accountIds.join(","),
    group: config.groupings.join(",") || NONE,
    parent: config.collapseToParent ? "1" : null,
  };
}

export default function ReportsPage() {
  usePageTitle("Reports");
  const bookId = useBookId();
  const searchParams = useSearchParams();
  const updateQuery = useQueryUpdate();
  // The URL gives the first config; each change writes it back.
  const [config, setConfigState] = useState<ReportConfig>(() => configFromQuery(searchParams));
  const setConfig = (next: ReportConfig) => {
    setConfigState(next);
    updateQuery(configQuery(next));
  };
  const [rawSplits, setRawSplits] = useState<ReportSplit[]>([]);
  const [reportAccounts, setReportAccounts] = useState<ReportAccount[]>([]);
  // The book's shared list, which reloads itself; the report offers the
  // active accounts, as the API's list without includeInactive did.
  const { accounts: bookAccounts } = useBookAccounts();
  const allAccounts = useMemo(() => bookAccounts.filter((account) => account.isActive), [bookAccounts]);
  const [loading, setLoading] = useState(false);
  const [hasRun, setHasRun] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // A live update can start a request while another is in flight. Only the
  // latest request of each kind may publish its answer.
  const startReportRequest = useLatestRequest();
  // The query of the last report that the user asked for. A live reload runs
  // this query again, not the config that the user edits and did not apply.
  const reportQuery = useRef<string | null>(null);
  // The query of the report that is on the screen.
  const shownQuery = useRef<string | null>(null);


  // Gets the report for `query`. A background request (a live reload) does
  // not show the loading state, so the report stays on the screen and the
  // scroll position does not change. If a request fails, a report for the
  // same query stays: it is only a little old. A report for a different
  // query does not stay, because it would show under a config that it does
  // not belong to. An error message replaces it.
  const loadReport = useCallback(async (query: string, background: boolean) => {
    const isLatest = startReportRequest();
    if (!background) setLoading(true);
    try {
      const data = await apiGet<{ splits: ReportSplit[]; accounts: ReportAccount[] }>(
        `/api/b/${bookId}/reports/data?${query}`
      );
      if (!isLatest()) return;
      setRawSplits(data.splits);
      setReportAccounts(data.accounts);
      shownQuery.current = query;
      setError(null);
      setHasRun(true);
      setLoading(false);
    } catch (err) {
      if (!isLatest()) return;
      console.error("Failed to fetch report data:", err);
      if (shownQuery.current !== query) setError("Could not load the report. Select Generate Report to try again.");
      setLoading(false);
    }
  }, [bookId, startReportRequest]);

  const fetchReportFor = useCallback(async (shown: ReportConfig) => {
    const params = new URLSearchParams();
    if (shown.startDate) params.set("startDate", shown.startDate);
    if (shown.endDate) params.set("endDate", shown.endDate);
    if (shown.accountIds.length > 0) {
      params.set("accountIds", shown.accountIds.join(","));
    }
    if (shown.accountTypes.length > 0) {
      params.set("accountTypes", shown.accountTypes.join(","));
    }
    reportQuery.current = params.toString();
    await loadReport(reportQuery.current, false);
  }, [loadReport]);
  const fetchReport = useCallback(() => fetchReportFor(config), [fetchReportFor, config]);

  // A navigation that changes only the query (Back, the navbar's link to
  // this page) does not mount the page again. A config in the URL that is
  // not the one on the screen replaces it, and its report runs. A change
  // that this page wrote gives back the config on the screen: no reload.
  const queryText = searchParams.toString();
  const configRef = useRef(config);
  useEffect(() => {
    configRef.current = config;
  }, [config]);
  useEffect(() => {
    const fromUrl = configFromQuery(new URLSearchParams(queryText));
    if (JSON.stringify(fromUrl) === JSON.stringify(configRef.current)) return;
    setConfigState(fromUrl);
    void fetchReportFor(fromUrl);
  }, [queryText, fetchReportFor]);

  // Another client (an MCP tool, another tab, a scheduled job) changed the
  // book. The reload keeps the config and the report on the screen.
  useLiveReload(REPORT_TABLES, () => {
    if (reportQuery.current !== null) void loadReport(reportQuery.current, true);
  });

  // Auto-run on mount
  useEffect(() => {
    // fetchReport already catches its own errors (logged to console) in a
    // try/catch; it cannot reject.
    void fetchReport();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const accountMap = useMemo(() => {
    const map = new Map<number, ReportAccount>();
    for (const a of reportAccounts) {
      map.set(a.id, a);
    }
    return map;
  }, [reportAccounts]);

  const grouped = useMemo(() => {
    if (rawSplits.length === 0 || config.groupings.length === 0) return [];
    return groupSplits(rawSplits, config.groupings, accountMap, config.collapseToParent);
  }, [rawSplits, config.groupings, accountMap, config.collapseToParent]);

  const grandTotal = useMemo(() => computeGrandTotal(rawSplits), [rawSplits]);
  const mixed = useMemo(() => isMixedReport(rawSplits), [rawSplits]);

  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6">
      <h1 className="text-2xl font-bold text-fg">Reports</h1>

      <ReportConfigPanel
        config={config}
        onChange={setConfig}
        onGenerate={fetchReport}
        accounts={allAccounts}
        loading={loading}
      />

      {error && !loading && (
        <p role="alert" className="bg-surface rounded-lg border border-border p-6 text-fg-secondary">
          {error}
        </p>
      )}

      {hasRun && !loading && !error && (
        <>
          <ReportChart groups={grouped} dimensions={config.groupings} />
          <ReportTable
            groups={grouped}
            grandTotal={grandTotal}
            mixed={mixed}
            dimensions={config.groupings}
          />
        </>
      )}
    </div>
  );
}
