import { act, render, screen } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BookChangesProvider } from "@/components/BookChangesProvider";
import { BookRoleProvider } from "@/components/BookRoleProvider";
import { BookAccountsProvider } from "@/components/BookAccountsProvider";
import { useTransactionsPageData } from "@/app/b/[bookId]/transactions/useTransactionsPageData";
import { StaleSyncBanner } from "@/components/transactions/StaleSyncBanner";
import { bookPageRequests, prefetchBookPage } from "@/client/prefetch";
import { bookLoader, routes } from "@/client/routes";
import { registerContextKey, registerViewStorageKey, localDateString } from "@/lib/first-requests";
import { dropPrefetch, hasPrefetch } from "@/lib/prefetch";
import { FakeWebSocket } from "@/tests/helpers/web-socket";
import { apiAccount, apiTransaction, apiTransactionPage, apiUser } from "@/tests/helpers/api-fixtures";

const toast = { error: vi.fn() };
const router = { replace: vi.fn() };
vi.mock("@/lib/navigation", async () =>
  (await import("@/tests/helpers/navigation")).mockNavigation({
    useParams: () => ({ bookId: "1" }), useRouter: () => router,
  })
);
vi.mock("@/components/ui/ToastProvider", () => ({ useToast: () => toast }));

const page = (path: string) => new URL(path, "http://localhost");
const today = new Date(2026, 11, 9);
const LAYOUT = ["/api/books", "/api/auth/me", "/api/books/1/members", "/api/b/1/accounts?includeInactive=true"];
const requests: string[] = [];

beforeEach(() => {
  requests.length = 0;
  FakeWebSocket.instances = [];
  vi.stubGlobal("WebSocket", FakeWebSocket);
  vi.stubGlobal("fetch", vi.fn(async (input: string) => {
    requests.push(input);
    const url = new URL(input, "http://localhost");
    let data: unknown = [];
    if (url.pathname === "/api/auth/me") data = apiUser({ id: 1 });
    if (url.pathname.endsWith("/accounts")) data = [apiAccount({ id: 7, name: "Checking", type: "asset", subtype: "bank" })];
    if (url.pathname.endsWith("/transactions")) {
      data = apiTransactionPage({ transactions: [apiTransaction({ id: 1, description: "early rows", date: "2026-09-20" })] });
    }
    return { ok: true, status: 200, json: async () => data };
  }));
});
afterEach(() => {
  dropPrefetch();
  localStorage.clear();
  sessionStorage.clear();
  vi.unstubAllGlobals();
});

describe("bookPageRequests", () => {
  it("is empty for a page outside a book", () => {
    for (const path of ["/", "/login", "/settings", "/b", "/b/abc/transactions"]) {
      expect(bookPageRequests(page(path), today)).toEqual([]);
    }
  });

  it("gives the layout requests for each page of a book", () => {
    expect(bookPageRequests(page("/b/1"), today)).toEqual(LAYOUT);
    expect(bookPageRequests(page("/b/1/reports"), today)).toEqual(LAYOUT);
    expect(bookPageRequests(page("/b/1/payees/4"), today)).toEqual([]);
  });

  it("adds the register requests for a register with an account", () => {
    expect(bookPageRequests(page("/b/1/transactions?accountId=7"), today)).toEqual([
      ...LAYOUT,
      "/api/b/1/accounts?includeInactive=true&asOfDate=2026-12-09",
      "/api/b/1/investments/account-values?asOfDate=2026-12-09",
      "/api/b/1/payees",
      "/api/b/1/sync/stale-unmatched",
      "/api/b/1/sync/pending-transactions?accountId=7",
      "/api/b/1/transactions?limit=50&offset=0&includeMeta=true&registerAccountId=7",
    ]);
  });

  it("adds the projected transactions when the user shows them", () => {
    localStorage.setItem("showUpcoming", "true");
    expect(bookPageRequests(page("/b/1/transactions?accountId=7"), today))
      .toContain("/api/b/1/recurring/projected?accountId=7");
  });

  it("asks for the rows of a saved view", () => {
    const key = registerContextKey("1", 7, "", "", null, false);
    sessionStorage.setItem(registerViewStorageKey(key), JSON.stringify({ count: 150, scrollTop: 900 }));
    expect(bookPageRequests(page("/b/1/transactions?accountId=7"), today))
      .toContain("/api/b/1/transactions?limit=150&offset=0&includeMeta=true&registerAccountId=7");
  });

  it("leaves the requests that name the account for later when the URL has no account", () => {
    const urls = bookPageRequests(page("/b/1/transactions"), today);
    expect(urls).toContain("/api/b/1/payees");
    expect(urls.some((url) => url.includes("/transactions?") || url.includes("pending-transactions"))).toBe(false);
  });

  it.each(["startDate=2026-01-01", "endDate=2026-01-31", "payeeId=3", "highlight=12"])(
    "does not ask for the rows when the URL has %s", (query) => {
      const urls = bookPageRequests(page(`/b/1/transactions?accountId=7&${query}`), today);
      expect(urls).toContain("/api/b/1/payees");
      expect(urls.some((url) => url.includes("/transactions?"))).toBe(false);
    });
});

describe("the loader of the book route", () => {
  it("is on the book route, with no revalidation", () => {
    const book = routes[0].children?.find((route) => route.path === "b/:bookId");
    expect(book?.loader).toBe(bookLoader);
    expect(book?.shouldRevalidate?.({} as never)).toBe(false);
  });

  it("starts the requests before the layout chunk arrived, and not after it", async () => {
    const book = routes[0].children?.find((route) => route.path === "b/:bookId");
    const request = new Request("http://localhost/b/1/reports");
    expect(bookLoader({ request })).toBeNull();
    expect(requests).toEqual(LAYOUT);
    dropPrefetch();
    requests.length = 0;
    await (book?.lazy as () => Promise<unknown>)();
    expect(bookLoader({ request })).toBeNull();
    expect(requests).toEqual([]);
  });
});

function Register() {
  const ensureIdRef = useRef<number | null>(null);
  const data = useTransactionsPageData({ bookId: "1", accountId: 7, startDate: "", endDate: "",
    selectedPayeeId: null, showUpcoming: true, scrollTransactionsToTop: () => {}, ensureIdRef });
  return <output aria-label="register">{data.transactions[0]?.description}</output>;
}

describe("a book page after the early requests", () => {
  // The guard against two URL builders that differ: the providers and the
  // register hook must take each early request, and make no request again.
  it("takes each early request and sends none a second time", async () => {
    localStorage.setItem("showUpcoming", "true");
    prefetchBookPage(page("/b/1/transactions?accountId=7"));
    const early = [...requests];
    expect(early).toHaveLength(11);
    expect(early).toContain(`/api/b/1/accounts?includeInactive=true&asOfDate=${localDateString(new Date())}`);

    render(
      <BookChangesProvider>
        <BookRoleProvider>
          <BookAccountsProvider>
            <Register />
            <StaleSyncBanner bookId="1" />
          </BookAccountsProvider>
        </BookRoleProvider>
      </BookChangesProvider>
    );
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(await screen.findByLabelText("register")).toHaveTextContent("early rows");
    for (const url of early) expect(hasPrefetch(url), url).toBe(false);
    const again = requests.slice(early.length).filter((url) => early.includes(url));
    expect(again).toEqual([]);
  });
});
