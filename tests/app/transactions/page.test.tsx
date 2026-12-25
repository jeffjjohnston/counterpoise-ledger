import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { vi, describe, it, expect, afterEach, beforeEach } from "vitest";
import TransactionsPage from "@/app/b/[bookId]/transactions/page";
import { PRICES_SAVED_EVENT } from "@/lib/events";
import { toDateString } from "@/lib/formatters";
import { TRANSACTION_CONFLICT_MESSAGE } from "@/lib/transaction-requests";
import { apiAccount, apiAccountRow, apiTransactionPage } from "@/tests/helpers/api-fixtures";
// The server sends the timestamps of a transaction as strings. types/db.ts
// types them as Date, so the fixtures use the type of the contract.
import type { Transaction as ApiTransaction } from "@/types/openapi";

const pushMock = vi.fn();
const replaceMock = vi.fn();
let transactionListProps: Record<string, unknown> | null = null;
let transactionFormProps: Record<string, unknown> | null = null;
let mobileFormProps: Record<string, unknown> | null = null;
let desktopFormProps: Record<string, unknown> | null = null;
let searchParamsValue = new URLSearchParams("accountId=1");
const toast = { error: vi.fn(), success: vi.fn() };

vi.mock("@/lib/navigation", async () =>
  (await import("@/tests/helpers/navigation")).mockNavigation({
    useSearchParams: () => searchParamsValue,
    useRouter: () => ({ push: pushMock, replace: replaceMock }),
    useParams: () => ({ bookId: "1" }),
  })
);

vi.mock("@/components/ui/ToastProvider", () => ({ useToast: () => toast }));

let bookRoleValue: { status?: string; canWrite: boolean; isOwner: boolean; role: string } = {
  canWrite: true,
  isOwner: true,
  role: "owner",
};

vi.mock("@/components/BookRoleProvider", () => ({
  useBookRole: () => bookRoleValue,
}));

vi.mock("@/components/accounts/AccountList", () => ({
  AccountList: () => <div data-testid="account-list" />,
  DEFAULT_EXPANDED_TYPES: new Set(["asset", "liability"]),
  DEFAULT_EXPANDED_SUBTYPES: new Set([
    "bank",
    "investment",
    "credit_card",
    "loan",
    "cash",
    "other",
  ]),
}));

vi.mock("@/components/KeyboardShortcutProvider", () => ({
  useKeyboardShortcuts: () => ({
    isOverlayOpen: false,
    setOverlayOpen: () => {},
    registerShortcuts: () => () => {},
    allShortcuts: [],
    pendingPrefix: null,
  }),
}));

vi.mock("@/components/transactions/TransactionList", () => ({
  TransactionList: (props: Record<string, unknown>) => {
    transactionListProps = props;
    return <div data-testid="transaction-list" />;
  },
}));

vi.mock("@/components/transactions/TransactionForm", () => ({
  // The page mounts TransactionForm up to three times at once (the desktop
  // quick-add panel, the mobile create modal, and the edit modal) whenever
  // canWrite is true. Only the edit-modal instance passes editingTransaction,
  // so that is the one captured, under its own testid — a plain
  // "transaction-form" match would be ambiguous with the others mounted.
  TransactionForm: (props: Record<string, unknown>) => {
    if (props.editingTransaction) {
      transactionFormProps = props;
      return <div data-testid="edit-transaction-form" />;
    }
    // Of the two create forms, only the mobile sheet's form has fullLayout.
    if (props.fullLayout) mobileFormProps = props;
    else desktopFormProps = props;
    return <div data-testid="transaction-form" />;
  },
}));

let balanceChartProps: Record<string, unknown> | null = null;

vi.mock("@/components/transactions/AccountBalanceChart", () => ({
  AccountBalanceChart: (props: Record<string, unknown>) => {
    balanceChartProps = props;
    return <div data-testid="account-balance-chart" />;
  },
}));

vi.mock("@/components/transactions/InvestmentPositionsSection", () => ({
  InvestmentPositionsSection: () => (
    <div data-testid="investment-positions" />
  ),
}));

vi.mock("@/components/ui/Modal", () => ({
  // The controls call it to report a pick; the mock has no dialog to tell.
  useMarkModalTouched: () => () => {},
  isModalOpen: () => false,
  // The mock always shows its children. The attributes let a test read
  // which modal it is and whether the page has it open.
  Modal: ({ children, title, isOpen }: { children: React.ReactNode; title: string; isOpen: boolean }) => (
    <div data-testid="modal" data-title={title} data-open={String(isOpen)}>{children}</div>
  ),
}));

vi.mock("@/components/ui/Button", () => ({
  Button: ({ children }: { children: React.ReactNode }) => (
    <button type="button">{children}</button>
  ),
}));

const accountsPayload = [
  apiAccount({
    id: 1,
    name: "Vanguard 401(k)",
    type: "asset",
    subtype: "investment",
    parentId: null,
    isFavorite: false,
    isInvestmentCash: false,
    icon: null,
    balance: 0,
  }),
  apiAccount({
    id: 2,
    name: "Vanguard Cash",
    type: "asset",
    subtype: "cash",
    parentId: 1,
    isFavorite: false,
    isInvestmentCash: true,
    icon: null,
    balance: 0,
  }),
];

const transactionsPayload = {
  transactions: [],
  startingBalance: 0,
  totalCount: 0,
};

const positionsPayload: unknown[] = [];

/** The fetch responses every test needs, regardless of what it is testing. */
function standardFetchResponse(url: string): Response | undefined {
  if (url.startsWith("/api/b/1/accounts")) {
    return { ok: true, json: async () => accountsPayload } as Response;
  }
  if (url.startsWith("/api/b/1/investments/positions")) {
    return { ok: true, json: async () => positionsPayload } as Response;
  }
  if (url.startsWith("/api/b/1/investments/account-values")) {
    return { ok: true, json: async () => [] } as Response;
  }
  if (url === "/api/b/1/payees") {
    return { ok: true, json: async () => [] } as Response;
  }
  if (url.startsWith("/api/b/1/sync/stale-unmatched")) {
    return { ok: true, json: async () => ({ totalCount: 0, accounts: [] }) } as Response;
  }
  if (url.startsWith("/api/b/1/sync/pending-transactions")) {
    return { ok: true, json: async () => [] } as Response;
  }
  return undefined;
}

function makeTransaction(
  overrides: Partial<ApiTransaction> = {}
): ApiTransaction {
  return {
    id: 7,
    bookId: 1,
    date: "2024-06-01",
    description: "Coffee",
    checkNumber: null,
    notes: null,
    payeeId: null,
    isReconciled: false,
    isFloating: false,
    recurringRuleId: null,
    createdBy: null,
    updatedBy: null,
    createdAt: "2024-06-01T00:00:00.000Z",
    updatedAt: "2024-06-01T00:00:00.000Z",
    payee: null,
    splits: [],
    investmentSplits: [],
    ...overrides,
  };
}

describe("TransactionsPage", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    pushMock.mockReset();
    replaceMock.mockReset();
    transactionListProps = null;
    transactionFormProps = null;
    mobileFormProps = null;
    desktopFormProps = null;
    balanceChartProps = null;
    toast.error.mockClear();
    toast.success.mockClear();
    searchParamsValue = new URLSearchParams("accountId=1");
    bookRoleValue = { canWrite: true, isOwner: true, role: "owner" };
  });

  it("fetches transactions once for investment accounts", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.startsWith("/api/b/1/accounts")) {
        return {
          ok: true,
          json: async () => accountsPayload,
        } as Response;
      }
      if (url.startsWith("/api/b/1/transactions")) {
        return {
          ok: true,
          json: async () => transactionsPayload,
        } as Response;
      }
      if (url.startsWith("/api/b/1/investments/positions")) {
        return {
          ok: true,
          json: async () => positionsPayload,
        } as Response;
      }
      if (url.startsWith("/api/b/1/investments/account-values")) {
        return {
          ok: true,
          json: async () => [],
        } as Response;
      }
      if (url === "/api/b/1/payees") {
        return {
          ok: true,
          json: async () => [],
        } as Response;
      }
      if (url.startsWith("/api/b/1/sync/stale-unmatched")) {
        return {
          ok: true,
          json: async () => ({ totalCount: 0, accounts: [] }),
        } as Response;
      }
      if (url.startsWith("/api/b/1/sync/pending-transactions")) {
        return { ok: true, json: async () => [] } as Response;
      }
      throw new Error(`Unexpected fetch url: ${url}`);
    });

    vi.stubGlobal("fetch", fetchMock);

    render(<TransactionsPage />);

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalled();
    });

    await waitFor(() => {
      const transactionCalls = fetchMock.mock.calls.filter(([input]) => {
        const url = typeof input === "string" ? input : input.toString();
        return url.startsWith("/api/b/1/transactions");
      });
      expect(transactionCalls).toHaveLength(1);
    });

    // Positions/market-value fetches depend on accounts being loaded first
    // (isInvestmentAccount is derived from account data), so wait for them
    await waitFor(() => {
      const positionsCalls = fetchMock.mock.calls.filter(([input]) => {
        const url = typeof input === "string" ? input : input.toString();
        return url.startsWith("/api/b/1/investments/positions");
      });
      expect(positionsCalls).toHaveLength(1);
    });

    const accountCalls = fetchMock.mock.calls.filter(([input]) => {
      const url = typeof input === "string" ? input : input.toString();
      return url.startsWith("/api/b/1/accounts");
    });
    const positionsCalls = fetchMock.mock.calls.filter(([input]) => {
      const url = typeof input === "string" ? input : input.toString();
      return url.startsWith("/api/b/1/investments/positions");
    });
    const marketValueCalls = fetchMock.mock.calls.filter(([input]) => {
      const url = typeof input === "string" ? input : input.toString();
      return url.startsWith("/api/b/1/investments/account-values");
    });

    expect(accountCalls).toHaveLength(1);
    expect(positionsCalls).toHaveLength(1);
    expect(marketValueCalls).toHaveLength(1);

    const today = toDateString(new Date());
    const accountUrl = new URL(
      typeof accountCalls[0][0] === "string"
        ? accountCalls[0][0]
        : accountCalls[0][0].toString(),
      "http://localhost"
    );
    const marketValueUrl = new URL(
      typeof marketValueCalls[0][0] === "string"
        ? marketValueCalls[0][0]
        : marketValueCalls[0][0].toString(),
      "http://localhost"
    );

    expect(accountUrl.searchParams.get("includeInactive")).toBe("true");
    expect(accountUrl.searchParams.get("asOfDate")).toBe(today);
    expect(marketValueUrl.searchParams.get("asOfDate")).toBe(today);
  });

  it("hides the mobile FAB from a viewer", async () => {
    bookRoleValue = { canWrite: false, isOwner: false, role: "viewer" };

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.startsWith("/api/b/1/accounts")) {
        return { ok: true, json: async () => accountsPayload } as Response;
      }
      if (url.startsWith("/api/b/1/transactions")) {
        return { ok: true, json: async () => transactionsPayload } as Response;
      }
      if (url.startsWith("/api/b/1/investments/positions")) {
        return { ok: true, json: async () => positionsPayload } as Response;
      }
      if (url.startsWith("/api/b/1/investments/account-values")) {
        return { ok: true, json: async () => [] } as Response;
      }
      if (url === "/api/b/1/payees") {
        return { ok: true, json: async () => [] } as Response;
      }
      if (url.startsWith("/api/b/1/sync/stale-unmatched")) {
        return { ok: true, json: async () => ({ totalCount: 0, accounts: [] }) } as Response;
      }
      if (url.startsWith("/api/b/1/sync/pending-transactions")) {
        return { ok: true, json: async () => [] } as Response;
      }
      throw new Error(`Unexpected fetch url: ${url}`);
    });

    vi.stubGlobal("fetch", fetchMock);

    render(<TransactionsPage />);

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalled();
    });

    expect(
      screen.queryByRole("button", { name: "New transaction" })
    ).not.toBeInTheDocument();
  });

  it("refreshes data when the navbar pill reports saved prices", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.startsWith("/api/b/1/accounts")) {
        return { ok: true, json: async () => accountsPayload } as Response;
      }
      if (url.startsWith("/api/b/1/transactions")) {
        return { ok: true, json: async () => transactionsPayload } as Response;
      }
      if (url.startsWith("/api/b/1/investments/positions")) {
        return { ok: true, json: async () => positionsPayload } as Response;
      }
      if (url.startsWith("/api/b/1/investments/account-values")) {
        return { ok: true, json: async () => [] } as Response;
      }
      if (url === "/api/b/1/payees") {
        return { ok: true, json: async () => [] } as Response;
      }
      if (url.startsWith("/api/b/1/sync/stale-unmatched")) {
        return { ok: true, json: async () => ({ totalCount: 0, accounts: [] }) } as Response;
      }
      if (url.startsWith("/api/b/1/sync/pending-transactions")) {
        return { ok: true, json: async () => [] } as Response;
      }
      throw new Error(`Unexpected fetch url: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const transactionCalls = () =>
      fetchMock.mock.calls.filter(([input]) => {
        const url = typeof input === "string" ? input : input.toString();
        return url.startsWith("/api/b/1/transactions");
      });

    render(<TransactionsPage />);
    await waitFor(() => expect(transactionCalls()).toHaveLength(1));

    fireEvent(window, new CustomEvent(PRICES_SAVED_EVENT));

    // The pill's saved event must trigger a data refresh so the positions
    // table picks up new market values
    await waitFor(() => expect(transactionCalls()).toHaveLength(2));
  });

  it("toggles favorite state for the selected account", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.startsWith("/api/b/1/accounts?")) {
        return {
          ok: true,
          json: async () => accountsPayload,
        } as Response;
      }
      if (url === "/api/b/1/accounts/1" && init?.method === "PUT") {
        return {
          ok: true,
          // The PUT answers with the account and its child rows, with no balance.
          json: async () => ({
            ...apiAccountRow({
              id: 1, name: "Vanguard 401(k)", type: "asset", subtype: "investment", isFavorite: true,
            }),
            children: [],
          }),
        } as Response;
      }
      if (url.startsWith("/api/b/1/transactions")) {
        return {
          ok: true,
          json: async () => transactionsPayload,
        } as Response;
      }
      if (url.startsWith("/api/b/1/investments/positions")) {
        return {
          ok: true,
          json: async () => positionsPayload,
        } as Response;
      }
      if (url.startsWith("/api/b/1/investments/account-values")) {
        return {
          ok: true,
          json: async () => [],
        } as Response;
      }
      if (url === "/api/b/1/payees") {
        return {
          ok: true,
          json: async () => [],
        } as Response;
      }
      if (url.startsWith("/api/b/1/sync/stale-unmatched")) {
        return {
          ok: true,
          json: async () => ({ totalCount: 0, accounts: [] }),
        } as Response;
      }
      if (url.startsWith("/api/b/1/sync/pending-transactions")) {
        return { ok: true, json: async () => [] } as Response;
      }
      throw new Error(`Unexpected fetch url: ${url}`);
    });

    vi.stubGlobal("fetch", fetchMock);

    render(<TransactionsPage />);

    const toggleButton = await screen.findByRole("button", {
      name: "Add to favorites",
    });
    fireEvent.click(toggleButton);

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/b/1/accounts/1",
        expect.objectContaining({
          method: "PUT",
          body: JSON.stringify({ isFavorite: true }),
        })
      );
    });

    await screen.findByRole("button", {
      name: "Remove from favorites",
    });
  });

  it("navigates to account and highlights transaction from transaction list callback", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.startsWith("/api/b/1/accounts")) {
        return {
          ok: true,
          json: async () => accountsPayload,
        } as Response;
      }
      if (url.startsWith("/api/b/1/transactions")) {
        return {
          ok: true,
          json: async () => transactionsPayload,
        } as Response;
      }
      if (url.startsWith("/api/b/1/investments/positions")) {
        return {
          ok: true,
          json: async () => positionsPayload,
        } as Response;
      }
      if (url.startsWith("/api/b/1/investments/account-values")) {
        return {
          ok: true,
          json: async () => [],
        } as Response;
      }
      if (url === "/api/b/1/payees") {
        return {
          ok: true,
          json: async () => [],
        } as Response;
      }
      if (url.startsWith("/api/b/1/sync/stale-unmatched")) {
        return {
          ok: true,
          json: async () => ({ totalCount: 0, accounts: [] }),
        } as Response;
      }
      if (url.startsWith("/api/b/1/sync/pending-transactions")) {
        return { ok: true, json: async () => [] } as Response;
      }
      throw new Error(`Unexpected fetch url: ${url}`);
    });

    vi.stubGlobal("fetch", fetchMock);

    render(<TransactionsPage />);

    await waitFor(() => {
      expect(transactionListProps).not.toBeNull();
      expect(transactionListProps?.onNavigateToAccount).toBeTypeOf("function");
    });

    (transactionListProps?.onNavigateToAccount as (a: number, t: number) => void)(
      42,
      99
    );

    expect(pushMock).toHaveBeenCalledWith(
      "/b/1/transactions?accountId=42&highlight=99"
    );
  });

  it("navigates to the payee page from the transaction list callback", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.startsWith("/api/b/1/accounts")) {
        return { ok: true, json: async () => accountsPayload } as Response;
      }
      if (url.startsWith("/api/b/1/transactions")) {
        return { ok: true, json: async () => transactionsPayload } as Response;
      }
      if (url.startsWith("/api/b/1/investments/positions")) {
        return { ok: true, json: async () => positionsPayload } as Response;
      }
      if (url.startsWith("/api/b/1/investments/account-values")) {
        return { ok: true, json: async () => [] } as Response;
      }
      if (url === "/api/b/1/payees") {
        return { ok: true, json: async () => [] } as Response;
      }
      if (url.startsWith("/api/b/1/sync/stale-unmatched")) {
        return {
          ok: true,
          json: async () => ({ totalCount: 0, accounts: [] }),
        } as Response;
      }
      if (url.startsWith("/api/b/1/sync/pending-transactions")) {
        return { ok: true, json: async () => [] } as Response;
      }
      throw new Error(`Unexpected fetch url: ${url}`);
    });

    vi.stubGlobal("fetch", fetchMock);

    render(<TransactionsPage />);

    await waitFor(() => {
      expect(transactionListProps?.onNavigateToPayee).toBeTypeOf("function");
    });

    (transactionListProps?.onNavigateToPayee as (p: number) => void)(7);

    expect(pushMock).toHaveBeenCalledWith("/b/1/payees/7");
  });

  it("navigates client-side even outside the test environment", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.startsWith("/api/b/1/accounts")) {
        return { ok: true, json: async () => accountsPayload } as Response;
      }
      if (url.startsWith("/api/b/1/transactions")) {
        return { ok: true, json: async () => transactionsPayload } as Response;
      }
      if (url.startsWith("/api/b/1/investments/positions")) {
        return { ok: true, json: async () => positionsPayload } as Response;
      }
      if (url.startsWith("/api/b/1/investments/account-values")) {
        return { ok: true, json: async () => [] } as Response;
      }
      if (url === "/api/b/1/payees") {
        return { ok: true, json: async () => [] } as Response;
      }
      if (url.startsWith("/api/b/1/sync/stale-unmatched")) {
        return {
          ok: true,
          json: async () => ({ totalCount: 0, accounts: [] }),
        } as Response;
      }
      if (url.startsWith("/api/b/1/sync/pending-transactions")) {
        return { ok: true, json: async () => [] } as Response;
      }
      throw new Error(`Unexpected fetch url: ${url}`);
    });

    vi.stubGlobal("fetch", fetchMock);

    // The page used to full-reload here, guarded by NODE_ENV !== "test" — so
    // the suite only ever saw the router.push fallback and could not tell the
    // two apart. Stub the environment the guard tested to pin the real path.
    const assignMock = vi.fn();
    vi.stubGlobal("location", { ...window.location, assign: assignMock });

    render(<TransactionsPage />);

    await waitFor(() => {
      expect(transactionListProps?.onNavigateToAccount).toBeTypeOf("function");
    });

    vi.stubEnv("NODE_ENV", "production");
    try {
      (
        transactionListProps?.onNavigateToAccount as (
          a: number,
          t: number
        ) => void
      )(42, 99);
    } finally {
      vi.unstubAllEnvs();
    }

    expect(assignMock).not.toHaveBeenCalled();
    expect(pushMock).toHaveBeenCalledWith(
      "/b/1/transactions?accountId=42&highlight=99"
    );
  });

  it("re-fetches the target account and keeps the highlight after a client navigation", async () => {
    const targetAccounts = [
      ...accountsPayload,
      apiAccount({
        id: 42,
        name: "Checking",
        type: "asset",
        subtype: "bank",
        parentId: null,
        isFavorite: false,
        isInvestmentCash: false,
        icon: null,
        balance: 0,
      }),
    ];

    const highlightedTransaction = {
      id: 99,
      bookId: 1,
      date: "2026-02-05",
      description: "Rent",
      checkNumber: null,
      notes: null,
      payeeId: null,
      isReconciled: false,
      isFloating: false,
      recurringRuleId: null,
      createdBy: null,
      updatedBy: null,
      createdAt: "2026-02-05T00:00:00.000Z",
      updatedAt: "2026-02-05T00:00:00.000Z",
      payee: null,
      splits: [],
      investmentSplits: [],
    } satisfies ApiTransaction;

    const transactionsUrls: string[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.startsWith("/api/b/1/accounts")) {
        return { ok: true, json: async () => targetAccounts } as Response;
      }
      if (url.startsWith("/api/b/1/transactions")) {
        transactionsUrls.push(url);
        // Only the target account holds the highlighted row, so a stale
        // fetch for the previous account cannot satisfy the assertions below.
        if (url.includes("registerAccountId=42")) {
          return {
            ok: true,
            json: async () => ({
              transactions: [highlightedTransaction],
              startingBalance: 0,
              totalCount: 1,
            }),
          } as Response;
        }
        return { ok: true, json: async () => transactionsPayload } as Response;
      }
      if (url.startsWith("/api/b/1/investments/positions")) {
        return { ok: true, json: async () => positionsPayload } as Response;
      }
      if (url.startsWith("/api/b/1/investments/account-values")) {
        return { ok: true, json: async () => [] } as Response;
      }
      if (url === "/api/b/1/payees") {
        return { ok: true, json: async () => [] } as Response;
      }
      if (url.startsWith("/api/b/1/sync/stale-unmatched")) {
        return {
          ok: true,
          json: async () => ({ totalCount: 0, accounts: [] }),
        } as Response;
      }
      if (url.startsWith("/api/b/1/sync/pending-transactions")) {
        return { ok: true, json: async () => [] } as Response;
      }
      throw new Error(`Unexpected fetch url: ${url}`);
    });

    vi.stubGlobal("fetch", fetchMock);

    // A full page reload refreshes everything by construction; client
    // navigation does not. Drive the URL the way the App Router does so the
    // list has to re-fetch on its own.
    pushMock.mockImplementation((url: string) => {
      searchParamsValue = new URLSearchParams(url.split("?")[1] ?? "");
    });

    const { rerender } = render(<TransactionsPage />);

    await waitFor(() => {
      expect(transactionListProps?.onNavigateToAccount).toBeTypeOf("function");
    });

    await act(async () => {
      (
        transactionListProps?.onNavigateToAccount as (
          a: number,
          t: number
        ) => void
      )(42, 99);
    });

    await act(async () => {
      rerender(<TransactionsPage />);
    });

    await waitFor(() => {
      expect(
        transactionsUrls.some(
          (url) => url.includes("registerAccountId=42") && url.includes("ensureId=99")
        )
      ).toBe(true);
      expect(transactionListProps?.highlightTransactionId).toBe(99);
      expect(
        (transactionListProps?.transactions as ApiTransaction[]).map(
          (tx) => tx.id
        )
      ).toContain(99);
    });
  });

  it("stops auto-retrying after a failed \"load more\" and lets the user retry manually", async () => {
    const buildTransaction = (id: number): ApiTransaction => ({
      id,
      bookId: 1,
      date: "2026-02-05",
      description: `Transaction ${id}`,
      checkNumber: null,
      notes: null,
      payeeId: null,
      isReconciled: false,
      isFloating: false,
      recurringRuleId: null,
      createdBy: null,
      updatedBy: null,
      createdAt: "2026-02-05T00:00:00.000Z",
      updatedAt: "2026-02-05T00:00:00.000Z",
      payee: null,
      splits: [],
      investmentSplits: [],
    });

    let observerCallback: IntersectionObserverCallback | null = null;
    const observeMock = vi.fn();
    const unobserveMock = vi.fn();

    const IntersectionObserverMock = vi.fn(function (
      this: {
        observe: (element: Element) => void;
        unobserve: (element: Element) => void;
      },
      callback: IntersectionObserverCallback
    ) {
      observerCallback = callback;
      this.observe = observeMock;
      this.unobserve = unobserveMock;
    });

    vi.stubGlobal(
      "IntersectionObserver",
      IntersectionObserverMock as unknown as typeof IntersectionObserver
    );

    const firstPage = Array.from({ length: 50 }, (_, index) =>
      buildTransaction(index + 1)
    );
    const secondPage = Array.from({ length: 25 }, (_, index) =>
      buildTransaction(index + 51)
    );

    let secondPageAttempts = 0;

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.startsWith("/api/b/1/accounts")) {
        return { ok: true, json: async () => accountsPayload } as Response;
      }
      if (url.startsWith("/api/b/1/transactions")) {
        if (url.includes("offset=50")) {
          secondPageAttempts += 1;
          if (secondPageAttempts === 1) {
            throw new Error("network down");
          }
          return {
            ok: true,
            json: async () => apiTransactionPage({ transactions: secondPage, totalCount: 75 }),
          } as Response;
        }
        return {
          ok: true,
          json: async () => apiTransactionPage({ transactions: firstPage, totalCount: 75 }),
        } as Response;
      }
      if (url.startsWith("/api/b/1/investments/positions")) {
        return { ok: true, json: async () => positionsPayload } as Response;
      }
      if (url.startsWith("/api/b/1/investments/account-values")) {
        return { ok: true, json: async () => [] } as Response;
      }
      if (url === "/api/b/1/payees") {
        return { ok: true, json: async () => [] } as Response;
      }
      if (url.startsWith("/api/b/1/sync/stale-unmatched")) {
        return { ok: true, json: async () => ({ totalCount: 0, accounts: [] }) } as Response;
      }
      if (url.startsWith("/api/b/1/sync/pending-transactions")) {
        return { ok: true, json: async () => [] } as Response;
      }
      throw new Error(`Unexpected fetch url: ${url}`);
    });

    vi.stubGlobal("fetch", fetchMock);

    render(<TransactionsPage />);

    await waitFor(() => {
      expect(screen.getByText("Scroll for more")).toBeInTheDocument();
      expect(observeMock).toHaveBeenCalled();
      expect(observerCallback).not.toBeNull();
    });

    const observedElement = observeMock.mock.calls[0]?.[0] as Element | undefined;
    const fireIntersection = async () => {
      await act(async () => {
        observerCallback?.(
          [
            {
              isIntersecting: true,
              target: observedElement ?? document.createElement("div"),
            } as IntersectionObserverEntry,
          ],
          {} as IntersectionObserver
        );
      });
    };

    // First automatic trigger: the offset=50 fetch fails.
    await fireIntersection();

    await waitFor(() => {
      expect(secondPageAttempts).toBe(1);
      expect(
        screen.getByText("Could not load more transactions. Try again.")
      ).toBeInTheDocument();
    });

    // Simulate what a real browser does when the observer effect tears down
    // and recreates the observer (loadingMore/loadMoreFailed are both in its
    // dependency array): observer.observe() fires an immediate callback for
    // a sentinel that's still on-screen. Before the loadMoreFailed guard,
    // this alone was enough to retry forever. Fire it again here and confirm
    // no second network call happens.
    await fireIntersection();

    expect(secondPageAttempts).toBe(1);

    // The user can still retry deliberately.
    fireEvent.click(
      screen.getByText("Could not load more transactions. Try again.")
    );

    await waitFor(() => {
      expect(secondPageAttempts).toBe(2);
      // All 75 transactions are now loaded, so the load-more sentinel
      // (including the "Try again" control) no longer renders.
      expect(
        screen.queryByText("Could not load more transactions. Try again.")
      ).not.toBeInTheDocument();
      expect(
        (transactionListProps?.transactions as unknown[] | undefined)?.length
      ).toBe(75);
    });
  });

  it("stops auto-retrying after a load-more HTTP error and lets the user retry manually", async () => {
    // Same scenario as the network-failure test above, but the failure is
    // an HTTP error response (ok: false) rather than a rejected fetch —
    // this is the case fetchTransactionsPage used to swallow by parsing the
    // error body as an empty page, which dropped totalCount to 0 and made
    // the load-more sentinel (and any retry) disappear entirely.
    const buildTransaction = (id: number): ApiTransaction => ({
      id,
      bookId: 1,
      date: "2026-02-05",
      description: `Transaction ${id}`,
      checkNumber: null,
      notes: null,
      payeeId: null,
      isReconciled: false,
      isFloating: false,
      recurringRuleId: null,
      createdBy: null,
      updatedBy: null,
      createdAt: "2026-02-05T00:00:00.000Z",
      updatedAt: "2026-02-05T00:00:00.000Z",
      payee: null,
      splits: [],
      investmentSplits: [],
    });

    let observerCallback: IntersectionObserverCallback | null = null;
    const observeMock = vi.fn();
    const unobserveMock = vi.fn();

    const IntersectionObserverMock = vi.fn(function (
      this: {
        observe: (element: Element) => void;
        unobserve: (element: Element) => void;
      },
      callback: IntersectionObserverCallback
    ) {
      observerCallback = callback;
      this.observe = observeMock;
      this.unobserve = unobserveMock;
    });

    vi.stubGlobal(
      "IntersectionObserver",
      IntersectionObserverMock as unknown as typeof IntersectionObserver
    );

    const firstPage = Array.from({ length: 50 }, (_, index) =>
      buildTransaction(index + 1)
    );
    const secondPage = Array.from({ length: 25 }, (_, index) =>
      buildTransaction(index + 51)
    );

    let secondPageAttempts = 0;

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.startsWith("/api/b/1/accounts")) {
        return { ok: true, json: async () => accountsPayload } as Response;
      }
      if (url.startsWith("/api/b/1/transactions")) {
        if (url.includes("offset=50")) {
          secondPageAttempts += 1;
          if (secondPageAttempts === 1) {
            return {
              ok: false,
              status: 500,
              json: async () => ({ error: "Internal Server Error" }),
            } as Response;
          }
          return {
            ok: true,
            json: async () => apiTransactionPage({ transactions: secondPage, totalCount: 75 }),
          } as Response;
        }
        return {
          ok: true,
          json: async () => apiTransactionPage({ transactions: firstPage, totalCount: 75 }),
        } as Response;
      }
      if (url.startsWith("/api/b/1/investments/positions")) {
        return { ok: true, json: async () => positionsPayload } as Response;
      }
      if (url.startsWith("/api/b/1/investments/account-values")) {
        return { ok: true, json: async () => [] } as Response;
      }
      if (url === "/api/b/1/payees") {
        return { ok: true, json: async () => [] } as Response;
      }
      if (url.startsWith("/api/b/1/sync/stale-unmatched")) {
        return { ok: true, json: async () => ({ totalCount: 0, accounts: [] }) } as Response;
      }
      if (url.startsWith("/api/b/1/sync/pending-transactions")) {
        return { ok: true, json: async () => [] } as Response;
      }
      throw new Error(`Unexpected fetch url: ${url}`);
    });

    vi.stubGlobal("fetch", fetchMock);

    render(<TransactionsPage />);

    await waitFor(() => {
      expect(screen.getByText("Scroll for more")).toBeInTheDocument();
      expect(observeMock).toHaveBeenCalled();
      expect(observerCallback).not.toBeNull();
    });

    const observedElement = observeMock.mock.calls[0]?.[0] as Element | undefined;
    const fireIntersection = async () => {
      await act(async () => {
        observerCallback?.(
          [
            {
              isIntersecting: true,
              target: observedElement ?? document.createElement("div"),
            } as IntersectionObserverEntry,
          ],
          {} as IntersectionObserver
        );
      });
    };

    // First automatic trigger: the offset=50 fetch returns a 500.
    await fireIntersection();

    await waitFor(() => {
      expect(secondPageAttempts).toBe(1);
      expect(
        screen.getByText("Could not load more transactions. Try again.")
      ).toBeInTheDocument();
    });

    // Observer effect tears down and recreates (loadingMore/loadMoreFailed
    // are both in its dependency array), firing an immediate callback for a
    // sentinel that's still on-screen. Without fetchTransactionsPage
    // throwing on a non-ok response, loadMoreFailed would never have been
    // set and this would trigger a second network call.
    await fireIntersection();

    expect(secondPageAttempts).toBe(1);

    // The user can still retry deliberately.
    fireEvent.click(
      screen.getByText("Could not load more transactions. Try again.")
    );

    await waitFor(() => {
      expect(secondPageAttempts).toBe(2);
      // All 75 transactions are now loaded, so the load-more sentinel
      // (including the "Try again" control) no longer renders.
      expect(
        screen.queryByText("Could not load more transactions. Try again.")
      ).not.toBeInTheDocument();
      expect(
        (transactionListProps?.transactions as unknown[] | undefined)?.length
      ).toBe(75);
    });
  });

  it("reloads the transaction after an in-modal Plaid unlink, so the next save sends the new updatedAt", async () => {
    const original = makeTransaction({
      id: 7,
      updatedAt: "2024-06-01T00:00:00.000Z",
    });
    const reloaded = { ...original, updatedAt: "2024-06-02T00:00:00.000Z" };
    const putBodies: Array<Record<string, unknown>> = [];

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = (init?.method ?? "GET").toUpperCase();
      if (url === "/api/b/1/transactions/7" && method === "GET") {
        return { ok: true, json: async () => reloaded } as Response;
      }
      if (url === "/api/b/1/transactions/7" && method === "PUT") {
        putBodies.push(JSON.parse(init!.body as string));
        return { ok: true, json: async () => reloaded } as Response;
      }
      if (url.startsWith("/api/b/1/transactions/7/plaid")) {
        return { ok: true, json: async () => null } as Response;
      }
      if (url.startsWith("/api/b/1/transactions")) {
        return { ok: true, json: async () => transactionsPayload } as Response;
      }
      const standard = standardFetchResponse(url);
      if (standard) return standard;
      throw new Error(`Unexpected fetch url: ${url}`);
    });

    vi.stubGlobal("fetch", fetchMock);
    render(<TransactionsPage />);

    await waitFor(() => expect(transactionListProps?.onEdit).toBeTypeOf("function"));

    act(() => {
      (transactionListProps!.onEdit as (t: ApiTransaction) => void)(original);
    });

    await waitFor(() => expect(transactionFormProps?.onPlaidUnlinked).toBeTypeOf("function"));

    // The banner's unlink action, driven in-modal.
    await act(async () => {
      await (transactionFormProps!.onPlaidUnlinked as () => Promise<void>)();
    });

    // The modal's editingTransaction now carries the reloaded (newer) updatedAt.
    await waitFor(() =>
      expect(
        (transactionFormProps?.editingTransaction as ApiTransaction | null)?.updatedAt
      ).toEqual(reloaded.updatedAt)
    );

    await act(async () => {
      await (transactionFormProps!.onSubmit as (data: unknown) => Promise<void>)({
        date: original.date,
        description: original.description ?? "",
        splits: [],
      });
    });

    // The save must send the NEW (reloaded) updatedAt, not the stale one the
    // modal opened with — otherwise the server refuses it as a conflict.
    expect(putBodies).toHaveLength(1);
    expect(putBodies[0].expectedUpdatedAt).toBe("2024-06-02T00:00:00.000Z");
  });

  it("keeps the editor open on a 409 save, blocks the save, and reloads the latest version", async () => {
    const editing = makeTransaction({
      id: 8,
      updatedAt: "2024-06-01T00:00:00.000Z",
    });
    const latest = makeTransaction({
      id: 8,
      description: "Changed by another user",
      updatedAt: "2024-06-02T00:00:00.000Z",
    });

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = (init?.method ?? "GET").toUpperCase();
      if (url === "/api/b/1/transactions/8" && method === "PUT") {
        return {
          ok: false,
          status: 409,
          json: async () => ({ error: TRANSACTION_CONFLICT_MESSAGE }),
        } as Response;
      }
      if (url.startsWith("/api/b/1/transactions/8/plaid")) {
        return { ok: true, json: async () => null } as Response;
      }
      if (url === "/api/b/1/transactions/8") {
        return { ok: true, json: async () => latest } as Response;
      }
      if (url.startsWith("/api/b/1/transactions")) {
        return { ok: true, json: async () => transactionsPayload } as Response;
      }
      const standard = standardFetchResponse(url);
      if (standard) return standard;
      throw new Error(`Unexpected fetch url: ${url}`);
    });

    vi.stubGlobal("fetch", fetchMock);
    render(<TransactionsPage />);

    await waitFor(() => expect(transactionListProps?.onEdit).toBeTypeOf("function"));

    act(() => {
      (transactionListProps!.onEdit as (t: ApiTransaction) => void)(editing);
    });

    await waitFor(() => expect(transactionFormProps?.onSubmit).toBeTypeOf("function"));
    expect(screen.getByTestId("edit-transaction-form")).toBeInTheDocument();
    expect(transactionFormProps!.conflict).toBe(false);

    let saved: unknown;
    await act(async () => {
      saved = await (transactionFormProps!.onSubmit as (data: unknown) => Promise<unknown>)({
        date: editing.date,
        description: editing.description ?? "",
        splits: [],
      });
    });

    // `false` tells the form that the save failed, so the form keeps the edits.
    expect(saved).toBe(false);
    expect(screen.getByTestId("edit-transaction-form")).toBeInTheDocument();
    expect(transactionFormProps!.conflict).toBe(true);
    expect(transactionFormProps!.editingTransaction).toBe(editing);
    // The form shows the message. A toast would say "Showing the latest version".
    expect(toast.error).not.toHaveBeenCalled();

    await act(async () => {
      await (transactionFormProps!.onReloadLatest as () => Promise<void>)();
    });

    expect(screen.getByTestId("edit-transaction-form")).toBeInTheDocument();
    expect(transactionFormProps!.conflict).toBe(false);
    expect(
      (transactionFormProps!.editingTransaction as ApiTransaction).description
    ).toBe("Changed by another user");
  });

  it("keeps the editor open on a 409 delete", async () => {
    const editing = makeTransaction({ id: 8 });
    vi.spyOn(window, "confirm").mockReturnValue(true);

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.startsWith("/api/b/1/transactions/8?") && method === "DELETE") {
        return {
          ok: false,
          status: 409,
          json: async () => ({ error: TRANSACTION_CONFLICT_MESSAGE }),
        } as Response;
      }
      if (url.startsWith("/api/b/1/transactions/8/plaid")) {
        return { ok: true, json: async () => null } as Response;
      }
      if (url.startsWith("/api/b/1/transactions")) {
        return { ok: true, json: async () => transactionsPayload } as Response;
      }
      const standard = standardFetchResponse(url);
      if (standard) return standard;
      throw new Error(`Unexpected fetch url: ${url}`);
    });

    vi.stubGlobal("fetch", fetchMock);
    render(<TransactionsPage />);

    await waitFor(() => expect(transactionListProps?.onEdit).toBeTypeOf("function"));
    act(() => {
      (transactionListProps!.onEdit as (t: ApiTransaction) => void)(editing);
    });
    await waitFor(() => expect(transactionFormProps?.onDelete).toBeTypeOf("function"));

    await act(async () => {
      await (transactionFormProps!.onDelete as () => Promise<void>)();
    });

    expect(screen.getByTestId("edit-transaction-form")).toBeInTheDocument();
    expect(transactionFormProps!.conflict).toBe(true);
  });

  it("merges the reconcile toggle's updatedAt, so the next save is not treated as a conflict", async () => {
    const original = makeTransaction({
      id: 9,
      isReconciled: false,
      updatedAt: "2024-06-01T00:00:00.000Z",
    });
    const afterToggle = {
      ...original,
      isReconciled: true,
      updatedAt: "2024-06-03T00:00:00.000Z",
      updatedBy: 5,
    };
    const putBodies: Array<Record<string, unknown>> = [];

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = (init?.method ?? "GET").toUpperCase();
      if (url === "/api/b/1/transactions/9" && method === "PUT") {
        putBodies.push(JSON.parse(init!.body as string));
        return { ok: true, json: async () => afterToggle } as Response;
      }
      if (url.startsWith("/api/b/1/transactions/9/plaid")) {
        return { ok: true, json: async () => null } as Response;
      }
      if (url.startsWith("/api/b/1/transactions")) {
        return {
          ok: true,
          json: async () => ({ transactions: [original], startingBalance: 0, totalCount: 1 }),
        } as Response;
      }
      const standard = standardFetchResponse(url);
      if (standard) return standard;
      throw new Error(`Unexpected fetch url: ${url}`);
    });

    vi.stubGlobal("fetch", fetchMock);
    render(<TransactionsPage />);

    await waitFor(() => {
      expect(transactionListProps?.onToggleReconciled).toBeTypeOf("function");
      expect(
        (transactionListProps?.transactions as ApiTransaction[] | undefined)?.some(
          (t) => t.id === 9
        )
      ).toBe(true);
    });

    await act(async () => {
      await (
        transactionListProps!.onToggleReconciled as (
          id: number,
          reconciled: boolean
        ) => Promise<void>
      )(9, true);
    });

    await waitFor(() => {
      const row = (transactionListProps?.transactions as ApiTransaction[]).find(
        (t) => t.id === 9
      );
      expect(row?.updatedAt).toEqual(afterToggle.updatedAt);
    });

    const rowAfterToggle = (
      transactionListProps!.transactions as ApiTransaction[]
    ).find((t) => t.id === 9)!;

    act(() => {
      (transactionListProps!.onEdit as (t: ApiTransaction) => void)(rowAfterToggle);
    });

    await waitFor(() => expect(transactionFormProps?.onSubmit).toBeTypeOf("function"));

    await act(async () => {
      await (transactionFormProps!.onSubmit as (data: unknown) => Promise<void>)({
        date: original.date,
        description: original.description ?? "",
        splits: [],
      });
    });

    // The first PUT was the reconcile toggle. It carries the updatedAt that
    // the row was loaded with. The second PUT is the modal save. It must
    // carry the updatedAt from the toggle response, not the stale value the
    // row had when the page loaded it.
    expect(putBodies).toHaveLength(2);
    expect(putBodies[0].expectedUpdatedAt).toBe("2024-06-01T00:00:00.000Z");
    expect(putBodies[1].expectedUpdatedAt).toBe("2024-06-03T00:00:00.000Z");
  });

  describe("row writes and the revision check", () => {
    const row = makeTransaction({
      id: 9,
      date: "2024-06-03",
      isReconciled: false,
      updatedAt: "2024-06-01T00:00:00.000Z",
    });

    /** A register with one row. Each PUT to the row gets `putResponse`. */
    function stubRowFetch(putResponse: () => Response) {
      const putBodies: Array<Record<string, unknown>> = [];
      const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input.toString();
        const method = (init?.method ?? "GET").toUpperCase();
        if (url === "/api/b/1/transactions/9" && method === "PUT") {
          putBodies.push(JSON.parse(init!.body as string));
          return putResponse();
        }
        if (url.startsWith("/api/b/1/transactions")) {
          return {
            ok: true,
            json: async () => ({ transactions: [row], startingBalance: 0, totalCount: 1 }),
          } as Response;
        }
        const standard = standardFetchResponse(url);
        if (standard) return standard;
        throw new Error(`Unexpected fetch url: ${url}`);
      });
      vi.stubGlobal("fetch", fetchMock);
      return { putBodies, fetchMock };
    }

    const conflict = () =>
      ({
        ok: false,
        status: 409,
        json: async () => ({ error: TRANSACTION_CONFLICT_MESSAGE }),
      }) as Response;

    const listLoads = (fetchMock: { mock: { calls: unknown[][] } }) =>
      fetchMock.mock.calls.filter(([input]) => String(input).startsWith("/api/b/1/transactions?")).length;

    const shownRow = () =>
      (transactionListProps?.transactions as ApiTransaction[] | undefined)?.find((t) => t.id === 9);

    async function renderWithRow() {
      render(<TransactionsPage />);
      await waitFor(() => expect(shownRow()).toBeDefined());
    }

    const toggle = (reconciled: boolean) =>
      (transactionListProps!.onToggleReconciled as (id: number, reconciled: boolean) => Promise<void>)(9, reconciled);
    const move = () =>
      (transactionListProps!.onMoveToNextBusinessDay as (id: number) => Promise<void>)(9);

    // TransactionList is memoized. A page render that changes no list input
    // must give it the same props, or it sorts and draws every row again.
    it("gives the list the same props when only the sidebar width changes", async () => {
      stubRowFetch(conflict);
      const { container } = render(<TransactionsPage />);
      await waitFor(() => expect(shownRow()).toBeDefined());
      await waitFor(() => expect(transactionListProps!.isLoading).toBe(false));
      await act(async () => {});
      const before = { ...transactionListProps! };

      fireEvent.mouseDown(container.querySelector(".cursor-ew-resize")!);
      fireEvent.mouseMove(document, { clientX: 345 });
      const sidebar = container.querySelector<HTMLElement>(".cursor-ew-resize")!.parentElement!;
      expect(sidebar.style.width).toBe("345px");

      const changed = Object.keys(before).filter((key) => !Object.is(before[key], transactionListProps![key]));
      expect(changed).toEqual([]);
    });

    it("stores the sidebar width when the drag ends, not on each move", async () => {
      stubRowFetch(conflict);
      const { container } = render(<TransactionsPage />);
      await waitFor(() => expect(shownRow()).toBeDefined());
      const setItem = vi.spyOn(Storage.prototype, "setItem");
      try {
        fireEvent.mouseDown(container.querySelector(".cursor-ew-resize")!);
        fireEvent.mouseMove(document, { clientX: 300 });
        fireEvent.mouseMove(document, { clientX: 345 });
        expect(setItem.mock.calls.filter(([key]) => key === "transactionsSidebarWidth")).toEqual([]);
        fireEvent.mouseUp(document);
        expect(setItem.mock.calls.filter(([key]) => key === "transactionsSidebarWidth")).toEqual([["transactionsSidebarWidth", "345"]]);
      } finally {
        setItem.mockRestore();
      }
    });

    it("shows the conflict and reloads the register when the reconcile toggle gets a 409", async () => {
      const { putBodies, fetchMock } = stubRowFetch(conflict);
      await renderWithRow();
      const loadsBefore = listLoads(fetchMock);

      await act(async () => {
        await toggle(true);
      });

      expect(putBodies).toEqual([
        { isReconciled: true, expectedUpdatedAt: "2024-06-01T00:00:00.000Z" },
      ]);
      expect(toast.error).toHaveBeenCalledWith(TRANSACTION_CONFLICT_MESSAGE);
      await waitFor(() => expect(listLoads(fetchMock)).toBeGreaterThan(loadsBefore));
      expect(shownRow()?.isReconciled).toBe(false);
    });

    it("sends the revision with Move to next business day", async () => {
      const moved = { ...row, date: "2024-06-04", updatedAt: "2024-06-05T00:00:00.000Z" };
      const { putBodies } = stubRowFetch(() => ({ ok: true, json: async () => moved }) as Response);
      await renderWithRow();

      await act(async () => {
        await move();
      });

      // 2024-06-03 is a Monday. The next business day is Tuesday.
      expect(putBodies).toEqual([
        { date: "2024-06-04", expectedUpdatedAt: "2024-06-01T00:00:00.000Z" },
      ]);
    });

    it("shows the conflict and reloads the register when the move gets a 409", async () => {
      const { fetchMock } = stubRowFetch(conflict);
      await renderWithRow();
      const loadsBefore = listLoads(fetchMock);

      await act(async () => {
        await move();
      });

      expect(toast.error).toHaveBeenCalledWith(TRANSACTION_CONFLICT_MESSAGE);
      expect(toast.success).not.toHaveBeenCalled();
      await waitFor(() => expect(listLoads(fetchMock)).toBeGreaterThan(loadsBefore));
      expect(shownRow()?.date).toBe("2024-06-03");
    });

    it("sends one write when the reconcile toggle is used twice before the answer", async () => {
      let answer: (response: Response) => void = () => undefined;
      const { putBodies } = stubRowFetch(
        () => new Promise<Response>((resolve) => (answer = resolve)) as unknown as Response
      );
      await renderWithRow();

      let first: Promise<void> = Promise.resolve();
      await act(async () => {
        first = toggle(true);
        await Promise.resolve();
      });
      // The second toggle would send the same revision. The server would
      // refuse it as a conflict with the first one.
      await act(async () => {
        void toggle(false);
        await Promise.resolve();
      });
      expect(putBodies).toHaveLength(1);

      await act(async () => {
        answer({ ok: true, json: async () => ({ ...row, isReconciled: true }) } as Response);
        await first;
      });
      expect(shownRow()?.isReconciled).toBe(true);
    });

    // The list puts these two callbacks in the context that every memoized
    // row gets. A new callback on each rows update renders every row again.
    const rowCallbacks = () => ({
      onToggleReconciled: transactionListProps!.onToggleReconciled,
      onMoveToNextBusinessDay: transactionListProps!.onMoveToNextBusinessDay,
    });

    // The callbacks read the row from a ref, so each write must still send
    // the updatedAt that the write before it merged in.
    it("keeps the row callbacks across toggles and a move, and each write reads the latest row", async () => {
      const { putBodies } = stubRowFetch(() => {
        const body = { ...putBodies[putBodies.length - 1] };
        delete body.expectedUpdatedAt;
        return {
          ok: true,
          json: async () => ({
            ...row,
            ...body,
            updatedAt: `2024-06-0${4 + putBodies.length}T00:00:00.000Z`,
          }),
        } as Response;
      });
      await renderWithRow();
      const before = rowCallbacks();

      await act(async () => {
        await toggle(true);
      });
      await act(async () => {
        await toggle(false);
      });
      await act(async () => {
        await move();
      });

      expect(putBodies).toEqual([
        { isReconciled: true, expectedUpdatedAt: "2024-06-01T00:00:00.000Z" },
        { isReconciled: false, expectedUpdatedAt: "2024-06-05T00:00:00.000Z" },
        { date: "2024-06-04", expectedUpdatedAt: "2024-06-06T00:00:00.000Z" },
      ]);
      expect(rowCallbacks().onToggleReconciled).toBe(before.onToggleReconciled);
      expect(rowCallbacks().onMoveToNextBusinessDay).toBe(before.onMoveToNextBusinessDay);
    });

    it("keeps the row callbacks when a load more appends rows", async () => {
      let observerCallback: IntersectionObserverCallback | null = null;
      vi.stubGlobal(
        "IntersectionObserver",
        vi.fn(function (
          this: { observe: () => void; unobserve: () => void; disconnect: () => void },
          callback: IntersectionObserverCallback
        ) {
          observerCallback = callback;
          this.observe = () => {};
          this.unobserve = () => {};
          this.disconnect = () => {};
        }) as unknown as typeof IntersectionObserver
      );
      const firstPage = Array.from({ length: 50 }, (_, i) => makeTransaction({ id: i + 1 }));
      const secondPage = Array.from({ length: 5 }, (_, i) => makeTransaction({ id: i + 51 }));
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: RequestInfo | URL) => {
          const url = typeof input === "string" ? input : input.toString();
          if (url.startsWith("/api/b/1/transactions")) {
            const transactions = url.includes("offset=50") ? secondPage : firstPage;
            return {
              ok: true,
              json: async () => apiTransactionPage({ transactions, totalCount: 55 }),
            } as Response;
          }
          const standard = standardFetchResponse(url);
          if (standard) return standard;
          throw new Error(`Unexpected fetch url: ${url}`);
        })
      );

      render(<TransactionsPage />);
      await waitFor(() => {
        expect(screen.getByText("Scroll for more")).toBeInTheDocument();
        expect(observerCallback).not.toBeNull();
      });
      const before = rowCallbacks();

      await act(async () => {
        observerCallback!(
          [{ isIntersecting: true } as IntersectionObserverEntry],
          {} as IntersectionObserver
        );
      });
      await waitFor(() =>
        expect((transactionListProps?.transactions as unknown[] | undefined)?.length).toBe(55)
      );
      expect(rowCallbacks().onToggleReconciled).toBe(before.onToggleReconciled);
      expect(rowCallbacks().onMoveToNextBusinessDay).toBe(before.onMoveToNextBusinessDay);
    });
  });

  describe("mobile create sheet", () => {
    const sheet = () =>
      screen.getAllByTestId("modal").find((modal) => modal.dataset.title === "New Transaction")!;

    function stubCreate(response: () => Response) {
      const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input.toString();
        const method = (init?.method ?? "GET").toUpperCase();
        if (url === "/api/b/1/transactions" && method === "POST") return response();
        if (url.startsWith("/api/b/1/transactions")) {
          return { ok: true, json: async () => transactionsPayload } as Response;
        }
        const standard = standardFetchResponse(url);
        if (standard) return standard;
        throw new Error(`Unexpected fetch url: ${url}`);
      });
      vi.stubGlobal("fetch", fetchMock);
    }

    async function openSheetAndSave() {
      render(<TransactionsPage />);
      fireEvent.click(await screen.findByRole("button", { name: "New transaction" }));
      expect(sheet().dataset.open).toBe("true");
      let saved: unknown;
      await act(async () => {
        saved = await (mobileFormProps!.onSubmit as (data: unknown) => Promise<unknown>)({
          date: "2024-06-01",
          description: "Coffee",
          splits: [],
        });
      });
      return saved;
    }

    it("stays open when the create fails, so the entry is not lost", async () => {
      stubCreate(() => ({ ok: false, status: 500, json: async () => ({ error: "Internal error" }) }) as Response);

      expect(await openSheetAndSave()).toBe(false);

      expect(toast.error).toHaveBeenCalled();
      expect(sheet().dataset.open).toBe("true");
    });

    describe("a create sent again after a lost response", () => {
      // A server with the Idempotency-Key rules of
      // rust-api/server/src/idempotency.rs: the same key with the same body
      // gets the first answer, the same key with another body gets 422, and
      // a request without a key or with a new key creates a row. The first
      // create commits and then loses its response.
      let persisted: Array<{ id: number; body: string }>;
      let keys: Map<string, { body: string; id: number }>;
      let sentKeys: Array<string | null>;
      let loseNextResponse: boolean;

      const coffee = {
        date: "2024-06-01",
        description: "Coffee",
        splits: [
          { accountId: 3, amount: 500 },
          { accountId: 2, amount: -500 },
        ],
      };

      function stubIdempotentServer() {
        persisted = [];
        keys = new Map();
        sentKeys = [];
        loseNextResponse = true;
        const created = (id: number) =>
          ({ ok: true, status: 200, json: async () => makeTransaction({ id }) }) as Response;
        vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = typeof input === "string" ? input : input.toString();
          const method = (init?.method ?? "GET").toUpperCase();
          if (url !== "/api/b/1/transactions" || method !== "POST") {
            if (url.startsWith("/api/b/1/transactions")) {
              return { ok: true, json: async () => transactionsPayload } as Response;
            }
            const standard = standardFetchResponse(url);
            if (standard) return standard;
            throw new Error(`Unexpected fetch url: ${url}`);
          }
          const key = new Headers(init?.headers).get("Idempotency-Key");
          sentKeys.push(key);
          const body = String(init?.body);
          const stored = key === null ? undefined : keys.get(key);
          if (stored && stored.body !== body) {
            return {
              ok: false,
              status: 422,
              json: async () => ({ error: "This Idempotency-Key was used for another request." }),
            } as Response;
          }
          if (stored) return created(stored.id);
          const id = 31 + persisted.length;
          persisted.push({ id, body });
          if (key !== null) keys.set(key, { body, id });
          if (loseNextResponse) {
            loseNextResponse = false;
            throw new TypeError("Failed to fetch");
          }
          return created(id);
        }));
      }

      const submit = async (data: unknown) => {
        let saved: unknown;
        await act(async () => {
          saved = await (mobileFormProps!.onSubmit as (data: unknown) => Promise<unknown>)(data);
        });
        return saved;
      };

      let originalScrollTo: typeof Element.prototype.scrollTo;
      beforeEach(() => {
        originalScrollTo = Element.prototype.scrollTo;
        Element.prototype.scrollTo = vi.fn();
        stubIdempotentServer();
      });
      afterEach(() => {
        Element.prototype.scrollTo = originalScrollTo;
      });

      async function openSheet() {
        fireEvent.click(await screen.findByRole("button", { name: "New transaction" }));
        expect(sheet().dataset.open).toBe("true");
      }

      it("sends the same key again, creates one row and returns the original id", async () => {
        render(<TransactionsPage />);
        await openSheet();

        expect(await submit(coffee)).toBe(false);
        // The draft stays open after the lost response.
        expect(sheet().dataset.open).toBe("true");
        expect(persisted).toHaveLength(1);

        expect(await submit(coffee)).toBe(31);
        expect(persisted).toHaveLength(1);
        expect(sentKeys).toHaveLength(2);
        expect(sentKeys[0]).toEqual(expect.any(String));
        expect(sentKeys[1]).toBe(sentKeys[0]);
        expect(sheet().dataset.open).toBe("false");
      });

      it("sends a new key for a new draft with the same contents", async () => {
        loseNextResponse = false;
        render(<TransactionsPage />);
        await openSheet();
        expect(await submit(coffee)).toBe(31);

        await openSheet();
        expect(await submit(coffee)).toBe(32);

        expect(persisted).toHaveLength(2);
        expect(sentKeys[1]).not.toBe(sentKeys[0]);
      });

      it("sends a new key for a new draft after a lost response and a closed sheet", async () => {
        render(<TransactionsPage />);
        await openSheet();
        expect(await submit(coffee)).toBe(false);
        // The user discards the draft and enters the same expense again.
        act(() => (mobileFormProps!.onCancel as () => void)());
        expect(sheet().dataset.open).toBe("false");

        await openSheet();
        expect(await submit(coffee)).toBe(32);
        expect(persisted).toHaveLength(2);
        expect(sentKeys[1]).not.toBe(sentKeys[0]);
      });

      it("sends a corrected submission with a new key, so the server does not refuse it", async () => {
        render(<TransactionsPage />);
        await openSheet();
        expect(await submit(coffee)).toBe(false);

        const corrected = { ...coffee, description: "Coffee and cake" };
        expect(await submit(corrected)).toBe(32);
        expect(sentKeys[1]).not.toBe(sentKeys[0]);
        expect(toast.error).not.toHaveBeenCalledWith(expect.stringMatching(/Idempotency-Key/));
      });

      it("sends a key from the desktop form too, and a new one after a save", async () => {
        loseNextResponse = true;
        render(<TransactionsPage />);
        await screen.findByRole("button", { name: "New transaction" });
        const desktopSubmit = async (data: unknown) => {
          let saved: unknown;
          await act(async () => {
            saved = await (desktopFormProps!.onSubmit as (data: unknown) => Promise<unknown>)(data);
          });
          return saved;
        };

        expect(await desktopSubmit(coffee)).toBe(false);
        expect(await desktopSubmit(coffee)).toBe(31);
        expect(await desktopSubmit(coffee)).toBe(32);

        expect(sentKeys[0]).toEqual(expect.any(String));
        expect(sentKeys[1]).toBe(sentKeys[0]);
        expect(sentKeys[2]).not.toBe(sentKeys[0]);
        expect(persisted).toHaveLength(2);
      });

      // The desktop form stays on the page, and keeps the entry after a
      // failed save. The first row was saved, and the user sees it after a
      // refresh. The user then changes the entry to a second expense with
      // the same contents: that is a new draft, not a retry.
      it("sends a new key when the user edits the desktop entry after a lost response", async () => {
        render(<TransactionsPage />);
        await screen.findByRole("button", { name: "New transaction" });
        const desktopSubmit = async (data: unknown) => {
          let saved: unknown;
          await act(async () => {
            saved = await (desktopFormProps!.onSubmit as (data: unknown) => Promise<unknown>)(data);
          });
          return saved;
        };

        expect(await desktopSubmit(coffee)).toBe(false);
        act(() => (desktopFormProps!.onEdit as (() => void) | undefined)?.());
        expect(await desktopSubmit(coffee)).toBe(32);

        expect(sentKeys[1]).not.toBe(sentKeys[0]);
        expect(persisted).toHaveLength(2);
      });

      it("sends the same key again for a desktop retry with no edit", async () => {
        render(<TransactionsPage />);
        await screen.findByRole("button", { name: "New transaction" });
        const desktopSubmit = async (data: unknown) => {
          let saved: unknown;
          await act(async () => {
            saved = await (desktopFormProps!.onSubmit as (data: unknown) => Promise<unknown>)(data);
          });
          return saved;
        };

        expect(await desktopSubmit(coffee)).toBe(false);
        expect(await desktopSubmit(coffee)).toBe(31);

        expect(sentKeys[1]).toBe(sentKeys[0]);
        expect(persisted).toHaveLength(1);
      });

      it("sends a new key when the user edits the sheet's entry after a lost response", async () => {
        render(<TransactionsPage />);
        await openSheet();
        expect(await submit(coffee)).toBe(false);

        act(() => (mobileFormProps!.onEdit as (() => void) | undefined)?.());
        expect(await submit(coffee)).toBe(32);
        expect(sentKeys[1]).not.toBe(sentKeys[0]);
        expect(persisted).toHaveLength(2);
      });
    });

    it("closes when the create succeeds", async () => {
      stubCreate(() => ({ ok: true, json: async () => makeTransaction({ id: 31 }) }) as Response);
      // The page scrolls the register to the top after a create. jsdom has
      // no scrollTo on an element.
      const original = Element.prototype.scrollTo;
      Element.prototype.scrollTo = vi.fn();
      try {
        expect(await openSheetAndSave()).toBe(31);
        expect(sheet().dataset.open).toBe("false");
      } finally {
        Element.prototype.scrollTo = original;
      }
    });
  });
  describe("balance chart", () => {
    const checking = apiAccount({
      id: 3,
      name: "Checking",
      type: "asset",
      subtype: "bank",
      parentId: null,
      isFavorite: false,
      isInvestmentCash: false,
      icon: null,
      balance: 0,
    });

    function stubFetch() {
      const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url.startsWith("/api/b/1/accounts")) {
          return { ok: true, json: async () => [...accountsPayload, checking] } as Response;
        }
        if (url.startsWith("/api/b/1/transactions")) {
          return { ok: true, json: async () => transactionsPayload } as Response;
        }
        const standard = standardFetchResponse(url);
        if (standard) return standard;
        throw new Error(`Unexpected fetch url: ${url}`);
      });
      vi.stubGlobal("fetch", fetchMock);
    }

    it("shows the chart for one selected account that is not an investment account", async () => {
      searchParamsValue = new URLSearchParams("accountId=3");
      stubFetch();
      render(<TransactionsPage />);
      expect(await screen.findByTestId("account-balance-chart")).toBeInTheDocument();
      expect(balanceChartProps).toMatchObject({ bookId: "1", accountId: 3, accountType: "asset" });
      expect(typeof balanceChartProps?.refreshKey).toBe("number");
    });

    it("gives the chart a new refreshKey after a reconcile toggle", async () => {
      searchParamsValue = new URLSearchParams("accountId=3");
      const transaction = makeTransaction({ id: 9, isReconciled: false });
      const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input.toString();
        const method = (init?.method ?? "GET").toUpperCase();
        if (url === "/api/b/1/transactions/9" && method === "PUT") {
          return { ok: true, json: async () => ({ ...transaction, isReconciled: true }) } as Response;
        }
        if (url.startsWith("/api/b/1/accounts")) {
          return { ok: true, json: async () => [...accountsPayload, checking] } as Response;
        }
        if (url.startsWith("/api/b/1/transactions")) {
          return {
            ok: true,
            json: async () => ({ transactions: [transaction], startingBalance: 0, totalCount: 1 }),
          } as Response;
        }
        const standard = standardFetchResponse(url);
        if (standard) return standard;
        throw new Error(`Unexpected fetch url: ${url}`);
      });
      vi.stubGlobal("fetch", fetchMock);
      render(<TransactionsPage />);
      await screen.findByTestId("account-balance-chart");
      await waitFor(() => expect(transactionListProps?.onToggleReconciled).toBeTypeOf("function"));
      const before = balanceChartProps?.refreshKey as number;
      await act(async () => {
        await (transactionListProps!.onToggleReconciled as (id: number, reconciled: boolean) => Promise<void>)(9, true);
      });
      await waitFor(() => expect(balanceChartProps?.refreshKey).toBe(before + 1));
    });

    it("shows no chart for All Transactions", async () => {
      searchParamsValue = new URLSearchParams("");
      // An earlier test selected Checking. The register opens a remembered
      // active account when the URL names none, and this test is about the
      // view of all accounts.
      localStorage.removeItem("lastSelectedAccountId:1");
      stubFetch();
      render(<TransactionsPage />);
      await waitFor(() => expect(transactionListProps?.isLoading).toBe(false));
      expect(screen.getByRole("heading", { name: "All Transactions" })).toBeInTheDocument();
      expect(screen.queryByTestId("account-balance-chart")).not.toBeInTheDocument();
    });

    it("shows no chart for an investment account", async () => {
      searchParamsValue = new URLSearchParams("accountId=1");
      stubFetch();
      render(<TransactionsPage />);
      expect(await screen.findByRole("heading", { name: "Vanguard 401(k)" })).toBeInTheDocument();
      await waitFor(() => expect(transactionListProps?.isLoading).toBe(false));
      expect(screen.queryByTestId("account-balance-chart")).not.toBeInTheDocument();
    });
  });

  // The register keeps its scroll offset in sessionStorage when the view
  // goes, and scrolls back when the same view mounts again (Back).
  describe("saved register view", () => {
    const checking = apiAccount({
      id: 3, name: "Checking", type: "asset", subtype: "bank", parentId: null,
      isFavorite: false, isInvestmentCash: false, icon: null, balance: 0,
    });
    const rows = Array.from({ length: 66 }, (_, i) => makeTransaction({ id: i + 1, description: `Row ${i + 1}` }));

    beforeEach(() => {
      sessionStorage.clear();
      searchParamsValue = new URLSearchParams("accountId=3");
      vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url.startsWith("/api/b/1/accounts")) {
          return { ok: true, json: async () => [...accountsPayload, checking] } as Response;
        }
        if (url.startsWith("/api/b/1/transactions")) {
          return { ok: true, json: async () => ({ transactions: rows, startingBalance: 0, totalCount: rows.length }) } as Response;
        }
        const standard = standardFetchResponse(url);
        if (standard) return standard;
        throw new Error(`Unexpected fetch url: ${url}`);
      }));
    });
    afterEach(() => { sessionStorage.clear(); });

    /** The scroll container of the register, after the rows are on the screen. */
    async function shownRegister() {
      await waitFor(() => expect(transactionListProps?.transactions).toHaveLength(rows.length));
      const list = await screen.findByTestId("transaction-list");
      return list.parentElement!;
    }

    function savedScrollTop() {
      const key = Object.keys(sessionStorage).find((name) => name.startsWith("registerView:"));
      return key ? (JSON.parse(sessionStorage.getItem(key)!) as { scrollTop: number }).scrollTop : null;
    }

    it("scrolls back after Back, also when a frame comes before the rows render", async () => {
      // A browser can run the next animation frame before React commits the
      // snapshot. Here each frame comes at once, before that commit.
      vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
        queueMicrotask(() => callback(performance.now()));
        return 1;
      });
      vi.stubGlobal("cancelAnimationFrame", () => {});
      const first = render(<TransactionsPage />);
      const register = await shownRegister();
      register.scrollTop = 600;
      fireEvent.scroll(register);
      first.unmount();
      expect(savedScrollTop()).toBe(600);

      render(<TransactionsPage />);
      const restored = await shownRegister();
      await waitFor(() => expect(restored.scrollTop).toBe(600));
    });

    it("waits for the role gate before restoring a saved register", async () => {
      const first = render(<TransactionsPage />);
      const register = await shownRegister();
      register.scrollTop = 600;
      fireEvent.scroll(register);
      first.unmount();
      bookRoleValue.status = "loading";
      const restored = render(<TransactionsPage />);
      await act(async () => {});
      expect(screen.queryByTestId("transaction-list")).toBeNull();
      bookRoleValue.status = "ready";
      restored.rerender(<TransactionsPage />);
      expect((await shownRegister()).scrollTop).toBe(600);
    });

    it("saves the offset that the register shows when the page hides before the scroll event", async () => {
      render(<TransactionsPage />);
      const register = await shownRegister();
      // The browser sends the scroll event with the next frame. A navigation
      // can hide the page before that frame.
      register.scrollTop = 600;
      act(() => { window.dispatchEvent(new Event("pagehide")); });
      expect(savedScrollTop()).toBe(600);
    });
  });
});
