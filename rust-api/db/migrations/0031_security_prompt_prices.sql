-- Whether the prices-due list asks for a price of this security.
--
-- A security with no price feed (fetch_prices = 0) and no fixed price is in
-- that list each market day. A fund whose value comes only on a quarterly
-- statement cannot be answered daily: 0 keeps it out of the list. It is not a
-- fixed price: the security is still valued at its newest recorded price.
ALTER TABLE securities
    ADD COLUMN prompt_prices INTEGER NOT NULL DEFAULT 1 CHECK (prompt_prices IN (0, 1));

-- A client shows the column, so a change of it goes in the change log. This is
-- the trigger of migration 0025 with the new column in its list.
DROP TRIGGER securities_update_change;
CREATE TRIGGER securities_update_change
    AFTER UPDATE OF id, book_id, name, symbol, security_type, fetch_prices, fixed_price_micros,
        prompt_prices ON securities
BEGIN
    INSERT INTO transaction_changes (book_id, transaction_id, kind) VALUES (NEW.book_id, NEW.id, 'security');
    INSERT INTO transaction_changes (book_id, transaction_id, kind)
        SELECT OLD.book_id, OLD.id, 'security' WHERE OLD.book_id IS NOT NEW.book_id OR OLD.id IS NOT NEW.id;
END;
