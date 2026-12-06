-- Limits on a credential that is not the owner's own sign-in: an API key
-- (a native app, a script) and an OAuth grant (an MCP client). Without
-- them, each reached every book of the user at the user's full level, the
-- LLC book too (rust-api/server/src/credential_limits.rs).
--
-- book_ids: a JSON array of the books the credential may reach, or NULL for
-- every book of the user. read_only: 1 when the credential may only read.
-- expires_at (keys only): after it the key no longer signs in; NULL never.
ALTER TABLE api_keys ADD COLUMN book_ids TEXT
    CHECK (book_ids IS NULL OR json_valid(book_ids));
ALTER TABLE api_keys ADD COLUMN read_only INTEGER NOT NULL DEFAULT 0
    CHECK (read_only IN (0, 1));
ALTER TABLE api_keys ADD COLUMN expires_at TEXT;
ALTER TABLE oauth_grants ADD COLUMN book_ids TEXT
    CHECK (book_ids IS NULL OR json_valid(book_ids));
ALTER TABLE oauth_grants ADD COLUMN read_only INTEGER NOT NULL DEFAULT 0
    CHECK (read_only IN (0, 1));
