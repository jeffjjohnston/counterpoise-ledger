import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ReconciliationModal } from "@/components/sync/ReconciliationModal";
import { KeyboardShortcutProvider } from "@/components/KeyboardShortcutProvider";
import { ToastProvider } from "@/components/ui/ToastProvider";
import { apiAccount, apiSplit, apiTransaction } from "@/tests/helpers/api-fixtures";
import type {
  AssignedSyncAccount,
  SyncMatchCandidate,
  SyncReconciliationItem,
} from "@/types";

vi.mock("@/lib/navigation", async () =>
  (await import("@/tests/helpers/navigation")).mockNavigation({
    useParams: () => ({ bookId: "1" }),
    useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
    usePathname: () => "/b/1/sync",
  })
);

const baseRow: AssignedSyncAccount = {
  plaidLinkId: 11,
  financialInstitution: "Chase",
  tokenId: 5,
  itemId: "item-1",
  plaidAccountId: "plaid-checking",
  plaidAccountName: "Chase Checking",
  plaidAccountMask: null,
  counterpoiseAccountId: 1,
  counterpoiseAccountName: "Checking",
  lastSyncedAt: null,
  lastError: null,
  pendingCount: 1,
  reviewCount: 0,
  isDemo: false,
};

function makeCandidate(
  overrides: Partial<SyncMatchCandidate> = {}
): SyncMatchCandidate {
  return {
    transactionId: 7,
    date: "2026-02-09",
    description: "Coffee",
    payeeName: "Blue Bottle",
    checkNumber: null,
    linkedSplitAmount: -1234,
    expectedAmount: -1234,
    amountDelta: 0,
    dayDelta: 0,
    counterpartAccountNames: ["Groceries"],
    splitCount: 2,
    isInvestment: false,
    score: 10,
    scoreTags: [],
    alreadyLinked: false,
    ...overrides,
  };
}

function makeItem(
  overrides: Partial<SyncReconciliationItem> = {}
): SyncReconciliationItem {
  return {
    id: 99,
    plaidAccountLinkId: 11,
    plaidTransactionId: "plaid-txn-1",
    date: "2026-02-09",
    authorizedDate: null,
    amountCents: 1234,
    name: "BLUE BOTTLE",
    merchantName: "Blue Bottle",
    originalDescription: "BLUE BOTTLE CAFE",
    resolutionStatus: "pending",
    reviewReason: null,
    matchedTransactionId: null,
    linkedAccountId: null,
    pending: false,
    firstSeenAt: "2026-02-09T00:00:00.000Z",
    lastSeenAt: "2026-02-09T00:00:00.000Z",
    candidates: [],
    suggestedCounterAccountId: 2,
    reviewChanges: [],
  ...overrides,
  };
}

// Stubs global.fetch for the reconciliation queue GET and, optionally, the
// resolve-action POST. One fixture, shared by every test in this file —
// tests that only read the rendered queue omit onPost; tests that click a
// button or fire a keyboard shortcut pass one to see what got sent.
function stubQueueList(
  items: SyncReconciliationItem[],
  onPost?: (body: unknown) => Promise<Response> | Response,
  typesafeTarget?: number,
  transactions: Record<number, unknown> = {}
) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();

    const transaction = /^\/api\/b\/1\/transactions\/(\d+)$/.exec(url);
    if (transaction && transactions[Number(transaction[1])]) {
      return new Response(JSON.stringify(transactions[Number(transaction[1])]));
    }

    if (url.endsWith("/settings/typesafe")) return new Response(JSON.stringify({ enabled: typesafeTarget !== undefined, configured: true, revision: 1 }));
    if (url.endsWith("/reconcile/suggestion")) return new Response(JSON.stringify({ status: "ready", evaluationId: 123, transactionId: typesafeTarget, revision: 1 }));

    if (url === "/api/b/1/accounts?includeInactive=true") {
      return { ok: true, json: async () => [] } as Response;
    }

    if (
      url === "/api/b/1/sync/reconcile?limit=25&offset=0&linkId=11" &&
      (!init || init.method === "GET")
    ) {
      return {
        ok: true,
        json: async () => ({
          items,
          totalCount: items.length,
          offset: 0,
          limit: 25,
          hasMore: false,
        }),
      } as Response;
    }

    if (url === "/api/b/1/sync/accounts/11/reconcile" && init?.method === "POST" && onPost) {
      return onPost(JSON.parse((init.body as string) || "{}"));
    }

    throw new Error(`Unexpected fetch url: ${url}`);
  });

  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

// A single-item queue is the common case — thin wrapper over stubQueueList.
function stubQueueFetch(
  item: SyncReconciliationItem,
  onPost?: (body: unknown) => Promise<Response> | Response
) {
  return stubQueueList([item], onPost);
}

/**
 * Drain React's pending passive effects.
 *
 * The single mechanism the disclosure tests and the keyboard tests both
 * depend on, named once so the two guards below actually guard it.
 */
const flushEffects = () => act(async () => {});

/**
 * Resolve on the DOM mutation itself -- the same signal `findBy*` watches,
 * without the `setTimeout(0)` grace period RTL happens to await afterwards.
 * A MutationObserver callback is a microtask and React's passive-effect
 * flush is a task, so this lands in the gap every time rather than once in a
 * hundred loaded CI runs.
 */
function onceRendered(testId: string) {
  return new Promise<void>((resolve) => {
    const selector = `[data-testid="${testId}"]`;
    if (document.querySelector(selector)) return resolve();
    const observer = new MutationObserver(() => {
      if (!document.querySelector(selector)) return;
      observer.disconnect();
      resolve();
    });
    observer.observe(document.body, { childList: true, subtree: true });
  });
}

/** POST bodies sent to the reconcile route, in order. */
function reconcilePosts(fetchMock: ReturnType<typeof vi.fn>) {
  return fetchMock.mock.calls
    .filter(
      ([url, init]) =>
        String(url).includes("/sync/accounts/") &&
        String(url).endsWith("/reconcile") &&
        (init as RequestInit | undefined)?.method === "POST"
    )
    .map(([, init]) => JSON.parse(String((init as RequestInit).body)));
}

describe("ReconciliationModal", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("shows a failed queue load as an alert", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url.includes("/sync/reconcile?")) {
          return { ok: false, status: 500, json: async () => ({ error: "Queue is not available" }) } as Response;
        }
        return { ok: true, json: async () => [] } as Response;
      })
    );

    render(<ReconciliationModal isOpen links={[baseRow]} initialLinkId={11} onClose={vi.fn()} />);

    expect(await screen.findByRole("alert")).toHaveTextContent("Queue is not available");
  });

  it("defaults payee from plaid transaction and sends edited payee in create action", async () => {
    const row: AssignedSyncAccount = {
      plaidLinkId: 11,
      financialInstitution: "Chase",
      tokenId: 5,
      itemId: "item-1",
      plaidAccountId: "plaid-checking",
      plaidAccountName: "Chase Checking",
      plaidAccountMask: null,
      counterpoiseAccountId: 1,
      counterpoiseAccountName: "Checking",
      lastSyncedAt: null,
      lastError: null,
      pendingCount: 1,
      reviewCount: 0,
      isDemo: false,
    };

    const item: SyncReconciliationItem = {
      id: 99,
      plaidAccountLinkId: 11,
      plaidTransactionId: "plaid-txn-1",
      date: "2026-02-09",
      authorizedDate: null,
      amountCents: 1234,
      name: "BLUE BOTTLE",
      merchantName: "Blue Bottle",
      originalDescription: "BLUE BOTTLE CAFE",
      resolutionStatus: "pending",
      reviewReason: null,
      matchedTransactionId: null,
      linkedAccountId: null,
      pending: false,
      firstSeenAt: "2026-02-09T00:00:00.000Z",
      lastSeenAt: "2026-02-09T00:00:00.000Z",
      candidates: [],
      suggestedCounterAccountId: 2,
      reviewChanges: [],
    };

    const postSpy = vi.fn();

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();

      if (url === "/api/b/1/accounts?includeInactive=true") {
        return {
          ok: true,
          json: async () => [
            apiAccount({ id: 1, name: "Checking", subtype: "bank" }),
            apiAccount({ id: 2, name: "Groceries", type: "expense" }),
          ],
        } as Response;
      }

      if (
        url === "/api/b/1/sync/reconcile?limit=25&offset=0&linkId=11" &&
        (!init || init.method === "GET")
      ) {
        return {
          ok: true,
          json: async () => ({
            items: [item],
            totalCount: 1,
            offset: 0,
            limit: 25,
            hasMore: false,
          }),
        } as Response;
      }

      if (url === "/api/b/1/sync/accounts/11/reconcile" && init?.method === "POST") {
        postSpy(JSON.parse((init.body as string) || "{}"));
        return {
          ok: true,
          json: async () => ({
            ...item,
            resolutionStatus: "created",
            matchedTransactionId: 100,
          }),
        } as Response;
      }

      throw new Error(`Unexpected fetch url: ${url}`);
    });

    vi.stubGlobal("fetch", fetchMock);

    render(
      <ReconciliationModal
        isOpen
        links={[row]} initialLinkId={row.plaidLinkId}
        onClose={vi.fn()}
      />
    );

    const payeeInput = await screen.findByLabelText("Payee");
    await waitFor(() => {
      expect(payeeInput).toHaveValue("Blue Bottle");
    });

    await flushEffects();
    fireEvent.change(payeeInput, { target: { value: "Coffee Shop" } });

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Create" })).toBeEnabled();
    });

    fireEvent.click(screen.getByRole("button", { name: "Create" }));

    await waitFor(() => {
      expect(postSpy).toHaveBeenCalledTimes(1);
    });

    expect(postSpy.mock.calls[0][0]).toMatchObject({
      action: "create",
      reconciliationId: 99,
      counterAccountId: 2,
      payeeName: "Coffee Shop",
    });
  });

  it("explains why Match is disabled for an already-linked candidate", async () => {
    const item = makeItem({
      candidates: [makeCandidate({ alreadyLinked: true })],
    });
    stubQueueFetch(item);

    render(<ReconciliationModal isOpen links={[baseRow]} initialLinkId={11} onClose={vi.fn()} />);

    // The sole candidate is promoted into the decision block, where the
    // explanation lives in the button's title tooltip rather than a
    // separate paragraph (that paragraph is still used for candidates
    // folded into the "other candidates" disclosure).
    const matchButton = await screen.findByRole("button", { name: "Match" });
    expect(matchButton).toBeDisabled();
    expect(matchButton).toHaveAttribute(
      "title",
      "Already matched to another synced transaction"
    );
  });

  // Two equal bank rows (two equal charges on one day) get the
  // same candidates. After the first row links transaction 7, the second row
  // must not offer 7 again: the server refuses that link.
  it("does not offer a transaction that another row on the link has just matched", async () => {
    const candidates = [
      makeCandidate({ transactionId: 7, score: 155 }),
      makeCandidate({ transactionId: 8, score: 150 }),
    ];
    const first = makeItem({ id: 1, plaidTransactionId: "plaid-1", candidates });
    const second = makeItem({ id: 2, plaidTransactionId: "plaid-2", candidates });
    const fetchMock = stubQueueList([first, second], (body) => {
      const { reconciliationId, transactionId } = body as { reconciliationId: number; transactionId: number };
      const row = reconciliationId === 1 ? first : second;
      return new Response(
        JSON.stringify({ ...row, resolutionStatus: "matched", matchedTransactionId: transactionId })
      );
    });

    render(<ReconciliationModal isOpen links={[baseRow]} initialLinkId={11} onClose={vi.fn()} />);
    await screen.findByTestId("queue-item-1");
    await flushEffects();

    fireEvent.click(screen.getByRole("button", { name: "Match" }));
    await waitFor(() => expect(screen.queryByTestId("queue-item-1")).not.toBeInTheDocument());
    await flushEffects();

    fireEvent.click(screen.getByRole("button", { name: "Match" }));
    await waitFor(() => expect(reconcilePosts(fetchMock)).toHaveLength(2));
    expect(reconcilePosts(fetchMock).map((post) => post.transactionId)).toEqual([7, 8]);
  });

  it("shows in-flight feedback on the Match button while submitting", async () => {
    const item = makeItem({
      candidates: [makeCandidate({ alreadyLinked: false })],
    });

    let resolvePost: (() => void) | undefined;
    stubQueueFetch(item, () => {
      return new Promise<Response>((resolve) => {
        resolvePost = () =>
          resolve({
            ok: true,
            json: async () => ({
              ...item,
              resolutionStatus: "matched",
              matchedTransactionId: 7,
            }),
          } as Response);
      });
    });

    render(<ReconciliationModal isOpen links={[baseRow]} initialLinkId={11} onClose={vi.fn()} />);

    const matchButton = await screen.findByRole("button", { name: "Match" });
    await flushEffects();
    fireEvent.click(matchButton);

    expect(
      await screen.findByRole("button", { name: "Matching…" })
    ).toBeInTheDocument();

    resolvePost?.();
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: "Matching…" })).not.toBeInTheDocument();
    });
  });

  it("shows in-flight feedback on the Match & Update button that was clicked", async () => {
    // The decision block carries its own Match & Update branch when
    // candidates[0] has the delta (see the dedicated regression test below);
    // this test instead exercises the same branch on a folded candidate, in
    // the "other candidates" disclosure, by putting the delta second.
    const item = makeItem({
      candidates: [
        makeCandidate({ transactionId: 6, alreadyLinked: false }),
        makeCandidate({
          transactionId: 7,
          alreadyLinked: false,
          amountDelta: 100,
          splitCount: 2,
        }),
      ],
    });

    let resolvePost: (() => void) | undefined;
    stubQueueFetch(item, () => {
      return new Promise<Response>((resolve) => {
        resolvePost = () =>
          resolve({
            ok: true,
            json: async () => ({
              ...item,
              resolutionStatus: "matched",
              matchedTransactionId: 7,
            }),
          } as Response);
      });
    });

    render(<ReconciliationModal isOpen links={[baseRow]} initialLinkId={11} onClose={vi.fn()} />);

    // Settle the fold before touching it -- see the guard test below for why
    // clicking straight off a findBy* can be undone by an effect that has
    // not run yet.
    const disclosure = await screen.findByRole("button", {
      name: /1 other candidate/i,
    });
    await flushEffects();
    fireEvent.click(disclosure);
    expect(disclosure).toHaveAttribute("aria-expanded", "true");

    const updateButton = await screen.findByRole("button", { name: /^Match & Update/ });
    fireEvent.click(updateButton);

    // The clicked button shows the in-flight label; the plain Match buttons do not.
    expect(
      await screen.findByRole("button", { name: "Matching…" })
    ).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Match" }).length).toBeGreaterThan(0);
    expect(
      screen.queryByRole("button", { name: /^Match & Update/ })
    ).not.toBeInTheDocument();

    resolvePost?.();
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: "Matching…" })).not.toBeInTheDocument();
    });
  });

  it("reaches Match & Update directly when the best candidate itself carries the delta", async () => {
    // Regression: candidates[0] is the ONLY candidate and has a non-zero
    // amountDelta with splitCount 2. otherCandidates is empty, so the "other
    // candidates" disclosure never renders -- if the decision block did not
    // carry its own Match & Update branch, this action would be entirely
    // unreachable, not just buried a click deeper. A plain `match` here
    // would reconcile the transaction without correcting its amount to the
    // bank's figure (see rust-api/server/src/routes/reconcile.rs), which is a correctness bug
    // in a double-entry ledger.
    const item = makeItem({
      candidates: [
        makeCandidate({ transactionId: 42, amountDelta: 250, splitCount: 2 }),
      ],
    });

    const postSpy = vi.fn();
    stubQueueFetch(item, (body) => {
      postSpy(body);
      return {
        ok: true,
        json: async () => ({
          ...item,
          resolutionStatus: "matched",
          matchedTransactionId: 42,
        }),
      } as Response;
    });

    render(<ReconciliationModal isOpen links={[baseRow]} initialLinkId={11} onClose={vi.fn()} />);

    // No disclosure to open first -- the only candidate is the decision
    // block itself.
    const best = await screen.findByTestId("best-match");
    // A link always joins equal amounts: a plain Match is not offered.
    expect(within(best).queryByRole("button", { name: "Match" })).toBeNull();
    const updateButton = within(best).getByRole("button", { name: /^Match & Update/ });
    expect(updateButton).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /other candidate/i })).toBeNull();

    await flushEffects();
    fireEvent.click(updateButton);

    await waitFor(() => {
      expect(postSpy).toHaveBeenCalledTimes(1);
    });
    expect(postSpy.mock.calls[0][0]).toMatchObject({
      action: "match_update_amount",
      transactionId: 42,
    });
  });

  it("sends the amount update for Enter when the best candidate's amount differs", async () => {
    const item = makeItem({
      candidates: [makeCandidate({ transactionId: 42, amountDelta: 3, splitCount: 2 })],
    });
    const postSpy = vi.fn();
    stubQueueFetch(item, (body) => {
      postSpy(body);
      return { ok: true, json: async () => ({ ...item, resolutionStatus: "matched", matchedTransactionId: 42 }) } as Response;
    });
    render(
      <KeyboardShortcutProvider>
        <ReconciliationModal isOpen links={[baseRow]} initialLinkId={11} onClose={vi.fn()} />
      </KeyboardShortcutProvider>
    );
    await screen.findByTestId("best-match");
    await flushEffects();
    fireEvent.keyDown(document, { key: "Enter" });
    await waitFor(() => expect(postSpy).toHaveBeenCalledTimes(1));
    expect(postSpy.mock.calls[0][0]).toMatchObject({ action: "match_update_amount", transactionId: 42 });
  });

  it("offers no match when the amounts differ on a transaction with more than 2 splits", async () => {
    const item = makeItem({
      candidates: [makeCandidate({ transactionId: 42, amountDelta: 3, splitCount: 3 })],
    });
    const postSpy = vi.fn();
    stubQueueFetch(item, (body) => {
      postSpy(body);
      return { ok: true, json: async () => item } as Response;
    });
    render(
      <KeyboardShortcutProvider>
        <ReconciliationModal isOpen links={[baseRow]} initialLinkId={11} onClose={vi.fn()} />
      </KeyboardShortcutProvider>
    );
    const best = await screen.findByTestId("best-match");
    const match = within(best).getByRole("button", { name: "Match" });
    expect(match).toBeDisabled();
    expect(match).toHaveAttribute("title", expect.stringContaining("Change the splits to the bank amount"));
    expect(within(best).queryByRole("button", { name: /Match & Update/ })).toBeNull();
    await flushEffects();
    fireEvent.keyDown(document, { key: "Enter" });
    await flushEffects();
    expect(postSpy).not.toHaveBeenCalled();
  });

  // The server refuses an amount update on an investment transaction, even
  // with 2 splits.
  it("offers no match when the amounts differ on an investment transaction", async () => {
    const item = makeItem({
      candidates: [makeCandidate({ transactionId: 42, amountDelta: 3, splitCount: 2, isInvestment: true })],
    });
    const postSpy = vi.fn();
    stubQueueFetch(item, (body) => {
      postSpy(body);
      return { ok: true, json: async () => item } as Response;
    });
    render(
      <KeyboardShortcutProvider>
        <ReconciliationModal isOpen links={[baseRow]} initialLinkId={11} onClose={vi.fn()} />
      </KeyboardShortcutProvider>
    );
    const best = await screen.findByTestId("best-match");
    const match = within(best).getByRole("button", { name: "Match" });
    expect(match).toBeDisabled();
    expect(match).toHaveAttribute("title", expect.stringContaining("investment transaction"));
    expect(within(best).queryByRole("button", { name: /Match & Update/ })).toBeNull();
    await flushEffects();
    fireEvent.keyDown(document, { key: "Enter" });
    await flushEffects();
    expect(postSpy).not.toHaveBeenCalled();
  });

  // The guard on flushEffects for the disclosures, the twin of the keyboard
  // guard at the end of this file.
  //
  // ReconciliationModal folds both disclosures shut from an effect keyed on
  // the selected item, and that effect first runs on the commit that paints
  // the queue. `findBy*` resolves off a MutationObserver watching that same
  // commit and then, by an accident of RTL's implementation, awaits a
  // setTimeout(0). That stray tick is usually long enough for React to flush
  // the fold. Usually. A loaded CI runner outran it on 2026-09-03 and the
  // Match & Update test above failed with the disclosure it had just clicked
  // open reading aria-expanded="false" -- the fold landing after the click,
  // undoing it, with no later cause to reopen it. The findBy that followed
  // then burned its whole 5s budget reporting a button nothing would draw.
  //
  // Waiting on the mutation alone removes the accident: a MutationObserver
  // callback is a microtask and React's flush is a task, so this reaches the
  // click before the fold every single time. Weaken flushEffects and this
  // test fails outright, rather than the test above flaking on some CI runner
  // a month from now.
  it("opens the other-candidates disclosure on a queue that has only just rendered", async () => {
    stubQueueFetch(
      makeItem({
        candidates: [
          makeCandidate({ transactionId: 6 }),
          makeCandidate({ transactionId: 7, amountDelta: 100, splitCount: 2 }),
        ],
      })
    );

    render(<ReconciliationModal isOpen links={[baseRow]} initialLinkId={11} onClose={vi.fn()} />);
    await onceRendered("best-match");
    await flushEffects();

    const disclosure = screen.getByRole("button", { name: /1 other candidate/i });
    fireEvent.click(disclosure);

    expect(disclosure).toHaveAttribute("aria-expanded", "true");
    expect(
      screen.getByRole("button", { name: /^Match & Update/ })
    ).toBeInTheDocument();
  });

  describe("queue semantics: tags, reason lines, and signed amounts", () => {
    const row = baseRow;

    // Item 1: an easy row — its top candidate carries the tags for an exact
    // match. Item 2: no candidates at all. Item 4: flagged by the bank, which
    // must win over whatever its candidates say.
    const items: SyncReconciliationItem[] = [
      makeItem({
        id: 1,
        amountCents: 4250,
        candidates: [
          makeCandidate({
            transactionId: 501,
            scoreTags: ["exact_amount", "same_day", "name_exact"],
          }),
        ],
      }),
      makeItem({ id: 2, amountCents: 500, candidates: [] }),
      makeItem({
        id: 4,
        amountCents: 900,
        reviewReason: "plaid_modified",
        candidates: [],
      }),
    ];

    beforeEach(() => {
      stubQueueList(items);
    });

    it("shows the reason a queue row is here, and reserves amber for bank changes", async () => {
      render(<ReconciliationModal isOpen links={[row]} initialLinkId={row.plaidLinkId} onClose={vi.fn()} />);
      const exact = await screen.findByTestId("queue-item-1");
      expect(exact).toHaveTextContent("exact match found");
      expect(exact.querySelector(".text-fg-warning")).toBeNull();

      const modified = screen.getByTestId("queue-item-4");
      expect(modified).toHaveTextContent("changed at the bank");
      expect(modified.querySelector(".text-fg-warning")).not.toBeNull();
    });

    it("shows a queue row with no candidates as having no match", async () => {
      render(<ReconciliationModal isOpen links={[row]} initialLinkId={row.plaidLinkId} onClose={vi.fn()} />);
      expect(await screen.findByTestId("queue-item-2")).toHaveTextContent("no match");
    });

    it("negates the Plaid amount so the queue shows what the ledger will record", async () => {
      // reconciliation item amountCents: 4250 (Plaid signs a charge positive)
      render(<ReconciliationModal isOpen links={[row]} initialLinkId={row.plaidLinkId} onClose={vi.fn()} />);
      // formatCurrency renders a true Unicode minus (U+2212), not an ASCII
      // hyphen — see lib/formatters.ts — so the expectation below uses it too.
      expect(await screen.findByTestId("queue-item-1")).toHaveTextContent("−$42.50");
    });

    it("labels the best match from the tags the server sent, not from a delta", async () => {
      render(<ReconciliationModal isOpen links={[row]} initialLinkId={row.plaidLinkId} onClose={vi.fn()} />);
      const best = await screen.findByTestId("best-match");
      expect(best).toHaveTextContent("exact amount");
      expect(best).toHaveTextContent("same day");
      expect(best).toHaveTextContent("same payee");
      expect(best).not.toHaveTextContent("delta $0.00");
    });
  });

  describe("decision block, disclosures, and pinned footer", () => {
    const row = baseRow;

    // Item 21: three candidates, so the top one is promoted and two fold
    // away. Item 22: no candidates at all, so Create must open on its own.
    // Item 23: linked, and changed by the bank, so Keep local and Unlink
    // must enable. Items 24 to 26 are the states where the server refuses
    // one of them or both (the transition table in guides/plaid-sync.md).
    const items: SyncReconciliationItem[] = [
      makeItem({
        id: 21,
        amountCents: 4250,
        candidates: [
          makeCandidate({
            transactionId: 601,
            payeeName: "Blue Bottle",
            scoreTags: ["exact_amount", "same_day"],
          }),
          makeCandidate({
            transactionId: 602,
            payeeName: null,
            description: "Grocery run",
            dayDelta: 2,
            amountDelta: 300,
          }),
          makeCandidate({
            transactionId: 603,
            payeeName: null,
            description: "Gas station",
            dayDelta: 5,
            amountDelta: 700,
          }),
        ],
      }),
      makeItem({ id: 22, amountCents: 500, candidates: [] }),
      makeItem({
        id: 23,
        amountCents: 900,
        resolutionStatus: "matched",
        matchedTransactionId: 701,
        reviewReason: "plaid_modified",
        candidates: [],
      }),
      makeItem({
        id: 24,
        resolutionStatus: "matched",
        matchedTransactionId: 702,
        reviewReason: "plaid_removed",
        candidates: [],
      }),
      makeItem({ id: 25, reviewReason: "plaid_removed", candidates: [] }),
      makeItem({ id: 26, reviewReason: "plaid_modified", candidates: [] }),
    ];

    beforeEach(() => {
      stubQueueList(items);
    });

    it("promotes the top candidate out of the list into one decision", async () => {
      render(<ReconciliationModal isOpen links={[row]} initialLinkId={row.plaidLinkId} onClose={vi.fn()} />);
      const best = await screen.findByTestId("best-match");
      expect(within(best).getByRole("button", { name: /^Match/ })).toBeInTheDocument();

      // the rest are folded away
      expect(screen.queryByText("Grocery run")).toBeNull();
      expect(screen.getByRole("button", { name: /2 other candidates/i })).toBeInTheDocument();
    });

    it("opens Create by default when there is nothing to match against", async () => {
      render(<ReconciliationModal isOpen links={[row]} initialLinkId={row.plaidLinkId} onClose={vi.fn()} />);
      const emptyRow = await screen.findByTestId("queue-item-22");
      await flushEffects();
      fireEvent.click(emptyRow);
      expect(await screen.findByLabelText(/Counter account/i)).toBeInTheDocument();
    });

    it("keeps the escape hatches in a footer, disabled when they do not apply", async () => {
      render(<ReconciliationModal isOpen links={[row]} initialLinkId={row.plaidLinkId} onClose={vi.fn()} />);
      const footer = await screen.findByTestId("resolve-footer");

      expect(within(footer).getByRole("button", { name: /Ignore/ })).toBeEnabled();
      expect(within(footer).getByRole("button", { name: /Keep local/ })).toBeDisabled();
      expect(within(footer).getByRole("button", { name: /Unlink/ })).toBeDisabled();
      expect(footer).toHaveTextContent(/rows the bank changed/i);
    });

    it("enables Keep local and Unlink on a row the bank changed", async () => {
      render(<ReconciliationModal isOpen links={[row]} initialLinkId={row.plaidLinkId} onClose={vi.fn()} />);
      const changedRow = await screen.findByTestId("queue-item-23");
      await flushEffects();
      fireEvent.click(changedRow);

      const footer = screen.getByTestId("resolve-footer");
      expect(within(footer).getByRole("button", { name: /Keep local/ })).toBeEnabled();
      expect(within(footer).getByRole("button", { name: /Unlink/ })).toBeEnabled();
    });

    // The server refuses Keep local on a row that the bank removed, and
    // Unlink on a row with no link. The buttons and the keys must not send
    // those decisions.
    it.each([
      { id: 24, state: "a linked row that the bank removed", keep: false, unlink: true },
      { id: 25, state: "a pending row that the bank removed", keep: false, unlink: false },
      { id: 26, state: "a changed row with no link", keep: true, unlink: false },
    ])("offers only the decisions that apply to $state", async ({ id, keep, unlink }) => {
      const posted: unknown[] = [];
      stubQueueList(items, (body) => {
        posted.push(body);
        return new Response(JSON.stringify(items.find((item) => item.id === id)));
      });
      render(
        <KeyboardShortcutProvider>
          <ReconciliationModal isOpen links={[row]} initialLinkId={row.plaidLinkId} onClose={vi.fn()} />
        </KeyboardShortcutProvider>
      );
      fireEvent.click(await screen.findByTestId(`queue-item-${id}`));
      await flushEffects();

      const footer = screen.getByTestId("resolve-footer");
      const keepButton = within(footer).getByRole("button", { name: /Keep local/ });
      const unlinkButton = within(footer).getByRole("button", { name: /Unlink/ });
      expect(keepButton.hasAttribute("disabled")).toBe(!keep);
      expect(unlinkButton.hasAttribute("disabled")).toBe(!unlink);
      expect(within(footer).getByRole("button", { name: /Ignore/ })).toBeEnabled();

      // The shortcut of a decision that does not apply sends nothing.
      if (!keep) fireEvent.keyDown(document, { key: "k" });
      if (!unlink) fireEvent.keyDown(document, { key: "u" });
      await flushEffects();
      expect(posted).toEqual([]);
    });
  });

  // The reload used to be fired from inside a setItems updater. Updaters must
  // be pure — React re-invokes them under StrictMode and may replay them while
  // rendering concurrently — so the reload has to happen after the state is
  // written, exactly once.
  it("reloads the queue once when resolving empties a page that has more", async () => {
    const first = makeItem({ id: 1, candidates: [] });
    const second = makeItem({ id: 2, candidates: [] });
    let queueGets = 0;

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();

      if (url === "/api/b/1/accounts?includeInactive=true") {
        return { ok: true, json: async () => [] } as Response;
      }

      if (
        url.startsWith("/api/b/1/sync/reconcile?") &&
        (!init || init.method === "GET")
      ) {
        queueGets += 1;
        const firstPage = queueGets === 1;
        return {
          ok: true,
          json: async () => ({
            items: firstPage ? [first] : [second],
            totalCount: 2,
            offset: 0,
            limit: 25,
            hasMore: firstPage,
          }),
        } as Response;
      }

      if (url === "/api/b/1/sync/accounts/11/reconcile" && init?.method === "POST") {
        return {
          ok: true,
          json: async () => ({ ...first, resolutionStatus: "ignored" }),
        } as Response;
      }

      throw new Error(`Unexpected fetch url: ${url}`);
    });

    vi.stubGlobal("fetch", fetchMock);

    render(<ReconciliationModal isOpen links={[baseRow]} initialLinkId={11} onClose={vi.fn()} />);
    await screen.findByTestId("queue-item-1");
    await flushEffects();
    expect(queueGets).toBe(1);

    fireEvent.click(
      within(screen.getByTestId("resolve-footer")).getByRole("button", { name: "Ignore" })
    );

    await screen.findByTestId("queue-item-2");
    expect(queueGets).toBe(2);
  });

  // One failed decision or "Load more" must not take the queue away: the
  // user would have to close the modal and open it again to go on.
  describe("a failure after the queue has loaded", () => {
    const queueResponse = (items: SyncReconciliationItem[], offset: number, hasMore: boolean) =>
      ({
        ok: true,
        json: async () => ({ items, totalCount: 3, offset, limit: 25, hasMore }),
      }) as Response;
    const failure = (status: number, message: string) =>
      ({ ok: false, status, json: async () => ({ error: message }) }) as Response;

    function stub(onPost: (body: { reconciliationId: number }) => Response, onMore?: () => Response) {
      const queueUrls: string[] = [];
      const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === "/api/b/1/accounts?includeInactive=true") {
          return { ok: true, json: async () => [] } as Response;
        }
        if (url.startsWith("/api/b/1/sync/reconcile?") && (!init || init.method === "GET")) {
          queueUrls.push(url);
          if (url.includes("offset=0")) {
            return queueResponse([makeItem({ id: 1, name: "FIRST" }), makeItem({ id: 2, name: "SECOND" })], 0, !!onMore);
          }
          return onMore!();
        }
        if (url === "/api/b/1/sync/accounts/11/reconcile" && init?.method === "POST") {
          return onPost(JSON.parse(String(init.body)));
        }
        throw new Error(`Unexpected fetch url: ${url}`);
      });
      vi.stubGlobal("fetch", fetchMock);
      return { fetchMock, queueUrls };
    }

    function renderModal() {
      return render(
        <ToastProvider>
          <ReconciliationModal isOpen links={[baseRow]} initialLinkId={11} onClose={vi.fn()} />
        </ToastProvider>
      );
    }

    const ignore = () =>
      fireEvent.click(within(screen.getByTestId("resolve-footer")).getByRole("button", { name: "Ignore" }));

    it("keeps the queue when a decision fails, and another row can still be resolved", async () => {
      const { fetchMock } = stub((body) =>
        body.reconciliationId === 1
          ? failure(500, "Database is busy")
          : ({ ok: true, json: async () => ({ ...makeItem({ id: 2 }), resolutionStatus: "ignored" }) } as Response)
      );
      renderModal();
      await screen.findByTestId("queue-item-1");
      await flushEffects();

      ignore();

      expect(await screen.findByText("Database is busy")).toBeInTheDocument();
      expect(screen.getByTestId("queue-item-1")).toBeInTheDocument();
      expect(screen.getByTestId("queue-item-2")).toBeInTheDocument();
      // The error screen of a failed first load, with its Close button, is not shown.
      expect(screen.queryByRole("button", { name: "Close" })).not.toBeInTheDocument();

      fireEvent.click(screen.getByTestId("queue-item-2"));
      await flushEffects();
      ignore();

      await waitFor(() => expect(screen.queryByTestId("queue-item-2")).not.toBeInTheDocument());
      expect(screen.getByTestId("queue-item-1")).toBeInTheDocument();
      expect(reconcilePosts(fetchMock).map((post) => post.reconciliationId)).toEqual([1, 2]);
    });

    it("loads the queue again when the server says the row was resolved elsewhere", async () => {
      const { queueUrls } = stub(() => failure(400, "This bank transaction is already resolved — unlink it first"));
      renderModal();
      await screen.findByTestId("queue-item-1");
      await flushEffects();

      ignore();

      expect(await screen.findByText("This bank transaction is already resolved — unlink it first")).toBeInTheDocument();
      await waitFor(() => expect(queueUrls).toHaveLength(2));
      expect(await screen.findByTestId("queue-item-1")).toBeInTheDocument();
    });

    it("keeps the loaded rows when Load more fails", async () => {
      stub(
        () => failure(500, "unused"),
        () => failure(500, "Queue is not available")
      );
      renderModal();
      await screen.findByTestId("queue-item-1");

      fireEvent.click(screen.getByRole("button", { name: "Load more" }));

      expect(await screen.findByText("Queue is not available")).toBeInTheDocument();
      expect(screen.getByTestId("queue-item-1")).toBeInTheDocument();
      expect(screen.getByTestId("queue-item-2")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Load more" })).toBeEnabled();
    });
  });

  // A row the bank changed can still be linked to a transaction. Create then
  // adds a second transaction, so Keep local is the main action and Create
  // asks first.
  describe("a changed row that is still linked", () => {
    const row = baseRow;
    const linked = makeItem({
      id: 31,
      amountCents: 880,
      reviewReason: "plaid_modified",
      resolutionStatus: "matched",
      matchedTransactionId: 701,
      candidates: [],
    });
    const transactions = {
      701: apiTransaction({
        id: 701,
        date: "2026-02-08",
        description: "D J*WSJ",
        payee: { id: 4, name: "Wall Street Journal" },
        splits: [
          apiSplit({ id: 1, transactionId: 701, accountId: 1, amount: -880, account: { name: "Checking" } }),
          apiSplit({ id: 2, transactionId: 701, accountId: 2, amount: 880, account: { name: "News", type: "expense" } }),
        ],
      }),
    };

    it("shows the linked transaction and makes Keep local the main action", async () => {
      stubQueueList([linked], undefined, undefined, transactions);
      render(<ReconciliationModal isOpen links={[row]} initialLinkId={row.plaidLinkId} onClose={vi.fn()} />);
      const box = await screen.findByTestId("linked-transaction");
      await waitFor(() => expect(box).toHaveTextContent("Wall Street Journal"));
      expect(box).toHaveTextContent("−$8.80");

      const keep = within(screen.getByTestId("resolve-footer")).getByRole("button", { name: /Keep local/ });
      expect(keep).toHaveClass("bg-accent");
    });

    // The linked transaction is not among the candidates, and the bank
    // amount is now different. The server refuses Keep for that link.
    it("disables Keep local when the linked total differs and the transaction is not a candidate", async () => {
      const changed = { ...linked, amountCents: 990 };
      stubQueueList([changed], undefined, undefined, transactions);
      render(<ReconciliationModal isOpen links={[row]} initialLinkId={row.plaidLinkId} onClose={vi.fn()} />);
      const box = await screen.findByTestId("linked-transaction");
      await waitFor(() => expect(box).toHaveTextContent("Wall Street Journal"));
      const keep = within(screen.getByTestId("resolve-footer")).getByRole("button", { name: /Keep local/ });
      expect(keep).toBeDisabled();
      expect(screen.getByText(/Change your transaction to the bank amount, or unlink/)).toBeInTheDocument();
    });

    // The bank account is now mapped to account 5. The link was made on
    // account 1, where its total is still the bank amount.
    it("compares a remapped link on the account that the link was made on", async () => {
      stubQueueList([{ ...linked, linkedAccountId: 1 }], undefined, undefined, transactions);
      render(<ReconciliationModal isOpen links={[{ ...row, counterpoiseAccountId: 5 }]} initialLinkId={row.plaidLinkId} onClose={vi.fn()} />);
      const box = await screen.findByTestId("linked-transaction");
      await waitFor(() => expect(box).toHaveTextContent("−$8.80"));
      const keep = within(screen.getByTestId("resolve-footer")).getByRole("button", { name: /Keep local/ });
      expect(keep).toBeEnabled();
    });

    it("asks before Create adds a second transaction", async () => {
      const posts: unknown[] = [];
      stubQueueList([linked], (body) => {
        posts.push(body);
        return new Response(JSON.stringify({ ...linked, reviewReason: null, resolutionStatus: "created", matchedTransactionId: 702 }));
      }, undefined, transactions);
      render(<ReconciliationModal isOpen links={[row]} initialLinkId={row.plaidLinkId} onClose={vi.fn()} />);
      await screen.findByTestId("linked-transaction");
      await flushEffects();
      await waitFor(() => expect(screen.getByRole("button", { name: "Create" })).toBeEnabled());

      fireEvent.click(screen.getByRole("button", { name: "Create" }));
      expect(await screen.findByText("Create a second transaction?")).toBeInTheDocument();
      expect(posts).toEqual([]);

      fireEvent.click(screen.getByRole("button", { name: "Create anyway" }));
      await waitFor(() => expect(posts).toHaveLength(1));
      expect(posts[0]).toMatchObject({ action: "create", reconciliationId: 31, counterAccountId: 2 });
    });

    it("ignores the queue keys while the confirmation is open", async () => {
      const posts: Array<{ action: string; reconciliationId: number }> = [];
      stubQueueList([linked, makeItem({ id: 33, candidates: [] })], (body) => {
        posts.push(body as { action: string; reconciliationId: number });
        return new Response(JSON.stringify({ ...linked, reviewReason: null, resolutionStatus: "created", matchedTransactionId: 702 }));
      }, undefined, transactions);
      render(
        <KeyboardShortcutProvider>
          <ReconciliationModal isOpen links={[row]} initialLinkId={row.plaidLinkId} onClose={vi.fn()} />
        </KeyboardShortcutProvider>
      );
      await screen.findByTestId("linked-transaction");
      await flushEffects();
      await waitFor(() => expect(screen.getByRole("button", { name: "Create" })).toBeEnabled());
      fireEvent.click(screen.getByRole("button", { name: "Create" }));
      await screen.findByText("Create a second transaction?");
      await flushEffects();

      // The selection must not move, and no key may resolve the row behind.
      fireEvent.keyDown(document, { key: "ArrowDown" });
      fireEvent.keyDown(document, { key: "i" });
      fireEvent.keyDown(document, { key: "k" });
      await flushEffects();
      expect(posts).toEqual([]);
      expect(screen.getByTestId("queue-item-31")).toHaveAttribute("aria-current", "true");

      fireEvent.click(screen.getByRole("button", { name: "Create anyway" }));
      await waitFor(() => expect(posts).toHaveLength(1));
      expect(posts[0]).toMatchObject({ action: "create", reconciliationId: 31 });
    });

    // The best candidate can be the transaction that the row is linked to.
    // Match there keeps the same link, so the button is Keep, and it sends
    // keep_local, which does not write to the transaction.
    const linkedCandidate = makeItem({
      ...linked,
      candidates: [makeCandidate({ transactionId: 701, payeeName: "Wall Street Journal", linkedSplitAmount: -880, expectedAmount: -880 })],
    });

    it("labels the linked candidate Keep and sends keep_local", async () => {
      const posts: unknown[] = [];
      stubQueueList([linkedCandidate], (body) => {
        posts.push(body);
        return new Response(JSON.stringify({ ...linkedCandidate, reviewReason: null }));
      }, undefined, transactions);
      render(<ReconciliationModal isOpen links={[row]} initialLinkId={row.plaidLinkId} onClose={vi.fn()} />);
      const best = await screen.findByTestId("best-match");
      expect(within(best).queryByRole("button", { name: "Match" })).toBeNull();
      expect(best).toHaveTextContent("linked now");
      expect(screen.getByTestId("linked-transaction")).toHaveTextContent(
        "Keep keeps this link. Match on another transaction, or Create, moves it."
      );

      fireEvent.click(within(best).getByRole("button", { name: "Keep" }));
      await waitFor(() => expect(posts).toHaveLength(1));
      expect(posts[0]).toEqual({ reconciliationId: 31, action: "keep_local" });
    });

    it("sends keep_local for Enter when the best candidate is the linked one", async () => {
      const posts: unknown[] = [];
      stubQueueList([linkedCandidate], (body) => {
        posts.push(body);
        return new Response(JSON.stringify({ ...linkedCandidate, reviewReason: null }));
      }, undefined, transactions);
      render(
        <KeyboardShortcutProvider>
          <ReconciliationModal isOpen links={[row]} initialLinkId={row.plaidLinkId} onClose={vi.fn()} />
        </KeyboardShortcutProvider>
      );
      await screen.findByTestId("best-match");
      await flushEffects();
      fireEvent.keyDown(document, { key: "Enter" });
      await waitFor(() => expect(posts).toHaveLength(1));
      expect(posts[0]).toEqual({ reconciliationId: 31, action: "keep_local" });
    });

    // When the bank amount differs, Keep would clear the flag and leave the
    // amounts apart, so Update (the same link, with the bank amount) leads.
    const amountChanged = makeItem({
      ...linked,
      candidates: [makeCandidate({ transactionId: 701, linkedSplitAmount: -800, expectedAmount: -880, amountDelta: 80, splitCount: 2 })],
    });

    it("leads with Update when the bank amount differs on the linked candidate", async () => {
      const posts: unknown[] = [];
      stubQueueList([amountChanged], (body) => {
        posts.push(body);
        return new Response(JSON.stringify({ ...amountChanged, reviewReason: null }));
      }, undefined, transactions);
      render(<ReconciliationModal isOpen links={[row]} initialLinkId={row.plaidLinkId} onClose={vi.fn()} />);
      const best = await screen.findByTestId("best-match");
      const buttons = within(best).getAllByRole("button").map((button) => button.textContent);
      // Keep cannot keep a link whose amounts are different.
      expect(buttons).toEqual(["Update to $8.80"]);
      const footerKeep = within(screen.getByTestId("resolve-footer")).getByRole("button", { name: /Keep local/ });
      expect(footerKeep).not.toHaveClass("bg-accent");
      expect(footerKeep).toBeDisabled();
      expect(screen.getByTestId("linked-transaction")).toHaveTextContent(
        "The bank amount is different. Update changes your amount to the bank amount and keeps this link."
      );

      fireEvent.click(within(best).getByRole("button", { name: "Update to $8.80" }));
      await waitFor(() => expect(posts).toHaveLength(1));
      expect(posts[0]).toEqual({ reconciliationId: 31, action: "match_update_amount", transactionId: 701 });
    });

    it("sends the amount update for Enter when the linked amount differs", async () => {
      const posts: unknown[] = [];
      stubQueueList([amountChanged], (body) => {
        posts.push(body);
        return new Response(JSON.stringify({ ...amountChanged, reviewReason: null }));
      }, undefined, transactions);
      render(
        <KeyboardShortcutProvider>
          <ReconciliationModal isOpen links={[row]} initialLinkId={row.plaidLinkId} onClose={vi.fn()} />
        </KeyboardShortcutProvider>
      );
      await screen.findByTestId("best-match");
      await flushEffects();
      fireEvent.keyDown(document, { key: "Enter" });
      await waitFor(() => expect(posts).toHaveLength(1));
      expect(posts[0]).toEqual({ reconciliationId: 31, action: "match_update_amount", transactionId: 701 });
    });

    it("keeps Match on a candidate that is not the linked one", async () => {
      const other = makeItem({ ...linked, candidates: [makeCandidate({ transactionId: 702 })] });
      stubQueueList([other], undefined, undefined, transactions);
      render(<ReconciliationModal isOpen links={[row]} initialLinkId={row.plaidLinkId} onClose={vi.fn()} />);
      const best = await screen.findByTestId("best-match");
      expect(within(best).getByRole("button", { name: "Match" })).toBeInTheDocument();
      expect(within(best).queryByRole("button", { name: "Keep" })).toBeNull();
      expect(best).not.toHaveTextContent("linked now");
      expect(screen.getByTestId("linked-transaction")).toHaveTextContent(
        "Keep local keeps this link. Match or Create moves it to another transaction."
      );
    });

    it("shows the fields that the bank changed", async () => {
      const changed = makeItem({
        ...linked,
        reviewChanges: [
          { field: "name", previous: "WSJ", incoming: "D J*WSJ" },
          { field: "amountCents", previous: 800, incoming: 880 },
          { field: "merchantName", previous: null, incoming: "D J" },
        ],
      });
      stubQueueList([changed], undefined, undefined, transactions);
      render(<ReconciliationModal isOpen links={[row]} initialLinkId={row.plaidLinkId} onClose={vi.fn()} />);
      const list = await screen.findByTestId("review-changes");
      expect(list).toHaveTextContent("NameWSJ → D J*WSJ");
      expect(list).toHaveTextContent("Amount−$8.00 → −$8.80");
      expect(list).toHaveTextContent("Merchantnone → D J");
    });

    it("does not show the linked box or ask on a row the bank did not change", async () => {
      const posts: unknown[] = [];
      stubQueueList([makeItem({ id: 32, candidates: [] })], (body) => {
        posts.push(body);
        return new Response(JSON.stringify(makeItem({ id: 32, resolutionStatus: "created", matchedTransactionId: 703 })));
      });
      render(<ReconciliationModal isOpen links={[row]} initialLinkId={row.plaidLinkId} onClose={vi.fn()} />);
      await screen.findByTestId("queue-item-32");
      await flushEffects();
      expect(screen.queryByTestId("linked-transaction")).toBeNull();
      await waitFor(() => expect(screen.getByRole("button", { name: "Create" })).toBeEnabled());
      fireEvent.click(screen.getByRole("button", { name: "Create" }));
      await waitFor(() => expect(posts).toHaveLength(1));
    });
  });

  describe("keyboard flow", () => {
    const row = baseRow;

    // The queue's own KeyboardShortcutProvider mock elsewhere in the suite
    // (see tests/app/transactions/page.test.tsx) is a no-op stub; these tests
    // need the real provider so a fired keydown actually reaches the modal's
    // registered shortcuts, the same way it does in the running app.
    function renderModal() {
      return render(
        <KeyboardShortcutProvider>
          <ReconciliationModal isOpen links={[row]} initialLinkId={row.plaidLinkId} onClose={vi.fn()} />
        </KeyboardShortcutProvider>
      );
    }

    /**
     * Render, then wait until the modal's keys are live -- not merely drawn.
     *
     * `findBy*` resolves off a MutationObserver watching the commit that
     * paints the queue. The keys arrive one step later: useRegisterShortcuts
     * installs them from a passive effect, which React flushes in a later
     * task. In that gap `recon-match` is still the registration from the
     * first render, whose action closes over a null `bestMatch` and returns
     * having done nothing -- so the provider matches Enter, calls
     * preventDefault(), and swallows it.
     *
     * A keydown is one-shot, so a `waitFor` after the swallowed key has no
     * cause left to observe and just burns its budget. Raising that timeout
     * fixes nothing. `act` drains the pending passive effects instead, so
     * every key below meets the shortcuts the rendered queue implies.
     */
    async function renderModalReady(anchorTestId: string) {
      const utils = renderModal();
      await screen.findByTestId(anchorTestId);
      await flushEffects();
      return utils;
    }

    it("moves through the queue with the arrow keys", async () => {
      const items = [
        makeItem({ id: 1, candidates: [makeCandidate({ transactionId: 101 })] }),
        makeItem({ id: 2, candidates: [] }),
      ];
      stubQueueList(items);

      await renderModalReady("queue-item-1");
      expect(screen.getByTestId("queue-item-1")).toHaveAttribute("aria-current", "true");

      fireEvent.keyDown(document, { key: "ArrowDown" });
      expect(screen.getByTestId("queue-item-2")).toHaveAttribute("aria-current", "true");

      fireEvent.keyDown(document, { key: "ArrowUp" });
      expect(screen.getByTestId("queue-item-1")).toHaveAttribute("aria-current", "true");
    });

    it("resolves the best match on Enter through the same path as the Match button", async () => {
      const item = makeItem({
        id: 1,
        candidates: [makeCandidate({ transactionId: 101 })],
      });
      const fetchMock = stubQueueList(
        [item],
        () =>
          ({
            ok: true,
            json: async () => ({
              ...item,
              resolutionStatus: "matched",
              matchedTransactionId: 101,
            }),
          }) as Response
      );

      await renderModalReady("best-match");

      fireEvent.keyDown(document, { key: "Enter" });

      await waitFor(() => expect(reconcilePosts(fetchMock)).toHaveLength(1));
      expect(reconcilePosts(fetchMock)[0]).toMatchObject({
        action: "match",
        transactionId: 101,
      });
    });

    it("does nothing on Enter when the selected row has no candidates", async () => {
      const items = [
        makeItem({ id: 1, candidates: [] }),
        makeItem({ id: 2, candidates: [] }),
      ];
      const fetchMock = stubQueueList(items);

      await renderModalReady("queue-item-2");

      fireEvent.keyDown(document, { key: "Enter" });
      await waitFor(() => expect(screen.getByTestId("queue-item-2")).toBeInTheDocument());
      expect(reconcilePosts(fetchMock)).toHaveLength(0);

      // "No POST" is also what a key that never reached the modal looks like,
      // so on its own the assertion above cannot fail. ArrowDown is the
      // control: it comes from the same registration as Enter, so a selection
      // that moves proves Enter was declined rather than dropped.
      fireEvent.keyDown(document, { key: "ArrowDown" });
      expect(screen.getByTestId("queue-item-2")).toHaveAttribute("aria-current", "true");
    });

    it("leaves Enter to the focused button instead of matching the best candidate", async () => {
      const item = makeItem({
        id: 1,
        candidates: [makeCandidate({ transactionId: 101 })],
      });
      const fetchMock = stubQueueList(
        [item],
        () =>
          ({
            ok: true,
            json: async () => ({ ...item, resolutionStatus: "ignored" }),
          }) as Response
      );

      await renderModalReady("best-match");

      // A keyboard user tabs to Ignore. Enter must activate Ignore, not the
      // Enter shortcut — matching a transaction nobody chose is a
      // data-correctness bug, not a stray keystroke.
      const ignore = within(screen.getByTestId("resolve-footer")).getByRole("button", {
        name: "Ignore",
      });
      ignore.focus();
      fireEvent.keyDown(ignore, { key: "Enter" });

      expect(reconcilePosts(fetchMock)).toHaveLength(0);

      // …and the button still works: its own activation is untouched.
      fireEvent.click(ignore);
      await waitFor(() => expect(reconcilePosts(fetchMock)).toHaveLength(1));
      expect(reconcilePosts(fetchMock)[0]).toMatchObject({ action: "ignore" });
    });

    it("ignores with I, and K does nothing on a row the bank did not change", async () => {
      const item = makeItem({
        id: 1,
        candidates: [makeCandidate({ transactionId: 101 })],
      });
      const fetchMock = stubQueueList(
        [item],
        () =>
          ({
            ok: true,
            json: async () => ({ ...item, resolutionStatus: "ignored" }),
          }) as Response
      );

      await renderModalReady("best-match");

      // K resolves keep_local, which the pinned footer only enables for a row
      // the bank flagged (reviewReason != null) -- this item has none, so K
      // must mirror the footer's disabled state and do nothing. The I below
      // is K's control: both come from one registration, so a POST from I
      // proves K was declined rather than dropped.
      fireEvent.keyDown(document, { key: "k" });
      expect(reconcilePosts(fetchMock)).toHaveLength(0);

      fireEvent.keyDown(document, { key: "i" });
      await waitFor(() => expect(reconcilePosts(fetchMock)).toHaveLength(1));
      expect(reconcilePosts(fetchMock)[0]).toMatchObject({ action: "ignore" });
    });

    it("keeps Enter on the deterministic best match after a different TypeSafe suggestion arrives", async () => {
      const item = makeItem({ candidates: [makeCandidate({ transactionId: 101 }), makeCandidate({ transactionId: 102, payeeName: "Other Cafe" })] });
      const fetchMock = stubQueueList([item], () => new Response(JSON.stringify({ ...item, resolutionStatus: "matched", matchedTransactionId: 101 })), 102);
      await renderModalReady("best-match");
      expect(await screen.findByRole("button", { name: "Match this transaction" })).toBeVisible();
      await flushEffects();
      expect(reconcilePosts(fetchMock)).toHaveLength(0);
      fireEvent.keyDown(document, { key: "Enter" });
      await waitFor(() => expect(reconcilePosts(fetchMock)).toHaveLength(1));
      expect(reconcilePosts(fetchMock)[0]).toMatchObject({ action: "match", transactionId: 101 });
    });

    // The guard on flushEffects. Every test above waits with findByTestId,
    // which resolves off a MutationObserver and then, by an accident of RTL's
    // implementation, awaits a setTimeout(0). That stray tick is usually long
    // enough for React to flush the passive effect that installs the modal's
    // keys. Usually. A loaded CI runner outran it once and the Enter test
    // failed with "expected [] to have a length of 1".
    //
    // Waiting on the mutation alone removes the accident: a MutationObserver
    // callback is a microtask, React's flush is a task, so this reaches the
    // keydown before the current shortcuts exist every single time. Weaken
    // flushEffects and this test fails outright, rather than one of the tests
    // above flaking on some CI runner a month from now.
    it("has the current shortcuts installed before a key is fired, on a queue that has only just rendered", async () => {
      const item = makeItem({
        id: 1,
        candidates: [makeCandidate({ transactionId: 101 })],
      });
      const fetchMock = stubQueueList(
        [item],
        () =>
          ({
            ok: true,
            json: async () => ({
              ...item,
              resolutionStatus: "matched",
              matchedTransactionId: 101,
            }),
          }) as Response
      );

      renderModal();
      await onceRendered("best-match");
      await flushEffects();

      fireEvent.keyDown(document, { key: "Enter" });

      await waitFor(() => expect(reconcilePosts(fetchMock)).toHaveLength(1));
      expect(reconcilePosts(fetchMock)[0]).toMatchObject({
        action: "match",
        transactionId: 101,
      });
    });
  });

  describe("all accounts in one list", () => {
    const cardRow: AssignedSyncAccount = {
      ...baseRow,
      plaidLinkId: 12,
      plaidAccountId: "plaid-card",
      plaidAccountName: "Sapphire",
      plaidAccountMask: "4321",
      counterpoiseAccountId: 3,
      counterpoiseAccountName: "Credit Card",
    };
    const links = [baseRow, cardRow];

    const checkingItem = makeItem({ id: 1, plaidAccountLinkId: 11, name: "CHECKING ROW" });
    const cardItem = makeItem({ id: 2, plaidAccountLinkId: 12, name: "CARD ROW" });

    // Answers the book-wide queue GET for each filter, and records each GET
    // URL and each resolve POST URL.
    function stubBookQueue() {
      const gets: string[] = [];
      const posts: string[] = [];
      const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input.toString();

        if (url.endsWith("/settings/typesafe")) {
          return new Response(JSON.stringify({ enabled: false, configured: true, revision: 1 }));
        }
        if (url === "/api/b/1/accounts?includeInactive=true") {
          return { ok: true, json: async () => [] } as Response;
        }
        if (url.startsWith("/api/b/1/sync/reconcile?")) {
          gets.push(url);
          const linkId = new URL(url, "http://localhost").searchParams.get("linkId");
          const items =
            linkId === "12" ? [cardItem] : linkId === "11" ? [checkingItem] : [cardItem, checkingItem];
          return {
            ok: true,
            json: async () => ({ items, totalCount: items.length, offset: 0, limit: 25, hasMore: false }),
          } as Response;
        }
        const post = url.match(/^\/api\/b\/1\/sync\/accounts\/(\d+)\/reconcile$/);
        if (post && init?.method === "POST") {
          posts.push(url);
          const body = JSON.parse(String(init.body));
          const item = [checkingItem, cardItem].find((each) => each.id === body.reconciliationId)!;
          return { ok: true, json: async () => ({ ...item, resolutionStatus: "ignored" }) } as Response;
        }
        throw new Error(`Unexpected fetch url: ${url}`);
      });
      vi.stubGlobal("fetch", fetchMock);
      return { gets, posts };
    }

    it("lists rows from every account, each tagged with its bank account", async () => {
      const { gets } = stubBookQueue();
      render(<ReconciliationModal isOpen links={links} initialLinkId={null} onClose={vi.fn()} />);

      expect(await screen.findByTestId("queue-item-account-2")).toHaveTextContent("Sapphire ••4321");
      expect(screen.getByTestId("queue-item-account-1")).toHaveTextContent("Chase Checking");
      expect(screen.getByRole("heading", { name: "Reconcile all accounts" })).toBeInTheDocument();
      expect(gets).toEqual(["/api/b/1/sync/reconcile?limit=25&offset=0"]);

      // The first row is selected; the detail names the ledger account it posts to.
      expect(screen.getByTestId("selected-account")).toHaveTextContent("Sapphire ••4321 → Credit Card");
    });

    it("sends a decision to the link of the selected row", async () => {
      const { posts } = stubBookQueue();
      render(<ReconciliationModal isOpen links={links} initialLinkId={null} onClose={vi.fn()} />);

      fireEvent.click(await screen.findByTestId("queue-item-1"));
      fireEvent.click(
        within(screen.getByTestId("resolve-footer")).getByRole("button", { name: "Ignore" })
      );
      await waitFor(() => expect(posts).toEqual(["/api/b/1/sync/accounts/11/reconcile"]));

      await waitFor(() => expect(screen.queryByTestId("queue-item-1")).toBeNull());
      fireEvent.click(
        within(screen.getByTestId("resolve-footer")).getByRole("button", { name: "Ignore" })
      );
      await waitFor(() =>
        expect(posts).toEqual([
          "/api/b/1/sync/accounts/11/reconcile",
          "/api/b/1/sync/accounts/12/reconcile",
        ])
      );
    });

    it("narrows to one account from the filter, and hides the account tags there", async () => {
      const { gets } = stubBookQueue();
      render(<ReconciliationModal isOpen links={links} initialLinkId={11} onClose={vi.fn()} />);

      await screen.findByTestId("queue-item-1");
      expect(screen.queryByTestId("queue-item-account-1")).toBeNull();
      expect(screen.getByRole("heading", { name: "Reconcile Chase Checking" })).toBeInTheDocument();

      fireEvent.change(screen.getByRole("combobox", { name: "Account" }), {
        target: { value: "12" },
      });
      await screen.findByTestId("queue-item-2");
      expect(screen.queryByTestId("queue-item-1")).toBeNull();

      fireEvent.change(screen.getByRole("combobox", { name: "Account" }), {
        target: { value: "" },
      });
      await screen.findByTestId("queue-item-account-1");

      expect(gets).toEqual([
        "/api/b/1/sync/reconcile?limit=25&offset=0&linkId=11",
        "/api/b/1/sync/reconcile?limit=25&offset=0&linkId=12",
        "/api/b/1/sync/reconcile?limit=25&offset=0",
      ]);
    });

    it("never paints a row that has candidates with Create open, when a new filter's list arrives", async () => {
      const matchable = makeItem({
        id: 3,
        plaidAccountLinkId: 12,
        candidates: [makeCandidate({ transactionId: 700 })],
      });
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: RequestInfo | URL) => {
          const url = typeof input === "string" ? input : input.toString();
          if (url.endsWith("/settings/typesafe")) {
            return new Response(JSON.stringify({ enabled: false, configured: true, revision: 1 }));
          }
          if (url === "/api/b/1/accounts?includeInactive=true") {
            return { ok: true, json: async () => [] } as Response;
          }
          if (url.startsWith("/api/b/1/sync/reconcile?")) {
            const items = url.endsWith("linkId=12") ? [matchable] : [checkingItem];
            return {
              ok: true,
              json: async () => ({ items, totalCount: 1, offset: 0, limit: 25, hasMore: false }),
            } as Response;
          }
          throw new Error(`Unexpected fetch url: ${url}`);
        })
      );

      render(<ReconciliationModal isOpen links={links} initialLinkId={11} onClose={vi.fn()} />);
      await screen.findByTestId("queue-item-1");

      const rendered = onceRendered("best-match");
      fireEvent.change(screen.getByRole("combobox", { name: "Account" }), {
        target: { value: "12" },
      });
      await rendered;

      // Read at the DOM mutation, before React runs passive effects.
      expect(screen.getByRole("button", { name: "Create new transaction" })).toHaveAttribute(
        "aria-expanded",
        "false"
      );
    });

    it("keeps a slow response for the previous filter out of the list", async () => {
      let releaseFirst: () => void = () => {};
      const firstGate = new Promise<void>((resolve) => {
        releaseFirst = resolve;
      });
      let getCount = 0;
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: RequestInfo | URL) => {
          const url = typeof input === "string" ? input : input.toString();
          if (url.endsWith("/settings/typesafe")) {
            return new Response(JSON.stringify({ enabled: false, configured: true, revision: 1 }));
          }
          if (url === "/api/b/1/accounts?includeInactive=true") {
            return { ok: true, json: async () => [] } as Response;
          }
          if (url.startsWith("/api/b/1/sync/reconcile?")) {
            getCount += 1;
            const items = getCount === 1 ? [checkingItem] : [cardItem];
            if (getCount === 1) await firstGate;
            return {
              ok: true,
              json: async () => ({ items, totalCount: 1, offset: 0, limit: 25, hasMore: false }),
            } as Response;
          }
          throw new Error(`Unexpected fetch url: ${url}`);
        })
      );

      render(<ReconciliationModal isOpen links={links} initialLinkId={11} onClose={vi.fn()} />);
      fireEvent.change(screen.getByRole("combobox", { name: "Account" }), {
        target: { value: "12" },
      });
      await screen.findByTestId("queue-item-2");

      releaseFirst();
      await flushEffects();
      expect(screen.queryByTestId("queue-item-1")).toBeNull();
      expect(screen.getByTestId("queue-item-2")).toBeInTheDocument();
    });
  });

  describe("TypeSafe proposal", () => {
    // Deliberately different from makeItem()'s own merchantName ("Blue
    // Bottle") and suggestedCounterAccountId (2, "Food:Dining"). The
    // selection effect already fills the Create form with those defaults, so
    // a proposal that reused them would leave the Edit test passing even if
    // onEdit did nothing.
    const proposal = {
      payee: { name: "Blue Bottle Coffee", payeeId: 9 },
      category: { accountId: 3, name: "Food:Coffee" },
    };

    function stubProposal() {
      const puts: unknown[] = [];
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = typeof input === "string" ? input : input.toString();
          if (url.endsWith("/settings/typesafe"))
            return new Response(
              JSON.stringify({ enabled: true, configured: true, revision: 1 }),
            );
          if (url.endsWith("/reconcile/suggestion")) {
            if (init?.method === "PUT") {
              puts.push(JSON.parse(String(init.body)));
              return new Response(
                JSON.stringify({ ...makeItem(), resolutionStatus: "created" }),
              );
            }
            if (init?.method === "PATCH") return new Response("{}");
            return new Response(
              JSON.stringify({
                status: "ready",
                evaluationId: 55,
                revision: 1,
                transactionId: null,
                proposal,
              }),
            );
          }
          if (url === "/api/b/1/accounts?includeInactive=true")
            return new Response(
              JSON.stringify([
                apiAccount({ id: 2, name: "Food:Dining", type: "expense" }),
                apiAccount({ id: 3, name: "Food:Coffee", type: "expense" }),
              ]),
            );
          if (url.startsWith("/api/b/1/sync/reconcile?"))
            return new Response(
              JSON.stringify({
                items: [makeItem()],
                totalCount: 1,
                offset: 0,
                limit: 25,
                hasMore: false,
              }),
            );
          if (url.startsWith("/api/b/1/payees?")) return new Response("[]");
          throw new Error(`Unexpected fetch url: ${url}`);
        }),
      );
      return puts;
    }

    it("creates the proposed transaction through the suggestion route", async () => {
      const puts = stubProposal();
      render(
        <ReconciliationModal isOpen links={[baseRow]} initialLinkId={11} onClose={vi.fn()} />,
      );
      fireEvent.click(await screen.findByRole("button", { name: "Create transaction" }));
      await waitFor(() =>
        expect(puts).toEqual([
          { evaluationId: 55, kind: "create", activeReviewMs: expect.any(Number) },
        ]),
      );
    });

    it("fills the Create form from the proposal on Edit", async () => {
      stubProposal();
      render(
        <ReconciliationModal isOpen links={[baseRow]} initialLinkId={11} onClose={vi.fn()} />,
      );
      const editButton = await screen.findByRole("button", { name: "Edit…" });

      // Before Edit is clicked, the Create form still holds the selection
      // effect's own defaults (from makeItem()'s merchantName and
      // suggestedCounterAccountId) -- not the proposal's values. Asserting
      // this first proves the later assertions are a change Edit caused,
      // not a coincidence of the defaults.
      expect(screen.getByLabelText("Payee")).toHaveValue("Blue Bottle");
      expect(screen.getByLabelText("Counter account")).toHaveValue("Food:Dining");

      fireEvent.click(editButton);

      expect(
        screen.getByRole("button", { name: "Create new transaction" }),
      ).toHaveAttribute("aria-expanded", "true");
      expect(screen.getByLabelText("Payee")).toHaveValue("Blue Bottle Coffee");
      expect(screen.getByLabelText("Counter account")).toHaveValue("Food:Coffee");
    });
  });
});
