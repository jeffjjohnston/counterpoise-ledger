-- Owner notes for the weekly review (rust-api/server/src/routes/weekly_review).
--
-- A note is text that the owner wrote, or that came from an alert. The review
-- sends the live notes to the model. A note can end on a date.
-- `weekly_reviews.stale_notes` holds the notes that the review marked as
-- stale: [{noteId, reason}].
CREATE TABLE weekly_review_notes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    book_id INTEGER NOT NULL REFERENCES books (id) ON DELETE CASCADE,
    text TEXT NOT NULL,
    -- Local date (YYYY-MM-DD). The last day the note applies. NULL: no end.
    applies_until TEXT,
    -- A record of the alert the note came from, or NULL for a note written
    -- in the settings: {kind, category, title, payees, recurringRuleId,
    -- periodStart}. A copy, because the prune deletes old items.
    source TEXT CHECK (source IS NULL OR json_valid(source)),
    created_by INTEGER REFERENCES users (id) ON DELETE SET NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    -- The owner pressed Keep on a stale suggestion (UTC timestamp).
    kept_at TEXT,
    CONSTRAINT weekly_review_notes_book_id_id_unique UNIQUE (book_id, id)
);
CREATE INDEX weekly_review_notes_book ON weekly_review_notes (book_id);
ALTER TABLE weekly_reviews ADD COLUMN stale_notes TEXT
    CHECK (stale_notes IS NULL OR json_valid(stale_notes));
