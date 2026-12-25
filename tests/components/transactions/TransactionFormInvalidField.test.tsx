// A failed check of the entry keeps its toast, and also moves the focus to
// the field that failed and marks that field invalid until its next change.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { TransactionForm } from "@/components/transactions/TransactionForm";
import { ToastProvider } from "@/components/ui/ToastProvider";
import type { AccountWithBalance } from "@/types";

vi.mock("@/lib/navigation", async () =>
  (await import("@/tests/helpers/navigation")).mockNavigation({
    useParams: () => ({ bookId: "1" }),
    useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
    usePathname: () => "/b/1/transactions",
  })
);

const account = (id: number, name: string, type: string, subtype: string | null): AccountWithBalance => ({
  id,
  bookId: 1,
  name,
  type,
  subtype,
  parentId: null,
  isActive: true,
  isInvestmentCash: false,
  icon: null,
  isFavorite: false,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  balance: 0,
  hasTransactions: true,
}) as AccountWithBalance;

const accounts = [
  account(3, "Checking", "asset", "bank"),
  account(4, "Groceries", "expense", null),
  account(5, "Savings", "asset", "bank"),
];

const renderForm = (props: { fullLayout?: boolean } = {}) => {
  const onSubmit = vi.fn();
  render(
    <ToastProvider>
      <TransactionForm accounts={accounts} selectedAccountId={3} onSubmit={onSubmit} {...props} />
    </ToastProvider>
  );
  return onSubmit;
};

const submit = () =>
  fireEvent.submit(screen.getByRole("button", { name: /Add Transaction/ }).closest("form")!);

const pick = async (label: string, name: RegExp) => {
  fireEvent.focus(screen.getByLabelText(label));
  fireEvent.click(await screen.findByRole("option", { name }));
};

describe("TransactionForm: the field of a failed check", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => [] }) as Response));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  for (const fullLayout of [false, true]) {
    describe(fullLayout ? "full layout" : "quick-entry row", () => {
      it("focuses To and marks it invalid when To is empty, until To changes", async () => {
        const onSubmit = renderForm({ fullLayout });
        fireEvent.change(screen.getByLabelText("Amount"), { target: { value: "5" } });
        submit();

        expect(await screen.findByText("Please select both accounts")).toBeInTheDocument();
        expect(onSubmit).not.toHaveBeenCalled();
        const to = screen.getByLabelText("To Account");
        await waitFor(() => expect(document.activeElement).toBe(to));
        expect(to).toHaveAttribute("aria-invalid", "true");
        expect(screen.getByLabelText("From Account")).not.toHaveAttribute("aria-invalid");

        fireEvent.click(await screen.findByRole("option", { name: /Groceries/ }));
        expect(screen.getByLabelText("To Account")).not.toHaveAttribute("aria-invalid");
      });

      it("focuses Amount and marks it invalid for a wrong amount, until Amount changes", async () => {
        renderForm({ fullLayout });
        await pick("To Account", /Groceries/);
        fireEvent.change(screen.getByLabelText("Amount"), { target: { value: "12+" } });
        submit();

        expect(await screen.findByText("Please enter a valid amount")).toBeInTheDocument();
        const amount = screen.getByLabelText("Amount");
        await waitFor(() => expect(document.activeElement).toBe(amount));
        expect(amount).toHaveAttribute("aria-invalid", "true");

        fireEvent.change(amount, { target: { value: "12" } });
        expect(amount).not.toHaveAttribute("aria-invalid");
      });

      it("focuses the first amount of a journal entry that does not balance, until an amount changes", async () => {
        renderForm({ fullLayout });
        fireEvent.click(screen.getByRole("button", { name: "Journal" }));
        fireEvent.change(screen.getByLabelText("Debit, line 1"), { target: { value: "10" } });
        fireEvent.blur(screen.getByLabelText("Debit, line 1"));
        submit();

        expect(
          await screen.findByText("Transaction must be balanced (debits must equal credits)")
        ).toBeInTheDocument();
        const first = screen.getByLabelText("Debit, line 1");
        await waitFor(() => expect(document.activeElement).toBe(first));
        for (const field of screen.getAllByLabelText(/^(Debit|Credit), line \d+$/)) {
          expect(field).toHaveAttribute("aria-invalid", "true");
        }

        fireEvent.change(screen.getByLabelText("Credit, line 2"), { target: { value: "10" } });
        fireEvent.blur(screen.getByLabelText("Credit, line 2"));
        for (const field of screen.getAllByLabelText(/^(Debit|Credit), line \d+$/)) {
          expect(field).not.toHaveAttribute("aria-invalid");
        }
      });
    });
  }

  it("focuses the name of a new expense account when it is empty, until the name changes", async () => {
    renderForm();
    fireEvent.click(screen.getByRole("button", { name: "+ Acct" }));
    fireEvent.click(screen.getByRole("button", { name: "Create" }));

    expect(await screen.findByText("Please enter an expense name")).toBeInTheDocument();
    const name = screen.getByLabelText("New Expense Name");
    expect(document.activeElement).toBe(name);
    expect(name).toHaveAttribute("aria-invalid", "true");

    fireEvent.change(name, { target: { value: "Coffee" } });
    expect(name).not.toHaveAttribute("aria-invalid");
  });
});
