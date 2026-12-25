import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { RecurringForm } from "@/components/recurring/RecurringForm";
import { ToastProvider } from "@/components/ui/ToastProvider";
import type { AccountWithBalance, RecurringRuleWithSplits } from "@/types";

vi.mock("@/lib/navigation", async () =>
  (await import("@/tests/helpers/navigation")).mockNavigation({
    useParams: () => ({ bookId: "1" }),
  })
);

const account = (id: number, name: string, type: string, subtype: string | null) =>
  ({
    id, bookId: 1, name, type, subtype, parentId: null, isActive: true, isInvestmentCash: false, icon: null,
    isFavorite: false, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z", balance: 0, hasTransactions: true,
  }) as AccountWithBalance;

const accounts = [account(3, "Checking", "asset", "bank"), account(4, "Rent", "expense", null)];

// A rule saved before the server refused an interval below 1.
const oldRule = {
  id: 7, bookId: 1, name: "Old", frequency: "daily", interval: -1, daysOfWeek: null, weekOfMonth: null,
  daysOfMonth: null, startDate: "2020-01-01", endDate: null, nextDate: "2020-01-01", businessDaysOnly: false,
  autoCreateDaysBefore: 0, templateDescription: null, payeeId: null, payee: null, isActive: true,
  createdAt: "2026-01-01T00:00:00.000Z",
  templateSplits: [
    { id: 1, bookId: 1, recurringRuleId: 7, accountId: 4, amount: 100, account: accounts[1] },
    { id: 2, bookId: 1, recurringRuleId: 7, accountId: 3, amount: -100, account: accounts[0] },
  ],
} as unknown as RecurringRuleWithSplits;

describe("RecurringForm interval", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => [] }));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("never sends an interval below 1, also for a stored rule with one", () => {
    const onSubmit = vi.fn();
    render(
      <ToastProvider>
        <RecurringForm accounts={accounts} bookId="1" rule={oldRule} onSubmit={onSubmit} onCancel={vi.fn()} />
      </ToastProvider>
    );
    expect(screen.getByLabelText("Repeat every")).toHaveValue(1);
    fireEvent.submit(screen.getByLabelText("Rule Name").closest("form")!);
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit.mock.calls[0][0]).toMatchObject({ interval: 1 });
  });
});
