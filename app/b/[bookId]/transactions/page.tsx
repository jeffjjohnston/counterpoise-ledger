"use client";

import { useEffect, useState, useCallback, useRef, useMemo, Suspense } from "react";
import { useRouter, useSearchParams } from "@/lib/navigation";
import { useBookId } from "@/hooks/useBookId";
import { useBookRole } from "@/components/BookRoleProvider";
import {
  AccountList,
  DEFAULT_EXPANDED_TYPES,
  DEFAULT_EXPANDED_SUBTYPES,
} from "@/components/accounts/AccountList";
import { TransactionList } from "@/components/transactions/TransactionList";
import { TransactionForm } from "@/components/transactions/TransactionForm";
import type { TransactionFormHandle } from "@/components/transactions/TransactionForm";
import { AccountBalanceChart } from "@/components/transactions/AccountBalanceChart";
import { InvestmentPositionsSection } from "@/components/transactions/InvestmentPositionsSection";
import { StaleSyncBanner } from "@/components/transactions/StaleSyncBanner";
import { PRICES_SAVED_EVENT } from "@/lib/events";
import { Modal } from "@/components/ui/Modal";
import { TransactionFilterChips, TransactionFilters } from "@/components/transactions/TransactionFilters";
import {
  getEffectiveDate,
  getNextBusinessDay,
} from "@/lib/wasm-client";
import { useRegisterShortcuts } from "@/hooks/useRegisterShortcuts";
import type { ShortcutDef } from "@/components/KeyboardShortcutProvider";
import { mergeTransactionsForDisplay } from "@/lib/merge-transactions";
import { toDateString, formatDate } from "@/lib/wasm-client";
import { dateParam, idParam, keepQuery, useQueryUpdate } from "@/lib/url-state";
import { apiGet, apiPost, apiPut, toMessage } from "@/lib/api-client";
import {
  putTransaction,
  isTransactionConflict,
  TRANSACTION_CONFLICT_MESSAGE,
} from "@/lib/transaction-requests";
import { useToast } from "@/components/ui/ToastProvider";
import type { PositionSummary } from "@/lib/investments";
import type { PlaidLinkData, TransactionWithSplits } from "@/types";
import type { TransactionFormSubmitData } from "@/components/transactions/transaction-form-fields";
import { DraftIdempotencyKey } from "@/lib/idempotency-key";
import { useTransactionsPageData } from "./useTransactionsPageData";
import { useSidebarResize } from "@/hooks/useSidebarResize";
import { navigableAccountOrder, useAccountKeyboardNav } from "@/hooks/useAccountKeyboardNav";
import { useTransactionEditor } from "@/hooks/useTransactionEditor";
import { usePageTitle } from "@/hooks/usePageTitle";
import { useIsMobile } from "@/hooks/useIsMobile";
import { Drawer } from "@/components/ui/Drawer";
import { Skeleton } from "@/components/ui/Skeleton";
import { LoadingRegion } from "@/components/ui/LoadingRegion";

const TransactionsPageSkeleton = () => (
  <LoadingRegion label="Loading transactions" className="register-height flex">
    <div className="hidden lg:block w-64 border-r border-border bg-surface p-4">
      <div className="space-y-4">
        {[1, 2, 3, 4, 5].map((i) => (
          <Skeleton key={i} className="h-8" />
        ))}
      </div>
    </div>
    <div className="flex-1 p-4">
      <Skeleton className="h-96 rounded-lg" />
    </div>
  </LoadingRegion>
);

/** The query parameters of the register filters. */
const FILTER_PARAMS = ["startDate", "endDate", "payeeId"] as const;

function TransactionsPageInner() {
  const { canWrite, status: roleStatus } = useBookRole();
  const [holdings, setHoldings] = useState<{
    bookId: string;
    accountId: number;
    positions: PositionSummary[];
  } | null>(null);
  const [editingTransaction, setEditingTransaction] =
    useState<TransactionWithSplits | null>(null);
  const [editingPlaidData, setEditingPlaidData] = useState<PlaidLinkData | null>(null);
  const [favoriteUpdating, setFavoriteUpdating] = useState(false);
  const [showInactive, setShowInactive] = useState(false);
  const [showUpcoming, setShowUpcoming] = useState(() => {
    if (typeof window !== "undefined") {
      try {
        return localStorage.getItem("showUpcoming") === "true";
      } catch {
        return false;
      }
    }
    return false;
  });
  const [loadingMore, setLoadingMore] = useState(false);
  const searchParams = useSearchParams();
  // The filters live in the URL: a reload, Back and a copied link keep them,
  // and a link (e.g. from the income statement) arrives with a range
  // applied. Each value is checked first: the dates flow into formatDate
  // (which throws on an invalid date) and the API query, so a hand-edited
  // ?startDate=abc means no filter.
  const updateQuery = useQueryUpdate();
  const startDate = dateParam(searchParams, "startDate");
  const endDate = dateParam(searchParams, "endDate");
  const selectedPayeeId = idParam(searchParams, "payeeId");
  const setStartDate = useCallback((value: string) => updateQuery({ startDate: value }), [updateQuery]);
  const setEndDate = useCallback((value: string) => updateQuery({ endDate: value }), [updateQuery]);
  const setSelectedPayeeId = useCallback(
    (id: number | null) => updateQuery({ payeeId: id === null ? null : String(id) }),
    [updateQuery]
  );
  // A change of account keeps the filters.
  const filterQuery = keepQuery(searchParams, FILTER_PARAMS);
  const {
    width: sidebarWidth,
    isResizing,
    startResize: handleMouseDown,
  } = useSidebarResize("transactionsSidebarWidth");
  const [newTransactionId, setNewTransactionId] = useState<number | null>(null);
  // Bumped when a reconcile toggle succeeds — that path only updates local
  // state (no refreshData), but the stale-sync banner must still re-check
  // since "mark reconciled to dismiss" is its documented dismissal
  const [reconcileVersion, setReconcileVersion] = useState(0);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  // An open drawer makes the page inert, so it must not stay open (and out
  // of view) when the layout becomes the desktop layout.
  const isMobile = useIsMobile();
  useEffect(() => {
    if (!isMobile) setMobileSidebarOpen(false);
  }, [isMobile]);
  const [mobileCreateOpen, setMobileCreateOpen] = useState(false);
  const [desktopDraftKey] = useState(() => new DraftIdempotencyKey());
  const [mobileDraftKey] = useState(() => new DraftIdempotencyKey());
  // The sheet's form mounts empty each time the sheet opens: a new draft.
  const openMobileCreate = () => {
    mobileDraftKey.clear();
    setMobileCreateOpen(true);
  };
  const loadMoreRef = useRef<HTMLDivElement>(null);
  const transactionFormRef = useRef<TransactionFormHandle>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const router = useRouter();
  const routerRef = useRef(router);
  useEffect(() => {
    routerRef.current = router;
  }, [router]);

  const bookId = useBookId();
  const toast = useToast();


  // Sidebar expanded state (lifted from AccountList for keyboard navigation)
  const [expandedTypes, setExpandedTypes] = useState<Set<string>>(
    () => new Set(DEFAULT_EXPANDED_TYPES)
  );
  const [expandedSubtypes, setExpandedSubtypes] = useState<Set<string>>(
    () => new Set(DEFAULT_EXPANDED_SUBTYPES)
  );

  const handleToggleType = useCallback((type: string) => {
    setExpandedTypes((prev) => {
      const next = new Set(prev);
      if (next.has(type)) {
        next.delete(type);
      } else {
        next.add(type);
      }
      return next;
    });
  }, []);

  const handleToggleSubtype = useCallback((subtype: string) => {
    setExpandedSubtypes((prev) => {
      const next = new Set(prev);
      if (next.has(subtype)) {
        next.delete(subtype);
      } else {
        next.add(subtype);
      }
      return next;
    });
  }, []);

  // showUpcoming is remembered across visits, so every path that changes it has
  // to write it back -- there is more than one now that the checkbox lives in
  // the filter popover and a chip can clear it.
  const handleShowUpcomingChange = useCallback((next: boolean) => {
    setShowUpcoming(next);
    try {
      localStorage.setItem("showUpcoming", String(next));
    } catch {
      // Ignore localStorage errors
    }
  }, []);

  const clearDateFilter = useCallback(() => {
    updateQuery({ startDate: null, endDate: null });
  }, [updateQuery]);

  const highlightParam = searchParams.get("highlight");
  const parsedHighlight = highlightParam ? parseInt(highlightParam, 10) : null;
  const [highlightTransactionId, setHighlightTransactionId] = useState<number | null>(parsedHighlight);
  const ensureIdRef = useRef<number | null>(parsedHighlight);

  useEffect(() => {
    setHighlightTransactionId(parsedHighlight);
    ensureIdRef.current = parsedHighlight;
  }, [parsedHighlight]);

  const accountIdParam = searchParams.get("accountId");
  const parsedAccountId = accountIdParam ? Number(accountIdParam) : null;
  const selectedAccountId =
    parsedAccountId !== null && Number.isFinite(parsedAccountId)
      ? parsedAccountId
      : null;

  // The scroll offset of the register, for the view that the data hook saves
  // when it goes. While the register is in the document (at pagehide), read
  // its offset: the scroll event of the last scroll can come after pagehide.
  // While the page unmounts, the register is gone, so use the last offset
  // that a scroll event gave. That value is in a ref.
  const lastScrollTop = useRef(0);
  const scrollPosition = useMemo(
    () => ({
      read: () => scrollContainerRef.current?.scrollTop ?? lastScrollTop.current,
      restore: (top: number) => {
        const container = scrollContainerRef.current;
        if (container) container.scrollTop = top;
        lastScrollTop.current = top;
      },
    }),
    []
  );

  const scrollTransactionsToTop = useCallback(() => {
    const container = scrollContainerRef.current;
    if (!container) return;
    if (typeof container.scrollTo === "function") {
      container.scrollTo({ top: 0, behavior: "auto" });
      return;
    }
    container.scrollTop = 0;
  }, []);

  const {
    accounts,
    payees,
    transactions,
    projectedTransactions,
    plaidPendingTransactions,
    marketValues,
    startingBalance,
    totalCount,
    positionsVersion,
    loading,
    error,
    transactionsLoading,
    loadMoreFailed,
    fetchTransactionsPage,
    refreshData,
    setTransactions,
    setAccounts,
    setLoadMoreFailed,
  } = useTransactionsPageData({
    bookId,
    accountId: selectedAccountId,
    startDate,
    endDate,
    selectedPayeeId,
    showUpcoming,
    scrollTransactionsToTop,
    scrollPosition,
    registerPending: roleStatus === "loading",
    ensureIdRef,
    deferBackgroundRefresh: !!editingTransaction || mobileCreateOpen,
  });

  // The latest rows, for the row callbacks below. They read the row from here
  // so that they need not list `transactions`: a new callback on each rows
  // update would give every memoized register row a new context and render
  // them all again.
  const transactionsRef = useRef(transactions);
  useEffect(() => {
    transactionsRef.current = transactions;
  }, [transactions]);

  const selectedAccount = selectedAccountId
    ? accounts.find((account) => account.id === selectedAccountId)
    : null;
  usePageTitle(selectedAccountId ? selectedAccount?.name : "All Transactions");
  const isInvestmentAccount =
    selectedAccount?.type === "asset" && selectedAccount?.subtype === "investment";
  // Preserve holdings on a same-account refresh only. Check the key during
  // render so the previous account never paints under the next heading.
  const positions = holdings?.bookId === bookId && holdings.accountId === selectedAccountId
    ? holdings.positions : null;
  const investmentCashAccount = isInvestmentAccount
    ? accounts.find(
        (account) =>
          account.parentId === selectedAccountId && account.isInvestmentCash
      )
    : null;
  const investmentCashBalance = investmentCashAccount?.balance ?? 0;

  // Persist last selected account to localStorage (per book)
  useEffect(() => {
    if (selectedAccountId !== null) {
      try {
        localStorage.setItem(
          `lastSelectedAccountId:${bookId}`,
          selectedAccountId.toString()
        );
      } catch {
        // Ignore localStorage errors (private browsing, quota, etc.)
      }
    }
  }, [selectedAccountId, bookId]);

  // Prices saved from the navbar pill change market values in the
  // positions table, so refresh without a loading flash
  useEffect(() => {
    // addEventListener requires a void-returning listener; refreshData
    // already handles its own errors, so wrapping it is a safe
    // fire-and-forget subscription handler.
    const handler = () => {
      void refreshData(false);
    };
    window.addEventListener(PRICES_SAVED_EVENT, handler);
    return () => window.removeEventListener(PRICES_SAVED_EVENT, handler);
  }, [refreshData]);

  useEffect(() => {
    scrollTransactionsToTop();
  }, [selectedAccountId, scrollTransactionsToTop]);

  useEffect(() => {
    if (!selectedAccountId || !isInvestmentAccount) {
      setHoldings(null);
      return;
    }

    let isMounted = true;
    const fetchPositions = async () => {
      try {
        const data = await apiGet<PositionSummary[]>(
          `/api/b/${bookId}/investments/positions?accountId=${selectedAccountId}`
        );
        if (isMounted) {
          setHoldings({ bookId, accountId: selectedAccountId, positions: data });
        }
      } catch (error) {
        if (isMounted) {
          setHoldings({ bookId, accountId: selectedAccountId, positions: [] });
          toast.error(toMessage(error, "Failed to load the investment positions"));
        }
      }
    };

    // fetchPositions handles its own errors.
    void fetchPositions();

    return () => {
      isMounted = false;
    };
  }, [selectedAccountId, isInvestmentAccount, positionsVersion, bookId, toast]);

  const handleLoadMore = useCallback(async () => {
    if (loadingMore) return;
    const nextOffset = transactions.length;
    if (nextOffset >= totalCount) return;

    setLoadingMore(true);
    // Clear any prior failure as this new attempt begins — whether it was
    // triggered automatically or via the "Try again" control.
    setLoadMoreFailed(false);
    try {
      await fetchTransactionsPage(nextOffset, true, {
        selectedAccountId,
        startDate,
        endDate,
        selectedPayeeId,
      });
    } catch {
      // A failed "load more" leaves the already-rendered list intact, so
      // surface it as a toast instead of the full-page error state. It also
      // sets loadMoreFailed, which the observer effect below checks before
      // auto-triggering again — without it, the observer effect re-runs
      // (loadingMore is one of its deps) and re-observes a sentinel that's
      // still on-screen, firing an immediate "intersecting" callback that
      // would otherwise retry forever. The user can still retry deliberately
      // via the "Try again" control, which clears the flag itself.
      toast.error("Could not load more transactions.");
      setLoadMoreFailed(true);
    } finally {
      setLoadingMore(false);
    }
  }, [
    loadingMore,
    transactions.length,
    totalCount,
    fetchTransactionsPage,
    selectedAccountId,
    startDate,
    endDate,
    selectedPayeeId,
    toast,
    setLoadMoreFailed,
  ]);

  // Infinite scroll using Intersection Observer
  useEffect(() => {
    // Check if IntersectionObserver is available (not available in test environment)
    if (typeof IntersectionObserver === "undefined") return;

    const observer = new IntersectionObserver(
      (entries) => {
        const target = entries[0];
        if (
          target.isIntersecting &&
          !loadingMore &&
          !loadMoreFailed &&
          transactions.length < totalCount
        ) {
          void handleLoadMore();
        }
      },
      {
        root: null,
        rootMargin: "100px", // Start loading 100px before reaching the sentinel
        threshold: 0.1,
      }
    );

    const currentRef = loadMoreRef.current;
    if (currentRef) {
      observer.observe(currentRef);
    }

    return () => {
      if (currentRef) {
        observer.unobserve(currentRef);
      }
    };
  }, [handleLoadMore, loadingMore, loadMoreFailed, transactions.length, totalCount, roleStatus]);

  useEffect(() => {
    if (!editingTransaction) {
      setEditingPlaidData(null);
      return;
    }
    let cancelled = false;
    apiGet<PlaidLinkData | null>(
      `/api/b/${bookId}/transactions/${editingTransaction.id}/plaid`
    )
      .then((data) => {
        if (!cancelled) setEditingPlaidData(data);
      })
      .catch(() => {
        if (!cancelled) setEditingPlaidData(null);
      });
    return () => { cancelled = true; };
  }, [editingTransaction, bookId]);


  // Each create form has its own draft key. A save after a lost response
  // sends the same key with the same body, so the server gives the first
  // answer and makes no second transaction (lib/idempotency-key.ts). A
  // successful save, a new sheet and a change of the user start a new draft.
  const handleCreateTransaction = async (
    data: TransactionFormSubmitData,
    draft: DraftIdempotencyKey
  ) => {
    try {
      const created = await apiPost<TransactionWithSplits>(
        `/api/b/${bookId}/transactions`,
        data,
        { headers: { "Idempotency-Key": draft.keyFor(data) } }
      );
      // The draft is saved. The next entry is a new draft.
      draft.clear();
      setNewTransactionId(created.id);
      toast.success("Transaction added");
      scrollContainerRef.current?.scrollTo({ top: 0, behavior: window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
      void refreshData(false);
      // The id, not only `true`: the form sends it with the entry outcome.
      return created.id;
    } catch (e) {
      toast.error(toMessage(e, "Failed to create transaction"));
      return false;
    }
  };

  const {
    editConflict,
    handleUpdate: handleUpdateTransaction,
    handleDelete: handleDeleteTransaction,
  } = useTransactionEditor({
    bookId,
    editing: editingTransaction,
    setEditing: setEditingTransaction,
    refresh: () => refreshData(false), awaitRefresh: false, updatedMessage: "Transaction updated",
  });


  const handleToggleFavorite = useCallback(async () => {
    if (!selectedAccountId || !selectedAccount || favoriteUpdating) {
      return;
    }

    const nextFavoriteState = !selectedAccount.isFavorite;
    setFavoriteUpdating(true);
    setAccounts((prev) =>
      prev.map((account) =>
        account.id === selectedAccountId
          ? { ...account, isFavorite: nextFavoriteState }
          : account
      )
    );

    try {
      await apiPut(`/api/b/${bookId}/accounts/${selectedAccountId}`, {
        isFavorite: nextFavoriteState,
      });
    } catch (error) {
      console.error("Error updating favorite account:", error);
      setAccounts((prev) =>
        prev.map((account) =>
          account.id === selectedAccountId
            ? { ...account, isFavorite: !nextFavoriteState }
            : account
        )
      );
      toast.error(toMessage(error, "Failed to update favorite account"));
    } finally {
      setFavoriteUpdating(false);
    }
  }, [favoriteUpdating, selectedAccount, selectedAccountId, bookId, toast, setAccounts]);

  // The row writes below (the reconcile toggle and Move to next business
  // day) send the updatedAt that the row was loaded with, as the editor
  // does. The server refuses the write (HTTP 409) when another user changed
  // the row after the load.
  const putRow = useCallback(
    <T,>(row: TransactionWithSplits, payload: object) => putTransaction<T>(bookId, row, payload),
    [bookId]
  );

  // The ids of the rows with a write in flight. A second write to a row
  // would send the same updatedAt as the first, and the server would refuse
  // it as a conflict with the first. The second action is dropped.
  const rowWrites = useRef(new Set<number>());
  const beginRowWrite = useCallback((transactionId: number) => {
    if (rowWrites.current.has(transactionId)) return false;
    rowWrites.current.add(transactionId);
    return true;
  }, []);

  // On a conflict, tell the user and load the latest rows, as the editor
  // does. Other failures keep their current behavior: the row goes back.
  // A row change that failed: the row is back as it was, and the user
  // gets told why. A conflict also loads the latest rows.
  const showRowFailure = useCallback(
    (error: unknown, fallback: string) => {
      if (!isTransactionConflict(error)) {
        toast.error(toMessage(error, fallback));
        return;
      }
      toast.error(TRANSACTION_CONFLICT_MESSAGE);
      void refreshData(false);
    },
    [toast, refreshData]
  );

  const handleToggleReconciled = useCallback(
    async (transactionId: number, isReconciled: boolean) => {
      const existing = transactionsRef.current.find((tx) => tx.id === transactionId);
      if (!existing || !beginRowWrite(transactionId)) return;
      const clearFloating = isReconciled && existing.isFloating === true;
      const clearedDate = clearFloating ? toDateString(new Date()) : undefined;

      const payload: {
        isReconciled: boolean;
        isFloating?: boolean;
        date?: string;
      } = { isReconciled };
      if (clearFloating) {
        payload.isFloating = false;
        payload.date = clearedDate;
      }

      const previousSnapshot = {
        isReconciled: existing.isReconciled,
        isFloating: existing.isFloating,
        date: existing.date,
      };

      // Optimistic update
      setTransactions((prev) =>
        prev.map((tx) =>
          tx.id === transactionId
            ? {
                ...tx,
                isReconciled,
                ...(clearFloating && { isFloating: false, date: clearedDate! }),
              }
            : tx
        )
      );

      try {
        const updated = await putRow<TransactionWithSplits>(existing, payload);
        // Merge the server's updatedAt/updatedBy into the local row. Without
        // this the row keeps the value it was loaded with until the next
        // live-update refetch, and a save in the edit modal right after
        // toggling reconciled would send that stale value and get refused
        // as a conflict.
        setTransactions((prev) =>
          prev.map((tx) =>
            tx.id === transactionId
              ? { ...tx, updatedAt: updated.updatedAt, updatedBy: updated.updatedBy }
              : tx
          )
        );
        setReconcileVersion((v) => v + 1);
      } catch (error) {
        // Revert optimistic update
        setTransactions((prev) =>
          prev.map((tx) => (tx.id === transactionId ? { ...tx, ...previousSnapshot } : tx))
        );
        showRowFailure(error, "Failed to change the reconciled mark");
      } finally {
        rowWrites.current.delete(transactionId);
      }
    },
    [setTransactions, putRow, beginRowWrite, showRowFailure]
  );

  const handleMoveToNextBusinessDay = useCallback(
    async (transactionId: number) => {
      const existing = transactionsRef.current.find((tx) => tx.id === transactionId);
      if (!existing || existing.isReconciled || !beginRowWrite(transactionId)) return;

      // Base off the effective date: for floating transactions the stored date may
      // be stale (it auto-advances to today), so "next business day" means the next
      // one after today. Pinning requires clearing the float.
      const nextDate = getNextBusinessDay(getEffectiveDate(existing));
      const clearFloating = existing.isFloating === true;

      const payload: { date: string; isFloating?: boolean } = { date: nextDate };
      if (clearFloating) {
        payload.isFloating = false;
      }

      const previousSnapshot = {
        date: existing.date,
        isFloating: existing.isFloating,
      };

      // Optimistic update
      setTransactions((prev) =>
        prev.map((tx) =>
          tx.id === transactionId
            ? { ...tx, date: nextDate, ...(clearFloating && { isFloating: false }) }
            : tx
        )
      );

      try {
        const updated = await putRow<TransactionWithSplits>(existing, payload);
        // Merge updatedAt/updatedBy — see handleToggleReconciled above for why.
        setTransactions((prev) =>
          prev.map((tx) =>
            tx.id === transactionId
              ? { ...tx, updatedAt: updated.updatedAt, updatedBy: updated.updatedBy }
              : tx
          )
        );
        toast.success(`Moved to ${formatDate(nextDate)}`);
        // The date moved into the future, so balances as-of today changed —
        // refresh the sidebar/account balances and running balances like the
        // other date-changing paths do.
        void refreshData(false);
      } catch (error) {
        // Revert optimistic update
        setTransactions((prev) =>
          prev.map((tx) =>
            tx.id === transactionId ? { ...tx, ...previousSnapshot } : tx
          )
        );
        showRowFailure(error, "Failed to move the transaction");
      } finally {
        rowWrites.current.delete(transactionId);
      }
    },
    [refreshData, toast, setTransactions, putRow, beginRowWrite, showRowFailure]
  );

  const handleMakeRecurring = useCallback((transactionId: number) => {
    setEditingTransaction(null);
    router.push(`/b/${bookId}/recurring?fromTransaction=${transactionId}`);
  }, [router, bookId]);

  const handleNavigateToAccount = useCallback(
    (accountId: number, transactionId: number) => {
      scrollTransactionsToTop();
      const params = new URLSearchParams();
      params.set("accountId", accountId.toString());
      params.set("highlight", transactionId.toString());
      routerRef.current.push(`/b/${bookId}/transactions?${params.toString()}`);
    },
    [bookId, scrollTransactionsToTop]
  );

  const handleNavigateToPayee = useCallback(
    (payeeId: number) => {
      routerRef.current.push(`/b/${bookId}/payees/${payeeId}`);
    },
    [bookId]
  );

  // The props of TransactionList below. The list is memoized, so each of
  // them keeps its identity while its inputs do not change. An inline array
  // or closure here makes the list sort and draw every row on each render
  // of this page.
  const handleProjectedClick = useCallback(
    (ruleId: number) => {
      routerRef.current.push(`/b/${bookId}/recurring/${ruleId}`);
    },
    [bookId]
  );

  const handlePlaidPendingClick = useCallback(() => {
    routerRef.current.push(`/b/${bookId}/sync`);
  }, [bookId]);

  const handleNewTransactionAnimated = useCallback(() => {
    setNewTransactionId(null);
  }, []);

  const handleHighlightAnimated = useCallback(() => {
    setHighlightTransactionId(null);
    // Clean up URL param
    const params = new URLSearchParams(searchParams.toString());
    params.delete("highlight");
    const qs = params.toString();
    routerRef.current.replace(`/b/${bookId}/transactions${qs ? `?${qs}` : ""}`, { scroll: false });
  }, [bookId, searchParams]);

  // Pending Plaid rows are fetched unfiltered; respect the page filters here.
  // They have no local payee, so any payee filter hides them entirely.
  const visiblePlaidPending = useMemo(() => {
    if (selectedPayeeId !== null) return [];
    return plaidPendingTransactions.filter(
      (tx) =>
        (!startDate || tx.date >= startDate) && (!endDate || tx.date <= endDate)
    );
  }, [plaidPendingTransactions, selectedPayeeId, startDate, endDate]);

  const displayedTransactions = useMemo(
    () =>
      mergeTransactionsForDisplay(projectedTransactions, [
        ...visiblePlaidPending,
        ...transactions,
      ]),
    [projectedTransactions, visiblePlaidPending, transactions]
  );

  // The accounts in the order of the sidebar, for j and k.
  const navigableAccounts = useMemo(
    () => navigableAccountOrder(accounts, showInactive, expandedTypes, expandedSubtypes),
    [accounts, showInactive, expandedTypes, expandedSubtypes]
  );

  const { nextAccount, previousAccount } = useAccountKeyboardNav(
    navigableAccounts,
    selectedAccountId,
    useCallback(
      (id: number | null) => {
        const params = new URLSearchParams(filterQuery);
        if (id !== null) params.set("accountId", String(id));
        const qs = params.toString();
        routerRef.current.push(`/b/${bookId}/transactions${qs ? `?${qs}` : ""}`);
      },
      [bookId, filterQuery]
    )
  );

  // Register page-specific keyboard shortcuts
  const pageShortcuts = useMemo<ShortcutDef[]>(
    () => [
      {
        id: "txn-new",
        keys: ["n"],
        description: "New transaction",
        category: "Page",
        action: () => transactionFormRef.current?.focus(),
      },
      {
        id: "txn-account-down",
        keys: ["j"],
        description: "Next account",
        category: "Page",
        action: nextAccount,
      },
      {
        id: "txn-account-up",
        keys: ["k"],
        description: "Previous account",
        category: "Page",
        action: previousAccount,
      },
    ],
    [nextAccount, previousAccount]
  );

  useRegisterShortcuts(pageShortcuts);

  if (error) {
    return (
      <div className="register-height flex items-center justify-center">
        <p className="text-danger">{error}</p>
      </div>
    );
  }

  if (loading || roleStatus === "loading") {
    return <TransactionsPageSkeleton />;
  }

  // Create market value map for investment accounts
  const marketValueMap = new Map(
    marketValues.map((mv) => [mv.accountId, mv.marketValueCents])
  );

  // The label of the active date-range filter, for its chip.
  const dateFilterLabel =
    startDate && endDate
      ? `${formatDate(startDate)} – ${formatDate(endDate)}`
      : startDate
        ? `From ${formatDate(startDate)}`
        : endDate
          ? `Until ${formatDate(endDate)}`
          : null;

  // One set of props for the desktop filters, the phone filters and the
  // phone chip row.
  const filterProps = {
    startDate,
    endDate,
    onStartDateChange: setStartDate,
    onEndDateChange: setEndDate,
    onClearDates: clearDateFilter,
    dateFilterLabel,
    payees,
    selectedPayeeId,
    onPayeeChange: setSelectedPayeeId,
    showUpcoming,
    onShowUpcomingChange: handleShowUpcomingChange,
  };

  const sidebarContent = (
    <div className="p-4">
      <div className="flex items-center justify-between mb-4">
        <h2 className="text-sm font-semibold text-fg">Accounts</h2>
        <label className="flex items-center gap-1.5 text-xs text-fg-tertiary">
          <input
            type="checkbox"
            checked={showInactive}
            onChange={(e) => setShowInactive(e.target.checked)}
          />
          Inactive
        </label>
      </div>
      <AccountList
        accounts={accounts}
        selectedAccountId={selectedAccountId}
        basePath={`/b/${bookId}/transactions`}
        showInactive={showInactive}
        marketValueMap={marketValueMap}
        expandedTypes={expandedTypes}
        expandedSubtypes={expandedSubtypes}
        onToggleType={handleToggleType}
        onToggleSubtype={handleToggleSubtype}
        onAccountClick={() => setMobileSidebarOpen(false)}
        keepQuery={filterQuery}
      />
    </div>
  );

  return (
    <div className="register-height flex">
      {/* Desktop sidebar */}
      <div
        className="hidden lg:flex border-r border-border bg-surface relative flex-col"
        style={{ width: `${sidebarWidth}px`, minWidth: "200px", maxWidth: "600px" }}
      >
        <div className="overflow-y-auto flex-1 pr-2.5">
          {sidebarContent}
        </div>
        {/* Resize handle */}
        <div
          className={`absolute top-0 right-0 w-2.5 h-full cursor-ew-resize transition-colors select-none z-10 ${
            isResizing ? "bg-accent" : "bg-surface-tertiary hover:bg-accent"
          }`}
          onMouseDown={handleMouseDown}
        />
      </div>

      {/* Mobile sidebar drawer */}
      <Drawer
        open={mobileSidebarOpen && isMobile}
        onClose={() => setMobileSidebarOpen(false)}
        label="Accounts"
        closeLabel="Close accounts"
        panelClassName="left-0 w-72 border-r border-border animate-mobile-menu-in-left"
      >
        {sidebarContent}
      </Drawer>

      <div className="flex-1 flex flex-col overflow-hidden">
        <div
          ref={scrollContainerRef}
          onScroll={(e) => {
            lastScrollTop.current = e.currentTarget.scrollTop;
          }}
          // `relative` makes this the containing block of absolute
          // descendants, such as the `sr-only` date of a row. Without it,
          // they escape the scroll area and make the page scroll.
          className="relative flex-1 overflow-y-auto bg-surface"
        >
          <div className="relative px-3 py-3 lg:px-6 lg:py-4 border-b border-border">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center min-w-0">
                {/* Mobile account picker button */}
                <button
                  type="button"
                  onClick={() => setMobileSidebarOpen(true)}
                  className="lg:hidden mr-2 p-1.5 text-fg-secondary hover:text-fg rounded-md hover:bg-surface-tertiary transition-colors shrink-0"
                  aria-label="Open accounts"
                >
                  <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 6h16M4 12h16M4 18h7" />
                  </svg>
                </button>
                <h1 className="text-lg lg:text-2xl font-bold text-fg truncate">
                  {selectedAccountId
                    ? selectedAccount?.name || "Transactions"
                    : "All Transactions"}
                </h1>
                {selectedAccount && (
                  <button
                    type="button"
                    onClick={handleToggleFavorite}
                    disabled={favoriteUpdating}
                    aria-label={
                      selectedAccount.isFavorite
                        ? "Remove from favorites"
                        : "Add to favorites"
                    }
                    className="ml-1 lg:ml-2 inline-flex h-8 w-8 items-center justify-center rounded-md text-yellow-500 transition-colors hover:bg-yellow-50 disabled:cursor-not-allowed disabled:opacity-50 shrink-0"
                  >
                    <svg
                      className="h-5 w-5"
                      viewBox="0 0 20 20"
                      fill={selectedAccount.isFavorite ? "currentColor" : "none"}
                      stroke="currentColor"
                      strokeWidth={1.75}
                      aria-hidden="true"
                    >
                      <path
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        d="M10 1.75 12.47 6.76l5.53.81-4 3.9.94 5.51L10 14.38 5.06 16.98 6 11.47l-4-3.9 5.53-.81L10 1.75Z"
                      />
                    </svg>
                  </button>
                )}
                <StaleSyncBanner
                  bookId={bookId}
                  refreshKey={`${selectedAccountId}:${positionsVersion}:${reconcileVersion}`}
                  compact
                />
              </div>
              <div className="hidden lg:flex items-center">
                <TransactionFilters {...filterProps} />
              </div>
              {/* A phone has room for the button only; the chips get a row
                  of their own below. */}
              <div className="lg:hidden flex items-center shrink-0">
                <TransactionFilters {...filterProps} showChips={false} />
              </div>
            </div>
            {/* The active filters on a phone, one removable chip each. */}
            {(dateFilterLabel || selectedPayeeId !== null || showUpcoming) && (
              <div className="lg:hidden mt-2 flex flex-wrap items-center gap-2">
                <TransactionFilterChips {...filterProps} />
              </div>
            )}
          </div>
          {canWrite && (
            <div className="hidden lg:block border-b border-border bg-surface px-4 py-3">
              <TransactionForm
                ref={transactionFormRef}
                accounts={accounts}
                selectedAccountId={selectedAccountId}
                isInvestmentAccountSelected={isInvestmentAccount}
                onSubmit={(data) => handleCreateTransaction(data, desktopDraftKey)}
                // The form stays on the page and keeps a failed entry. A
                // change of the user after a failed save starts a new draft:
                // a retry is a submit with no change.
                onEdit={() => desktopDraftKey.clear()}
                onAccountsUpdate={() => refreshData(false)}
              />
            </div>
          )}
          <InvestmentPositionsSection
            isVisible={isInvestmentAccount}
            isLoading={positions === null}
            positions={positions ?? []}
            cashBalanceCents={investmentCashBalance}
            bookId={bookId}
          />
          {/* The positions section shows an investment account. A cash-only line would mislead. */}
          {selectedAccount && !isInvestmentAccount && (
            <div className="mx-4 mt-3">
              <AccountBalanceChart
                bookId={bookId}
                accountId={selectedAccount.id}
                accountType={selectedAccount.type}
                // Reconciling a floating transaction moves its date, so reconcileVersion counts too.
                // Both counters only grow, so their sum changes whenever one of them changes.
                refreshKey={positionsVersion + reconcileVersion}
              />
            </div>
          )}
          <TransactionList
            isLoading={transactionsLoading}
            transactions={displayedTransactions}
            accounts={accounts}
            selectedAccountId={selectedAccountId}
            balanceAccountId={investmentCashAccount?.id ?? null}
            startingBalance={startingBalance}
            onEdit={setEditingTransaction}
            onProjectedClick={handleProjectedClick}
            onPlaidPendingClick={handlePlaidPendingClick}
            onToggleReconciled={handleToggleReconciled}
            onMoveToNextBusinessDay={handleMoveToNextBusinessDay}
            newTransactionId={newTransactionId}
            onNewTransactionAnimated={handleNewTransactionAnimated}
            highlightTransactionId={highlightTransactionId}
            onNavigateToAccount={handleNavigateToAccount}
            onNavigateToPayee={handleNavigateToPayee}
            onHighlightAnimated={handleHighlightAnimated}
          />
          {transactions.length > 0 && transactions.length < totalCount && (
            <div
              ref={loadMoreRef}
              className="px-6 py-4 border-t border-border flex justify-center"
            >
              {loadingMore ? (
                <div className="flex items-center gap-2 text-sm text-fg-tertiary">
                  <div className="w-4 h-4 border-2 border-border border-t-accent rounded-full animate-spin" />
                  <span>Loading more transactions...</span>
                </div>
              ) : loadMoreFailed ? (
                <button
                  type="button"
                  onClick={() => void handleLoadMore()}
                  className="text-sm text-fg-accent hover:underline"
                >
                  Could not load more transactions. Try again.
                </button>
              ) : (
                <div className="text-sm text-fg-tertiary">Scroll for more</div>
              )}
            </div>
          )}
        </div>

      </div>

      {/* Mobile FAB for new transaction */}
      {canWrite && (
        <button
          type="button"
          onClick={openMobileCreate}
          className="lg:hidden fixed right-[calc(1rem+env(safe-area-inset-right))] z-30 w-14 h-14 bg-accent hover:bg-accent-hover text-fg-on-accent rounded-full shadow-lg flex items-center justify-center transition-colors active:scale-95"
          style={{ bottom: "calc(1.5rem + env(safe-area-inset-bottom, 0px))" }}
          aria-label="New transaction"
        >
          <svg className="w-7 h-7" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M12 4.5v15m7.5-7.5h-15" />
          </svg>
        </button>
      )}

      {/* Mobile create transaction modal */}
      {canWrite && (
        <Modal
          isOpen={mobileCreateOpen}
          onClose={() => setMobileCreateOpen(false)}
          title="New Transaction"
          size="lg"
          confirmDiscard
        >
          <TransactionForm
            accounts={accounts}
            selectedAccountId={selectedAccountId}
            isInvestmentAccountSelected={isInvestmentAccount}
            fullLayout
            onSubmit={async (data) => {
              const saved = await handleCreateTransaction(data, mobileDraftKey);
              // A failed create keeps the sheet open, so the entry stays.
              if (saved !== false) setMobileCreateOpen(false);
              return saved;
            }}
            onCancel={() => setMobileCreateOpen(false)}
            onEdit={() => mobileDraftKey.clear()}
            onAccountsUpdate={() => refreshData(false)}
          />
        </Modal>
      )}

      <Modal
        isOpen={!!editingTransaction}
        onClose={() => setEditingTransaction(null)}
        title={canWrite ? "Edit Transaction" : "Transaction"}
        size="lg"
        confirmDiscard={canWrite}
      >
        {editingTransaction && (
          <TransactionForm
            accounts={accounts}
            selectedAccountId={selectedAccountId}
            isInvestmentAccountSelected={isInvestmentAccount}
            editingTransaction={editingTransaction}
            plaidData={editingPlaidData}
            onPlaidUnlinked={async () => {
              setEditingPlaidData(null);
              toast.success("Transaction unlinked from Plaid");
              // The unlink set a new updatedAt (and may have cleared
              // isReconciled). Reload the row so the modal's next save
              // sends the current value instead of a stale one, which
              // would otherwise get refused as a conflict.
              const transactionId = editingTransaction.id;
              try {
                const refreshed = await apiGet<TransactionWithSplits>(
                  `/api/b/${bookId}/transactions/${transactionId}`
                );
                setEditingTransaction((prev) =>
                  prev && prev.id === transactionId ? refreshed : prev
                );
              } catch (error) {
                console.error("Error reloading transaction after unlink:", error);
              }
            }}
            onSubmit={handleUpdateTransaction}
            onCancel={() => setEditingTransaction(null)}
            onDelete={handleDeleteTransaction}
            conflict={editConflict.conflict}
            onReloadLatest={editConflict.reloadLatest}
            reloadingLatest={editConflict.reloading}
            onMakeRecurring={handleMakeRecurring}
            onAccountsUpdate={() => refreshData(false)}
            readOnly={!canWrite}
          />
        )}
      </Modal>
    </div>
  );
}

export default function TransactionsPage() {
  return (
    <Suspense fallback={<TransactionsPageSkeleton />}>
      <TransactionsPageInner />
    </Suspense>
  );
}
