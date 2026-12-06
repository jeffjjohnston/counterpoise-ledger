-- A security or an account that has investment splits cannot be deleted.
--
-- investment_splits has ON DELETE CASCADE from securities and from accounts
-- (0001_baseline.sql). A delete of either erased the investment history and
-- left the transactions and their ledger splits in place. The routes check
-- first and give their 400; these triggers stop every other writer (the
-- sqlite3 shell, a script, a defect in a route).
--
-- A trigger cannot change the cascade without a rebuild of the table, so it
-- refuses the delete instead. The cascade from a book delete must still work:
-- by the time SQLite deletes a book's securities and accounts, the book row is
-- gone, so the triggers let those deletes through.
--
-- The text of each RAISE starts with 'investment history:' so that a test or
-- a log search can find it.

CREATE TRIGGER securities_keep_investment_history BEFORE DELETE ON securities
WHEN EXISTS (SELECT 1 FROM investment_splits WHERE security_id = OLD.id)
    AND EXISTS (SELECT 1 FROM books WHERE id = OLD.book_id)
BEGIN
    SELECT RAISE(ABORT, 'investment history: the security has investment splits');
END;

CREATE TRIGGER accounts_keep_investment_history BEFORE DELETE ON accounts
WHEN EXISTS (SELECT 1 FROM investment_splits WHERE account_id = OLD.id)
    AND EXISTS (SELECT 1 FROM books WHERE id = OLD.book_id)
BEGIN
    SELECT RAISE(ABORT, 'investment history: the account has investment splits');
END;
