/**
 * The account list's groups: accounts by type, and the rows of a type by
 * subtype. The accounts page, its mobile cards and the keyboard navigation
 * must group the same way, or the arrow keys walk a different list from the
 * one on screen.
 *
 * Each group keeps the order of its input, and the groups come in the order
 * of their first member (`Object.groupBy`). The result has no prototype: read
 * it with an index or `Object.entries`, not with `in` on an inherited key.
 */
import type { AccountDepthRow } from "@/lib/accounting";

/** The accounts by `type`. A type with no account has no key. */
export function groupByType<T extends { type: string }>(accounts: readonly T[]): Partial<Record<string, T[]>> {
  return Object.groupBy(accounts, (account) => account.type);
}

/** The rows by their account's subtype; a row with none goes under "other". */
export function groupBySubtype<R extends Pick<AccountDepthRow, "account">>(rows: readonly R[]): [string, R[]][] {
  return Object.entries(Object.groupBy(rows, (row) => row.account.subtype || "other")).map(
    ([subtype, members]) => [subtype, members ?? []]
  );
}
