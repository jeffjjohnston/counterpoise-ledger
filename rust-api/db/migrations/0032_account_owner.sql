-- Whose account this is: a label such as a person's name or "Joint". It is
-- only a label: it changes no one's access to the book. NULL means no owner
-- is set; a sub-account with no owner shows the owner of its parent.
ALTER TABLE accounts ADD COLUMN owner TEXT;

-- A client shows the column, so a change of it goes in the change log. This is
-- the trigger of migration 0025 with the new column in its list.
DROP TRIGGER accounts_update_change;
CREATE TRIGGER accounts_update_change
    AFTER UPDATE OF id, book_id, name, type, subtype, parent_id, is_active, is_favorite,
        is_investment_cash, icon, owner ON accounts
BEGIN
    INSERT INTO transaction_changes (book_id, transaction_id, kind) VALUES (NEW.book_id, NEW.id, 'account');
    INSERT INTO transaction_changes (book_id, transaction_id, kind)
        SELECT OLD.book_id, OLD.id, 'account' WHERE OLD.book_id IS NOT NEW.book_id OR OLD.id IS NOT NEW.id;
END;
