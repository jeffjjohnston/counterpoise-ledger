"use client";

import { useCallback } from "react";
import { useToast } from "@/components/ui/ToastProvider";
import { toMessage } from "@/lib/api-client";
import { restoreTransaction } from "@/lib/transaction-requests";
import type { TransactionWithSplits } from "@/types";

/**
 * The toast after a transaction delete, with Undo. Undo makes the
 * transaction again (`restoreTransaction`: a new ID, no Plaid link, the same
 * recurring rule) and then calls `refresh`, so the list shows it. A
 * transaction with investment splits gets no Undo.
 */
export function useTransactionUndo(bookId: string, refresh: () => unknown) {
  const toast = useToast();
  return useCallback(
    (deleted: TransactionWithSplits) => {
      // A trade made again gets a new ID, and the lot engine orders the
      // trades of one day by ID: a restored buy would come after a sell of
      // that day and change the cost basis. So a trade has no Undo.
      if (deleted.investmentSplits.length > 0) {
        toast.success("Transaction deleted");
        return;
      }
      toast.success("Transaction deleted", {
        label: "Undo",
        onAction: () => {
          restoreTransaction(bookId, deleted)
            .then(() => {
              toast.success("Transaction restored");
              void refresh();
            })
            .catch((error: unknown) => toast.error(toMessage(error, "Could not restore the transaction")));
        },
      });
    },
    [bookId, refresh, toast]
  );
}
