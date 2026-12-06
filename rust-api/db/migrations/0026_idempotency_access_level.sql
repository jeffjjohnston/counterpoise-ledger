-- The access level that a stored answer needs (rust-api/server/src/idempotency.rs).
--
-- The middleware authenticates a request with write access before it answers
-- from a key. An owner-only route (a Plaid Hosted Link session) needs more:
-- an owner who became an editor must not get the stored answer. The column
-- holds the highest level that the route's own checks accepted when the
-- request ran: `read`, `write` or `owner`. A replay asks for that level again.
-- NULL is a row from before this migration, or a request that checked no
-- level; the middleware then asks for write access only, as before.
ALTER TABLE idempotency_keys
    ADD COLUMN access_level TEXT CHECK (access_level IN ('read', 'write', 'owner'));
