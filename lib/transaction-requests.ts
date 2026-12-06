import { ApiError, apiDelete, apiPost, apiPut } from "@/lib/api-client";
import type { TransactionWithSplits } from "@/types";

// These client calls edit or delete a transaction that the user loaded.
// Each call sends the updatedAt value from that load. If another user
// changed the row after the load, the server refuses the change (HTTP 409).

export const TRANSACTION_CONFLICT_MESSAGE =
  "Another user changed this transaction. Showing the latest version.";

/** The editor's message. It keeps the user's edits, so it does not show the latest version. */
export const TRANSACTION_EDIT_CONFLICT_MESSAGE =
  "Another user changed this transaction. Your edits are still here, but you cannot save them. Copy what you need, then reload the latest version.";

type Loaded = { id: number; updatedAt: Date | string };

const iso = (value: Date | string) => (value instanceof Date ? value.toISOString() : value);

export function putTransaction<T>(bookId: string, transaction: Loaded, body: object): Promise<T> {
  return apiPut<T>(`/api/b/${bookId}/transactions/${transaction.id}`, {
    ...body,
    expectedUpdatedAt: iso(transaction.updatedAt),
  });
}

export function deleteTransactionRequest(bookId: string, transaction: Loaded): Promise<unknown> {
  const query = new URLSearchParams({ expectedUpdatedAt: iso(transaction.updatedAt) });
  return apiDelete(`/api/b/${bookId}/transactions/${transaction.id}?${query}`);
}

export function isTransactionConflict(error: unknown): boolean {
  return error instanceof ApiError && error.status === 409;
}

/**
 * The body of `POST /transactions` that makes a deleted transaction again,
 * for Undo after a delete: the date, the texts, the payee by name, the flags,
 * the recurring rule and every split. The new transaction gets a new ID.
 * The Plaid link of the old one does not come back.
 */
export function recreateBody(transaction: TransactionWithSplits) {
  return {
    date: transaction.date,
    ...(transaction.description ? { description: transaction.description } : {}),
    ...(transaction.notes ? { notes: transaction.notes } : {}),
    ...(transaction.checkNumber ? { checkNumber: transaction.checkNumber } : {}),
    ...(transaction.payee ? { payeeName: transaction.payee.name } : {}),
    ...(transaction.recurringRuleId ? { recurringRuleId: transaction.recurringRuleId } : {}),
    isFloating: transaction.isFloating,
    isReconciled: transaction.isReconciled,
    splits: transaction.splits.map(({ accountId, amount }) => ({ accountId, amount })),
    ...(transaction.investmentSplits.length > 0
      ? {
          investmentSplits: transaction.investmentSplits.map((split) => ({
            securityId: split.securityId,
            action: split.action,
            sharesMicros: split.sharesMicros,
            priceMicros: split.priceMicros,
            feesCents: split.feesCents,
            ...(split.splitNumerator !== null ? { splitNumerator: split.splitNumerator } : {}),
            ...(split.splitDenominator !== null ? { splitDenominator: split.splitDenominator } : {}),
          })),
        }
      : {}),
  };
}

/** Undo of a delete: makes the transaction again (see `recreateBody`). */
export function restoreTransaction(bookId: string, transaction: TransactionWithSplits): Promise<unknown> {
  return apiPost(`/api/b/${bookId}/transactions`, recreateBody(transaction));
}
