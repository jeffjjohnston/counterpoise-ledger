-- Passkeys: WebAuthn credentials that sign a user in to the iOS app in place
-- of the password (rust-api/server/src/routes/passkeys.rs). The routes are
-- off unless COUNTERPOISE_PASSKEY_RP_ID is set.
--
-- credential_id: the credential ID, base64url without padding, as the
-- authenticator sends it. user_handle: the WebAuthn user ID (a UUID) that the
-- authenticator keeps with the passkey and sends back at sign-in. All the
-- passkeys of one user have the same handle. credential: the serialized
-- webauthn-rs `Passkey` (the public key and the sign counter).
CREATE TABLE passkeys (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    credential_id TEXT NOT NULL UNIQUE,
    user_handle TEXT NOT NULL,
    credential TEXT NOT NULL CHECK (json_valid(credential)),
    name TEXT NOT NULL,
    created_at TEXT NOT NULL,
    last_used_at TEXT
);
CREATE INDEX passkeys_user ON passkeys (user_id);

-- The state of a passkey ceremony between its options request and its
-- finish request. A row is used once (the finish deletes it) and is good
-- for 5 minutes. challenge: the challenge, base64url without padding, as
-- the client data of the finish request names it. user_id, user_handle and
-- name: a registration only. client_key: a sign-in only, the SHA-256 hex of
-- the client's rate-limit key (never the address itself), so that one client
-- cannot hold all the sign-in challenges. state: the serialized webauthn-rs
-- state.
CREATE TABLE passkey_challenges (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    challenge TEXT NOT NULL UNIQUE,
    kind TEXT NOT NULL CHECK (kind IN ('registration', 'authentication')),
    user_id INTEGER REFERENCES users (id) ON DELETE CASCADE,
    user_handle TEXT,
    name TEXT,
    client_key TEXT,
    state TEXT NOT NULL CHECK (json_valid(state)),
    expires_at TEXT NOT NULL
);
CREATE INDEX passkey_challenges_expires ON passkey_challenges (expires_at);
CREATE INDEX passkey_challenges_client ON passkey_challenges (client_key, expires_at);
