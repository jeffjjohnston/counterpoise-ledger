// The form reports each change that the user makes (onEdit). The register
// starts a new draft key on it, so that an entry that the user changes after
// a failed save is a new draft and not a retry (lib/idempotency-key.ts).
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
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

const accounts = [account(3, "Checking", "asset", "bank"), account(4, "Groceries", "expense", null)];

describe("TransactionForm onEdit", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => [] }) as Response));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const renderForm = (onSubmit: () => Promise<boolean> | void = vi.fn()) => {
    const onEdit = vi.fn();
    render(
      <ToastProvider>
        <TransactionForm accounts={accounts} selectedAccountId={3} onSubmit={onSubmit} onEdit={onEdit} />
      </ToastProvider>
    );
    return onEdit;
  };

  it("reports a typed change", () => {
    const onEdit = renderForm();
    fireEvent.change(screen.getByLabelText("Amount"), { target: { value: "5" } });
    expect(onEdit).toHaveBeenCalled();
  });

  it("reports an account picked from the list, which fires no input event", async () => {
    const onEdit = renderForm();
    fireEvent.focus(screen.getByLabelText("To Account"));
    const option = await screen.findByRole("option", { name: /Groceries/ });
    onEdit.mockClear();
    fireEvent.click(option);
    expect(onEdit).toHaveBeenCalled();
  });

  it("does not report a submit", async () => {
    const onSubmit = vi.fn(async () => false);
    const onEdit = renderForm(onSubmit);
    fireEvent.focus(screen.getByLabelText("To Account"));
    fireEvent.click(await screen.findByRole("option", { name: /Groceries/ }));
    fireEvent.change(screen.getByLabelText("Amount"), { target: { value: "5" } });
    onEdit.mockClear();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Add Transaction" }));
    });
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onEdit).not.toHaveBeenCalled();
  });
});
