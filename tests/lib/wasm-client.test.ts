import { describe, expect, it } from "vitest";
import {
  buildBuySplits,
  buildReinvestSplits,
  reinvestPriceMicros,
  evaluateExpression,
  flattenAccounts,
  getInvestmentGrossAmountCents,
  formatCurrency,
  getEffectiveDate,
  getNextDate,
  accountHierarchyNames,
  descendantAccountIds,
  ACCOUNT_TYPE_LABELS,
  ACCOUNT_SUBTYPE_LABELS,
  ACCOUNT_TYPE_ORDER,
  BALANCE_SHEET_TYPES,
  validateSplits,
} from "@/lib/wasm-client";
import { toDateString } from "@/lib/formatters";

describe("browser WASM core in Node", () => {
  it("validates whole-cent balanced splits synchronously", () => {
    expect(validateSplits([{ amount: 125 }, { amount: -125 }])).toBe(true);
    expect(validateSplits([{ amount: 3.5 }, { amount: -3.5 }])).toBe(false);
    expect(validateSplits([{ amount: 125 }, { amount: -124 }])).toBe(false);
  });

  it("keeps investment cents, recurrence, and expression behavior", () => {
    expect(buildBuySplits({ securityAccountId: 1, cashAccountId: 2,
      sharesMicros: 1_000_000, priceMicros: 2_500_000 })).toEqual([
      { accountId: 1, amount: 250 }, { accountId: 2, amount: -250 },
    ]);
    expect(getNextDate("2026-01-31", { frequency: "monthly", interval: 1 })).toBe("2026-02-28");
    expect(evaluateExpression("2 * (3 + 4)")).toBe(14);
    expect(formatCurrency(-125)).toBe("−$1.25");
  });

  it("builds a reinvested dividend as one balanced transaction", () => {
    // $100.00 less a $1.00 fee buys 1.5 shares at $65.00; $1.50 stays as cash.
    const built = buildReinvestSplits({
      securityAccountId: 1, cashAccountId: 2, incomeAccountId: 3, feeAccountId: 4,
      dividendCents: 10_000, sharesMicros: 1_500_000, priceMicros: 65_000_000, feesCents: 100,
    });
    expect(built.splits).toEqual([
      { accountId: 1, amount: 9_750 }, { accountId: 4, amount: 100 },
      { accountId: 3, amount: -10_000 }, { accountId: 2, amount: 150 },
    ]);
    expect(built.investmentSplits).toEqual([
      { action: "dividend", sharesMicros: 0, priceMicros: 0, feesCents: 0 },
      { action: "buy", sharesMicros: 1_500_000, priceMicros: 65_000_000, feesCents: 100 },
    ]);
    expect(() => buildReinvestSplits({
      securityAccountId: 1, cashAccountId: 2, incomeAccountId: 3,
      dividendCents: 10_000, sharesMicros: 3_000_000, priceMicros: 50_000_000,
    })).toThrow("The shares and the fee cost more than the dividend.");
    expect(reinvestPriceMicros(10_000, 100, 3_000_000)).toBe(33_000_000);
    expect(reinvestPriceMicros(100, 100, 1_000_000)).toBeNull();
  });

  it("preserves account data and settled dates", () => {
    const accounts = [{ id: 1, name: "Cash", type: "asset", balance: 10, children: [] }];
    expect(flattenAccounts(accounts as unknown as Parameters<typeof flattenAccounts>[0])).toEqual(accounts);
    expect(getEffectiveDate({ date: "2026-01-02", isFloating: false })).toBe("2026-01-02");
    expect(getEffectiveDate({ date: "2026-01-02", isFloating: true }))
      .toBe(toDateString(new Date()));
  });

  it("keeps editable and out-of-range amounts renderable", () => {
    // JSON/i64 cannot carry these inputs, so the JavaScript fallbacks answer.
    // Each expected value is worked by hand, not read from the fallback.
    // 1.5 cents rounds half up to 2 cents; 1e19 cents is $1e17.
    expect(formatCurrency(1.5)).toBe("$0.02");
    expect(formatCurrency(1e19)).toBe("$100,000,000,000,000,000.00");
    expect(formatCurrency(NaN)).toBe("$0.00");
    expect(formatCurrency(undefined as unknown as number)).toBe("$0.00");
    // cents = shares micros × price micros / 1e10.
    // 1 share at a price of 1e19 micros: 1e6 × 1e19 / 1e10 = 1e15 cents.
    expect(getInvestmentGrossAmountCents(1_000_000, 1e19)).toBe(1_000_000_000_000_000);
    // A fraction of a micro rounds away: 1 share at $2.50 is 250 cents.
    expect(getInvestmentGrossAmountCents(1_000_000.4, 2_500_000)).toBe(250);
    expect(getInvestmentGrossAmountCents(NaN, 1_000_000)).toBe(0);
    expect(getInvestmentGrossAmountCents(1_000_000, Infinity)).toBe(0);
    // Safe integers whose product passes i64 × 1e10: 9e15 × 9e15 / 1e10 = 8.1e21 cents.
    expect(getInvestmentGrossAmountCents(9e15, 9e15)).toBe(8.1e21);
    expect(formatCurrency(8.1e21)).toBe("$81,000,000,000,000,000,000.00");
    // The same functions still go to Rust for safe inputs.
    expect(getInvestmentGrossAmountCents(1_000_000, 2_500_000)).toBe(250);
    expect(formatCurrency(12_345)).toBe("$123.45");
  });

  it("batches account lookups and derives every label from Rust tables", () => {
    const accounts = [
      { id: 1, name: "Assets", parentId: null },
      { id: 2, name: "Assets:Checking", parentId: 1 },
      { id: 3, name: "Assets:Checking:Cash", parentId: 2 },
    ];
    expect(accountHierarchyNames(accounts).get(3)).toBe("Assets : Checking : Cash");
    expect(descendantAccountIds(1, accounts)).toEqual(new Set([2, 3]));
    expect(ACCOUNT_TYPE_LABELS).toEqual({
      asset: "Assets", liability: "Liabilities", equity: "Equity", income: "Income", expense: "Expenses",
    });
    expect(ACCOUNT_SUBTYPE_LABELS).toEqual({
      bank: "Bank Account", credit_card: "Credit Card", loan: "Loan",
      investment: "Investment", cash: "Cash", other: "Other",
    });
    expect(ACCOUNT_TYPE_ORDER).toEqual(["asset", "liability", "equity", "income", "expense"]);
    expect(BALANCE_SHEET_TYPES).toEqual(["asset", "liability", "equity"]);
  });
});
