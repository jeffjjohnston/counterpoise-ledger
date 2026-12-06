import { parseStrictCurrency, resolveAmountOnBlur } from "@/lib/wasm-client";
import { fillFromPattern, type PatternFill } from "@/lib/entry-patterns";
import type { EntryPattern } from "@/lib/typesafe/types";
import type { SplitInput } from "@/types";
import { buildSimpleEntry, type EditFields, type TransactionMode } from "./transaction-form-fields";

/** The fill that the form shows, and where it came from. */
export interface AppliedFill {
  pattern: EntryPattern;
  fill: PatternFill;
  amountFilled: boolean;
  picked: boolean;
  index: number;
  /** The automatic fill that the user saw first: history or TypeSafe. */
  source: "history" | "typesafe";
}

/**
 * The entry of the transaction form, and what the entry fill must know about
 * it (guides/typesafe-experiment.md, "Entry suggestions"). Each action below
 * changes the fields and the fill state together, so that a field change
 * cannot forget to mark the field as the user's.
 */
export interface TransactionFormState {
  date: string;
  description: string;
  checkNumber: string;
  notes: string;
  payeeName: string;
  mode: TransactionMode;
  simpleAmount: string;
  fromAccountId: number | null;
  toAccountId: number | null;
  splits: SplitInput[];
  isReconciled: boolean;
  isFloating: boolean;
  /** The user set the accounts (or the mode) after the reset. A fill keeps them. */
  accountsTouched: boolean;
  /** The user set the amount after the reset. A fill keeps it. */
  amountTouched: boolean;
  /** The user changed the form after the last fill. A TypeSafe answer then changes nothing. */
  editedSinceFill: boolean;
  /**
   * The amount in cents that the user typed in simple mode. It stays when a
   * journal fill switches the mode, so a later fill keeps it too.
   */
  typedCents: number | null;
  /** The chip was visible for this entry. */
  chipShown: boolean;
  /**
   * The fill that the form shows. It, not the hook's pick, names the chip's
   * pattern and the source of the outcome: a dropped TypeSafe answer changes
   * nothing in the form.
   */
  appliedFill: AppliedFill | null;
  /** The fill of the entry whose last save failed. Its outcome is not `abandoned`. */
  failedFill: AppliedFill | null;
}

type TextField = "date" | "description" | "checkNumber" | "notes" | "payeeName" | "simpleAmount";

export type TransactionFormAction =
  /** A plain text field. It is not part of the fill. */
  | { type: "fieldChanged"; field: TextField; value: string }
  /** A new entry. The date stays, so that more entries of one day are fast. */
  | { type: "reset"; fromAccountId: number | null; splits: SplitInput[]; mode: TransactionMode }
  /** The fields of a saved transaction. */
  | { type: "loaded"; fields: EditFields }
  | { type: "floatingChanged"; checked: boolean }
  /** `clearedDate` is the date for an edit that ends a float; else null. */
  | { type: "reconciledChanged"; checked: boolean; clearedDate: string | null }
  | { type: "amountChanged"; value: string }
  /** The blur resolves an expression ("50+5" becomes "55.00"). */
  | { type: "amountBlurred" }
  /**
   * The user picked an account. `keepAccountId` is the register's account,
   * which then moves to the other side when the pick displaces it; null in
   * an edit, which can change its accounts freely.
   */
  | { type: "fromAccountChanged"; id: number | null; keepAccountId: number | null }
  | { type: "toAccountChanged"; id: number | null; keepAccountId: number | null }
  | { type: "accountsSwapped" }
  | { type: "splitsChanged"; splits: SplitInput[] }
  /**
   * A mode change that the form allows. In an edit, Simple becomes Journal
   * with the Simple fields as its lines. Else `selectedAccountId` starts the
   * first line of a new journal entry.
   */
  | { type: "modeChanged"; mode: TransactionMode; editing: boolean; selectedAccountId: number | null }
  /** The mode changes without a user choice (an investment register left). */
  | { type: "modeReset"; mode: TransactionMode }
  /** An account set by the form, not by the user. */
  | { type: "fromAccountSet"; id: number | null }
  | { type: "toAccountSet"; id: number | null }
  /** The account that the user made in the new-account subflow. */
  | { type: "createdAccountSelected"; id: number }
  /** Each simple account goes through `resolve` (an investment account becomes its cash account). */
  | { type: "accountsResolved"; resolve: (id: number | null) => number | null }
  /**
   * Fills the form from a pattern. `force` (a pick from the chip) sets every
   * field; otherwise only the fields that the user has not set. `auto` is
   * the fill of a new answer: it changes nothing when the user picked a
   * pattern, or when a TypeSafe answer comes after an edit.
   */
  | {
      type: "fillApplied";
      pattern: EntryPattern;
      accountId: number;
      force: boolean;
      auto: boolean;
      picked: boolean;
      index: number;
      source: "history" | "typesafe";
    }
  /**
   * The payee changed. The fields that the fill set and the user did not
   * touch go back to the empty entry, with From on `resetAccountId`.
   */
  | { type: "fillCleared"; resetAccountId: number | null }
  | { type: "chipShown" }
  | { type: "saveFailed"; fill: AppliedFill | null };

const userAccounts = { accountsTouched: true, editedSinceFill: true } as const;
const userAmount = { amountTouched: true, editedSinceFill: true } as const;

export function initialTransactionFormState(date: string): TransactionFormState {
  return {
    date,
    description: "",
    checkNumber: "",
    notes: "",
    payeeName: "",
    mode: "simple",
    simpleAmount: "",
    fromAccountId: null,
    toAccountId: null,
    splits: [],
    isReconciled: false,
    isFloating: false,
    accountsTouched: false,
    amountTouched: false,
    editedSinceFill: false,
    typedCents: null,
    chipShown: false,
    appliedFill: null,
    failedFill: null,
  };
}

function applyFill(
  state: TransactionFormState,
  action: Extract<TransactionFormAction, { type: "fillApplied" }>
): TransactionFormState {
  const { pattern, accountId } = action;
  if (action.auto) {
    if (action.source === "typesafe" && state.editedSinceFill) return state;
    if (state.appliedFill?.picked) return state;
  }
  const fill = fillFromPattern(pattern, accountId);
  const setAccounts = action.force || !state.accountsTouched;
  // A pick keeps an amount that the user typed when the pattern has none.
  const setAmount = action.force ? pattern.stable || !state.amountTouched : !state.amountTouched;
  let next: TransactionFormState;
  if (fill.mode === "simple" && state.mode === "simple") {
    next = {
      ...state,
      ...(setAccounts ? { fromAccountId: fill.fromAccountId, toAccountId: fill.toAccountId } : {}),
      ...(setAmount ? { simpleAmount: fill.amount } : {}),
    };
  } else {
    // A journal fill sets the accounts. The amounts are the pattern's when
    // they repeat; else this account's line gets the typed amount, or the
    // total when it repeats, and the other lines stay empty.
    if (!setAccounts) return state;
    const net = pattern.splits
      .filter((split) => split.accountId === accountId)
      .reduce((sum, split) => sum + split.amount, 0);
    // The amount that the user set: typed in simple mode, or the net of this
    // account's lines edited in journal mode.
    const edited =
      state.mode === "journal"
        ? Math.abs(
            state.splits
              .filter((split) => split.accountId === accountId)
              .reduce((sum, split) => sum + split.amount, 0)
          )
        : 0;
    const typed = !setAmount ? (state.typedCents ?? (edited > 0 ? edited : null)) : null;
    const total =
      setAmount && !pattern.stable && pattern.range.min === pattern.range.max ? pattern.range.max : null;
    const own = typed ?? total;
    // The amount goes on the first line of this account only, as one net
    // amount; other lines of the account stay empty.
    const firstOwn = pattern.splits.findIndex((split) => split.accountId === accountId);
    next = {
      ...state,
      mode: "journal",
      splits: pattern.splits.map((split, index) => {
        if (setAmount && pattern.stable) return { accountId: split.accountId, amount: split.amount };
        const mine = own !== null && index === firstOwn;
        return { accountId: split.accountId, amount: mine ? (net <= 0 ? -own : own) : 0 };
      }),
    };
  }
  return {
    ...next,
    editedSinceFill: false,
    appliedFill: {
      pattern,
      fill,
      amountFilled: pattern.stable && setAmount,
      picked: action.picked,
      index: action.index,
      source: action.source,
    },
  };
}

export function transactionFormReducer(
  state: TransactionFormState,
  action: TransactionFormAction
): TransactionFormState {
  switch (action.type) {
    case "fieldChanged":
      return state[action.field] === action.value ? state : { ...state, [action.field]: action.value };
    case "reset":
      return {
        ...initialTransactionFormState(state.date),
        fromAccountId: action.fromAccountId,
        splits: action.splits,
        mode: action.mode,
      };
    case "loaded": {
      const { fields } = action;
      return {
        ...state,
        date: fields.date,
        description: fields.description,
        checkNumber: fields.checkNumber,
        notes: fields.notes,
        payeeName: fields.payeeName,
        isReconciled: fields.isReconciled,
        isFloating: fields.isFloating,
        splits: fields.splits,
        mode: fields.mode,
        ...(fields.simple
          ? {
              simpleAmount: fields.simple.amount,
              toAccountId: fields.simple.toAccountId,
              fromAccountId: fields.simple.fromAccountId,
            }
          : {}),
      };
    }
    case "floatingChanged":
      // A floating transaction is not reconciled.
      return {
        ...state,
        isFloating: action.checked,
        isReconciled: action.checked ? false : state.isReconciled,
      };
    case "reconciledChanged":
      // A reconciled transaction does not float. An edit that ends a float
      // dates the transaction on the cleared date.
      if (action.checked && state.isFloating) {
        return {
          ...state,
          isReconciled: true,
          isFloating: false,
          date: action.clearedDate ?? state.date,
        };
      }
      return { ...state, isReconciled: action.checked };
    case "amountChanged":
      return {
        ...state,
        ...userAmount,
        typedCents: parseStrictCurrency(action.value),
        simpleAmount: action.value,
      };
    case "amountBlurred": {
      const resolved = resolveAmountOnBlur(state.simpleAmount);
      return {
        ...state,
        simpleAmount: resolved,
        typedCents: state.amountTouched ? parseStrictCurrency(resolved) : state.typedCents,
      };
    }
    case "fromAccountChanged": {
      const keep = action.keepAccountId;
      const moveKeep = keep !== null && action.id !== keep && state.toAccountId !== keep;
      return {
        ...state,
        ...userAccounts,
        fromAccountId: action.id,
        toAccountId: moveKeep ? keep : state.toAccountId,
      };
    }
    case "toAccountChanged": {
      const keep = action.keepAccountId;
      const moveKeep = keep !== null && action.id !== keep && state.fromAccountId !== keep;
      return {
        ...state,
        ...userAccounts,
        toAccountId: action.id,
        fromAccountId: moveKeep ? keep : state.fromAccountId,
      };
    }
    case "accountsSwapped":
      return {
        ...state,
        ...userAccounts,
        fromAccountId: state.toAccountId,
        toAccountId: state.fromAccountId,
      };
    case "splitsChanged":
      // The split amounts are now the user's; a typed simple amount no longer applies.
      return { ...state, ...userAccounts, ...userAmount, typedCents: null, splits: action.splits };
    case "modeChanged": {
      if (action.editing) {
        // The Simple fields as they are now, with the user's edits, become
        // the journal lines. An entry that is not complete keeps the splits
        // on file.
        const entry = buildSimpleEntry(
          resolveAmountOnBlur(state.simpleAmount),
          state.fromAccountId,
          state.toAccountId
        );
        return { ...state, mode: "journal", splits: "splits" in entry ? entry.splits : state.splits };
      }
      // A mode change is the user's choice: a later fill must not undo it.
      return {
        ...state,
        ...userAccounts,
        ...userAmount,
        mode: action.mode,
        splits:
          action.mode === "journal"
            ? [
                { accountId: action.selectedAccountId || 0, amount: 0 },
                { accountId: 0, amount: 0 },
              ]
            : state.splits,
      };
    }
    case "modeReset":
      return state.mode === action.mode ? state : { ...state, mode: action.mode };
    case "fromAccountSet":
      return state.fromAccountId === action.id ? state : { ...state, fromAccountId: action.id };
    case "toAccountSet":
      return state.toAccountId === action.id ? state : { ...state, toAccountId: action.id };
    case "createdAccountSelected":
      // The user made this account: a later fill must not replace it.
      return { ...state, ...userAccounts, toAccountId: action.id };
    case "accountsResolved": {
      const from = action.resolve(state.fromAccountId);
      const to = action.resolve(state.toAccountId);
      if (from === state.fromAccountId && to === state.toAccountId) return state;
      return { ...state, fromAccountId: from, toAccountId: to };
    }
    case "fillApplied":
      return applyFill(state, action);
    case "fillCleared": {
      const previous = state.appliedFill;
      let next = state;
      if (previous) {
        if (!state.accountsTouched) {
          next = {
            ...next,
            mode: previous.fill.mode === "journal" ? "simple" : next.mode,
            fromAccountId: action.resetAccountId,
            toAccountId: null,
          };
        }
        if (!state.amountTouched) next = { ...next, simpleAmount: "" };
      }
      if (next.appliedFill === null && !next.chipShown) return next;
      return { ...next, appliedFill: null, chipShown: false };
    }
    case "chipShown":
      return state.chipShown ? state : { ...state, chipShown: true };
    case "saveFailed":
      return { ...state, failedFill: action.fill };
  }
}
