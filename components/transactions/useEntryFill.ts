"use client";

import { useCallback, useEffect, useRef, type Dispatch } from "react";
import { apiPost } from "@/lib/api-client";
import { useEntrySuggestion } from "@/hooks/useEntrySuggestion";
import { outcomeOf, rangeHint } from "@/lib/entry-patterns";
import type { EntryPattern } from "@/lib/typesafe/types";
import type { SplitInput } from "@/types";
import type { TransactionFormAction, TransactionFormState } from "./transaction-form-state";

/** The record of what the user did with a fill (`POST …/entry-suggestion/outcome`). */
export interface EntryOutcome {
  evaluationId: number | null;
  outcome: string;
  source: "history" | "typesafe";
  chipVisible: boolean;
  pickedIndex: number | null;
  transactionId: number | null;
}

/** The props of the EntryPatternChip, without the accounts. */
export interface EntryChipProps {
  patterns: EntryPattern[];
  accountId: number;
  chosen: EntryPattern;
  source: string;
  hideAmount: boolean;
  onPick: (pattern: EntryPattern, index: number) => void;
}

interface EntryFillInput {
  bookId: string;
  form: TransactionFormState;
  dispatch: Dispatch<TransactionFormAction>;
  /** The register's account as the simple fields show it; null without one. */
  accountId: number | null;
  /** The payee that the payee field names; null without one. */
  payeeId: number | null;
  /** A new simple or journal entry that the user can change. */
  active: boolean;
  /** A save is in flight. */
  saving: boolean;
}

/**
 * The entry fill of the transaction form (guides/typesafe-experiment.md,
 * "Entry suggestions"): it loads the payee's patterns, fills the form from the
 * newest one and from the TypeSafe pick, gives the chip, the range hints and
 * the outcome records. The fill rules are in the form's reducer
 * (transaction-form-state.ts); this hook decides when they run.
 */
export function useEntryFill({ bookId, form, dispatch, accountId, payeeId, active, saving }: EntryFillInput) {
  const { mode, simpleAmount, toAccountId, amountTouched, typedCents, appliedFill, chipShown, failedFill } = form;

  // The amount that the user typed before the payee, with its direction on
  // the register's account: negative when money leaves it.
  const typedAmount = useCallback(() => {
    if (!amountTouched || typedCents === null) return null;
    return mode === "simple" && toAccountId !== null && toAccountId === accountId ? typedCents : -typedCents;
  }, [amountTouched, typedCents, mode, toAccountId, accountId]);
  const suggestion = useEntrySuggestion({
    bookId,
    accountId,
    payeeId,
    date: form.date,
    typedAmount,
    active,
  });

  // A fill belongs to one payee. When the payee changes, the fields that the
  // fill set and the user did not touch go back to the empty entry.
  useEffect(() => {
    dispatch({ type: "fillCleared", resetAccountId: accountId });
    // Only a change of the payee clears the fill.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [payeeId]);

  /** Fills the form from a pattern (the reducer's `fillApplied`). */
  const applyFill = (
    pattern: EntryPattern,
    options: { force: boolean; auto: boolean; picked: boolean; index: number; source: "history" | "typesafe" }
  ) => {
    if (accountId === null) return;
    dispatch({ type: "fillApplied", pattern, accountId, ...options });
  };

  // The newest pattern at once; the TypeSafe pick when it arrives, only while
  // the user has not edited the form since the last fill and has not picked
  // a pattern (the reducer checks both).
  useEffect(() => {
    if (!suggestion.patterns || !suggestion.pick) return;
    const index = suggestion.patterns.findIndex((pattern) => pattern.key === suggestion.pick?.key);
    if (index < 0) return;
    applyFill(suggestion.patterns[index], {
      force: false,
      auto: true,
      picked: false,
      index,
      source: suggestion.pick.source,
    });
    // The pick is the trigger.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [suggestion.patterns, suggestion.pick]);

  const chipVisible =
    suggestion.patterns !== null &&
    suggestion.patterns.length > 0 &&
    suggestion.pick !== null &&
    appliedFill !== null &&
    accountId !== null;
  useEffect(() => {
    if (chipVisible) dispatch({ type: "chipShown" });
  }, [chipVisible, dispatch]);

  /** The outcome record, or null without a fill or with entry suggestions off. */
  const outcomeRecord = (outcome: string): EntryOutcome | null => {
    if (!suggestion.entryEnabled || !appliedFill) return null;
    return {
      evaluationId: suggestion.evaluationId,
      outcome,
      source: appliedFill.source,
      chipVisible: chipShown,
      pickedIndex: appliedFill.picked ? appliedFill.index : null,
      transactionId: null,
    };
  };
  /** Sends an outcome. It never blocks or undoes a save. */
  const sendOutcome = (body: EntryOutcome | null) => {
    if (!body) return;
    apiPost(`/api/b/${bookId}/entry-suggestion/outcome`, body).catch(() => undefined);
  };

  // Closing the form with a fill and no save (the sheet's X, its backdrop,
  // leaving the page) records `abandoned`, as Cancel does. A close during a
  // save, or after a save that failed, records nothing: the user did not
  // abandon that entry. A save that is in flight sends its own outcome when
  // it succeeds.
  const abandoned = appliedFill !== null && !saving && appliedFill !== failedFill;
  const abandonOnUnmount = useRef<(() => void) | null>(null);
  useEffect(() => {
    abandonOnUnmount.current = abandoned ? () => sendOutcome(outcomeRecord("abandoned")) : null;
  });
  useEffect(() => () => abandonOnUnmount.current?.(), []);

  // The "usually $x–$y" hint of a pattern whose amount varies. In simple mode
  // it sits directly below the empty Amount field it is about, and describes
  // that field. Journal mode has no single amount field, so the hint stays
  // beside the chip there. The chip leaves the range out: in simple mode it
  // belongs under the Amount field only, and in journal mode the hint has it.
  const amountHint =
    chipVisible && appliedFill && mode === "simple" && simpleAmount === "" ? rangeHint(appliedFill.pattern) : null;
  const journalHint =
    chipVisible && appliedFill && mode === "journal" && appliedFill.fill.mode === "journal"
      ? rangeHint(appliedFill.pattern)
      : null;

  const chip: EntryChipProps | null =
    chipVisible && suggestion.patterns && appliedFill && accountId !== null
      ? {
          patterns: suggestion.patterns,
          accountId,
          chosen: appliedFill.pattern,
          source: appliedFill.picked
            ? "your pick"
            : appliedFill.source === "typesafe"
              ? "Clef 2"
              : suggestion.unsure
                ? "Clef 2 was not sure"
                : "history",
          hideAmount: mode === "simple" ? !appliedFill.pattern.stable : journalHint !== null,
          onPick: (pattern, index) =>
            pattern.key === appliedFill.pattern.key
              ? // The pattern already shown: an acceptance, not another pick.
                applyFill(pattern, {
                  force: true,
                  auto: false,
                  picked: appliedFill.picked,
                  index: appliedFill.index,
                  source: appliedFill.source,
                })
              : applyFill(pattern, { force: true, auto: false, picked: true, index, source: appliedFill.source }),
        }
      : null;

  return {
    /** The payee's patterns: null while they load, empty without history. */
    patterns: suggestion.patterns,
    chip,
    amountHint,
    journalHint,
    /**
     * The outcome of a save of `splits`, built before the save resets the
     * form. Send it with `sendSaved` when the save succeeds.
     */
    outcomeForSave: (splits: SplitInput[]) =>
      appliedFill
        ? outcomeRecord(outcomeOf(appliedFill.fill, splits, appliedFill.amountFilled, appliedFill.picked))
        : null,
    /** Sends the outcome of a save, with the saved transaction's id when there is one. */
    sendSaved: (outcome: EntryOutcome | null, transactionId: number | null) => {
      if (outcome) sendOutcome({ ...outcome, transactionId });
    },
    /** The user cancels the entry: records `abandoned` when the form shows a fill. */
    cancel: () => {
      if (abandoned) sendOutcome(outcomeRecord("abandoned"));
      abandonOnUnmount.current = null;
    },
  };
}
