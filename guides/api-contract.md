# API Contract

One of the guides [CLAUDE.md](../CLAUDE.md) points to. Read that file first;
it carries the rules that apply everywhere and says when to come here.

## What it is

`openapi/openapi.json` describes the routes a native client uses. The Rust
server writes it. Do not edit it by hand.

The source is `rust-api/server/src/openapi/`:

- `schemas.rs` — the component schemas, in document order. The name of each
  is the name of the type a client generates. `dsl.rs` gives the small
  vocabulary they are written in (`object`, `nullable`, `reference`,
  `.describe()`, ...), over utoipa's schema model. It writes the exact JSON
  Schema shape of the contract: no `format` on an integer, `anyOf` with
  `null` for a nullable field, and a required nullable field where the
  contract has one. The utoipa derive macros write other shapes, and a
  client's generated types follow the shape.
  The 18 request bodies, and the item schema `BulkPriceUpdate`, have
  another source (books, securities, accounts, security prices,
  transactions, payee create and rename, book members, login, API key create, Plaid
  link session):
  `schema_of`
  derives them from the structs that validate the bodies, with field types
  that keep the shape. See Typed bodies in
  [guides/api-route-patterns.md](api-route-patterns.md).
- `operations.rs` — the list of routes in the contract. Every path
  placeholder is a required integer path parameter, except `{date}`: a
  required `YYYY-MM-DD` string. An error status that a
  client must handle as a different case goes in the operation's `errors`
  list. An example is the 409 on transaction `PUT` and `DELETE`. A unit test
  fails when an operation is not in the route table of `routes/mod.rs`.
- `mod.rs` — builds the OpenAPI 3.1 document, and the `openapi` command.
- `lib/api-contract.ts` — `API_CONTRACT`, the number a client compares. The
  Rust server reads it at build time, with the package version.

`GET /api/version` is public and returns the package version and
`API_CONTRACT`. A deploy that sets `BUILD_COMMIT` (the Worker deploy) also
returns `commit`, because commits between releases share a version.

## Commands

- `npm run openapi:generate` — write `openapi/openapi.json`
  (`counterpoise-rust-api openapi`). The release script runs it after the
  version bump.
- `npm run openapi:check` — fail when the file is stale. CI runs this in the
  Rust job, and `cargo test` checks it too.
- `npm run openapi:types` — write `types/openapi.ts` from `openapi.json`
  (`scripts/openapi-types.ts`, no npm package). Run it after
  `openapi:generate` when a schema or an operation changes; the version alone
  does not change the file. `tests/scripts/openapi-types.test.ts` fails when the
  file is stale. The script supports only the JSON Schema keywords that the
  document uses, and fails on any other keyword that would change a type:
  give it a case when the document needs one.

## Types and mocks in the client

- A page or component that calls an operation of the document gives the call
  the generated type: `apiGet<ResponseOf<"listPayees">>(...)` from
  `@/types/openapi`. TypeScript then checks each field that the code reads,
  and checks the value against any hand-written type that it goes into. Do
  not cast an answer to a hand-written type.
- `types/db.ts` holds the database rows as the tests and the SQL helpers read
  them, with a `Date` for a timestamp. It is not an API type: the server
  sends a timestamp as an ISO string. A client type of a response, such as
  `AccountWithBalance` or `TransactionWithSplits` in `types/index.ts`, comes
  from `types/openapi.ts`.
- A DOM test that mocks a success response of an operation of the document
  must send a body that matches its schema, with the strict check of rule 5.
  `tests/setup-dom.ts` wraps the functions of `lib/api-client.ts` and fails
  the test when a mocked body does not match. Build the body with
  `tests/helpers/api-fixtures.ts`, which gives complete typed defaults.

## Rules

1. A pull request that adds or changes a route a native client uses registers
   it in `rust-api/server/src/openapi/operations.rs` and regenerates the file.
   CI enforces the regeneration.
2. Adding an optional field is additive. `API_CONTRACT` stays the same.
   Recent examples: the book response's optional `role`, and the transaction
   response's optional `createdBy`/`updatedBy`. The four book-member routes
   (`GET`/`POST /api/books/{bookId}/members`,
   `PUT`/`DELETE /api/books/{bookId}/members/{userId}`) were added the same
   way — new routes, registered in the operation list, do not bump
   the contract either.
3. Adding a value to an enum is a breaking change. A generated client decodes
   an enum as a closed set, so an unknown value fails the decode. Increase
   `API_CONTRACT`. The enums in the contract today are `AccountType`,
   `AccountSubtype`, `SecurityRow.securityType`, and
   `InvestmentSplitRow.action`.
   **Clients decode an unknown value to a fallback.** A client must not fail a
   whole response on one enum value it does not know: it decodes the value
   to an `unknown` case (Swift: a `RawRepresentable` enum with an
   `.unknown(String)` case, or a `String` field that the client maps), shows
   the row with a neutral label, and leaves any action that depends on the
   value off. Once every installed client does so, raise
   `MIN_CLIENT_CONTRACT` (rule 9) to the contract that brought the fallback,
   and an enum addition becomes additive for the clients that the server
   still serves.
4. Removing or renaming a field, changing a type, or removing a route is a
   breaking change. Increase `API_CONTRACT` and add a line to its history
   comment.
5. Response schemas are strict in the tests. The HTTP suite under
   `tests/http/` checks each response body against its component schema in
   `openapi/openapi.json`, through `contract()` in `tests/helpers/contract.ts`.
   That helper adds `additionalProperties: false` to every object, so an
   undeclared field fails the test. Fix the schema, not the handler.
6. The generated document strips `additionalProperties`, so a client accepts
   fields it does not know. That is what makes rule 2 safe.
7. When `API_CONTRACT` changes, the release notes name the minimum client
   version. See guides/release-and-deploy.md.
8. When practical, keep the previous fields for one minor release after a
   breaking change, so an installed client has a window to update.
9. **A client names its contract, and the server can refuse an old one.**
   A native client sends `X-Counterpoise-Contract: <the API_CONTRACT it was
   built for>` on every request. When that number is below
   `MIN_CLIENT_CONTRACT` (`rust-api/server/src/routes/system.rs`), the server
   answers `426` with `code: "client_too_old"`, and the app tells the person
   to update. `GET /api/version` is never refused and returns
   `minClientContract`, so a client can check before it does anything else.
   A request with no header (the web client, a script, an older app) or a
   header that is not a whole number passes. Raise the minimum only after the
   app that knows the new contract has shipped.
10. **An error has a stable `code` where a client must tell it apart.** The
    error body is `{ "error": "<message>" }`, and `code` is added for the
    errors a client handles in its own way (`codes` in
    `rust-api/server/src/error.rs`): `stale_write` (409, the row changed
    after you loaded it), `resync_required` (410, download all transactions
    again), `client_too_old` (426), and the two codes of rule 11. A client
    matches on `code`, never on
    the message text, and treats a code it does not know as no code. Adding a
    code is additive.
11. **A create can be sent again safely.** A `POST` to a book route
    (`/api/b/{bookId}/...`) with an `Idempotency-Key` header (1 to 255 visible ASCII characters, such as a
    UUID the client makes for each create) runs once per key and credential.
    Send it again with the same key and the same body after a timeout or a
    dropped network: the server answers with the first answer and the
    header `Idempotent-Replayed: true`, and makes no second row. The same key
    with another body gets `422` (`code: idempotency_key_reused`). While the
    first request runs, a second gets `409` (`code: idempotency_in_progress`):
    wait and send it again. A request that did not end with 2xx keeps no
    answer, so the client can correct it and send it with the same key. The
    server keeps a key for a day, and frees a claim that has had no answer
    for 15 minutes (its request ended without storing one). Before it
    claims a key or answers from
    one, the server authenticates the request as the route does (write
    access to the book), so a session that ended, a revoked key or a lost
    membership gets the route's error, not a stored answer. An answer of an
    owner-only route (a Plaid Hosted Link session) is stored with that
    level, and a replay asks for the owner again: an owner who became an
    editor gets the route's 403, not the stored answer. When that check
    fails with a server error, the answer is `500` and the route does not
    run: send the request again later with the same key. A key belongs
    to the user. A request without the header, and any other route, is not
    changed. The middleware is `rust-api/server/src/idempotency.rs`, on both
    targets.

## Investment routes

All of these have the tag `investments` and accept a bearer key or a cookie.
`listAccountMarketValues` is older; the others were added later. They are new
routes, so `API_CONTRACT` did not change.

| Operation | Route |
| --- | --- |
| `listInvestmentPositions` | `GET /investments/positions` |
| `listSecurities`, `createSecurity` | `GET`, `POST /securities` |
| `getSecurity`, `updateSecurity`, `deleteSecurity` | `GET`, `PUT`, `DELETE /securities/{id}` |
| `getSecurityDetail` | `GET /securities/{id}/detail` |
| `listSecurityLots` | `GET /securities/{id}/lots` |
| `listSecuritySplits` | `GET /securities/{id}/splits` |
| `listSecurityPrices` | `GET /securities/{id}/prices` |
| `putSecurityPrice`, `deleteSecurityPrice` | `PUT`, `DELETE /securities/{id}/prices/{date}` |
| `listPricesDue` | `GET /securities/prices-due` |
| `bulkUpdatePrices` | `POST /security-prices/bulk` |
| `fetchTiingoPrices` | `POST /security-prices/tiingo` |
| `getRealizedGainsReport` | `GET /reports/realized-gains` |

Each path is under `/api/b/{bookId}`. Rules to know:

- `putSecurityPrice` is not an upsert. It answers 404 when the security has no
  entry on the path date.
- A `priceDate` in the body that differs from the path date moves the entry.
  It answers 409 when the target date already has an entry.
- To add a price, use `bulkUpdatePrices`. It replaces an entry on the same
  date.
- `bulkUpdatePrices` drops an item that is not valid and does not report it.
  Read `count` in the result.
- `fetchTiingoPrices` writes no price. A price in the result is in decimal
  dollars, not micros. After a Tiingo rate limit (429), the server sends no
  more requests. It lists each remaining symbol in `errors` with the message
  "Not fetched: the Tiingo request limit was reached", and the result has
  `rateLimited: true`; a client that asks in batches sends no more. It
  answers 500 when the server has no Tiingo key, and 400 for more than 50
  symbols. A symbol that is not a ticker gets an error and no request.
- `updateSecurity` answers 409 when another security of the book has the
  symbol.
- `createTransaction` and `updateTransaction` document the 400 messages of
  their investment splits. Test them in `tests/http/`.

## Bank connection routes

`createPlaidLinkSession` (`POST /sync/link-sessions`) and
`checkPlaidLinkSession` (`POST /sync/link-sessions/{id}/check`) have the tag
`sync`. They are new routes, so `API_CONTRACT` did not change. The field
`restart` of `CreatePlaidLinkSessionBody` is optional. Without it, the create
continues the open session of the same connection, if there is one. Only an
owner of the book can call them (403 for an editor or a viewer). `status` in
`PlaidLinkSession` is a string and not an enum, so a later value does not
break a generated client: treat an unknown value as `failed`. See
[plaid-sync.md](plaid-sync.md#connect-and-reconnect-hosted-link) for the
flow.

## Auth in the contract

Data routes accept a cookie session or `Authorization: Bearer cpk_...`.
Credential routes (password change, API key list, mint, and revoke, and the
passkey registration, list and delete) accept the cookie only, through
`cookie_session()` in `rust-api/server/src/routes/auth.rs`. A device that
holds one key must not be able to mint another, or add a way to sign in.

**Sign-out of a native client.** `deleteCurrentApiKey`
(`DELETE /api/auth/api-keys/current`) is the one credential route that takes
a bearer key, and it takes nothing else: a cookie or an OAuth access token
gets 401. It revokes the key in the `Authorization` header, whatever limits
the key has. The user's other keys and sessions stay, and an open book socket
of the key closes. A client reads the answer in this way:

| Answer | Meaning | What the client does |
| --- | --- | --- |
| 200 | The key is revoked. | Clear the local state. |
| 401 | The key is not live: it was revoked before, or it expired. | Clear the local state. |
| 429, 5xx, or no answer | The key can still be live. | Send it again, or tell the person that the key stays in the list at `/settings#api-keys` until they revoke it there. |

A second request after a lost answer gets 401, so it is safe to send again.

A key can carry limits (`CreateApiKeyBody`): `bookIds` (the books it may
reach), `readOnly`, and `expiresInDays`. Give a native app a key with the
books it needs and an expiry. Outside its books a key gets 404 `Book not
found`, as for a book the user is not a member of, and `GET /api/books` lists
only its books. A write with a read-only key gets 403 `This key or connection
can only read`. A key with a book list or read-only cannot make a book (403).
After `expiresAt` the key gets 401 as a revoked key does. The server checks
the limits in `authenticate_book` and the MCP book gate, from
`rust-api/server/src/credential_limits.rs`.

A failed bearer attempt counts in the `ApiKey` rate-limit scope against the
pair of client IP and the key's first 6 characters (`cpk_` or `cpo_` and two hex digits; any other value shares one bucket, so at most 513 buckets per address), not the IP alone. A device that keeps
sending a revoked key therefore locks only that key's bucket, and a
replacement key on the same address works at once. A valid key clears its own
bucket. The lock is answered as 401, not 429: the key check in `principal()`
(`rust-api/server/src/auth.rs`) reports only that there is no caller, as it
does for a bad key. The limiter is `rust-api/server/src/rate_limit.rs`.

A key grants everything the cookie grants, except the password change and
key management. That includes routes outside this contract: securities,
recurring rules, reports, settings, issue reports, system status, WebMCP, and
the bank-sync routes under `/api/b/{bookId}/sync/` (only the two Hosted Link
routes are in the contract). The contract lists what
the client uses. It does not limit what a key can reach.

A native client must not send `Origin` or `Sec-Fetch-Site`. The server's
cross-origin check (`rust-api/server/src/security.rs`) rejects a write whose
`Origin` host differs from `Host`.

### Passkey sign-in

A passkey (WebAuthn) takes the place of the password step for the iOS app.
After a passkey sign-in the app has the same cookie session as after
`login`, and mints its API key as before. The routes are
`rust-api/server/src/routes/passkeys.rs`, with the `webauthn-rs` crate.

| Operation | Route | Credential |
| --- | --- | --- |
| `startPasskeyRegistration` | `POST /api/auth/passkeys/registration/options` | Cookie |
| `registerPasskey` | `POST /api/auth/passkeys/registration` | Cookie |
| `listPasskeys` | `GET /api/auth/passkeys` | Cookie |
| `deletePasskey` | `DELETE /api/auth/passkeys/{id}` | Cookie |
| `startPasskeySignIn` | `POST /api/auth/passkeys/login/options` | None |
| `signInWithPasskey` | `POST /api/auth/passkeys/login` | None |

- **Turn it on** with `COUNTERPOISE_PASSKEY_RP_ID`, the relying party ID: a
  bare domain, such as `books.example.com`. The expected origin is
  `https://<rp-id>`. It need not be the server's host. Without the setting,
  each route answers `404` (`{"error": "Passkeys are off"}`), so a client
  that gets `404` from `startPasskeySignIn` shows no passkey button. A value
  that is not a domain stops the start, on both targets.
- **The domain** must serve `/.well-known/apple-app-site-association` with
  the app under `webcredentials`, and the app must have the
  `webcredentials:<rp-id>` Associated Domain. When the RP ID is the server's
  own host, `APPLE_APP_IDS` (below) gives that file.
- **Bodies are the standard WebAuthn JSON**, with base64url fields and no
  padding: the options go to `ASAuthorizationPlatformPublicKeyCredentialProvider`
  (or `navigator.credentials`) as they are, and the credential or assertion
  comes back as the platform gives it. The server finds the ceremony by the
  challenge in `clientDataJSON`, so the finish request needs no other field.
  A challenge is good for 5 minutes and is used once.
- **Registration** needs a resident key and user verification: sign-in is
  discoverable (`allowCredentials` is empty). The options exclude the user's
  passkeys, and all the passkeys of a user share one user handle.
  `startPasskeyRegistration` takes an optional `name` (1 to 100 characters;
  default `Passkey`). A credential ID that is registered already gets `409`.
- **Sign-in** counts each failure in the `Login` rate-limit scope against the
  client address; a lock is `429` with `Retry-After`. At most 10 sign-in
  challenges from one client, and 1000 in all, wait at one time; past that,
  `startPasskeySignIn` answers `429` with `Retry-After: 300`. Each failure is
  `401` `Passkey sign-in failed`, whatever the cause. The server stores the
  sign counter after each use, and refuses one that does not go up. It
  stores the use only over the credential that it checked, so two sign-ins
  at the same time with one passkey cannot both pass on the old counter: the
  second gets `401`.
- **A deleted passkey** signs in no more. The sessions that it started stay,
  and so does the device's API key. For a lost device, change the password
  (this ends the other sessions), then revoke the API key.
- **The web client** lists the passkeys at `/settings#passkeys`, each with a
  delete button (`components/account/PasskeyManager.tsx`). It hides the
  section when `listPasskeys` answers `404`. It has no passkey sign-in and no
  registration.
- **On the Worker**, `webauthn-rs-core` 0.6.3 trapped at registration
  (`SystemTime::now()` on wasm32). The workspace builds a patched copy,
  `rust-api/vendor/webauthn-rs-core` (see its `VENDORED.md`), until a release
  has the fix. The passkey HTTP suite runs on both servers, so
  `npm run test:http:worker` fails if the trap comes back.

### Signing in through Cloudflare Access

A deployment behind Cloudflare Access refuses a request that carries
neither an Access cookie nor an Access token, before the server sees it. A
browser signs in on Access's own page and keeps its cookie. A native client
has no cookie jar to share, so it gets a token through a hand-off:

1. The client makes a random `state` (16 to 128 base64url characters) and
   opens `GET /api/auth/access-handoff?state=...` in the system's web
   authentication sheet (`ASWebAuthenticationSession` on Apple platforms).
2. Access signs the person in and forwards the request with its application
   token in `Cf-Access-Jwt-Assertion`.
3. The route answers `303` to `counterpoise://access?token=...&state=...`,
   with `Cache-Control: no-store`.
4. The client checks that `state` is the one it made, keeps the token, and
   sends it in the `cf-access-token` header of every request, beside its
   bearer key. When Access refuses the token, because its session ended, the
   client runs the hand-off again.

The route is `rust-api/server/src/routes/access_handoff.rs`. It never
verifies the token. It only hands back what Access forwarded, to the one
fixed callback scheme, and Access verifies the token on every later request.
It answers `404`, as an unknown API path does, on the native server and to a
Worker request that has no token, and `400` to a bad `state`. It is not in
`routes.json` or the OpenAPI document: it is a browser redirect, not a JSON
route. Its HTTP tests run on both servers.

#### The https callback (universal link)

Another app on the device can register the `counterpoise://` scheme. A client
that sends `callback=https` gets `303` to
`/api/auth/access-handoff/done#token=...&state=...` on the same host instead.
It opens the sheet with `ASWebAuthenticationSession.Callback.https(host:path:)`
(iOS 17.4, macOS 14.4) for that host and path, so the sheet ends at that URL
for this app only. The token and the state are in the fragment, so they are in
no request line and no log. A browser that loads the page all the same gets
"Return to the Counterpoise app". Any other `callback` value keeps the scheme,
so the current apps work as before.

The https callback needs, outside the code:

- `APPLE_APP_IDS` on the Worker: a comma list of `TEAMID.bundle.id` (for
  example `ABCDE12345.com.example.ios,ABCDE12345.com.example.mac`).
  `GET /.well-known/apple-app-site-association` lists them under
  `webcredentials`, which the https callback requires. Without the variable it
  answers `404`.
- A Cloudflare Access bypass for `/.well-known/apple-app-site-association`:
  Apple's CDN reads it with no Access session.
- The `webcredentials:<host>` Associated Domain in each app.

The Access token is not a Counterpoise credential. The client still needs
its API key, and the API gate still checks it.

## Delta sync

`GET /api/b/{bookId}/transactions/changes` (`listTransactionChanges`) lets a
native client keep a local copy of the transactions. The handler is
`rust-api/server/src/routes/transaction_changes.rs`. It reads in one read
transaction, so the cursor and the rows agree.

- Full mode (no `since`): the transactions with `id > afterId`, in ID order,
  `limit` at a time (default 2000, maximum 5000). `hasMore` is true when more
  rows follow.
- Delta mode (`since=N`): the transactions of the book with a log row after
  `N`. The ones that exist are in `transactions`. The others are in
  `deletedIds`.
- `cursor` is the newest `seq` of the full log, or 0 when the log is empty.
  The log starts with a floor marker at the time of migration 0003 in
  microseconds, so a real cursor is a large number (about 1.8 × 10^15). It
  stays below 2^53.
  The client keeps the cursor of the first page of a full download. After the
  last page, it requests the delta since that cursor. That delta holds the
  changes made during the download.
- 410 when `N` is newer than the log, when `N` is below the newest floor
  marker (a restore; see
  [database-management.md](database-management.md#backups-and-restore)), or
  when more than 5000 transactions changed. The client then does a full
  download.

The DTOs come from `load_transactions`, so they are the same as the
DTOs of `listTransactions`. Each change to a transaction, a split or an
investment split adds a row to `transaction_changes` (see
[schema.md](schema.md)).

A change to a payee, an account or a security does not log the transactions
that embed it. This is deliberate: one account rename would log every
transaction of that account. Thus a client that syncs with this route must
not show the embedded `payee`, `account` and `security` objects. It must look
up each one by `payeeId`, `accountId` or `securityId` in its own copy of
those tables, which it keeps with `listRecordChanges` below.

### Accounts, payees and securities

`GET /api/b/{bookId}/records/changes` (`listRecordChanges`,
`routes/record_changes.rs`) keeps that copy. Without `since` it gives every
account, payee and security of the book (the lists are small, so there are no
pages). With `since` it gives the changed records that exist and, under
`deleted`, the IDs of the changed ones that do not. An account comes without
a balance: the client computes balances from its transactions.

The route reads the same log as `listTransactionChanges` (migration 0025 adds
its `kind` column), so the two share one cursor, one set of floor markers and
the same 410 rules. A client can request both with the one cursor that it
keeps. An UPDATE logs a record only when a column that a client shows
changes, not a fold. A security price is not in this feed.

## Live updates

`GET /api/b/{bookId}/socket` (`openBookSocket`) is a WebSocket. It accepts a
bearer key like any data route, and a cookie only from the app's own origin.
`openapi.json` lists it with a 101 response, but a generated client cannot
use it: the client opens it with a WebSocket client and reads the messages by
hand. A request that fails authentication gets the HTTP error of any data
route (400, 401, 404, or 403 for a cookie from another origin) and no
upgrade.

The server sends JSON text messages and reads none. The first is
`{"type":"ready"}`: the socket is listening, and the client reads again
everything it shows, since a hint of the gap before it is lost. Then each
`{"type":"change","tables":[...]}` names the tables that changed in this
book, and carries no row data. A client reads again the data of each table it
shows. A client ignores a message of another `type`.

The server checks the credential again when a session logs out or changes its
password, when a key is deleted, when the book's members change, and every
five minutes. A credential that no longer reads the book closes the socket
with code 4000 + the HTTP status that a request would get: 4401, 4403 or
4404. Do not reconnect after one of these: the next attempt gets the same
answer. After any other close, such as 1001 (the server shuts down), 1013
(the client fell behind) or a dropped network, reconnect with a growing
delay. A browser reports a refused handshake as 1006, without its status, so
the web client sends the same `GET` without the upgrade after a socket that
closed before `ready`: 400 means the credential still reads the book, and
401, 403 or 404 means stop. The server pings every 25 seconds.

On the Worker, the same path, messages and close codes apply, with these
differences. The Durable Object holds the socket with hibernation, and it has
no timer, because a timer would keep it awake:

- A hint goes out after the object's next event (a request or an alarm), not
  from a poll. Each write reaches the object as a request, so a write gives
  its hint at once.
- The object checks the credential again when a session or a key is
  revoked, when the book's members change, and at each alarm. It does not
  check every five minutes.
- The object sends no ping. A client must not take a quiet socket as a dead
  one. It reconnects when the socket closes.

These table names can occur in a hint:

| Table | Changes when |
| --- | --- |
| `transactions`, `transaction_splits` | A transaction is created, updated or deleted. |
| `investment_splits` | A transaction writes, replaces or deletes its investment splits. |
| `investment_lots` | The server rebuilds the lots of an account and security. Each transaction write that touches an investment split does this in the same commit. |
| `securities` | A security is created, updated or deleted. |
| `security_prices` | A price is entered, deleted, fetched or bulk updated. |
| `accounts`, `payees`, `books`, `book_members` | The account, payee, book or its membership changes. |
| `recurring_rules`, `recurring_template_splits` | A recurring rule or its template changes. |
| `plaid_accounts`, `plaid_transaction_reconciliation` | A bank link or its reconciliation changes. |

A trade therefore sends `transactions`, `transaction_splits`,
`investment_splits` and `investment_lots` in one frame. A change to the price
of a security sends only `security_prices`. Database triggers on each table
count the changes, so a write from any process sends a hint, and a write that
rolls back sends none. A fixed-price security has no price rows: its price is
a column of `securities`.
