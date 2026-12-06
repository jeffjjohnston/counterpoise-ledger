import { describe, it, expect } from "vitest";
import { registerDisplayOrder, runningBalances } from "@/lib/register-order";
import type { DisplayTransaction } from "@/types";

const row = (id: number, date: string, amount: number, extra: Partial<DisplayTransaction> = {}) =>
  ({ id, date, isFloating: false, splits: [{ accountId: 1, amount }], ...extra }) as unknown as DisplayTransaction;

describe("register order", () => {
  const rows = [
    row(1, "2026-01-02", 100),
    row(2, "2026-01-03", -30),
    row(3, "2026-01-03", 5, { isProjected: true } as Partial<DisplayTransaction>),
    row(4, "2026-01-03", 10),
    row(5, "2026-01-01", 1, { isPlaidPending: true } as Partial<DisplayTransaction>),
  ];

  it("shows the newest date first, projected rows last in a date, then the newest ID", () => {
    expect(registerDisplayOrder(rows).map((r) => r.id)).toEqual([4, 2, 3, 1, 5]);
  });

  it("adds up the balance oldest first, without the pending Plaid rows", () => {
    const balances = runningBalances(rows, 1, 1000);
    expect(balances.get(1)).toBe(1100);
    // Same date: ID 2, then 3, then 4.
    expect(balances.get(2)).toBe(1070);
    expect(balances.get(3)).toBe(1075);
    expect(balances.get(4)).toBe(1085);
    expect(balances.has(5)).toBe(false);
    expect(runningBalances(rows, null, 1000).size).toBe(0);
  });
});
