"use client";

import { Link, useParams } from "@/lib/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Modal } from "@/components/ui/Modal";
import { Tabs } from "@/components/ui/Tabs";
import { SecurityForm } from "@/components/securities/SecurityForm";
import { StockSplitEditForm } from "@/components/securities/StockSplitEditForm";
import { PriceHistoryChart } from "@/components/securities/PriceHistoryChart";
import { PriceHistoryEditForm } from "@/components/securities/PriceHistoryEditForm";
import { SecurityLotsTable, type OpenLot } from "@/components/securities/SecurityLotsTable";
import { formatCurrency, formatDate, getEffectiveDate } from "@/lib/wasm-client";
import { cn } from "@/lib/utils";
import { useBookId } from "@/hooks/useBookId";
import { useBookRole } from "@/components/BookRoleProvider";
import { useLiveReload } from "@/components/BookChangesProvider";
import { useLatestRequest } from "@/hooks/useLatestRequest";
import { ApiError, apiGet, apiPut, apiDelete, toMessage } from "@/lib/api-client";
import { useToast } from "@/components/ui/ToastProvider";
import {
  TRANSACTION_CONFLICT_MESSAGE,
  deleteTransactionRequest,
  isTransactionConflict,
  putTransaction,
} from "@/lib/transaction-requests";
import type { TransactionWithSplits } from "@/types";
import type { Security } from "@/types/db";
import { usePageTitle } from "@/hooks/usePageTitle";
import type { ResponseOf, SecurityAccountPosition, SecurityDetailSecurity } from "@/types/openapi";
import { Skeleton } from "@/components/ui/Skeleton";
import { LoadingRegion } from "@/components/ui/LoadingRegion";

type SecurityDetail = SecurityDetailSecurity;
type PositionByAccount = SecurityAccountPosition;

type SecuritySplit = {
  id: number;
  transactionId: number;
  transactionDate: string;
  transactionDescription: string | null;
  accountId: number | null;
  accountName: string;
  action: "buy" | "sell" | "dividend" | "capGain" | "fee" | "split";
  sharesMicros: number;
  priceMicros: number;
  feesCents: number;
  splitNumerator: number | null;
  splitDenominator: number | null;
  cashAmountCents?: number;
};

type SecurityPriceHistoryRow = {
  priceDate: string;
  priceMicros: number;
  source: string | null;
};

const PAGE_SIZE = 50;
// The most rows that one request can get. A reload that keeps a longer
// loaded list sends more than one request.
const MAX_PRICES_PER_REQUEST = 5000;
const MAX_SPLITS_PER_REQUEST = 200;
const MICROS_PER_SHARE = 1_000_000;

// The tables that each part of the page reads. The header, the cards and the
// positions read the security, its latest price, its investment splits with
// their transactions and accounts, and its lots (the cost basis).
const DETAIL_TABLES = [
  "securities", "security_prices", "investment_splits", "investment_lots", "transactions", "accounts",
];
// The price table and the price chart.
const PRICE_TABLES = ["securities", "security_prices"];
// The transaction table. The income amounts come from the cash splits.
const SPLIT_TABLES = ["securities", "investment_splits", "transactions", "transaction_splits", "accounts"];
// The open lots and the names of their accounts.
const LOT_TABLES = ["securities", "investment_lots", "accounts"];

// Gets `count` rows from `offset`, in requests of at most `max` rows.
async function getPages<T>(
  fetchPage: (limit: number, offset: number) => Promise<{ rows?: T[]; totalCount?: number }>,
  offset: number,
  count: number,
  max: number
): Promise<{ rows: T[]; totalCount: number | undefined }> {
  const requests: Promise<{ rows?: T[]; totalCount?: number }>[] = [];
  for (let start = offset; start < offset + count; start += max) {
    requests.push(fetchPage(Math.min(max, offset + count - start), start));
  }
  const pages = await Promise.all(requests);
  return {
    rows: pages.flatMap((page) => (Array.isArray(page.rows) ? page.rows : [])),
    totalCount: pages[pages.length - 1]?.totalCount,
  };
}

// The edit button of a stock split row and of a price row.
const ROW_EDIT_BUTTON =
  "inline-flex h-8 w-8 items-center justify-center rounded-md text-fg-tertiary hover:bg-surface-tertiary hover:text-fg-secondary focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-border-focus";

const securityTypeLabels: Record<Security["securityType"], string> = {
  stock: "Stock",
  etf: "ETF",
  mutual_fund: "Mutual Fund",
};

const formatShares = (sharesMicros: number) =>
  (sharesMicros / MICROS_PER_SHARE).toLocaleString("en-US", {
    minimumFractionDigits: 0,
    maximumFractionDigits: 6,
  });

const formatPriceMicros = (priceMicros: number) =>
  formatCurrency(Math.round((priceMicros / MICROS_PER_SHARE) * 100));

const gainColorClass = (gainCents: number) =>
  gainCents > 0
    ? "text-fg-success"
    : gainCents < 0
      ? "text-fg-danger"
      : "text-fg-secondary";

const formatSplitAction = (split: SecuritySplit) => {
  if (split.action !== "split") {
    if (split.action === "capGain") {
      return "Capital Gain";
    }
    return split.action.charAt(0).toUpperCase() + split.action.slice(1);
  }

  const numerator = split.splitNumerator ?? 0;
  const denominator = split.splitDenominator ?? 0;
  if (numerator > 0 && denominator > 0) {
    return `Split (${numerator}-for-${denominator})`;
  }
  return "Split";
};

const calculateAmount = (split: SecuritySplit): number | null => {
  // Stock splits don't have an amount
  if (split.action === "split") {
    return null;
  }

  // For dividends and capital gains, use the cash amount from transaction splits
  if (split.action === "dividend" || split.action === "capGain") {
    return split.cashAmountCents ?? null;
  }

  // For buy, sell, and fee actions: calculate shares * price + fees
  const sharesValueCents = Math.round(
    (split.sharesMicros * split.priceMicros) / (MICROS_PER_SHARE * MICROS_PER_SHARE) * 100
  );
  return sharesValueCents + split.feesCents;
};

/**
 * The requests of one list with "load more". A live reload replaces the list
 * from offset 0, and "load more" appends the rows after the list on the
 * screen. An append must not cancel a replacement, and the rows of an append
 * that a replacement overtook belong to the old list. Thus an append that
 * starts during a replacement waits for it and publishes nothing (the next
 * "load more" uses the new list), and a replacement that starts during an
 * append makes that append publish nothing.
 */
function usePagedList() {
  const replaceRequest = useLatestRequest();
  const state = useRef({ generation: 0, replacing: 0, settled: Promise.resolve() });
  return useMemo(() => ({
    replace() {
      const isLatest = replaceRequest();
      const current = state.current;
      current.generation++;
      current.replacing++;
      const { promise, resolve: finish } = Promise.withResolvers<void>();
      current.settled = promise;
      let open = true;
      return {
        isLatest,
        done() {
          if (!open) return;
          open = false;
          current.replacing--;
          finish();
        },
      };
    },
    /** Null while a replacement is in flight: then wait for `settled()`. */
    append(): (() => boolean) | null {
      const current = state.current;
      if (current.replacing > 0) return null;
      const generation = current.generation;
      return () => generation === current.generation;
    },
    settled: () => state.current.settled,
  }), [replaceRequest]);
}

/** The values of the stock split editor, from the transaction read when it opened. */
function stockSplitFormValues(split: SecuritySplit, transaction: TransactionWithSplits) {
  const row = transaction.investmentSplits.find((candidate) => candidate.id === split.id);
  return {
    ...split,
    // The list shows the effective date, and the form keeps that.
    transactionDate: getEffectiveDate(transaction),
    transactionDescription: transaction.description,
    splitNumerator: row?.splitNumerator ?? split.splitNumerator,
    splitDenominator: row?.splitDenominator ?? split.splitDenominator,
  };
}

export default function SecurityDetailPage() {
  const bookId = useBookId();
  const { canWrite } = useBookRole();
  const toast = useToast();
  const params = useParams<{ id: string }>();
  const securityId = Number(params.id);
  const [security, setSecurity] = useState<SecurityDetail | null>(null);
  usePageTitle(security?.name);
  const [positionsByAccount, setPositionsByAccount] = useState<PositionByAccount[]>([]);
  const [splits, setSplits] = useState<SecuritySplit[]>([]);
  const [totalSplitsCount, setTotalSplitsCount] = useState(0);
  const [priceHistory, setPriceHistory] = useState<SecurityPriceHistoryRow[]>([]);
  const [totalPriceCount, setTotalPriceCount] = useState(0);
  // The chart fetches its own prices. A new key makes it fetch again.
  const [chartRefreshKey, setChartRefreshKey] = useState(0);
  const [lots, setLots] = useState<OpenLot[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingMorePrices, setLoadingMorePrices] = useState(false);
  const [loadingMoreSplits, setLoadingMoreSplits] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showEditModal, setShowEditModal] = useState(false);
  const [editingSplit, setEditingSplit] = useState<SecuritySplit | null>(null);
  // The transaction of the stock split in the editor, read when the editor
  // opens. The form shows its values and the save sends its updatedAt, so a
  // change that another member made after this read is refused (409), not
  // overwritten. The list row has no updatedAt to send.
  const [splitTransaction, setSplitTransaction] = useState<TransactionWithSplits | null>(null);
  const editingSplitTransaction =
    editingSplit && splitTransaction?.id === editingSplit.transactionId ? splitTransaction : null;
  // Each opening reads again. The read of an earlier opening is dropped, so
  // the form never mounts with old values beside a newer updatedAt.
  const openSplitEditor = (split: SecuritySplit) => {
    setSplitTransaction(null);
    setEditingSplit(split);
  };
  const [editingPrice, setEditingPrice] = useState<SecurityPriceHistoryRow | null>(null);
  const [activeTab, setActiveTab] = useState<string>("priceHistory");
  const loadMorePricesRef = useRef<HTMLDivElement>(null);
  const loadMoreSplitsRef = useRef<HTMLDivElement>(null);

  // A live update can start a reload while another is in flight, and the
  // answers can arrive in either order. Only the latest request of each part
  // may publish its answer. A request that a later one replaced resolves and
  // publishes nothing. A request that is still the latest rejects on failure.
  const detailRequest = useLatestRequest();
  const pricesRequest = usePagedList();
  const splitsRequest = usePagedList();
  const lotsRequest = useLatestRequest();
  // Whether the security has rendered. A live reload can overtake the first
  // load, so the first answer, not the first request, decides between the
  // full-page error and a quiet failure.
  const detailShown = useRef(false);

  const fetchSecurityDetail = useCallback(async () => {
    const isLatest = detailRequest();
    let data: ResponseOf<"getSecurityDetail">;
    try {
      data = await apiGet<ResponseOf<"getSecurityDetail">>(`/api/b/${bookId}/securities/${securityId}/detail`);
    } catch (fetchError) {
      if (isLatest()) throw fetchError;
      return;
    }
    if (!isLatest()) return;

    setSecurity(data.security);
    setPositionsByAccount(data.positionsByAccount ?? []);
    detailShown.current = true;
  }, [bookId, securityId, detailRequest]);

  // `count` is the number of rows to get. A live reload gets as many rows as
  // the list shows, so that the list does not become shorter.
  const fetchPriceHistory = useCallback(
    async (offset: number, append: boolean, count = PAGE_SIZE) => {
      let isLatest: () => boolean;
      let done = () => {};
      if (append) {
        const current = pricesRequest.append();
        if (!current) {
          await pricesRequest.settled();
          return;
        }
        isLatest = current;
      } else {
        ({ isLatest, done } = pricesRequest.replace());
      }
      let data: { rows: SecurityPriceHistoryRow[]; totalCount: number | undefined };
      try {
        data = await getPages(
          async (limit, start) => {
            const page = await apiGet<{ prices?: SecurityPriceHistoryRow[]; totalCount?: number }>(
              `/api/b/${bookId}/securities/${securityId}/prices?limit=${limit}&offset=${start}`
            );
            return { rows: page.prices, totalCount: page.totalCount };
          },
          offset,
          count,
          MAX_PRICES_PER_REQUEST
        );
      } catch (fetchError) {
        if (isLatest()) throw fetchError;
        return;
      } finally {
        done();
      }
      if (!isLatest()) return;

      const nextPrices = data.rows;
      setPriceHistory((current) => (append ? [...current, ...nextPrices] : nextPrices));
      setTotalPriceCount(data.totalCount ?? nextPrices.length);
    },
    [bookId, securityId, pricesRequest]
  );

  const fetchSplits = useCallback(
    async (offset: number, append: boolean, count = PAGE_SIZE) => {
      let isLatest: () => boolean;
      let done = () => {};
      if (append) {
        const current = splitsRequest.append();
        if (!current) {
          await splitsRequest.settled();
          return;
        }
        isLatest = current;
      } else {
        ({ isLatest, done } = splitsRequest.replace());
      }
      let data: { rows: SecuritySplit[]; totalCount: number | undefined };
      try {
        data = await getPages(
          async (limit, start) => {
            const page = await apiGet<{ splits?: SecuritySplit[]; totalCount?: number }>(
              `/api/b/${bookId}/securities/${securityId}/splits?limit=${limit}&offset=${start}`
            );
            return { rows: page.splits, totalCount: page.totalCount };
          },
          offset,
          count,
          MAX_SPLITS_PER_REQUEST
        );
      } catch (fetchError) {
        if (isLatest()) throw fetchError;
        return;
      } finally {
        done();
      }
      if (!isLatest()) return;

      const nextSplits = data.rows;
      setSplits((current) => (append ? [...current, ...nextSplits] : nextSplits));
      setTotalSplitsCount(data.totalCount ?? nextSplits.length);
    },
    [bookId, securityId, splitsRequest]
  );

  const fetchLots = useCallback(async () => {
    const isLatest = lotsRequest();
    let data: OpenLot[];
    try {
      data = await apiGet<ResponseOf<"listSecurityLots">>(`/api/b/${bookId}/securities/${securityId}/lots`);
    } catch (fetchError) {
      if (isLatest()) throw fetchError;
      return;
    }
    if (!isLatest()) return;
    setLots(Array.isArray(data) ? data : []);
  }, [bookId, securityId, lotsRequest]);

  // Before the security has rendered, a failure shows the full-page error.
  // A security that does not exist (404), which includes one that another
  // client deleted, shows the not-found view, not the error text. After the
  // security has rendered, a failed reload keeps the data on the screen:
  // only a failure of the header (`notify`) shows a toast, so that one
  // failure does not show four toasts.
  const loadFailed = useCallback(
    (fetchError: unknown, notify: boolean) => {
      if (fetchError instanceof ApiError && fetchError.status === 404) {
        setSecurity(null);
        setError(null);
        setLoading(false);
      } else if (!detailShown.current) {
        console.error("Error loading security detail:", fetchError);
        setError(toMessage(fetchError, "Failed to load security"));
        setLoading(false);
      } else if (notify) {
        toast.error("Could not refresh security.");
      }
    },
    [toast]
  );

  useEffect(() => {
    if (!Number.isFinite(securityId)) {
      setError("Invalid security id.");
      setLoading(false);
      return;
    }

    detailShown.current = false;
    setLoading(true);
    setError(null);
    // Each loader publishes its own answer. A live reload can replace the
    // first request for the header. Then the loading state stays until the
    // answer of that reload.
    Promise.all([
      fetchSecurityDetail(),
      fetchPriceHistory(0, false),
      fetchSplits(0, false),
      fetchLots(),
    ]).then(
      () => { if (detailShown.current) setLoading(false); },
      (fetchError: unknown) => {
        // The header can be on the screen when another part of the first
        // load fails. The first load is then complete: end the loading state.
        if (detailShown.current) setLoading(false);
        loadFailed(fetchError, true);
      }
    );
  }, [securityId, fetchSecurityDetail, fetchPriceHistory, fetchSplits, fetchLots, loadFailed]);

  // Another client (an MCP tool, another tab, a scheduled job) changed the
  // book. Each part reloads when a table that it reads changes. The edit
  // forms take their fields from the loaded rows, so while one is open the
  // reloads wait until it closes. A reload keeps the active tab and as many
  // rows as each list shows.
  const editorOpen = showEditModal || editingSplit !== null || editingPrice !== null;
  useLiveReload(DETAIL_TABLES, () => {
    fetchSecurityDetail().then(
      () => { if (detailShown.current) setLoading(false); },
      (fetchError: unknown) => loadFailed(fetchError, true)
    );
  }, { paused: editorOpen });
  useLiveReload(PRICE_TABLES, () => {
    setChartRefreshKey((key) => key + 1);
    fetchPriceHistory(0, false, Math.max(PAGE_SIZE, priceHistory.length))
      .catch((fetchError: unknown) => loadFailed(fetchError, false));
  }, { paused: editorOpen });
  useLiveReload(SPLIT_TABLES, () => {
    fetchSplits(0, false, Math.max(PAGE_SIZE, splits.length))
      .catch((fetchError: unknown) => loadFailed(fetchError, false));
  }, { paused: editorOpen });
  useLiveReload(LOT_TABLES, () => {
    fetchLots().catch((fetchError: unknown) => loadFailed(fetchError, false));
  }, { paused: editorOpen });

  const hasMorePrices = priceHistory.length < totalPriceCount;
  const hasMoreSplits = splits.length < totalSplitsCount;

  const handleLoadMorePrices = useCallback(async () => {
    if (loadingMorePrices || !hasMorePrices) {
      return;
    }

    setLoadingMorePrices(true);
    try {
      await fetchPriceHistory(priceHistory.length, true);
    } catch (fetchError) {
      toast.error(toMessage(fetchError, "Failed to load more prices"));
    } finally {
      setLoadingMorePrices(false);
    }
  }, [fetchPriceHistory, hasMorePrices, loadingMorePrices, priceHistory.length, toast]);

  const handleLoadMoreSplits = useCallback(async () => {
    if (loadingMoreSplits || !hasMoreSplits) {
      return;
    }

    setLoadingMoreSplits(true);
    try {
      await fetchSplits(splits.length, true);
    } catch (fetchError) {
      toast.error(toMessage(fetchError, "Failed to load more transactions"));
    } finally {
      setLoadingMoreSplits(false);
    }
  }, [fetchSplits, hasMoreSplits, loadingMoreSplits, splits.length, toast]);

  useEffect(() => {
    if (
      activeTab !== "priceHistory" ||
      !hasMorePrices ||
      typeof IntersectionObserver === "undefined"
    ) {
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        const target = entries[0];
        if (target.isIntersecting && !loadingMorePrices) {
          // handleLoadMorePrices already catches its own errors in a
          // try/finally; it cannot reject.
          void handleLoadMorePrices();
        }
      },
      {
        root: null,
        rootMargin: "100px",
        threshold: 0.1,
      }
    );

    const currentRef = loadMorePricesRef.current;
    if (currentRef) {
      observer.observe(currentRef);
    }

    return () => {
      if (currentRef) {
        observer.unobserve(currentRef);
      }
    };
  }, [activeTab, handleLoadMorePrices, hasMorePrices, loadingMorePrices]);

  useEffect(() => {
    if (
      activeTab !== "transactions" ||
      !hasMoreSplits ||
      typeof IntersectionObserver === "undefined"
    ) {
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        const target = entries[0];
        if (target.isIntersecting && !loadingMoreSplits) {
          // handleLoadMoreSplits already catches its own errors in a
          // try/finally; it cannot reject.
          void handleLoadMoreSplits();
        }
      },
      {
        root: null,
        rootMargin: "100px",
        threshold: 0.1,
      }
    );

    const currentRef = loadMoreSplitsRef.current;
    if (currentRef) {
      observer.observe(currentRef);
    }

    return () => {
      if (currentRef) {
        observer.unobserve(currentRef);
      }
    };
  }, [activeTab, handleLoadMoreSplits, hasMoreSplits, loadingMoreSplits]);

  const handleUpdate = async (data: {
    name: string;
    symbol: string;
    securityType: Security["securityType"];
  }) => {
    if (!security) {
      return;
    }

    try {
      await apiPut(`/api/b/${bookId}/securities/${security.id}`, data);
      setShowEditModal(false);
      await fetchSecurityDetail();
    } catch (e) {
      // Modal deliberately stays open on failure so the user can retry.
      toast.error(toMessage(e, "Failed to update security"));
    }
  };

  useEffect(() => {
    if (!editingSplit) return;
    const controller = new AbortController();
    apiGet<TransactionWithSplits>(`/api/b/${bookId}/transactions/${editingSplit.transactionId}`, {
      signal: controller.signal,
    })
      .then(setSplitTransaction)
      .catch((e) => {
        if (controller.signal.aborted) return;
        toast.error(toMessage(e, "Failed to load the stock split"));
        setEditingSplit(null);
      });
    return () => controller.abort();
  }, [bookId, editingSplit, toast]);

  /** Another member changed the stock split: close the editor and show the latest. */
  const stockSplitConflict = async () => {
    toast.error(TRANSACTION_CONFLICT_MESSAGE);
    setEditingSplit(null);
    await Promise.all([fetchSecurityDetail(), fetchSplits(0, false)]);
  };

  const handleUpdateStockSplit = async (data: {
    date: string;
    description: string;
    splitNumerator: number;
    splitDenominator: number;
  }) => {
    if (!editingSplitTransaction) {
      return;
    }

    // Only a conflict is caught here: StockSplitEditForm's own try/catch
    // around this call is what clears its `isSubmitting` state and shows
    // any other failure. Catching (and not rethrowing) it at this level would
    // resolve the child's await instead of rejecting it, so its catch would
    // never run and the form would stay disabled with no way to retry. A
    // conflict closes the form instead.
    try {
      await putTransaction(bookId, editingSplitTransaction, {
        date: data.date,
        description: data.description,
        investmentSplits: [
          {
            securityId: security?.id,
            action: "split",
            sharesMicros: 0,
            priceMicros: 0,
            feesCents: 0,
            splitNumerator: data.splitNumerator,
            splitDenominator: data.splitDenominator,
          },
        ],
      });
    } catch (e) {
      if (!isTransactionConflict(e)) throw e;
      await stockSplitConflict();
      return;
    }

    setEditingSplit(null);
    await Promise.all([fetchSecurityDetail(), fetchSplits(0, false)]);
  };

  const handleDeleteStockSplit = async () => {
    if (!editingSplitTransaction) {
      return;
    }

    // Only a conflict is caught here — see handleUpdateStockSplit above.
    // StockSplitEditForm.handleDelete's own catch clears `isDeleting`.
    try {
      await deleteTransactionRequest(bookId, editingSplitTransaction);
    } catch (e) {
      if (!isTransactionConflict(e)) throw e;
      await stockSplitConflict();
      return;
    }
    setEditingSplit(null);
    await Promise.all([fetchSecurityDetail(), fetchSplits(0, false)]);
  };

  const handleUpdatePrice = async (data: {
    priceDate: string;
    priceMicros: number;
    source: string | null;
  }) => {
    if (!editingPrice) {
      return;
    }

    // Deliberately not caught here — see handleUpdateStockSplit above.
    // PriceHistoryEditForm's own catch clears `isSubmitting` and renders the
    // error inline next to the field.
    await apiPut(
      `/api/b/${bookId}/securities/${securityId}/prices/${editingPrice.priceDate}`,
      data
    );

    setEditingPrice(null);
    setChartRefreshKey((key) => key + 1);
    await Promise.all([fetchSecurityDetail(), fetchPriceHistory(0, false)]);
  };

  const handleDeletePrice = async () => {
    if (!editingPrice) {
      return;
    }

    // Deliberately not caught here — see handleUpdateStockSplit above.
    // PriceHistoryEditForm.handleDelete's own catch clears `isDeleting` and
    // renders the error inline.
    await apiDelete(
      `/api/b/${bookId}/securities/${securityId}/prices/${editingPrice.priceDate}`
    );

    setEditingPrice(null);
    setChartRefreshKey((key) => key + 1);
    await Promise.all([fetchSecurityDetail(), fetchPriceHistory(0, false)]);
  };

  if (loading) {
    return (
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        <LoadingRegion label="Loading the security" className="space-y-4">
          <Skeleton className="h-8 w-48 rounded" />
          <Skeleton className="h-32 rounded-lg" />
          <Skeleton className="h-64 rounded-lg" />
          <Skeleton className="h-64 rounded-lg" />
        </LoadingRegion>
      </div>
    );
  }

  if (error || !security) {
    return (
      <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-4">
        <div className="bg-surface rounded-lg border border-border p-6 text-fg-secondary">
          {error || "Security not found."}
        </div>
        <Link href={`/b/${bookId}/securities`} className="text-fg-accent hover:text-fg-accent">
          ← Back to Securities
        </Link>
      </div>
    );
  }

  const positionsHaveMissingMarketValue = positionsByAccount.some(
    (p) => p.marketValueCents === null
  );
  const totalGainCents = positionsByAccount.reduce(
    (sum, p) => sum + (p.marketValueCents ?? 0) - p.costBasisCents,
    0
  );

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <Link href={`/b/${bookId}/securities`} className="text-sm text-fg-accent hover:text-fg-accent">
            ← Back to Securities
          </Link>
          <h1 className="text-2xl font-bold text-fg mt-2">{security.name}</h1>
          <p className="text-sm text-fg-tertiary">
            {security.symbol} • {securityTypeLabels[security.securityType]}
          </p>
        </div>
        {canWrite && <Button onClick={() => setShowEditModal(true)}>Edit Security</Button>}
      </div>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <div className="bg-surface rounded-lg border border-border p-4">
          <p className="text-xs uppercase tracking-wide text-fg-tertiary">Current Price</p>
          <p className="mt-1 text-lg font-semibold text-fg tabular-nums">
            {security.latestPriceMicros !== null
              ? formatPriceMicros(security.latestPriceMicros)
              : "—"}
          </p>
          <p className="text-xs text-fg-tertiary">
            {security.latestPriceDate ? formatDate(security.latestPriceDate) : "No price recorded"}
          </p>
        </div>
        <div className="bg-surface rounded-lg border border-border p-4">
          <p className="text-xs uppercase tracking-wide text-fg-tertiary">Open Positions</p>
          <p className="mt-1 text-lg font-semibold text-fg">
            {positionsByAccount.length.toLocaleString("en-US")}
          </p>
          <p className="text-xs text-fg-tertiary">Accounts holding this security</p>
        </div>
        <div className="bg-surface rounded-lg border border-border p-4">
          <p className="text-xs uppercase tracking-wide text-fg-tertiary">Total Shares</p>
          <p className="mt-1 text-lg font-semibold text-fg tabular-nums">
            {formatShares(
              positionsByAccount.reduce((total, position) => total + position.sharesMicros, 0)
            )}
          </p>
          <p className="text-xs text-fg-tertiary">Across all accounts</p>
        </div>
      </div>

      {!security.fixedPriceMicros && (
        <PriceHistoryChart bookId={bookId} securityId={securityId} refreshKey={chartRefreshKey} />
      )}

      <section className="bg-surface rounded-lg border border-border shadow-soft overflow-hidden">
        <div className="px-6 py-4 border-b border-border">
          <h2 className="text-lg font-semibold text-fg">Positions by Account</h2>
        </div>
        <div className="overflow-x-auto">
          <table className="min-w-full text-sm">
            <thead className="bg-surface-secondary text-fg-secondary">
              <tr>
                <th className="px-6 py-3 text-left font-medium">Account</th>
                <th className="px-6 py-3 text-right font-medium">Shares</th>
                <th className="px-6 py-3 text-right font-medium">Cost Basis</th>
                <th className="px-6 py-3 text-right font-medium">Gain</th>
                <th className="px-6 py-3 text-right font-medium">Market Value</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border-secondary">
              {positionsByAccount.length === 0 ? (
                <tr>
                  <td className="px-6 py-8 text-center text-fg-tertiary" colSpan={5}>
                    No open positions for this security.
                  </td>
                </tr>
              ) : (
                <>
                  {positionsByAccount.map((position) => (
                    <tr key={position.accountId}>
                      <td className="px-6 py-4 text-fg">
                        <Link
                          href={`/b/${bookId}/transactions?accountId=${position.accountId}`}
                          className="text-fg-accent hover:text-fg-accent hover:underline"
                        >
                          {position.accountName}
                        </Link>
                        {!position.isActive && (
                          <span className="ml-2 text-xs text-fg-tertiary">(inactive)</span>
                        )}
                      </td>
                      <td className="px-6 py-4 text-right text-fg-secondary tabular-nums">
                        {formatShares(position.sharesMicros)}
                      </td>
                      <td className="px-6 py-4 text-right text-fg-secondary tabular-nums">
                        {formatCurrency(position.costBasisCents)}
                      </td>
                      <td
                        className={`px-6 py-4 text-right tabular-nums ${
                          position.marketValueCents === null
                            ? "text-fg-secondary"
                            : gainColorClass(position.marketValueCents - position.costBasisCents)
                        }`}
                      >
                        {position.marketValueCents === null
                          ? "—"
                          : formatCurrency(position.marketValueCents - position.costBasisCents)}
                      </td>
                      <td className="px-6 py-4 text-right font-medium text-fg tabular-nums">
                        {position.marketValueCents === null
                          ? "—"
                          : formatCurrency(position.marketValueCents)}
                      </td>
                    </tr>
                  ))}
                  <tr className="border-t-2 border-border bg-surface-secondary font-semibold">
                    <td className="px-6 py-4 text-fg">Total</td>
                    <td className="px-6 py-4 text-right text-fg tabular-nums">
                      {formatShares(
                        positionsByAccount.reduce((sum, p) => sum + p.sharesMicros, 0)
                      )}
                    </td>
                    <td className="px-6 py-4 text-right text-fg tabular-nums">
                      {formatCurrency(
                        positionsByAccount.reduce((sum, p) => sum + p.costBasisCents, 0)
                      )}
                    </td>
                    <td className="px-6 py-4 text-right text-fg tabular-nums">
                      {positionsHaveMissingMarketValue ? (
                        "—"
                      ) : (
                        <span className={gainColorClass(totalGainCents)}>
                          {formatCurrency(totalGainCents)}
                        </span>
                      )}
                    </td>
                    <td className="px-6 py-4 text-right text-fg tabular-nums">
                      {positionsHaveMissingMarketValue
                        ? "—"
                        : formatCurrency(
                            positionsByAccount.reduce((sum, p) => sum + (p.marketValueCents ?? 0), 0)
                          )}
                    </td>
                  </tr>
                </>
              )}
            </tbody>
          </table>
        </div>
      </section>

      {splits.some((s) => s.action === "split") && (
        <section className="bg-surface rounded-lg border border-border shadow-soft overflow-hidden">
          <div className="px-6 py-4 border-b border-border">
            <h2 className="text-lg font-semibold text-fg">Stock Splits</h2>
          </div>
          <div className="overflow-x-auto">
            <table className="min-w-full text-sm">
              <thead className="bg-surface-secondary text-fg-secondary">
                <tr>
                  <th className="px-6 py-3 text-left font-medium">Date</th>
                  <th className="px-6 py-3 text-left font-medium">Split Ratio</th>
                  <th className="px-6 py-3 text-left font-medium">Account</th>
                  <th className="px-6 py-3 text-left font-medium">Transaction</th>
                  {canWrite && (
                    <th className="px-6 py-3">
                      <span className="sr-only">Actions</span>
                    </th>
                  )}
                </tr>
              </thead>
              <tbody className="divide-y divide-border-secondary">
                {splits
                  .filter((s) => s.action === "split")
                  .map((split) => (
                    <tr
                      key={split.id}
                      onClick={canWrite ? () => openSplitEditor(split) : undefined}
                      className={cn(
                        "hover:bg-surface-secondary transition-colors",
                        canWrite && "cursor-pointer"
                      )}
                    >
                      <td className="px-6 py-4 text-fg-secondary">{formatDate(split.transactionDate)}</td>
                      <td className="px-6 py-4 text-fg font-medium">
                        {split.splitNumerator && split.splitDenominator
                          ? `${split.splitNumerator}-for-${split.splitDenominator}`
                          : "—"}
                      </td>
                      <td className="px-6 py-4 text-fg-secondary">{split.accountName}</td>
                      <td className="px-6 py-4 text-fg-secondary">
                        {split.transactionDescription || "No description"}
                      </td>
                      {canWrite && (
                        <td className="px-6 py-2 text-right">
                          {/* The keyboard path to the editor. The row click
                              stays as a pointer shortcut. */}
                          <button
                            type="button"
                            aria-label={`Edit stock split of ${formatDate(split.transactionDate)}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              openSplitEditor(split);
                            }}
                            className={ROW_EDIT_BUTTON}
                          >
                            <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden="true">
                              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15.232 5.232l3.536 3.536M9 13l6.5-6.5a2.5 2.5 0 113.536 3.536L12.5 16.5 8 17.5 9 13zM5 20h14" />
                            </svg>
                          </button>
                        </td>
                      )}
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <Tabs
        activeTab={activeTab}
        onTabChange={setActiveTab}
        tabs={[
          {
            id: "priceHistory",
            label: "Price History",
            content: (
              <>
                <div className="overflow-x-auto">
                  <table className="min-w-full text-sm">
                    <thead className="bg-surface-secondary text-fg-secondary">
                      <tr>
                        <th className="px-6 py-3 text-left font-medium">Date</th>
                        <th className="px-6 py-3 text-right font-medium">Price</th>
                        <th className="px-6 py-3 text-right font-medium">Source</th>
                        {canWrite && (
                          <th className="px-6 py-3">
                            <span className="sr-only">Actions</span>
                          </th>
                        )}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border-secondary">
                      {priceHistory.length === 0 ? (
                        <tr>
                          <td className="px-6 py-8 text-center text-fg-tertiary" colSpan={canWrite ? 4 : 3}>
                            No historical prices available.
                          </td>
                        </tr>
                      ) : (
                        priceHistory.map((price) => (
                          <tr
                            key={price.priceDate}
                            onClick={canWrite ? () => setEditingPrice(price) : undefined}
                            className={cn(
                              "hover:bg-surface-secondary transition-colors",
                              canWrite && "cursor-pointer"
                            )}
                          >
                            <td className="px-6 py-4 text-fg-secondary">{formatDate(price.priceDate)}</td>
                            <td className="px-6 py-4 text-right text-fg font-medium tabular-nums">
                              {formatPriceMicros(price.priceMicros)}
                            </td>
                            <td className="px-6 py-4 text-right text-fg-secondary">
                              {price.source ?? "—"}
                            </td>
                            {canWrite && (
                        <td className="px-6 py-2 text-right">
                          {/* The keyboard path to the editor. The row click
                              stays as a pointer shortcut. */}
                          <button
                            type="button"
                            aria-label={`Edit price of ${formatDate(price.priceDate)}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              setEditingPrice(price);
                            }}
                            className={ROW_EDIT_BUTTON}
                          >
                            <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden="true">
                              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15.232 5.232l3.536 3.536M9 13l6.5-6.5a2.5 2.5 0 113.536 3.536L12.5 16.5 8 17.5 9 13zM5 20h14" />
                            </svg>
                          </button>
                        </td>
                      )}
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
                {priceHistory.length > 0 && hasMorePrices && (
                  <div
                    ref={loadMorePricesRef}
                    className="px-6 py-4 border-t border-border text-center"
                  >
                    {loadingMorePrices ? (
                      <div className="inline-flex items-center gap-2 text-sm text-fg-tertiary">
                        <div className="w-4 h-4 border-2 border-border border-t-accent rounded-full animate-spin" />
                        <span>Loading more prices...</span>
                      </div>
                    ) : (
                      <span className="text-sm text-fg-tertiary">Scroll for more</span>
                    )}
                  </div>
                )}
              </>
            ),
          },
          {
            id: "transactions",
            label: "Transactions",
            content: (
              <>
                <div className="overflow-x-auto">
                  <table className="min-w-full text-sm">
                    <thead className="bg-surface-secondary text-fg-secondary">
                      <tr>
                        <th className="px-6 py-3 text-left font-medium">Date</th>
                        <th className="px-6 py-3 text-left font-medium">Account</th>
                        <th className="px-6 py-3 text-left font-medium">Action</th>
                        <th className="px-6 py-3 text-right font-medium">Shares</th>
                        <th className="px-6 py-3 text-right font-medium">Price</th>
                        <th className="px-6 py-3 text-right font-medium">Fees</th>
                        <th className="px-6 py-3 text-right font-medium">Amount</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border-secondary">
                      {splits.length === 0 ? (
                        <tr>
                          <td className="px-6 py-8 text-center text-fg-tertiary" colSpan={7}>
                            No transactions available for this security.
                          </td>
                        </tr>
                      ) : (
                        splits.map((split) => {
                          const amount = calculateAmount(split);
                          return (
                            <tr key={split.id}>
                              <td className="px-6 py-4 text-fg-secondary">
                                {formatDate(split.transactionDate)}
                              </td>
                              <td className="px-6 py-4 text-fg-secondary">{split.accountName}</td>
                              <td className="px-6 py-4 text-fg">{formatSplitAction(split)}</td>
                              <td className="px-6 py-4 text-right text-fg-secondary tabular-nums">
                                {split.action === "split" || split.action === "dividend" || split.action === "capGain"
                                  ? "—"
                                  : formatShares(split.sharesMicros)}
                              </td>
                              <td className="px-6 py-4 text-right text-fg-secondary tabular-nums">
                                {split.action === "split" || split.action === "dividend" || split.action === "capGain"
                                  ? "—"
                                  : formatPriceMicros(split.priceMicros)}
                              </td>
                              <td className="px-6 py-4 text-right text-fg-secondary tabular-nums">
                                {split.feesCents > 0 ? formatCurrency(split.feesCents) : "—"}
                              </td>
                              <td className="px-6 py-4 text-right text-fg font-medium tabular-nums">
                                {amount !== null ? formatCurrency(amount) : "—"}
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
                {splits.length > 0 && hasMoreSplits && (
                  <div
                    ref={loadMoreSplitsRef}
                    className="px-6 py-4 border-t border-border text-center"
                  >
                    {loadingMoreSplits ? (
                      <div className="inline-flex items-center gap-2 text-sm text-fg-tertiary">
                        <div className="w-4 h-4 border-2 border-border border-t-accent rounded-full animate-spin" />
                        <span>Loading more transactions...</span>
                      </div>
                    ) : (
                      <span className="text-sm text-fg-tertiary">Scroll for more</span>
                    )}
                  </div>
                )}
              </>
            ),
          },
          {
            id: "lots",
            label: "Lots",
            content: (
              <SecurityLotsTable lots={lots} latestPriceMicros={security.latestPriceMicros} />
            ),
          },
        ]}
      />

      <Modal
        isOpen={showEditModal}
        onClose={() => setShowEditModal(false)}
        title="Edit Security"
      >
        <SecurityForm
          security={security}
          onSubmit={handleUpdate}
          onCancel={() => setShowEditModal(false)}
        />
      </Modal>

      <Modal
        isOpen={editingSplit !== null}
        onClose={() => setEditingSplit(null)}
        title="Edit Stock Split"
      >
        {editingSplit && !editingSplitTransaction && (
          <p className="text-sm text-fg-tertiary">Loading stock split…</p>
        )}
        {editingSplit && editingSplitTransaction && (
          <StockSplitEditForm
            split={stockSplitFormValues(editingSplit, editingSplitTransaction)}
            onSubmit={handleUpdateStockSplit}
            onDelete={handleDeleteStockSplit}
            onCancel={() => setEditingSplit(null)}
          />
        )}
      </Modal>

      <Modal
        isOpen={editingPrice !== null}
        onClose={() => setEditingPrice(null)}
        title="Edit Price Entry"
      >
        {editingPrice && (
          <PriceHistoryEditForm
            priceEntry={editingPrice}
            onSubmit={handleUpdatePrice}
            onDelete={handleDeletePrice}
            onCancel={() => setEditingPrice(null)}
          />
        )}
      </Modal>
    </div>
  );
}
