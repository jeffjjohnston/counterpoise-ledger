"use client";

import type { Dispatch, SetStateAction } from "react";
import { useConfirm } from "@/components/ui/ConfirmProvider";
import { useToast } from "@/components/ui/ToastProvider";
import { useEditConflict } from "@/hooks/useEditConflict";
import { useTransactionUndo } from "@/hooks/useTransactionUndo";
import { toMessage } from "@/lib/api-client";
import { deleteTransactionRequest, isTransactionConflict, putTransaction } from "@/lib/transaction-requests";
import type { TransactionWithSplits } from "@/types";

/**
 * The save and the delete of the transaction editor, for each page that
 * opens it on a list of transactions: the register, the payee page and the
 * rule page.
 *
 * - A save closes the editor and refreshes the list. A conflict (another
 *   user changed the transaction, HTTP 409) keeps the editor open with the
 *   user's edits (`editConflict`) and refreshes the list.
 * - A delete asks first, closes the editor, offers Undo and refreshes.
 * - Each failure is a toast. The handlers catch their own errors:
 *   TransactionForm calls them from a submit or a click with no catch.
 *
 * `awaitRefresh: false` lets a save end before the refresh does; the
 * register uses it, because its refresh queues behind its paging.
 */
export function useTransactionEditor({
  bookId,
  editing,
  setEditing,
  refresh,
  awaitRefresh = true,
  updatedMessage,
}: {
  bookId: string;
  editing: TransactionWithSplits | null;
  setEditing: Dispatch<SetStateAction<TransactionWithSplits | null>>;
  refresh: () => unknown;
  awaitRefresh?: boolean;
  /** A toast after a save, if the page shows one. */
  updatedMessage?: string;
}) {
  const toast = useToast();
  const confirm = useConfirm();
  const editConflict = useEditConflict(bookId, editing, setEditing);
  const announceDelete = useTransactionUndo(bookId, refresh);

  const afterChange = async () => {
    const done = refresh();
    if (awaitRefresh) await done;
  };

  const handleUpdate = async (data: object): Promise<boolean> => {
    if (!editing) return false;
    try {
      await putTransaction(bookId, editing, data);
      if (updatedMessage) toast.success(updatedMessage);
      setEditing(null);
      await afterChange();
      return true;
    } catch (e) {
      if (isTransactionConflict(e)) {
        // Keep the editor open with the user's edits. The list shows the
        // latest rows.
        editConflict.flagConflict();
        await afterChange();
        return false;
      }
      toast.error(toMessage(e, "Failed to update transaction"));
      return false;
    }
  };

  const handleDelete = async () => {
    if (!editing) return;
    const confirmed = await confirm({
      title: "Delete transaction?",
      body: "The transaction and its splits are deleted.",
      confirmLabel: "Delete",
    });
    if (!confirmed) return;
    try {
      await deleteTransactionRequest(bookId, editing);
      setEditing(null);
      announceDelete(editing);
      await afterChange();
    } catch (e) {
      if (isTransactionConflict(e)) {
        editConflict.flagConflict();
        await afterChange();
        return;
      }
      toast.error(toMessage(e, "Failed to delete transaction"));
    }
  };

  return { editConflict, handleUpdate, handleDelete };
}
