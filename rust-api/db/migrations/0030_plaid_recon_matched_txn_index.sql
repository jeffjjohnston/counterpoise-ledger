-- An index that leads with plaid_transaction_reconciliation.matched_transaction_id.
--
-- The only index that held the column was (plaid_account_link_id,
-- matched_transaction_id), where it is second, so SQLite could not seek on
-- it. Each lookup by matched transaction read every bank row of the book (the
-- auto-matcher's EXISTS, once per reconciled candidate of each pending bank
-- row), or of every book (the ON DELETE SET NULL action of each transaction
-- delete). It must lead with the column: a (book_id, matched_transaction_id)
-- index does not serve the foreign-key lookup, which names the column alone.
CREATE INDEX plaid_recon_matched_txn_idx
    ON plaid_transaction_reconciliation (matched_transaction_id)
    WHERE matched_transaction_id IS NOT NULL;
