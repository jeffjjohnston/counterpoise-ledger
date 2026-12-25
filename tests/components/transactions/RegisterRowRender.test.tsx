import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { TransactionList } from "@/components/transactions/TransactionList";
import type { AccountWithBalance, TransactionWithSplits } from "@/types";

// Which rows render. Each transaction of this file has a note that is its own
// ID, and a row renders its NoteIndicator each time it renders, so the notes
// that the mock receives name the rows that rendered.
const rendered = vi.hoisted(() => ({ notes: [] as string[], listRenders: 0 }));
vi.mock("@/components/transactions/NoteIndicator", () => ({
  NoteIndicator: ({ notes }: { notes: string }) => {
    rendered.notes.push(notes);
    return null;
  },
}));
// The list calls the hook one time in each render.
vi.mock("@/hooks/useIsMobile", () => ({
  useIsMobile: () => {
    rendered.listRenders += 1;
    return false;
  },
}));

beforeEach(() => {
  rendered.notes = [];
  rendered.listRenders = 0;
});

function resetCounts() {
  rendered.notes = [];
  rendered.listRenders = 0;
}

const now = "2026-01-01T00:00:00.000Z";
const account = (id: number, name: string, type: "asset" | "expense") => ({
  id,
  bookId: 1,
  name,
  type,
  subtype: type === "asset" ? ("bank" as const) : null,
  parentId: null,
  isActive: true,
  isInvestmentCash: false,
  icon: null,
  isFavorite: false,
  createdAt: now,
  updatedAt: now,
});
const checking = account(1, "Checking", "asset");
const groceries = account(2, "Groceries", "expense");
const accounts: AccountWithBalance[] = [checking, groceries].map((a) => ({
  ...a,
  balance: 0,
  hasTransactions: true,
  children: [],
}));

// A purchase from Checking: `cents` out of Checking, into Groceries.
function purchase(id: number, date: string, cents: number): TransactionWithSplits {
  return {
    id,
    bookId: 1,
    date,
    description: "Purchase",
    checkNumber: null,
    notes: String(id),
    payeeId: null,
    isReconciled: false,
    isFloating: false,
    recurringRuleId: null,
    createdBy: null,
    updatedBy: null,
    createdAt: now,
    updatedAt: now,
    payee: null,
    investmentSplits: [],
    splits: [
      { id: id * 10 + 1, bookId: 1, transactionId: id, accountId: 1, amount: -cents, account: checking },
      { id: id * 10 + 2, bookId: 1, transactionId: id, accountId: 2, amount: cents, account: groceries },
    ],
  } as TransactionWithSplits;
}

const handlers = {
  onEdit: vi.fn(),
  onToggleReconciled: vi.fn(),
  onMoveToNextBusinessDay: vi.fn(),
  onNavigateToAccount: vi.fn(),
};

function rowOf(id: number): HTMLElement {
  return document.querySelector<HTMLElement>(`tbody tr[data-row-id="${id}"]`)!;
}

describe("register row rendering", () => {
  const transactions = [
    purchase(1, "2024-01-01", 1000),
    purchase(2, "2024-01-02", 2000),
    purchase(3, "2024-01-03", 3000),
  ];

  function renderList(rows: TransactionWithSplits[] = transactions) {
    return render(
      <TransactionList transactions={rows} accounts={accounts} selectedAccountId={1} {...handlers} />
    );
  }

  it("renders every row one time when it mounts", () => {
    renderList();
    expect([...rendered.notes].sort()).toEqual(["1", "2", "3"]);
  });

  it("renders no row when the ⋯ trigger opens the menu and Escape closes it", () => {
    renderList();
    const triggers = screen.getAllByRole("button", { name: /^Actions for / });
    resetCounts();

    fireEvent.click(triggers[1]);
    expect(screen.getByRole("menu", { name: "Transaction actions" })).toBeInTheDocument();
    expect(rendered.notes).toEqual([]);
    expect(rendered.listRenders).toBe(0);

    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(rendered.notes).toEqual([]);
  });

  it("renders no row when a right-click opens the menu", () => {
    renderList();
    resetCounts();

    fireEvent.contextMenu(rowOf(2));
    expect(screen.getByRole("menu", { name: "Transaction actions" })).toBeInTheDocument();
    expect(rendered.notes).toEqual([]);
    expect(rendered.listRenders).toBe(0);
  });

  it("renders no row when Shift+F10 opens the menu, and the focus goes back to the row", () => {
    renderList();
    const row = rowOf(2);
    act(() => row.focus());
    resetCounts();

    fireEvent.keyDown(row, { key: "F10", shiftKey: true });
    expect(screen.getByRole("menu", { name: "Transaction actions" })).toBeInTheDocument();
    expect(rendered.notes).toEqual([]);

    fireEvent.keyDown(document, { key: "Escape" });
    expect(document.activeElement).toBe(row);
    expect(rendered.notes).toEqual([]);
  });

  it("renders only the two rows whose tab stop changes when the focus moves", () => {
    renderList();
    // The register lists the newest first: 3, 2, 1. Row 3 is the tab stop.
    const row3 = rowOf(3);
    act(() => row3.focus());
    resetCounts();

    fireEvent.keyDown(row3, { key: "ArrowDown" });
    expect(document.activeElement).toBe(rowOf(2));
    expect([...rendered.notes].sort()).toEqual(["2", "3"]);
  });

  it("renders only the changed row and the rows whose running balance changes", () => {
    const { rerender } = renderList();
    resetCounts();

    // Row 2 costs 25.00 in place of 20.00. The balances, oldest first, go
    // from -10.00, -30.00, -60.00 to -10.00, -35.00, -65.00: rows 2 and 3
    // change, row 1 does not.
    const changed = [transactions[0], purchase(2, "2024-01-02", 2500), transactions[2]];
    rerender(
      <TransactionList transactions={changed} accounts={accounts} selectedAccountId={1} {...handlers} />
    );
    expect([...rendered.notes].sort()).toEqual(["2", "3"]);
    expect(rowOf(1).textContent).toContain("10.00");
    expect(rowOf(2).textContent).toContain("35.00");
    expect(rowOf(3).textContent).toContain("65.00");
  });

  it("renders only the new rows when a load more appends older rows", () => {
    // The first page holds rows 2 and 3. Row 1 costs 10.00, so the balance
    // before row 2 is -10.00.
    const firstPage = [transactions[2], transactions[1]];
    const { rerender } = render(
      <TransactionList
        transactions={firstPage}
        accounts={accounts}
        selectedAccountId={1}
        startingBalance={-1000}
        {...handlers}
      />
    );
    resetCounts();

    // The next page brings row 1, and the balance before it is 0.
    rerender(
      <TransactionList
        transactions={[...firstPage, transactions[0]]}
        accounts={accounts}
        selectedAccountId={1}
        startingBalance={0}
        {...handlers}
      />
    );
    expect(rendered.notes).toEqual(["1"]);
    expect(rowOf(1).textContent).toContain("10.00");
    expect(rowOf(3).textContent).toContain("60.00");
  });
});
