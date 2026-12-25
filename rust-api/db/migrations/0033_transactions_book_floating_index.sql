-- The reconcile queue's candidate query (match_candidates in
-- rust-api/server/src/routes/reconcile.rs) reads the settled transactions of
-- its date window through idx_transactions_book_date_id, and the floating
-- ones of the book apart, when today is inside the window. A floating
-- transaction's stored date is not its effective date, so no date index
-- finds it. This partial index holds only the floating rows, which are few,
-- so the floating arm reads those rows and no others.
CREATE INDEX idx_transactions_book_floating
    ON transactions (book_id) WHERE is_floating;
