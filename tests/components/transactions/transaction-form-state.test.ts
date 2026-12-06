import { describe, expect, it } from "vitest";
import {
  initialTransactionFormState,
  transactionFormReducer as reduce,
  type TransactionFormAction,
  type TransactionFormState,
} from "@/components/transactions/transaction-form-state";
import type { EntryPattern } from "@/lib/typesafe/types";

const CHECKING = 1;
const GROCERIES = 10;
const HOUSEHOLD = 12;

// Money out of Checking into Groceries, 42.10 each time.
const pattern = (over: Partial<EntryPattern> = {}): EntryPattern => ({
  key: "10:in",
  splits: [{ accountId: GROCERIES, amount: 4210 }, { accountId: CHECKING, amount: -4210 }],
  count: 3,
  lastDate: "2026-10-01",
  stable: true,
  range: { min: 3120, max: 4210 },
  ...over,
});

const fill = (p: EntryPattern, over: Partial<Extract<TransactionFormAction, { type: "fillApplied" }>> = {}) =>
  ({
    type: "fillApplied",
    pattern: p,
    accountId: CHECKING,
    force: false,
    auto: true,
    picked: false,
    index: 0,
    source: "history",
    ...over,
  }) as const;

/** A new entry on the Checking register. */
function newEntry(): TransactionFormState {
  return reduce(initialTransactionFormState("2026-11-01"), {
    type: "reset",
    fromAccountId: CHECKING,
    splits: [],
    mode: "simple",
  });
}

const run = (state: TransactionFormState, ...actions: TransactionFormAction[]) => actions.reduce(reduce, state);

describe("transactionFormReducer", () => {
  it("marks a typed amount as the user's and keeps its cents", () => {
    const state = run(newEntry(), { type: "amountChanged", value: "12.34" });
    expect(state).toMatchObject({ simpleAmount: "12.34", amountTouched: true, editedSinceFill: true, typedCents: 1234 });
    expect(state.accountsTouched).toBe(false);
  });

  it("resolves an expression on blur, and the kept cents follow it", () => {
    const state = run(newEntry(), { type: "amountChanged", value: "50+5" }, { type: "amountBlurred" });
    expect(state).toMatchObject({ simpleAmount: "55.00", typedCents: 5500 });
  });

  it("keeps the date and clears the fill state on a reset", () => {
    const used = run(
      newEntry(),
      { type: "fieldChanged", field: "date", value: "2026-11-15" },
      { type: "amountChanged", value: "5" },
      fill(pattern()),
      { type: "chipShown" },
      { type: "saveFailed", fill: null }
    );
    const state = reduce(used, { type: "reset", fromAccountId: CHECKING, splits: [], mode: "simple" });
    expect(state).toMatchObject({
      date: "2026-11-15",
      simpleAmount: "",
      toAccountId: null,
      accountsTouched: false,
      amountTouched: false,
      editedSinceFill: false,
      typedCents: null,
      chipShown: false,
      appliedFill: null,
      failedFill: null,
    });
  });

  it("moves the register's account to To when a From pick displaces it, but not in an edit", () => {
    const moved = reduce(newEntry(), { type: "fromAccountChanged", id: GROCERIES, keepAccountId: CHECKING });
    expect(moved).toMatchObject({ fromAccountId: GROCERIES, toAccountId: CHECKING, accountsTouched: true });
    const edit = reduce(newEntry(), { type: "fromAccountChanged", id: GROCERIES, keepAccountId: null });
    expect(edit).toMatchObject({ fromAccountId: GROCERIES, toAccountId: null });
  });

  it("does not let a transaction float and be reconciled at once", () => {
    const floating = reduce(newEntry(), { type: "floatingChanged", checked: true });
    const cleared = reduce(floating, { type: "reconciledChanged", checked: true, clearedDate: "2026-11-20" });
    expect(cleared).toMatchObject({ isReconciled: true, isFloating: false, date: "2026-11-20" });
    expect(reduce(cleared, { type: "floatingChanged", checked: true })).toMatchObject({
      isFloating: true,
      isReconciled: false,
    });
  });

  it("fills the accounts and a stable amount of a new entry", () => {
    const state = reduce(newEntry(), fill(pattern()));
    expect(state).toMatchObject({
      fromAccountId: CHECKING,
      toAccountId: GROCERIES,
      simpleAmount: "42.10",
      editedSinceFill: false,
    });
    expect(state.appliedFill).toMatchObject({ amountFilled: true, picked: false, source: "history" });
  });

  it("keeps an amount that the user typed before the fill", () => {
    const state = run(newEntry(), { type: "amountChanged", value: "9.99" }, fill(pattern()));
    expect(state).toMatchObject({ simpleAmount: "9.99", toAccountId: GROCERIES });
    expect(state.appliedFill?.amountFilled).toBe(false);
  });

  it("drops a TypeSafe answer after an edit, and any answer after a pick", () => {
    const edited = run(newEntry(), fill(pattern()), { type: "fieldChanged", field: "notes", value: "x" }, {
      type: "toAccountChanged",
      id: HOUSEHOLD,
      keepAccountId: CHECKING,
    });
    expect(reduce(edited, fill(pattern(), { source: "typesafe" }))).toBe(edited);

    const picked = reduce(newEntry(), fill(pattern(), { force: true, auto: false, picked: true }));
    expect(reduce(picked, fill(pattern({ key: "other" })))).toBe(picked);
  });

  it("puts a typed amount on the account's line of a journal fill, with the pattern's direction", () => {
    // Two other accounts, so the pattern fills journal mode. The amounts vary,
    // so the typed 30.00 goes on Checking's line, as money out.
    const split = pattern({
      key: "10:in|12:in",
      stable: false,
      splits: [{ accountId: GROCERIES, amount: 450 }, { accountId: HOUSEHOLD, amount: 50 }, { accountId: CHECKING, amount: -500 }],
    });
    const state = run(newEntry(), { type: "amountChanged", value: "30" }, fill(split));
    expect(state.mode).toBe("journal");
    expect(state.splits).toEqual([
      { accountId: GROCERIES, amount: 0 },
      { accountId: HOUSEHOLD, amount: 0 },
      { accountId: CHECKING, amount: -3000 },
    ]);
  });

  it("gives back the fields of the fill that the user did not touch when the payee changes", () => {
    const filled = run(newEntry(), { type: "amountChanged", value: "7" }, fill(pattern()), { type: "chipShown" });
    const state = reduce(filled, { type: "fillCleared", resetAccountId: CHECKING });
    // The accounts were the fill's; the amount was the user's.
    expect(state).toMatchObject({
      fromAccountId: CHECKING,
      toAccountId: null,
      simpleAmount: "7",
      appliedFill: null,
      chipShown: false,
    });
  });
});
