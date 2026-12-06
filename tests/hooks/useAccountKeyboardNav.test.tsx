import { describe, it, expect, vi } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { navigableAccountOrder, useAccountKeyboardNav } from "@/hooks/useAccountKeyboardNav";
import type { AccountWithBalance } from "@/types";

const account = (id: number, name: string, extra: Partial<AccountWithBalance> = {}) =>
  ({
    id, name, type: "asset", subtype: null, parentId: null, isActive: true, isFavorite: false,
    isInvestmentCash: false, balance: 0, ...extra,
  }) as unknown as AccountWithBalance;

describe("navigableAccountOrder", () => {
  const accounts = [
    account(1, "Checking", { isFavorite: true }),
    account(2, "Savings"),
    account(3, "Old", { isActive: false }),
    account(4, "Groceries", { type: "expense" }),
  ];

  it("gives the favorites, all accounts, then the expanded types", () => {
    expect(navigableAccountOrder(accounts, false, new Set(["asset"]), new Set())).toEqual([1, null, 1, 2]);
    expect(navigableAccountOrder(accounts, true, new Set(["asset", "expense"]), new Set())).toEqual([1, null, 1, 3, 2, 4]);
    expect(navigableAccountOrder(accounts, false, new Set(), new Set())).toEqual([1, null]);
  });
});

describe("useAccountKeyboardNav", () => {
  it("walks the order around the ends, past an account that it holds two times", () => {
    const navigate = vi.fn();
    const order = [1, null, 1, 2];
    const { result, rerender } = renderHook(({ selected }) => useAccountKeyboardNav(order, selected, navigate), {
      initialProps: { selected: null as number | null },
    });
    act(() => result.current.nextAccount());
    expect(navigate).toHaveBeenLastCalledWith(1);
    rerender({ selected: 1 });
    // The kept position is the second 1, not the first.
    act(() => result.current.nextAccount());
    expect(navigate).toHaveBeenLastCalledWith(2);
    rerender({ selected: 2 });
    act(() => result.current.nextAccount());
    expect(navigate).toHaveBeenLastCalledWith(1);
    rerender({ selected: 1 });
    act(() => result.current.previousAccount());
    expect(navigate).toHaveBeenLastCalledWith(2);
  });
});
