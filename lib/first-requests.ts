/**
 * The URLs of the first requests of a book page.
 *
 * Two places build each URL: the code that reads the answer (a provider or
 * the register hook) and the route loader that starts the request early
 * (`client/prefetch.ts`). The early request helps only when the two URLs are
 * the same text, so each URL has one function here, and both places call it.
 *
 * This module must not import the WASM core: the loader is part of the main
 * chunk, and it runs before the core arrives.
 */

/** The rows of one register request. */
export const REGISTER_PAGE_SIZE = 50;

/** The calendar date of `date` in the browser's zone, as YYYY-MM-DD. The same
 * text as `toDateString` of the WASM core gives. */
export function localDateString(date: Date): string {
  const pad = (n: number, width: number) => String(n).padStart(width, "0");
  return `${pad(date.getFullYear(), 4)}-${pad(date.getMonth() + 1, 2)}-${pad(date.getDate(), 2)}`;
}

export const booksUrl = () => "/api/books";
export const currentUserUrl = () => "/api/auth/me";
export const bookMembersUrl = (bookId: string) => `/api/books/${bookId}/members`;
/** The account list of the book layout. */
export const bookAccountsUrl = (bookId: string) => `/api/b/${bookId}/accounts?includeInactive=true`;

/** The filters and the position of one register request. */
export type RegisterPageContext = {
  selectedAccountId: number | null;
  startDate: string;
  endDate: string;
  selectedPayeeId: number | null;
  ensureId?: number | null;
};

export function registerPageUrl(bookId: string, offset: number, limit: number, context: RegisterPageContext): string {
  const params = new URLSearchParams({ limit: String(limit), offset: String(offset), includeMeta: "true" });
  if (context.ensureId) params.set("ensureId", String(context.ensureId));
  // The server adds the cash account of an investment account, and gives the
  // starting balance of that cash account. So the request does not need the
  // account list, and the first page does not wait for it.
  if (context.selectedAccountId) params.set("registerAccountId", String(context.selectedAccountId));
  if (context.startDate) params.set("startDate", context.startDate);
  if (context.endDate) params.set("endDate", context.endDate);
  if (context.selectedPayeeId !== null) params.set("payeeId", String(context.selectedPayeeId));
  return `/api/b/${bookId}/transactions?${params}`;
}

/** The requests of a register snapshot other than the transaction page. */
export function registerSnapshotUrls(bookId: string, accountId: number | null, today: string, showUpcoming: boolean) {
  const prefix = `/api/b/${bookId}`;
  const accountQuery = accountId ? `?accountId=${accountId}` : "";
  return {
    accounts: `${prefix}/accounts?includeInactive=true&asOfDate=${today}`,
    accountValues: `${prefix}/investments/account-values?asOfDate=${today}`,
    payees: `${prefix}/payees`,
    projected: showUpcoming ? `${prefix}/recurring/projected${accountQuery}` : null,
    pending: `${prefix}/sync/pending-transactions${accountQuery}`,
  };
}

/** The key of one register view (book, account, filters). The register hook
 * makes a new scope for each key, and keeps its saved view below it. */
export function registerContextKey(bookId: string, accountId: number | null, startDate: string, endDate: string,
  selectedPayeeId: number | null, showUpcoming: boolean): string {
  return JSON.stringify([bookId, accountId, startDate, endDate, selectedPayeeId, showUpcoming]);
}

export const registerViewStorageKey = (contextKey: string) => `registerView:${contextKey}`;

// A register saves on unmount, including the navigation after logout.
// Invalidate that pending save before clearing this tab's stored views.
let sessionGeneration = 0;
export const registerSession = () => sessionGeneration;

export function clearRegisterViews() {
  sessionGeneration++;
  try {
    for (let i = sessionStorage.length - 1; i >= 0; i--) {
      const key = sessionStorage.key(i);
      if (key?.startsWith(registerViewStorageKey(""))) sessionStorage.removeItem(key);
    }
  } catch {
    // Storage can be unavailable. The server has already ended the session.
  }
}

/** A restored register loads at most this many rows in its first request. */
const MAX_RESTORED_ROWS = 500;

/** Where the user was in one register view: the rows loaded and the scroll offset. */
export type SavedRegisterView = { count: number; scrollTop: number };

/** The saved view of `contextKey` in sessionStorage, or null. */
export function readRegisterView(contextKey: string): SavedRegisterView | null {
  try {
    const value: unknown = JSON.parse(sessionStorage.getItem(registerViewStorageKey(contextKey)) ?? "null");
    if (!value || typeof value !== "object") return null;
    const { count, scrollTop } = value as Record<string, unknown>;
    if (typeof count !== "number" || typeof scrollTop !== "number" || count < 1 || scrollTop < 0) return null;
    return { count: Math.min(Math.ceil(count), MAX_RESTORED_ROWS), scrollTop };
  } catch {
    return null;
  }
}

/** The row limit of the first request of a view: a restored view loads the
 * rows that it had. */
export function firstRegisterLimit(restore: SavedRegisterView | null | undefined): number {
  return Math.max(REGISTER_PAGE_SIZE, restore?.count ?? REGISTER_PAGE_SIZE);
}
