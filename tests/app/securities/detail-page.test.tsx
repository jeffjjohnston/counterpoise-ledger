import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import SecurityDetailPage from "@/app/b/[bookId]/securities/[id]/page";
import { BookChangesProvider } from "@/components/BookChangesProvider";
import { ToastProvider } from "@/components/ui/ToastProvider";
import { FakeWebSocket } from "@/tests/helpers/web-socket";
import { stubResizeObserver } from "@/tests/helpers/resize-observer";
import { apiInvestmentSplit, apiSecurityDetail, apiSecurityPricePage, apiSecuritySplitPage, apiTransaction } from "@/tests/helpers/api-fixtures";
import type { SecurityDetailSecurity, SecurityPrice, SecuritySplit } from "@/types/openapi";

vi.mock("@/lib/navigation", async () =>
  (await import("@/tests/helpers/navigation")).mockNavigation({
    useParams: () => ({ bookId: "1", id: "4" }),
  })
);

// The page reads the role from the book layout. Each test starts as an owner.
const OWNER_ROLE = { canWrite: true, isOwner: true, role: "owner" };
let bookRoleValue: { canWrite: boolean; isOwner: boolean; role: string } = OWNER_ROLE;

vi.mock("@/components/BookRoleProvider", () => ({
  useBookRole: () => bookRoleValue,
}));

const security: SecurityDetailSecurity = {
  id: 4,
  bookId: 1,
  name: "Vanguard Total Stock Market",
  symbol: "VTI",
  securityType: "etf",
  fetchPrices: true,
  fixedPriceMicros: null,
  createdAt: "2024-01-01T00:00:00.000Z",
  latestPriceMicros: 250_000_000,
  latestPriceDate: "2024-03-01",
};

// One stock split and one price entry: the two kinds of row that open an
// edit form for a user who can write.
const stockSplit: SecuritySplit = {
  id: 90,
  transactionId: 900,
  transactionDate: "2024-02-15",
  transactionDescription: "VTI split",
  accountId: 3,
  accountName: "Brokerage",
  action: "split",
  sharesMicros: 0,
  priceMicros: 0,
  feesCents: 0,
  splitNumerator: 2,
  splitDenominator: 1,
};

// The transaction of that stock split, as the editor reads it when it opens.
// Another member has since changed its description and ratio.
const UPDATED_AT = "2024-02-16T10:00:00.000Z";
// A test changes these to stand for another member's edit.
let splitDescription = "VTI split (latest)";
let splitUpdatedAt = UPDATED_AT;
const splitTransaction = () =>
  apiTransaction({
    id: 900,
    date: "2024-02-15",
    description: splitDescription,
    updatedAt: splitUpdatedAt,
    investmentSplits: [
      apiInvestmentSplit({ id: 90, transactionId: 900, action: "split", sharesMicros: 0, priceMicros: 0, splitNumerator: 3, splitDenominator: 1 }),
    ],
  });

const priceEntry: SecurityPrice = { priceDate: "2024-03-01", priceMicros: 250_000_000, source: "manual" };

const CHART_PREFIX = "/api/b/1/securities/4/prices?limit=5000";

// The price table pages by 50. The price chart asks for up to 5000 rows.
let chartPrices: SecurityPrice[] = [priceEntry];
let detailSecurity: SecurityDetailSecurity = security;

function chartUrls() {
  return vi.mocked(fetch).mock.calls.map(([input]) => String(input)).filter((url) => url.startsWith(CHART_PREFIX));
}

function stubFetch() {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "/api/b/1/securities/4/detail") {
        return { ok: true, json: async () => apiSecurityDetail({ security: detailSecurity }) } as Response;
      }
      if (url.startsWith(CHART_PREFIX)) {
        return { ok: true, json: async () => apiSecurityPricePage({ prices: chartPrices }) } as Response;
      }
      if (init?.method === "PUT" && url === "/api/b/1/securities/4/prices/2024-03-01") {
        return { ok: true, json: async () => ({ success: true }) } as Response;
      }
      if (url.startsWith("/api/b/1/securities/4/prices?")) {
        return { ok: true, json: async () => apiSecurityPricePage({ prices: [priceEntry] }) } as Response;
      }
      if (url.startsWith("/api/b/1/securities/4/splits?")) {
        return { ok: true, json: async () => apiSecuritySplitPage({ splits: [stockSplit] }) } as Response;
      }
      if (url === "/api/b/1/transactions/900" && (init?.method ?? "GET") === "GET") {
        return { ok: true, json: async () => splitTransaction() } as Response;
      }
      if (url === "/api/b/1/securities/4/lots") {
        return { ok: true, json: async () => [] } as Response;
      }
      throw new Error(`Unexpected fetch url: ${url}`);
    })
  );
}

async function renderPage() {
  stubFetch();
  render(<SecurityDetailPage />);
  await screen.findByRole("heading", { name: "Vanguard Total Stock Market" });
  const splitRow = screen.getByText("2-for-1").closest("tr")!;
  const priceRow = screen.getByText("manual").closest("tr")!;
  return { splitRow, priceRow };
}

describe("SecurityDetailPage row access", () => {
  beforeEach(() => stubResizeObserver(600));
  afterEach(() => {
    vi.unstubAllGlobals();
    bookRoleValue = OWNER_ROLE;
    chartPrices = [priceEntry];
    detailSecurity = security;
    localStorage.clear();
  });

  // The pointer cursor is the contract here: it tells the user that the row
  // opens. A row that does not open must not show it.
  it("gives an owner split and price rows that open an edit form", async () => {
    const { splitRow, priceRow } = await renderPage();

    expect(splitRow).toHaveClass("cursor-pointer");
    expect(priceRow).toHaveClass("cursor-pointer");

    fireEvent.click(priceRow);
    expect(await screen.findByRole("heading", { name: "Edit Price Entry" })).toBeInTheDocument();
  });

  it("gives an owner a button in each row that opens the edit form", async () => {
    const { splitRow, priceRow } = await renderPage();

    fireEvent.click(within(priceRow).getByRole("button", { name: /^Edit price of / }));
    expect(await screen.findByRole("heading", { name: "Edit Price Entry" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    fireEvent.click(within(splitRow).getByRole("button", { name: /^Edit stock split of / }));
    expect(await screen.findByRole("heading", { name: "Edit Stock Split" })).toBeInTheDocument();
  });

  it("gives a viewer no edit button in a row", async () => {
    bookRoleValue = { canWrite: false, isOwner: false, role: "viewer" };
    const { splitRow, priceRow } = await renderPage();

    expect(within(splitRow).queryByRole("button")).not.toBeInTheDocument();
    expect(within(priceRow).queryByRole("button")).not.toBeInTheDocument();
  });

  it("gives a viewer split and price rows with no pointer cursor, which do not open", async () => {
    bookRoleValue = { canWrite: false, isOwner: false, role: "viewer" };
    const { splitRow, priceRow } = await renderPage();

    expect(splitRow).not.toHaveClass("cursor-pointer");
    expect(priceRow).not.toHaveClass("cursor-pointer");

    fireEvent.click(splitRow);
    fireEvent.click(priceRow);
    expect(screen.queryByRole("heading", { name: "Edit Stock Split" })).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Edit Price Entry" })).not.toBeInTheDocument();
  });
});

// The editor sends the updatedAt of the transaction it read, so a stock split
// that another member changed is refused (409), not overwritten.
describe("SecurityDetailPage stock split editor", () => {
  let writes: Array<{ method: string; url: string; body: unknown }>;
  let writeStatus: number;

  beforeEach(() => {
    stubResizeObserver(600);
    writes = [];
    writeStatus = 200;
    stubFetch();
    const base = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.startsWith("/api/b/1/transactions/900")) {
        const method = init?.method ?? "GET";
        if (method === "GET") return base(input, init);
        writes.push({ method, url, body: init?.body ? JSON.parse(String(init.body)) : null });
        if (writeStatus === 409) {
          return { ok: false, status: 409, json: async () => ({ error: "conflict" }) } as Response;
        }
        return {
          ok: true,
          status: 200,
          json: async () => (method === "PUT" ? splitTransaction() : { success: true }),
        } as Response;
      }
      return base(input, init);
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    splitDescription = "VTI split (latest)";
    splitUpdatedAt = UPDATED_AT;
  });

  async function openEditor() {
    render(
      <ToastProvider>
        <SecurityDetailPage />
      </ToastProvider>
    );
    await screen.findByRole("heading", { name: "Vanguard Total Stock Market" });
    const splitRow = screen.getByText("2-for-1").closest("tr")!;
    fireEvent.click(within(splitRow).getByRole("button", { name: /^Edit stock split of / }));
    await screen.findByDisplayValue("VTI split (latest)");
  }

  it("fills the form from the transaction it read, and sends its updatedAt with a save", async () => {
    await openEditor();
    expect(screen.getByDisplayValue("3")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Save|Update/ }));

    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0].method).toBe("PUT");
    expect(writes[0].body).toMatchObject({ expectedUpdatedAt: UPDATED_AT, description: "VTI split (latest)" });
  });

  it("sends its updatedAt with a delete", async () => {
    await openEditor();

    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    fireEvent.click(await screen.findByRole("button", { name: "Delete Stock Split" }));

    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0].method).toBe("DELETE");
    expect(new URL(writes[0].url, "http://x").searchParams.get("expectedUpdatedAt")).toBe(UPDATED_AT);
  });

  it("reads the split again when the editor opens again, and shows no old values meanwhile", async () => {
    await openEditor();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("heading", { name: "Edit Stock Split" })).not.toBeInTheDocument());

    // Another member changes the split. The next read waits for the test.
    splitDescription = "VTI split (newest)";
    splitUpdatedAt = "2024-02-17T09:00:00.000Z";
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const current = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      if (String(input) === "/api/b/1/transactions/900" && (init?.method ?? "GET") === "GET") await held;
      return current(input, init);
    });

    const splitRow = screen.getByText("2-for-1").closest("tr")!;
    fireEvent.click(within(splitRow).getByRole("button", { name: /^Edit stock split of / }));
    expect(await screen.findByText("Loading stock split…")).toBeInTheDocument();
    expect(screen.queryByDisplayValue("VTI split (latest)")).not.toBeInTheDocument();

    await act(async () => { release(); });
    await screen.findByDisplayValue("VTI split (newest)");
    fireEvent.click(screen.getByRole("button", { name: "Save Changes" }));

    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0].body).toMatchObject({
      expectedUpdatedAt: "2024-02-17T09:00:00.000Z",
      description: "VTI split (newest)",
    });
  });

  it("closes the editor and says so when another member changed the split", async () => {
    writeStatus = 409;
    await openEditor();
    const splitLoads = () =>
      vi.mocked(fetch).mock.calls.filter(([input]) => String(input).startsWith("/api/b/1/securities/4/splits?")).length;
    const before = splitLoads();

    fireEvent.click(screen.getByRole("button", { name: /Save|Update/ }));

    expect(await screen.findByText("Another user changed this transaction. Showing the latest version.")).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole("heading", { name: "Edit Stock Split" })).not.toBeInTheDocument());
    await waitFor(() => expect(splitLoads()).toBe(before + 1));
  });
});

describe("SecurityDetailPage price chart", () => {
  const twoPrices: SecurityPrice[] = [
    { priceDate: "2026-03-01", priceMicros: 12_000_000, source: null },
    { priceDate: "2026-02-01", priceMicros: 10_000_000, source: null },
  ];

  beforeEach(() => {
    stubResizeObserver(600);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-02T23:30:00"));
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    bookRoleValue = OWNER_ROLE;
    chartPrices = [priceEntry];
    detailSecurity = security;
    localStorage.clear();
  });

  it("asks for the prices of the chosen range, apart from the price table", async () => {
    chartPrices = twoPrices;
    await renderPage();
    await screen.findByRole("img", { name: /^Price, last year:/ });
    expect(chartUrls()).toEqual(["/api/b/1/securities/4/prices?limit=5000&startDate=2025-10-02"]);

    fireEvent.click(screen.getByRole("button", { name: "5Y" }));
    await screen.findByRole("img", { name: /^Price, last 5 years:/ });
    fireEvent.click(screen.getByRole("button", { name: "All" }));
    await screen.findByRole("img", { name: /^Price, all history:/ });
    expect(chartUrls()).toEqual([
      "/api/b/1/securities/4/prices?limit=5000&startDate=2025-10-02",
      "/api/b/1/securities/4/prices?limit=5000&startDate=2021-10-02",
      "/api/b/1/securities/4/prices?limit=5000",
    ]);
    expect(screen.getByRole("img", { name: /from \$10\.00 on Feb 1, 2026 to \$12\.00 on Mar 1, 2026/ }))
      .toBeInTheDocument();
  });

  it("says so when there are fewer than two prices", async () => {
    chartPrices = [priceEntry];
    await renderPage();
    expect(await screen.findByText("Not enough prices to chart yet.")).toBeInTheDocument();
  });

  it("shows no chart card for a fixed-price security", async () => {
    detailSecurity = { ...security, fixedPriceMicros: 1_000_000 };
    await renderPage();
    expect(screen.queryByRole("heading", { name: "Price history" })).not.toBeInTheDocument();
    expect(chartUrls()).toEqual([]);
  });

  it("sends no chart request while the chart is hidden", async () => {
    localStorage.setItem("counterpoise.priceHistoryChart.hidden", "true");
    await renderPage();
    expect(screen.getByRole("button", { name: "Show chart" })).toBeInTheDocument();
    expect(chartUrls()).toEqual([]);
  });

  it("fetches the chart prices again after a price edit", async () => {
    chartPrices = twoPrices;
    const { priceRow } = await renderPage();
    await screen.findByRole("img", { name: /^Price, last year:/ });
    expect(chartUrls()).toHaveLength(1);

    fireEvent.click(priceRow);
    await screen.findByRole("heading", { name: "Edit Price Entry" });
    fireEvent.click(screen.getByRole("button", { name: /^(Save|Update)/ }));

    await waitFor(() => expect(chartUrls()).toHaveLength(2));
  });
});

// Another client (an MCP tool, a second tab, a scheduled job) changes the
// book. The server sends the book socket a hint for each changed table, and
// the page must show the change without a reload.
describe("SecurityDetailPage live updates", () => {
  // BookChangesProvider holds socket hints for 100 ms, then sends one change.
  const AFTER_BATCH_MS = 150;
  const newPrice: SecurityPrice = { priceDate: "2024-03-08", priceMicros: 260_000_000, source: "Yahoo Finance" };
  const buy: SecuritySplit = {
    id: 91,
    transactionId: 901,
    transactionDate: "2024-03-05",
    transactionDescription: "Buy VTI",
    accountId: 3,
    accountName: "Brokerage",
    action: "buy",
    sharesMicros: 2_000_000,
    priceMicros: 255_000_000,
    feesCents: 0,
    splitNumerator: null,
    splitDenominator: null,
  };
  let prices: SecurityPrice[] = [priceEntry];
  let splitRows: SecuritySplit[] = [stockSplit];
  let deleted = false;

  const calls = (prefix: string) =>
    vi.mocked(fetch).mock.calls.filter(([input]) => String(input).startsWith(prefix)).length;
  // The chart asks for limit=5000, so the "&" keeps its requests out.
  const tableCalls = () => calls("/api/b/1/securities/4/prices?limit=50&");

  function hint(tables: string[]) {
    act(() => { FakeWebSocket.instances[FakeWebSocket.instances.length - 1].emit("change", { tables }); });
  }

  async function settle() {
    await act(() => new Promise((resolve) => setTimeout(resolve, AFTER_BATCH_MS)));
  }

  async function renderLive() {
    FakeWebSocket.instances = [];
    vi.stubGlobal("WebSocket", FakeWebSocket);
    const notFound = { ok: false, status: 404, json: async () => ({ error: "Security not found" }) } as Response;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (deleted) return notFound;
      if (url === "/api/b/1/securities/4/detail") {
        return { ok: true, json: async () => apiSecurityDetail({ security }) } as Response;
      }
      if (url.startsWith("/api/b/1/securities/4/prices?")) {
        return { ok: true, json: async () => apiSecurityPricePage({ prices }) } as Response;
      }
      if (url.startsWith("/api/b/1/securities/4/splits?")) {
        return { ok: true, json: async () => apiSecuritySplitPage({ splits: splitRows }) } as Response;
      }
      if (url === "/api/b/1/securities/4/lots") {
        return { ok: true, json: async () => [] } as Response;
      }
      throw new Error(`Unexpected fetch url: ${url}`);
    }));
    render(
      <ToastProvider>
        <BookChangesProvider>
          <SecurityDetailPage />
        </BookChangesProvider>
      </ToastProvider>
    );
    await screen.findByRole("heading", { name: "Vanguard Total Stock Market" });
    await screen.findByText("manual");
  }

  beforeEach(() => {
    stubResizeObserver(600);
    prices = [priceEntry];
    splitRows = [stockSplit];
    deleted = false;
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it("shows a price that another client recorded, in the table and the chart", async () => {
    await renderLive();
    const chartBefore = calls(CHART_PREFIX);

    prices = [newPrice, priceEntry];
    hint(["security_prices"]);

    expect(await screen.findByText("Yahoo Finance")).toBeInTheDocument();
    await waitFor(() => expect(calls(CHART_PREFIX)).toBe(chartBefore + 1));
  });

  it("shows a new transaction and keeps the open tab", async () => {
    await renderLive();
    fireEvent.click(screen.getByRole("tab", { name: "Transactions" }));
    await screen.findByText("Split (2-for-1)");

    splitRows = [buy, stockSplit];
    hint(["investment_splits"]);

    expect(await screen.findByText("Buy")).toBeInTheDocument();
    expect(screen.getByText("Split (2-for-1)")).toBeInTheDocument();
    expect(screen.queryByText("manual")).not.toBeInTheDocument();
  });

  it("does not reload for a table that the page does not read", async () => {
    await renderLive();
    const before = vi.mocked(fetch).mock.calls.length;

    hint(["payees", "plaid_accounts"]);
    await settle();

    expect(vi.mocked(fetch).mock.calls.length).toBe(before);
  });

  it("keeps an open price form, and reloads when it closes", async () => {
    await renderLive();
    fireEvent.click(screen.getByText("manual").closest("tr")!);
    await screen.findByRole("heading", { name: "Edit Price Entry" });
    const price = document.getElementById("price")!;
    fireEvent.change(price, { target: { value: "249.99" } });
    const before = tableCalls();

    prices = [newPrice, priceEntry];
    hint(["security_prices"]);
    await settle();

    expect(tableCalls()).toBe(before);
    expect(price).toHaveValue("249.99");

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(await screen.findByText("Yahoo Finance")).toBeInTheDocument();
    expect(tableCalls()).toBe(before + 1);
  });

  it("shows the not-found state when another client deletes the security", async () => {
    await renderLive();

    deleted = true;
    hint(["securities"]);

    expect(await screen.findByText("Security not found.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Back to Securities/ })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Vanguard Total Stock Market" })).not.toBeInTheDocument();
  });

  it("keeps the page when a background reload fails", async () => {
    await renderLive();

    vi.mocked(fetch).mockImplementation(async () =>
      ({ ok: false, status: 500, json: async () => ({ error: "boom" }) }) as Response
    );
    hint(["securities"]);

    expect(await screen.findByText("Could not refresh security.")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Vanguard Total Stock Market" })).toBeInTheDocument();
    expect(screen.getByText("manual")).toBeInTheDocument();
  });
it("ends the first load when a part other than the header fails", async () => {
    FakeWebSocket.instances = [];
    vi.stubGlobal("WebSocket", FakeWebSocket);
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "/api/b/1/securities/4/detail") {
        return { ok: true, json: async () => apiSecurityDetail({ security }) } as Response;
      }
      if (url.startsWith("/api/b/1/securities/4/prices?limit=50&")) {
        return { ok: false, status: 500, json: async () => ({ error: "boom" }) } as Response;
      }
      if (url.startsWith("/api/b/1/securities/4/prices?")) {
        return { ok: true, json: async () => apiSecurityPricePage() } as Response;
      }
      if (url.startsWith("/api/b/1/securities/4/splits?")) {
        return { ok: true, json: async () => apiSecuritySplitPage() } as Response;
      }
      return { ok: true, json: async () => [] } as Response;
    }));
    render(<ToastProvider><BookChangesProvider><SecurityDetailPage /></BookChangesProvider></ToastProvider>);

    expect(await screen.findByRole("heading", { name: "Vanguard Total Stock Market" })).toBeInTheDocument();
  });

  it("does not let a load more cancel a live reload of the price list", async () => {
    // 51 prices: the table shows 50, and a load more gets the last one.
    const day = (n: number) => `2024-0${1 + Math.floor(n / 28)}-${String(1 + (n % 28)).padStart(2, "0")}`;
    const older: SecurityPrice[] = Array.from({ length: 51 }, (_, n) => ({ priceDate: day(50 - n), priceMicros: 1_000_000, source: "manual" }));
    let rows: SecurityPrice[] = older;
    let hold: Promise<void> | null = null;
    let release = () => {};
    let observed: IntersectionObserverCallback | null = null;
    vi.stubGlobal("IntersectionObserver", class {
      constructor(callback: IntersectionObserverCallback) { observed = callback; }
      observe() {}
      unobserve() {}
      disconnect() {}
    });
    FakeWebSocket.instances = [];
    vi.stubGlobal("WebSocket", FakeWebSocket);
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "/api/b/1/securities/4/detail") {
        return { ok: true, json: async () => apiSecurityDetail({ security }) } as Response;
      }
      if (url.startsWith(CHART_PREFIX)) {
        return { ok: true, json: async () => apiSecurityPricePage() } as Response;
      }
      if (url.startsWith("/api/b/1/securities/4/prices?")) {
        const params = new URL(url, "http://localhost").searchParams;
        const offset = Number(params.get("offset"));
        const limit = Number(params.get("limit"));
        const captured = rows;
        if (offset === 0 && hold) await hold;
        return { ok: true, json: async () => apiSecurityPricePage({
          prices: captured.slice(offset, offset + limit),
          totalCount: captured.length,
          hasMore: offset + limit < captured.length,
        }) } as Response;
      }
      if (url.startsWith("/api/b/1/securities/4/splits?")) {
        return { ok: true, json: async () => apiSecuritySplitPage() } as Response;
      }
      return { ok: true, json: async () => [] } as Response;
    }));
    render(<ToastProvider><BookChangesProvider><SecurityDetailPage /></BookChangesProvider></ToastProvider>);
    await screen.findByRole("heading", { name: "Vanguard Total Stock Market" });
    await waitFor(() => expect(screen.getAllByText("manual")).toHaveLength(50));
    await settle();

    // Another client records a new price. The live reload is in flight when
    // the user scrolls to the end of the list.
    rows = [newPrice, ...older];
    hold = new Promise<void>((resolve) => { release = resolve; });
    hint(["security_prices"]);
    await settle();
    const intersect = observed as IntersectionObserverCallback | null;
    act(() => {
      intersect?.([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver);
    });
    await act(async () => { release(); hold = null; });

    expect(await screen.findByText("Yahoo Finance")).toBeInTheDocument();
    // The reload gave the first 50 rows of the new list: the new price and
    // 49 old prices. No row shows two times.
    const dates = Array.from(document.querySelectorAll("tr")).map((row) => row.textContent ?? "");
    expect(new Set(dates).size).toBe(dates.length);
  });
});
