import { initializeCore } from "@/lib/initialize-core";
import { apiPrefetch } from "@/lib/api-client";
import {
  bookAccountsUrl, bookMembersUrl, booksUrl, currentUserUrl, firstRegisterLimit, localDateString,
  readRegisterView, registerContextKey, registerPageUrl, registerSnapshotUrls,
} from "@/lib/first-requests";

/**
 * The first requests of a book page, started while its code downloads.
 *
 * The book layout chunk brings the WASM core, and on a slow link it is the
 * last thing to arrive. Without this, no data request starts before it. The
 * loader of the book route calls `prefetchBookPage`, which starts the
 * requests whose URL needs no state of the app. `apiGet` gives each answer to
 * the provider or hook that asks for the same URL (lib/prefetch.ts).
 *
 * A URL here that the page does not ask for is one wasted request, not a
 * defect. A URL that the page builds in a different way gets no early
 * request, so the URLs come from lib/first-requests.ts on both sides.
 */

/** The query parameters that change the transaction request of the register. */
const REGISTER_PAGE_PARAMS = ["startDate", "endDate", "payeeId", "highlight"] as const;

/** The URLs to start for the page at `url`. Empty for a page outside a book. */
export function bookPageRequests(url: URL, today: Date = new Date()): string[] {
  const match = /^\/b\/(\d+)(\/[^/]+)?\/?$/.exec(url.pathname);
  if (!match) return [];
  const bookId = match[1];
  // The book layout: its providers read these on each page of the book.
  const urls = [booksUrl(), currentUserUrl(), bookMembersUrl(bookId), bookAccountsUrl(bookId)];
  if (match[2] !== "/transactions") return urls;

  // The register. The page reads the same values from the URL and from
  // storage (app/b/[bookId]/transactions/page.tsx).
  const accountParam = url.searchParams.get("accountId");
  const parsed = accountParam ? Number(accountParam) : null;
  const accountId = parsed !== null && Number.isFinite(parsed) && parsed !== 0 ? parsed : null;
  const showUpcoming = readStorage(() => localStorage.getItem("showUpcoming")) === "true";
  const snapshot = registerSnapshotUrls(bookId, accountId, localDateString(today), showUpcoming);
  urls.push(snapshot.accounts, snapshot.accountValues, snapshot.payees, `/api/b/${bookId}/sync/stale-unmatched`);
  // Without an account, the page selects one and loads again: the requests
  // that name the account come then.
  if (accountId === null) return urls;
  urls.push(snapshot.pending);
  if (snapshot.projected) urls.push(snapshot.projected);
  // A filter or a link to one transaction changes the transaction request in
  // ways that the page checks with the WASM core. Those loads get no early
  // request for the rows.
  if (REGISTER_PAGE_PARAMS.some((name) => url.searchParams.has(name))) return urls;
  const restore = readRegisterView(registerContextKey(bookId, accountId, "", "", null, showUpcoming));
  urls.push(registerPageUrl(bookId, 0, firstRegisterLimit(restore), {
    selectedAccountId: accountId, startDate: "", endDate: "", selectedPayeeId: null,
  }));
  return urls;
}

function readStorage(read: () => string | null): string | null {
  try {
    return read();
  } catch {
    return null;
  }
}

/** Starts the first requests of the page at `url`. */
export function prefetchBookPage(url: URL): void {
  // The adapter awaits the same promise and propagates any failure to the
  // route boundary. Handle an early rejection until that chunk arrives.
  void initializeCore().catch(() => {});
  for (const request of bookPageRequests(url)) apiPrefetch(request);
}
