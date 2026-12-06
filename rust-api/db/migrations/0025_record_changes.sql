-- The change log of migration 0003 also logs accounts, payees and
-- securities, for the delta sync of a native client
-- (GET /api/b/{bookId}/records/changes). One log keeps one cursor and one
-- set of floor markers for a restore.
--
-- `kind` names the table of a row; `transaction_id` holds the ID of that
-- record. The rows from before this migration, and the floor markers, are
-- transactions. An UPDATE logs only when a column that a client shows
-- changes: a fold (migration 0012) is not one.
ALTER TABLE transaction_changes ADD COLUMN kind TEXT NOT NULL DEFAULT 'transaction'
    CHECK (kind IN ('transaction', 'account', 'payee', 'security'));

CREATE TRIGGER accounts_insert_change AFTER INSERT ON accounts
BEGIN
    INSERT INTO transaction_changes (book_id, transaction_id, kind) VALUES (NEW.book_id, NEW.id, 'account');
END;
CREATE TRIGGER accounts_update_change
    AFTER UPDATE OF id, book_id, name, type, subtype, parent_id, is_active, is_favorite,
        is_investment_cash, icon ON accounts
BEGIN
    INSERT INTO transaction_changes (book_id, transaction_id, kind) VALUES (NEW.book_id, NEW.id, 'account');
    INSERT INTO transaction_changes (book_id, transaction_id, kind)
        SELECT OLD.book_id, OLD.id, 'account' WHERE OLD.book_id IS NOT NEW.book_id OR OLD.id IS NOT NEW.id;
END;
CREATE TRIGGER accounts_delete_change AFTER DELETE ON accounts
BEGIN
    INSERT INTO transaction_changes (book_id, transaction_id, kind) VALUES (OLD.book_id, OLD.id, 'account');
END;

CREATE TRIGGER payees_insert_change AFTER INSERT ON payees
BEGIN
    INSERT INTO transaction_changes (book_id, transaction_id, kind) VALUES (NEW.book_id, NEW.id, 'payee');
END;
CREATE TRIGGER payees_update_change AFTER UPDATE OF id, book_id, name ON payees
BEGIN
    INSERT INTO transaction_changes (book_id, transaction_id, kind) VALUES (NEW.book_id, NEW.id, 'payee');
    INSERT INTO transaction_changes (book_id, transaction_id, kind)
        SELECT OLD.book_id, OLD.id, 'payee' WHERE OLD.book_id IS NOT NEW.book_id OR OLD.id IS NOT NEW.id;
END;
CREATE TRIGGER payees_delete_change AFTER DELETE ON payees
BEGIN
    INSERT INTO transaction_changes (book_id, transaction_id, kind) VALUES (OLD.book_id, OLD.id, 'payee');
END;

CREATE TRIGGER securities_insert_change AFTER INSERT ON securities
BEGIN
    INSERT INTO transaction_changes (book_id, transaction_id, kind) VALUES (NEW.book_id, NEW.id, 'security');
END;
CREATE TRIGGER securities_update_change
    AFTER UPDATE OF id, book_id, name, symbol, security_type, fetch_prices, fixed_price_micros ON securities
BEGIN
    INSERT INTO transaction_changes (book_id, transaction_id, kind) VALUES (NEW.book_id, NEW.id, 'security');
    INSERT INTO transaction_changes (book_id, transaction_id, kind)
        SELECT OLD.book_id, OLD.id, 'security' WHERE OLD.book_id IS NOT NEW.book_id OR OLD.id IS NOT NEW.id;
END;
CREATE TRIGGER securities_delete_change AFTER DELETE ON securities
BEGIN
    INSERT INTO transaction_changes (book_id, transaction_id, kind) VALUES (OLD.book_id, OLD.id, 'security');
END;
