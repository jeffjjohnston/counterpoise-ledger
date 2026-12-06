-- A bank account whose recent rows the next sync must fetch again
-- (rust-api/server/src/routes/plaid_sync.rs).
--
-- The sync cursor belongs to the connection (`plaid_tokens.sync_cursor`), not
-- to one bank account. A sync drops the rows of an account that has no
-- mapping, and moves the cursor past them. When the owner maps that account
-- later, the next page from the cursor does not have those rows again.
-- `PUT sync/tokens/[id]/accounts` sets `backfill_pending` when it maps an
-- account that had no mapping. The next sync then fetches the connection from
-- the start for the accounts that have the flag, stages the rows that are not
-- staged yet, and clears the flag when it saves its cursor.
ALTER TABLE plaid_accounts
    ADD COLUMN backfill_pending INTEGER NOT NULL DEFAULT 0 CHECK (backfill_pending IN (0, 1));
