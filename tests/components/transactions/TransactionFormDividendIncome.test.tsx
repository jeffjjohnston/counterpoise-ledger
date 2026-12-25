// A Dividend or a Dividend Reinvest fills in the book's dividend income
// account, not the first income account of the list. An income account that
// the user picked stays.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { TransactionForm } from "@/components/transactions/TransactionForm";
import { ToastProvider } from "@/components/ui/ToastProvider";
import { apiSecurity } from "@/tests/helpers/api-fixtures";
import type { AccountWithBalance } from "@/types";

vi.mock("@/lib/navigation", async () =>
  (await import("@/tests/helpers/navigation")).mockNavigation({
    useParams: () => ({ bookId: "1" }),
    useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
    usePathname: () => "/b/1/transactions",
  })
);

const account = (
  id: number,
  name: string,
  type: AccountWithBalance["type"],
  extra: Partial<AccountWithBalance> = {}
): AccountWithBalance => ({
  id,
  bookId: 1,
  name,
  type,
  subtype: null,
  parentId: null,
  isActive: true,
  isInvestmentCash: false,
  icon: null,
  isFavorite: false,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  balance: 0,
  hasTransactions: true,
  ...extra,
});

const brokerage = account(1, "Brokerage", "asset", { subtype: "investment" });
const cash = account(2, "Brokerage Cash", "asset", {
  subtype: "cash",
  parentId: 1,
  isInvestmentCash: true,
});
// The first income account of the list is not the dividend account.
const bonus = account(3, "Bonus", "income");
const investmentIncome = account(4, "Investment Income", "income");
const dividend = account(5, "Dividend", "income", { parentId: 4 });
const fees = account(6, "Investment Fees", "expense");
const accounts = [brokerage, cash, bonus, investmentIncome, dividend, fees];

describe("TransactionForm dividend income account", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    fetchMock.mockImplementation(async (url: string) => ({
      ok: true,
      // The securities list. The account holds no position.
      json: async () => (url.includes("/investments/positions") ? [] : [
        apiSecurity({ id: 10, name: "Acme Corp", symbol: "ACME", securityType: "stock" }),
      ]),
    }));
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const renderForm = () => {
    const onSubmit = vi.fn();
    render(
      <ToastProvider>
        <TransactionForm
          accounts={accounts}
          selectedAccountId={1}
          isInvestmentAccountSelected
          onSubmit={onSubmit}
        />
      </ToastProvider>
    );
    return { onSubmit };
  };

  const pickOption = async (label: string, text: string) => {
    fireEvent.focus(screen.getByLabelText(label));
    const option = await waitFor(() => {
      const found = screen.getAllByRole("option").find((o) => o.textContent?.includes(text));
      expect(found).toBeDefined();
      return found!;
    });
    fireEvent.click(option);
  };

  const enterInvestment = async () => {
    fireEvent.click(screen.getByRole("button", { name: "Investment" }));
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/b/1/securities",
        expect.objectContaining({ method: "GET" })
      )
    );
    await pickOption("Security", "ACME");
  };

  const chooseAction = (value: string) =>
    fireEvent.change(screen.getByLabelText("Action"), { target: { value } });

  const type = (label: string, value: string) =>
    fireEvent.change(screen.getByLabelText(label), { target: { value } });

  const submit = () =>
    fireEvent.submit(screen.getByRole("button", { name: "Add Transaction" }).closest("form")!);

  const incomeSplitAccountId = (onSubmit: ReturnType<typeof vi.fn>) => {
    expect(onSubmit).toHaveBeenCalledTimes(1);
    const splits = onSubmit.mock.calls[0][0].splits as Array<{ accountId: number; amount: number }>;
    return splits.find((split) => split.amount < 0 && split.accountId !== cash.id)?.accountId;
  };

  it("fills in the dividend account for a Dividend", async () => {
    const { onSubmit } = renderForm();
    await enterInvestment();
    chooseAction("dividend");
    type("Dividend Amount", "12.34");
    submit();
    expect(incomeSplitAccountId(onSubmit)).toBe(dividend.id);
  });

  it("fills in the dividend account for a Dividend Reinvest", async () => {
    const { onSubmit } = renderForm();
    await enterInvestment();
    chooseAction("reinvest");
    type("Dividend Amount", "100.00");
    type("Shares", "1.5");
    type("Price", "65");
    submit();
    expect(incomeSplitAccountId(onSubmit)).toBe(dividend.id);
  });

  it("keeps an income account that the user picked", async () => {
    const { onSubmit } = renderForm();
    await enterInvestment();
    chooseAction("capGain");
    await pickOption("Income Account", "Bonus");
    chooseAction("dividend");
    type("Dividend Amount", "12.34");
    submit();
    expect(incomeSplitAccountId(onSubmit)).toBe(bonus.id);
  });
});
