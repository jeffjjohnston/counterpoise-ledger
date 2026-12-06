-- The idempotency keys of POST requests (rust-api/server/src/idempotency.rs).
--
-- A native client that sends a create and loses the answer (a timeout, a
-- dropped network) sends it again with the same `Idempotency-Key` header.
-- The server answers the second request with the stored answer of the first
-- and does not create a second row.
--
-- `scope` is the user that the book route's own authentication found
-- (`user:<id>`), so two users never share a key, and a caller that is no
-- longer authenticated gets no stored answer. A row with no `status`
-- is a request that is still running. Only a 2xx answer is stored; a failed
-- request deletes its row, so the client can try again. The prune job deletes
-- rows older than a day.
CREATE TABLE idempotency_keys (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    scope TEXT NOT NULL,
    idempotency_key TEXT NOT NULL,
    request_hash TEXT NOT NULL,
    status INTEGER,
    content_type TEXT,
    body BLOB,
    created_at TEXT NOT NULL,
    UNIQUE (scope, idempotency_key)
);
CREATE INDEX idx_idempotency_keys_created ON idempotency_keys (created_at);
