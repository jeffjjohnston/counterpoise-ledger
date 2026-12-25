"use client";

import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { useBookId } from "@/hooks/useBookId";
import { useLatestRequest } from "@/hooks/useLatestRequest";
import { useLiveReload } from "@/components/BookChangesProvider";
import { apiGet } from "@/lib/api-client";
import { bookAccountsUrl } from "@/lib/first-requests";
import type { AccountWithBalance } from "@/types";
import type { ResponseOf } from "@/types/openapi";

/** The hint tables after which the account list is read again. */
const ACCOUNT_TABLES = ["accounts"];

export interface BookAccounts {
  /** Every account of the book, the inactive ones too, as the API gives them. */
  accounts: AccountWithBalance[];
  /** True until the first answer (or failure) for this book. */
  loading: boolean;
  /** Reads the list again, for example after the page added an account. */
  reload: () => Promise<void>;
}

const BookAccountsContext = createContext<BookAccounts | null>(null);

/**
 * One account list per book, for the pages that show or pick accounts by
 * name: the payee and rule pages, the reports, the Plaid pages and the
 * reconciliation. A navigation between them then starts from the list it
 * has, not from a skeleton, and a live update reads it once, not once per
 * page. The register reads its own list, with the balances as of today.
 *
 * The balances in this list are the API's default; a page that shows a
 * balance must read its own.
 */
export function BookAccountsProvider({ children }: { children: ReactNode }) {
  const value = useAccountsLoader(true);
  return <BookAccountsContext.Provider value={value}>{children}</BookAccountsContext.Provider>;
}

/**
 * The account list of the book. Outside a BookAccountsProvider (a component
 * test that renders a page bare), the hook reads the list itself.
 */
export function useBookAccounts(): BookAccounts {
  const shared = useContext(BookAccountsContext);
  const own = useAccountsLoader(shared === null);
  return shared ?? own;
}

function useAccountsLoader(enabled: boolean): BookAccounts {
  const bookId = useBookId();
  const startRequest = useLatestRequest();
  const [state, setState] = useState<{ bookId: string | null; accounts: AccountWithBalance[]; loading: boolean }>({
    bookId: null,
    accounts: [],
    loading: true,
  });

  const reload = useCallback(async () => {
    if (!enabled || !bookId) return;
    const isLatest = startRequest();
    try {
      const data = await apiGet<ResponseOf<"listAccounts">>(bookAccountsUrl(bookId));
      if (!isLatest()) return;
      setState({ bookId, accounts: Array.isArray(data) ? data : [], loading: false });
    } catch {
      if (!isLatest()) return;
      // A failed read keeps the list that is shown; the first failure shows
      // an empty one.
      setState((current) => ({ bookId, accounts: current.bookId === bookId ? current.accounts : [], loading: false }));
    }
  }, [enabled, bookId, startRequest]);

  useEffect(() => {
    void reload();
  }, [reload]);
  useLiveReload(ACCOUNT_TABLES, () => void reload());

  // The list of another book is never shown, also before the first answer.
  const current = state.bookId === bookId;
  return {
    accounts: current ? state.accounts : [],
    loading: !current || state.loading,
    reload,
  };
}
