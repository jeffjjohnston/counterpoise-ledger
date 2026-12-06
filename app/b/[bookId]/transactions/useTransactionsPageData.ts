"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type RefObject,
  type SetStateAction,
} from "react";
import { useBookChanges } from "@/components/BookChangesProvider";
import { useRouter } from "@/lib/navigation";
import { useToast } from "@/components/ui/ToastProvider";
import { flattenAccounts } from "@/lib/wasm-client";
import { toDateString } from "@/lib/wasm-client";
import { apiGet } from "@/lib/api-client";
import type { AccountMarketValue } from "@/lib/investments";
import type {
  AccountWithBalance,
  DisplayTransaction,
  TransactionWithSplits,
} from "@/types";

const PAGE_SIZE = 50;
/** A restored register loads at most this many rows in its first request. */
const MAX_RESTORED_ROWS = 500;

/**
 * Where the user was in one register view (book, account, filters): the
 * rows loaded and the scroll offset. It is kept in sessionStorage when the
 * view goes (another account, another page, a reload), and the next mount of
 * the same view loads that many rows and scrolls back. The inner scroll
 * container is not one that the router's ScrollRestoration restores.
 */
type SavedView = { count: number; scrollTop: number };
const viewStorageKey = (contextKey: string) => `registerView:${contextKey}`;

function readView(contextKey: string): SavedView | null {
  try {
    const value: unknown = JSON.parse(sessionStorage.getItem(viewStorageKey(contextKey)) ?? "null");
    if (!value || typeof value !== "object") return null;
    const { count, scrollTop } = value as Record<string, unknown>;
    if (typeof count !== "number" || typeof scrollTop !== "number" || count < 1 || scrollTop < 0) return null;
    return { count: Math.min(Math.ceil(count), MAX_RESTORED_ROWS), scrollTop };
  } catch {
    return null;
  }
}

function writeView(contextKey: string, view: SavedView) {
  try {
    sessionStorage.setItem(viewStorageKey(contextKey), JSON.stringify(view));
  } catch {
    // Storage may be unavailable; the view then starts at the top.
  }
}
// Covers the usual 250 ms server + 100 ms browser notification windows.
const REFRESH_COALESCE_MS = 400;

export interface UseTransactionsPageDataArgs {
  bookId: string;
  accountId: number | null;
  startDate: string;
  endDate: string;
  selectedPayeeId: number | null;
  showUpcoming: boolean;
  scrollTransactionsToTop: () => void;
  /**
   * The scroll offset of the register, for the saved view: `read` gives the
   * last offset (from a ref, so it works while the page unmounts), and
   * `restore` scrolls to one after the rows render.
   */
  scrollPosition?: { read: () => number; restore: (top: number) => void };
  ensureIdRef: RefObject<number | null>;
  deferBackgroundRefresh?: boolean;
}

export interface UseTransactionsPageDataResult {
  accounts: AccountWithBalance[];
  payees: Array<{ id: number; name: string }>;
  transactions: TransactionWithSplits[];
  projectedTransactions: DisplayTransaction[];
  plaidPendingTransactions: DisplayTransaction[];
  marketValues: AccountMarketValue[];
  startingBalance: number;
  totalCount: number;
  positionsVersion: number;
  loading: boolean;
  error: string | null;
  transactionsLoading: boolean;
  loadMoreFailed: boolean;

  fetchTransactionsPage: (
    pageOffset: number,
    append: boolean,
    context: {
      selectedAccountId: number | null;
      isInvestmentAccount: boolean;
      investmentCashAccountId: number | null;
      startDate: string;
      endDate: string;
      selectedPayeeId: number | null;
      ensureId?: number | null;
    }
  ) => Promise<void>;
  refreshData: (showLoading: boolean, ensureId?: number | null) => Promise<void>;

  setTransactions: Dispatch<SetStateAction<TransactionWithSplits[]>>;
  setAccounts: Dispatch<SetStateAction<AccountWithBalance[]>>;
  setLoadMoreFailed: Dispatch<SetStateAction<boolean>>;
}

type PageContext = Parameters<UseTransactionsPageDataResult["fetchTransactionsPage"]>[2];
type PageResponse = { transactions?: TransactionWithSplits[]; startingBalance?: number; totalCount?: number };
type RefreshRequest = {
  showLoading: boolean; ensureId?: number | null; background: boolean; immediate?: boolean;
  /** A restored view: the rows to load and the offset to scroll back to. */
  restore?: SavedView;
};
type RefreshContext = Pick<UseTransactionsPageDataArgs,
  "bookId" | "accountId" | "startDate" | "endDate" | "selectedPayeeId" | "showUpcoming">;
type RefreshScope = {
  key: string; active: boolean; paused: boolean; running: boolean; loadingPage: boolean;
  loadedCount: number; pending: RefreshRequest | null; controller: AbortController;
  /** True once a snapshot is on the screen: only then is the view worth saving. */
  shown?: boolean;
  promise: Promise<void>; frame?: number;
  wait?: { timer: ReturnType<typeof setTimeout>; resume: () => void };
};

function pageParams(offset: number, limit: number, context: PageContext) {
  const params = new URLSearchParams({ limit: String(limit), offset: String(offset), includeMeta: "true" });
  if (context.ensureId) params.set("ensureId", String(context.ensureId));
  if (context.selectedAccountId) {
    if (context.isInvestmentAccount && context.investmentCashAccountId) {
      params.set("accountIds", `${context.selectedAccountId},${context.investmentCashAccountId}`);
      params.set("balanceAccountId", String(context.investmentCashAccountId));
    } else params.set("accountId", String(context.selectedAccountId));
  }
  if (context.startDate) params.set("startDate", context.startDate);
  if (context.endDate) params.set("endDate", context.endDate);
  if (context.selectedPayeeId !== null) params.set("payeeId", String(context.selectedPayeeId));
  return params;
}

// Fetch a whole register snapshot before publishing any of it. Optional panels
// may fail independently; accounts and the transaction page remain required.
// With `pickAccount`, the account list comes first: when it gives an account
// to select, the snapshot stops there, because the redirect to that account
// loads the page data again.
async function fetchRefreshSnapshot(context: RefreshContext, request: RefreshRequest, loadedCount: number,
  signal: AbortSignal, pickAccount: boolean) {
  const { bookId, accountId, startDate, endDate, selectedPayeeId, showUpcoming } = context;
  const today = toDateString(new Date());
  const prefix = `/api/b/${bookId}`;
  const init = { signal };
  const accountQuery = accountId ? `?accountId=${accountId}` : "";
  const accountList = apiGet<AccountWithBalance[]>(`${prefix}/accounts?includeInactive=true&asOfDate=${today}`, init);
  if (pickAccount) {
    const target = preferredAccountId(flattenAccounts(await accountList), bookId);
    if (target !== null) return { redirectTo: target } as const;
  }
  // The optional panels start now and are awaited below, with the page.
  const panels = Promise.all([
    apiGet<AccountMarketValue[]>(`${prefix}/investments/account-values?asOfDate=${today}`, init).catch(() => []),
    apiGet<Array<{ id: number; name: string }>>(`${prefix}/payees`, init).catch(() => []),
    showUpcoming ? apiGet<DisplayTransaction[]>(`${prefix}/recurring/projected${accountQuery}`, init).catch(() => []) : Promise.resolve([]),
    apiGet<DisplayTransaction[]>(`${prefix}/sync/pending-transactions${accountQuery}`, init).catch(() => []),
  ]);
  // The transaction request needs only the account list: an investment
  // account also shows the rows of its cash account. It does not wait for
  // the panels.
  const accounts = flattenAccounts(await accountList);
  const selected = accounts.find((a) => a.id === accountId);
  const investment = selected?.type === "asset" && selected.subtype === "investment";
  const cashId = investment ? accounts.find((a) => a.parentId === accountId && a.isInvestmentCash)?.id ?? null : null;
  const limit = request.background
    ? Math.max(PAGE_SIZE, loadedCount)
    : Math.max(PAGE_SIZE, request.restore?.count ?? PAGE_SIZE);
  const params = pageParams(0, limit, {
    selectedAccountId: accountId, isInvestmentAccount: investment,
    investmentCashAccountId: cashId, startDate, endDate, selectedPayeeId, ensureId: request.ensureId,
  });
  const [page, [values, payeeRows, projected, pending]] = await Promise.all([
    apiGet<PageResponse>(`${prefix}/transactions?${params}`, init),
    panels,
  ]);
  const transactions = page.transactions ?? [];
  return {
    redirectTo: null, accounts, transactions,
    marketValues: Array.isArray(values) ? values : [],
    payees: Array.isArray(payeeRows) ? payeeRows : [],
    projectedTransactions: Array.isArray(projected) ? projected : [],
    plaidPendingTransactions: Array.isArray(pending) ? pending : [],
    startingBalance: page.startingBalance ?? 0,
    totalCount: page.totalCount ?? transactions.length,
  };
}

type Snapshot = Exclude<Awaited<ReturnType<typeof fetchRefreshSnapshot>>, { redirectTo: number }>;

function preferredAccountId(accounts: AccountWithBalance[], bookId: string): number | null {
  try {
    const stored = Number(localStorage.getItem(`lastSelectedAccountId:${bookId}`));
    if (accounts.some((a) => a.id === stored && a.isActive)) return stored;
  } catch { /* Storage may be unavailable. */ }
  return accounts.filter((a) => a.isFavorite && a.isActive && !a.isInvestmentCash)
    .sort((a, b) => a.name.localeCompare(b.name))[0]?.id ?? null;
}

export function useTransactionsPageData(args: UseTransactionsPageDataArgs): UseTransactionsPageDataResult {
  const { bookId, accountId, startDate, endDate, selectedPayeeId, showUpcoming,
    scrollTransactionsToTop, scrollPosition, ensureIdRef, deferBackgroundRefresh = false } = args;
  const toast = useToast();
  const router = useRouter();
  // Refs hold the callbacks, because a caller can pass a new identity on each
  // render. If drain depended on them, each new identity would start a new
  // scope, and the new scope's fetch would render again, without end.
  const routerRef = useRef(router);
  const toastRef = useRef(toast);
  const scrollRef = useRef(scrollTransactionsToTop);
  const positionRef = useRef(scrollPosition);
  useEffect(() => {
    routerRef.current = router;
    toastRef.current = toast;
    scrollRef.current = scrollTransactionsToTop;
    positionRef.current = scrollPosition;
  }, [router, toast, scrollTransactionsToTop, scrollPosition]);
  const [accounts, setAccounts] = useState<AccountWithBalance[]>([]);
  const [payees, setPayees] = useState<Array<{ id: number; name: string }>>([]);
  const [transactions, setTransactions] = useState<TransactionWithSplits[]>([]);
  const [projectedTransactions, setProjectedTransactions] = useState<DisplayTransaction[]>([]);
  const [plaidPendingTransactions, setPlaidPendingTransactions] = useState<DisplayTransaction[]>([]);
  const [marketValues, setMarketValues] = useState<AccountMarketValue[]>([]);
  const [startingBalance, setStartingBalance] = useState(0);
  const [totalCount, setTotalCount] = useState(0);
  const [positionsVersion, setPositionsVersion] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [transactionsLoading, setTransactionsLoading] = useState(false);
  const [loadMoreFailed, setLoadMoreFailed] = useState(false);
  const initialLoad = useRef(true);
  const autoSelectDone = useRef(false);

  // A fresh scope fences every response to the book/filter that requested it.
  // No old response can publish after cleanup, even if fetch ignores abort.
  const contextKey = JSON.stringify([bookId, accountId, startDate, endDate, selectedPayeeId, showUpcoming]);
  const scopeRef = useRef<RefreshScope | null>(null);

  const applySnapshot = useCallback((snapshot: Snapshot) => {
    setAccounts(snapshot.accounts); setMarketValues(snapshot.marketValues);
    setPayees(snapshot.payees); setProjectedTransactions(snapshot.projectedTransactions);
    setPlaidPendingTransactions(snapshot.plaidPendingTransactions);
    setTransactions(snapshot.transactions);
    setStartingBalance(snapshot.startingBalance); setTotalCount(snapshot.totalCount);
    setPositionsVersion((v) => v + 1);
    setLoadMoreFailed(false); setError(null);
  }, []);

  const drain = useCallback((): Promise<void> => {
    const scope = scopeRef.current;
    if (!scope || scope.key !== contextKey) return Promise.resolve();
    if (!scope.active || scope.running || scope.loadingPage || !scope.pending ||
        (scope.paused && scope.pending.background)) return scope.promise;
    scope.running = true;
    scope.promise = (async () => {
      try {
        while (scope.active && scope.pending && !(scope.paused && scope.pending.background)) {
          // Merge local refresh calls and notification echoes before taking a
          // snapshot. This is a fixed window, never a post-fetch suppression:
          // every hint received during a fetch still gets a trailing fetch.
          if (!scope.pending.immediate && !scope.pending.showLoading) {
            await new Promise<void>((resume) => {
              scope.wait = { timer: setTimeout(resume, REFRESH_COALESCE_MS), resume };
            });
            scope.wait = undefined;
          }
          if (!scope.active || !scope.pending || (scope.paused && scope.pending.background)) break;
          const request = scope.pending;
          scope.pending = null;
          if (request.showLoading) setLoading(true);
          // The first snapshot without an account picks one (the stored
          // account, else the first favorite).
          const pickAccount = !autoSelectDone.current && !accountId;
          let redirected = false;
          try {
            const snapshot = await fetchRefreshSnapshot({ bookId, accountId, startDate, endDate, selectedPayeeId, showUpcoming },
              request, scope.loadedCount, scope.controller.signal, pickAccount);
            if (!scope.active) return;
            autoSelectDone.current = true;
            if (snapshot.redirectTo !== null) {
              // The page stays loading: the scope of the chosen account loads
              // its data.
              redirected = true;
              routerRef.current.replace(`/b/${bookId}/transactions?accountId=${snapshot.redirectTo}`, { scroll: false });
              return;
            }
            // An editor opened while the requests were in flight. Discard the
            // snapshot and fetch again on close, retaining an explicit request.
            if (request.background && scope.paused) {
              scope.pending ??= request;
              continue;
            }
            applySnapshot(snapshot);
            scope.loadedCount = snapshot.transactions.length;
            scope.shown = true;
            if (!request.background) {
              const restore = request.restore;
              scope.frame = requestAnimationFrame(() => {
                if (!scope.active) return;
                if (restore) positionRef.current?.restore(restore.scrollTop);
                else scrollRef.current();
              });
            }
          } catch {
            if (scope.active) {
              if (request.showLoading) setError("Could not load transactions.");
              else toastRef.current.error("Could not refresh transactions.");
            }
          } finally {
            if (scope.active && !redirected) {
              initialLoad.current = false;
              setTransactionsLoading(false);
              setLoading(false);
            }
          }
        }
      } finally { scope.running = false; }
    })();
    return scope.promise;
  }, [contextKey, bookId, accountId, startDate, endDate, selectedPayeeId, showUpcoming, applySnapshot]);

  const enqueue = useCallback((request: RefreshRequest) => {
    const scope = scopeRef.current;
    if (!scope || scope.key !== contextKey || !scope.active) return Promise.resolve();
    const previous = scope.pending;
    scope.pending = {
      showLoading: request.showLoading || (previous?.showLoading ?? false),
      ensureId: request.ensureId ?? previous?.ensureId,
      background: request.background && (previous?.background ?? true),
      immediate: request.immediate || previous?.immediate,
      restore: request.restore ?? previous?.restore,
    };
    return drain();
  }, [contextKey, drain]);
  const refreshData = useCallback((showLoading: boolean, ensureId?: number | null) =>
    enqueue({ showLoading, ensureId, background: false }), [enqueue]);

  useEffect(() => {
    const scope: NonNullable<typeof scopeRef.current> = {
      key: contextKey, active: true, paused: false, running: false, loadingPage: false,
      loadedCount: PAGE_SIZE, pending: null as RefreshRequest | null,
      controller: new AbortController(), promise: Promise.resolve(), frame: undefined as number | undefined,
    };
    scopeRef.current = scope;
    const showLoading = initialLoad.current;
    const ensureId = ensureIdRef.current;
    ensureIdRef.current = null;
    // A link to one transaction (a highlight) scrolls to it, not back; a
    // caller without a scroll position has nothing to restore.
    const restore = ensureId || !positionRef.current ? undefined : readView(contextKey) ?? undefined;
    setTransactionsLoading(true);
    setTransactions([]); setProjectedTransactions([]); setPlaidPendingTransactions([]);
    setStartingBalance(0); setTotalCount(0);
    void enqueue({ showLoading, ensureId, background: false, immediate: true, restore });
    const save = () => {
      // Only a view that showed a snapshot. A scope that ends before its
      // first answer (a StrictMode replay, a leave or reload during the
      // load) keeps the view that is stored.
      if (positionRef.current && scope.shown && scope.loadedCount > 0) {
        writeView(contextKey, { count: scope.loadedCount, scrollTop: positionRef.current?.read() ?? 0 });
      }
    };
    window.addEventListener("pagehide", save);
    return () => {
      window.removeEventListener("pagehide", save);
      save();
      scope.active = false; scope.pending = null;
      scope.controller.abort();
      if (scope.wait) {
        clearTimeout(scope.wait.timer);
        scope.wait.resume();
      }
      if (scope.frame !== undefined) cancelAnimationFrame(scope.frame);
    };
  }, [contextKey, enqueue, ensureIdRef]);

  useEffect(() => {
    const scope = scopeRef.current;
    if (!scope) return;
    scope.paused = deferBackgroundRefresh;
    if (!scope.paused) void drain();
  }, [contextKey, deferBackgroundRefresh, drain]);
  useBookChanges(() => { void enqueue({ showLoading: false, background: true }); });

  const fetchTransactionsPage = useCallback(async (offset: number, append: boolean, context: PageContext) => {
    const scope = scopeRef.current;
    if (!scope || scope.key !== contextKey) return;
    // Let a refresh complete before appending a page to that snapshot.
    await scope.promise;
    if (!scope.active) return;
    // A reset may have changed pagination while the caller waited.
    if (append && offset !== scope.loadedCount) return;
    scope.loadingPage = true;
    try {
      const page = await apiGet<PageResponse>(`/api/b/${bookId}/transactions?${pageParams(offset, PAGE_SIZE, context)}`,
        { signal: scope.controller.signal });
      if (!scope.active) return;
      const rows = page.transactions ?? [];
      setTransactions((old) => append ? [...old, ...rows] : rows);
      scope.loadedCount = append ? scope.loadedCount + rows.length : rows.length;
      setStartingBalance(page.startingBalance ?? 0);
      setTotalCount(page.totalCount ?? rows.length);
      if (!append) scrollRef.current();
    } finally {
      scope.loadingPage = false;
      if (scope.active) void drain();
    }
  }, [contextKey, bookId, drain]);

  return { accounts, payees, transactions, projectedTransactions, plaidPendingTransactions,
    marketValues, startingBalance, totalCount, positionsVersion, loading, error, transactionsLoading,
    loadMoreFailed, fetchTransactionsPage, refreshData, setTransactions, setAccounts, setLoadMoreFailed };
}
