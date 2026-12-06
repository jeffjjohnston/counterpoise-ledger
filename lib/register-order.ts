import { getEffectiveDate } from "@/lib/wasm-client";
import type { DisplayTransaction } from "@/types";

/**
 * The order of the register on the screen: effective date descending,
 * floating rows at the top of their date, projected rows at the bottom of
 * it, then the newest ID first. The floating leg matches the register's
 * ORDER BY in rust-api/server/src/routes/transactions.rs: a floating row's
 * effective date is always today, so without it the day's later entries
 * sort on top of it. A change here moves with that ORDER BY and with
 * `runningBalances` below.
 */
export function registerDisplayOrder<T extends DisplayTransaction>(transactions: readonly T[]): T[] {
  return [...transactions].sort((a, b) => {
    const dateCmp = getEffectiveDate(b).localeCompare(getEffectiveDate(a));
    if (dateCmp !== 0) return dateCmp;
    const floatCmp = Number(!!b.isFloating) - Number(!!a.isFloating);
    if (floatCmp !== 0) return floatCmp;
    const aProj = a.isProjected ? 1 : 0;
    const bProj = b.isProjected ? 1 : 0;
    if (aProj !== bProj) return aProj - bProj;
    return b.id - a.id;
  });
}

/**
 * The balance of `accountId` after each transaction, from `startingBalance`.
 * It adds up in the exact inverse of `registerDisplayOrder`: oldest first,
 * floating rows last within a date, then ID ascending. Otherwise the column
 * reads as though the register ran the day backwards. A pending Plaid row
 * is not a local transaction and adds nothing: with it, later balances would
 * disagree with the account balance.
 */
export function runningBalances(
  transactions: readonly DisplayTransaction[],
  accountId: number | null | undefined,
  startingBalance: number
): Map<number, number> {
  const balances = new Map<number, number>();
  if (!accountId) return balances;
  const oldestFirst = [...transactions].sort((a, b) => {
    const dateCompare = getEffectiveDate(a).localeCompare(getEffectiveDate(b));
    if (dateCompare !== 0) return dateCompare;
    const floatCompare = Number(!!a.isFloating) - Number(!!b.isFloating);
    if (floatCompare !== 0) return floatCompare;
    return a.id - b.id;
  });
  let runningTotal = startingBalance;
  for (const transaction of oldestFirst) {
    if (transaction.isPlaidPending) continue;
    const split = transaction.splits.find((s) => s.accountId === accountId);
    if (split) runningTotal += split.amount;
    balances.set(transaction.id, runningTotal);
  }
  return balances;
}
