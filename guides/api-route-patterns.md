# API Route Patterns

One of the guides [CLAUDE.md](../CLAUDE.md) points to. Read that file first;
it carries the rules that apply everywhere and says when to come here.

The Rust server (`rust-api/server/`) serves every API route. No other process
has API handlers. In development, Vite forwards each `/api/*` request to Rust.
See [architecture.md](architecture.md).

A route does not check the origin of a write and does not set the security
headers: the layers in `rust-api/server/src/security.rs` do this for every
route, before the handler. A route still authenticates its own requests
(`authenticate_book`, or the session and key helpers in `auth.rs`). Before the
router, the layers refuse an `/api/` request that has no session cookie and no
bearer header with 401, unless its path is public or is `/api/mcp`. Thus a
wrong method gives 401, not 405, to a request without credentials. An `/api/`
path that no route matches gets 404. See "Security layers" in
[architecture.md](architecture.md).

## Add a Route

1. Write the handler in the route area under
   `rust-api/server/src/routes/` (for example `payees.rs`).
2. Add one line for it to the route table in `routes/mod.rs`
   (`GET "/api/b/[bookId]/things" "things.list" => list_things,`). Then write
   `rust-api/routes.json` again from the table:
   `UPDATE_ROUTES_JSON=1 cargo test --manifest-path rust-api/Cargo.toml -p
   counterpoise-rust-api routes_json`. Do not edit the JSON file by hand: a
   Rust test fails when it does not match the table.
3. Add HTTP cases to `tests/http/` (see [testing.md](testing.md)). When a
   native client uses the route, add it to the contract too: see
   [api-contract.md](api-contract.md).

## Book-Scoped Pattern

A book route authenticates first, then binds the book ID into every query:

```rust
pub(crate) async fn list_payees(
    State(state): State<AppState>,
    Path(raw_book_id): Path<String>,
    RawQuery(raw_query): RawQuery,
    headers: HeaderMap,
) -> ApiResult {
    let book = authenticate_book(
        &state, &headers, &raw_book_id, AccessLevel::Read, "Failed to fetch payees",
    )
    .await?;
    let params = first_query_values(raw_query.as_deref());
    // ...
    let rows: Vec<PayeeListRow> = state
        .database
        .query("SELECT ... WHERE p.book_id = ?1 ...", &params![book.book_id(), /* ... */])
        .map_err(|cause| internal_error(cause, "Failed to fetch payees"))?;
    Ok(Json(to_value(rows).expect("payee rows serialize")))
}
```

- **Errors**: return `ApiResult` (`Result<Json<Value>, ApiError>`). Every
  failure keeps the `{ "error": message }` envelope. Use `error(status,
  message)` for a fixed message, `error_owned()` for a message built from the
  request, and `internal_error(cause, message)` for a database failure. It
  logs the cause and answers 500 with the route's message. They are in
  `rust-api/server/src/error.rs`.
- **Bodies**: read the body as `Bytes` and parse it with `parse_json_body()`
  or `from_json_bytes()` in `validation.rs`. A body that is not JSON, an
  empty body included, is the client's error: `parse_json_body()` answers
  400 `Invalid JSON body`. Then validate it with a typed
  body (`typed_body()` and a struct such as `CreateAccountBody`), or with a
  typed validator where the domain has not moved yet. See "Rust request
  validation and references" and "Typed bodies" below.
- **Never pass a raw body on to SQL.** A validator carries only the declared
  fields into a write. That is what stops a client setting `book_id`, `id`,
  or any other column it does not own.
- **Referenced IDs**: an ID that references another row (`parentId`,
  `payeeId`, `balanceAccountId`, `registerAccountId`, …) must be proved to belong to this book
  before use. A validator proves the shape of an ID, not that it is yours.
  `require_account_parent()` in `validation.rs` checks `id` **and** `book_id`;
  follow that pattern.
- **SQL**: run a query on `state.database` (`ledger_db::Database`) through
  the `ledger_db::store::Sql` trait: `query`, `query_row`, `query_optional`,
  `execute` and `exec_batch`, with `?N` placeholders and `params!`. A row
  struct derives `ledger_db::store::FromRow`, which reads each field from the
  column of its name (`#[row(rename = "...")]` names another). The calls are
  synchronous, and this API is the one the Workers build will run on. Use the
  helpers of `ledger_db::sql` (`today_literal()`, `EFFECTIVE_DATE`,
  `in_integers`, `json_rows`, `json`) and the rules in
  [database-management.md](database-management.md#sql-rules). Build a
  statement with optional clauses with `ledger_db::store::Builder`, which
  numbers its `?N` binds. Open a write transaction with `write_transaction`
  in `rust-api/server/src/db_scope.rs`, and a read that must see one
  snapshot with `read_transaction`: the closure gets the transaction and
  returns `Result<_, ApiError>`, and a database error becomes a 500 with the
  route's failure message. A helper that runs inside one takes
  `&impl Sql`, so the same function serves the database and a transaction.
  The HTTP tests are what check a query.

## Access Levels

`authenticate_book(state, headers, raw_book_id, level, failure_message)` in
`rust-api/server/src/book_auth.rs` checks the caller's membership of the book
at a level, not just that a book exists. It accepts the session cookie or an
API key. There are three roles — owner, editor, viewer — and three levels —
`AccessLevel::Read`, `Write` and `Owner`. `Read` accepts every role. `Write`
accepts owner and editor. `Owner` accepts owner only.

**Every handler gives its level in its own body.** A GET handler gives
`AccessLevel::Read`. An owner-only handler gives `AccessLevel::Owner`. Every
other handler gives `AccessLevel::Write`.

A static test, `tests/lib/book-access-levels.test.ts`, reads each
`/api/b/[bookId]` route in `rust-api/routes.json`, finds its handler through
the lines of the route table in `routes/mod.rs`, and checks the `AccessLevel::` in the
handler's body against the level its method implies (GET → `Read`,
everything else → `Write`, unless the route is one of the owner-only Plaid
routes below). A level in a private helper is not seen. A route that
authenticates in a shared helper (the TypeSafe suggestion routes in
`typesafe_suggestion.rs`) is named directly in the test instead, so its exact
call still has to match. The test also checks every MCP tool the same way,
against the level each Rust tool handler gives `caller.book` — see
[mcp-server.md](mcp-server.md). The book CRUD and member routes under
`/api/books/` are outside that scan and give their level by hand the same way.

Owner-only routes under `/api/b/[bookId]/` — an editor is refused even
though editors can write everywhere else, and the static test enforces this:

- `POST /api/b/[bookId]/sync/tokens` (Plaid link)
- `PUT` and `DELETE /api/b/[bookId]/sync/tokens/[id]` (Plaid unlink and rename)
- `PUT /api/b/[bookId]/sync/tokens/[id]/accounts` (map bank accounts)
- `POST /api/b/[bookId]/sync/link-sessions` and
  `POST /api/b/[bookId]/sync/link-sessions/[id]/check` (Plaid Hosted Link:
  connect and reconnect a bank). They make or change bank credentials, so
  they are owner-only like the other connection writes. See
  [plaid-sync.md](plaid-sync.md#connect-and-reconnect-hosted-link)

Owner-only under `/api/books/`: rename the book, change `upcomingDays`,
delete the book; add a member, change a member's role, and remove another
member. `DELETE /api/books/[bookId]/members/[userId]` authenticates at
`Read` and then checks the role by hand, because it allows one case a level
alone cannot express: any member may remove their own row (leave the book)
without being an owner.

`authenticate_book` answers:

- Not a member: **404** `{ "error": "Book not found" }`. This does not tell a
  stranger that the book exists.
- A member below the level: **403**. `{ "error": "You have read-only access
  to this book" }` for `Write`; `{ "error": "Only an owner can do this" }`
  for `Owner`.

It returns an `AuthenticatedBook` with the numeric book ID, the user ID and
the role. Use its book ID for scoped queries and its user ID for event
attribution.

**A write helper takes a proof, never a raw book ID.** A helper that writes
book data takes `&BookAccess<'_, Write>`. An owner-only helper (the Plaid
Hosted Link sessions and the Plaid account refresh) takes
`&BookAccess<'_, Owner>`. The helper reads the book ID from the proof
(`access.book_id()`). The handler gets the proof from its `AuthenticatedBook`:
`book.write()?` or `book.owner()?`. These check the role in memory, and a
refusal is the same 403 that `authenticate_book` gives. A helper that only
reads can keep `book_id: i32`, because its SQL binds the book.
`rust-api/server/src/book_scope.rs` makes the proofs.

The reason: the security review of 2026-10-05 found an owner-only write that
ran at `Read`. `GET .../sync/tokens/[id]/accounts?refresh=true` (now
`POST .../accounts/refresh`) rewrote the account mappings for a viewer. The static test reads only the level in the
handler body, so it cannot see the level that a helper needs. The compiler
checks a type: a handler that has only `BookAccess<Read>` cannot call a write
helper.

A job with no user (the Plaid sync, the recurring rules and the TypeSafe
cleanup) uses `BookAccess::for_system_job(book_id)`. Only the jobs that
`scheduler/mod.rs` and the `/api/cron/*` routes run may call it. An MCP tool that
calls a write helper directly, not through a route, gets its proof from
`caller.book(...)` and `write_access(&book)` in `mcp/call.rs`.

A removed member's open book socket closes at once with code 4404: the hint
that names `book_members` makes each socket of the book check its credential
again. Every *data* request answers 404 at once too, because each one
re-checks membership.

## Route Areas

The sections below record the rules of each route area. Many of them come from
the former Node handlers: the contract kept their behavior, so a client saw no
change when the routes moved to Rust. "Node" below names those former
handlers.

### Book members

`authenticate_book` reads `book_members` on each request. Book-member reads
use `Read`; additions and role changes use `Owner`. Removing yourself uses `Read` and checks the
target user, while removing someone else requires `Owner`. Member writes lock
the book's membership rows inside one transaction before checking the actor
and the last-owner rule. The Rust `book-member-add` rate-limit scope counts
unknown usernames, while an already-added user gets the same public error.

The read-only account detail, payee, report, search, and pending-count handlers
are in `rust-api/server/src/routes/{accounts,payees,reports,search,sync}.rs`.
Each asks for `AccessLevel::Read`. Report and search date filters use the
effective date: a floating transaction uses today's local calendar date,
bound from Rust, while a settled transaction uses its stored date. Report
aggregates cast to integer JSON values.
`tests/http/` covers these contracts.

The account and payee writes are also in Rust: `POST /accounts`,
`PUT` and `DELETE /accounts/[id]`, `POST /payees`, and `PATCH` and `DELETE /payees/[id]`.
They keep these Node rules:

- An investment account and its cash sub-account change in one transaction.
  The update applies the pair rule with `??`, so a `subtype` sent as `null`
  still counts as the stored subtype for that request.
- Node reads the account `[id]` path with `parseInt(id)`, so `0x1F` is
  account 31. Book IDs use `parseInt(id, 10)`. Both forms skip JavaScript
  whitespace only: U+FEFF is skipped and U+0085 makes the ID NaN. Use
  `parse_int_auto_radix` or `parse_int_prefix` in `validation.rs`, never
  Rust's `trim` or `str::parse`. For a value that Node reads with `Number()`
  or `z.coerce.number()`, use `parse_js_number`, which also refuses the `inf`
  and `nan` words that Rust's `f64` parser accepts.
- A path ID that is not a number is 400 (`Invalid account id`). A path ID
  outside the int4 range names no row, so it is 404 (`Account not found`),
  as for an ID that matches no row. `path_row_id()` and
  `path_row_id_number()` in `validation.rs` give both answers; the book ID
  of every book route goes through them too (400 `Invalid book ID`, 404
  `Book not found`). The Node server answered 500 for both, because its
  query failed; that was not kept.
- The account `PUT` reads the path ID, then the body, then looks the
  account up. A `PUT` with no body is 400 `Invalid JSON body`, not the 500
  that it once was.
- The payee name uses JavaScript whitespace for trim and collapse. Rust's
  `char::is_whitespace` differs at U+0085 and U+FEFF, so use
  `is_js_whitespace` in `validation.rs`.
- `POST /payees` returns the stored payee for a case variant (the exact
  spelling first, then the oldest). It lowercases the name in Rust and
  compares it with SQL `lower()`, which folds Unicode case
  (`ledger_db::functions`).

The investment and security routes are in
`rust-api/server/src/routes/{investments,securities,realized_gains}.rs`:
`investments/positions`, `investments/account-values`, `securities` GET and
POST, `securities/[id]` GET, PUT and DELETE, `securities/[id]/detail`,
`securities/[id]/lots`, `securities/[id]/splits`, and
`reports/realized-gains`. The net worth chart reads
`GET /api/b/[bookId]/reports/net-worth-history` (`routes/net_worth.rs`).
With `groupBy=account`, the response adds `groups` (the top-level asset and
liability accounts with a value that is not zero at one or more points,
ordered by name) and each point adds `groups` (one value for each group, in
the same order). Each account value, and the market value of an investment
account, goes to its top-level ancestor. Another `groupBy` value is 400
`Invalid groupBy`. Without `groupBy`, the response has `points` only.
`today` (optional, `YYYY-MM-DD`) is the caller's today: the default of
`endDate`, and the date from which the last point uses the newest price
(see [securities-and-prices.md](securities-and-prices.md)). Without it, the
server's today in the app's zone. The dashboard sends the browser-local date
as `endDate` and `today`. The
register chart reads `GET /api/b/[bookId]/accounts/[id]/balance-history`
(`routes/account_balance.rs`): the balance at each month end and at
`endDate`, from the month of the later of `startDate` and the first split.
It takes the dates as the net worth route does. The balance is the ledger
sum of the own splits of the account by effective date, as the register
running balance is; the splits of a child account are not added. An ID that
`parse_int_auto_radix` cannot read as an int4 value is 400
`Invalid account id`, and an account of another book is 404
`Account not found`. `find_book_account()` and
`balance_before()` in that file are shared with the MCP tool
`get_account_balance_history`. The
payee page chart reads `GET /api/b/[bookId]/reports/data?payeeId=N`. The
`payeeId` is optional. A value that is not a positive integer gives 400
`Invalid payeeId`. The filter works on the rows of this book, so a payee of
another book gives `{"splits": [...]}` with no rows. The MCP tool
`get_report_data` has no payee filter. The
security `[id]` routes use `parseInt(id, 10)`: an unparsable ID is 400
`Invalid security id`, and an ID outside the int4 range is 404
`Security not found`, before the body is read. A clashing symbol on `PUT`
is a 409, as on create.
`tests/http/investments.test.ts` and `securities.test.ts` compare full bodies
with snapshots.

The price routes are in `rust-api/server/src/routes/security_prices.rs`:
`securities/[id]/prices` GET, `securities/[id]/prices/[date]` PUT and DELETE,
`securities/prices-due`, `security-prices/bulk`, and `security-prices/tiingo`.
They keep these Node rules:

- `PUT` refuses a NaN ID (400) or an ID outside the int4 range (404
  `Security not found`) first, then reads and validates the body.
  A new `priceDate` moves the entry, and a move onto an occupied date is 409.
- `source` is not validated. A value that is not a string or null is stored
  as JavaScript `String(value)`, which `js_string` in `validation.rs` gives.
- The bulk write drops each item that fails the item schema. It is 400 only
  when no item is left. An update keeps the stored source; an insert has the
  source `manual`. All items change in one transaction.
- The Tiingo route checks the key before it reads the body. Each symbol is
  put into the URL as `String(symbol)`, without encoding. A failure message
  names the symbol as Node does. A V8 TypeError in Node names a minified
  variable, so the test compares only the end of those messages. A Tiingo
  body that is not JSON gets a different message in Rust.
- `prices-due` falls back to the last weekday in the server time zone.
- `GET prices` takes `limit` (default 50, cap 5000), `offset`, and the
  optional `startDate` and `endDate`. Both dates are inclusive and filter
  `price_date`. `totalCount` and `hasMore` count only the rows in the range.
  A bad date is 400 `Invalid ISO date`. A `startDate` after `endDate` is 400
  `startDate must not be after endDate`. The security price chart reads up to
  5000 rows with this route. The order stays newest first.

`tests/http/security-prices.test.ts` starts a Tiingo mock and gives the
server its URL.

The transaction routes are in `rust-api/server/src/routes/transactions.rs`:
`transactions` GET and POST, and `transactions/[id]` GET, PUT, and DELETE.
The request schemas are in `rust-api/server/src/transaction_input.rs`. Each
schema returns the first zod issue in schema key order. The routes keep these
Node rules:

- The `[id]` routes read the ID with `parseInt(id)` and no radix. An
  unparsable ID is 400 `Invalid transaction id`, and an ID outside the int4
  range is 404 `Transaction not found`. `PUT` reads the ID before the body,
  and `DELETE` reads it before `expectedUpdatedAt`.
- The register repeats `REGISTER_ORDER` and the starting-balance boundary of
  the Node route. Only the `limit` spelling `0` means every row. `00` is a
  limit of zero. With `ensureId`, the position count binds every filter ID
  before the ownership checks run, so an ID outside the int4 range is a 500
  there and a 400 without `ensureId`.
- A write validates first. Then one database transaction changes the
  transaction, its splits, its investment splits, and its lots. A payee that
  `payeeName` creates rolls back with a failed write.
- `updated_at` has millisecond precision, as a JavaScript `Date` has. The
  conflict check compares at that precision. It truncates extra fraction
  digits in `expectedUpdatedAt`, as JavaScript `Date` parsing does.
- `PUT` on a missing transaction is a 404, unless the body has splits. Then
  the split insert fails its foreign key and the route returns its 500
  message. `DELETE` commits the Plaid sweep also when it deletes no row.

`tests/http/transactions.test.ts` and `transaction-writes.test.ts` compare full
bodies and lot rows with snapshots.

The recurring routes are in `rust-api/server/src/routes/recurring.rs`:
`recurring` GET and POST, `recurring/[id]` GET, PUT, and DELETE,
`recurring/process`, `recurring/projected`, and `recurring/transactions`. The
request schemas are in `rust-api/server/src/recurring_input.rs`. The
recurrence math is `ledger_core::recurring`. The routes keep these Node rules:

- The `[id]` routes read the ID with `parseInt(id)` and no radix. An
  unparsable ID is 400 `Invalid recurring rule id`, and an ID outside the
  int4 range is 404 `Recurring rule not found`. `PUT` reads the ID before
  the body.
- The schema declares `interval`, `daysOfWeek`, `weekOfMonth`, `daysOfMonth`,
  `templateDescription`, `payeeId`, and `payeeName` with `z.any()` or
  `z.unknown()`. Rust keeps each value as sent. A text column stores
  JavaScript `String(value)`, as the Node route wrote it. A day list stores
  `JSON.stringify(value)`. The interval is bound as text, as Node sent it.
  One rule is not from Node: an interval below 1 gets a 400 before the write
  (see [recurring-transactions.md](recurring-transactions.md)).
- A write validates first. Then one database transaction resolves the payee
  and writes the rule and its template splits. A payee that `payeeName`
  creates rolls back with a failed write.
- `PUT` recomputes `nextDate` only when the schedule changes, not when a
  schedule field is present. It then resumes after the last transaction that
  the rule created.
- Processing claims a due date with a guarded `UPDATE` of `next_date` as the
  first statement of the transaction. A concurrent run blocks on the row,
  then matches no row, so a due date makes one transaction only. The routes
  insert the transaction directly, as Node does, not through the transaction
  service.
- `weekOfMonth` is read with JavaScript `parseInt`, as the TypeScript
  recurrence helpers read it, so `" 2 "` is the second week.
  `ledger_core::js` holds `parseInt` and the JavaScript whitespace set.
- `recurring/transactions` checks its query before authentication.
  `recurring/projected` authenticates first.

These differences from Node remain. Each needs a request that the recurring
form does not send:

- Node reads the rules, the projection, and the rule-linked transactions
  without an ORDER BY, which gives heap order. Rust uses ID order.
- Node computes a date from a numeric string `interval` with JavaScript string
  arithmetic. Rust reads the number.
- A day list that is not an array of integers is stored as Node stores it.
  The Rust schedule treats it as absent.
- A schedule whose next date is outside the JavaScript date range is stored
  as `NaN-NaN-NaN` by Node. Rust returns the route's 500 message.
- Node never returns from `processAll` for a rule whose schedule does not
  advance, such as an interval below 1. Rust does not claim that rule, so the
  rule stays unchanged. The response reports it in `skipped` with the reason
  `schedule does not advance`.

`tests/http/recurring.test.ts` compares full bodies with snapshots. A result
that depends on today is compared with the value that `expectedNextDate()` in
that test computes from the Rust core, through `lib/wasm-client.ts`.

The Plaid connection routes and the sync reads are in
`rust-api/server/src/routes/sync.rs`: `sync/tokens` GET and POST,
`sync/tokens/[id]` PUT and DELETE, `sync/tokens/[id]/accounts` GET and PUT,
`sync/tokens/[id]/sync` DELETE, `sync/assigned-accounts`,
`sync/pending-transactions`, `sync/stale-unmatched`, `transactions/[id]/plaid`
GET, and `transactions/[id]/plaid/unlink` POST. The Hosted Link sessions
(`sync/link-sessions` POST and `sync/link-sessions/[id]/check` POST) are in
`rust-api/server/src/routes/plaid_link.rs`. The sync
(`sync/tokens/[id]/sync` POST) and the auto-matcher are in
`rust-api/server/src/routes/plaid_sync.rs`. The reconciliation queues
(`sync/reconcile` GET and `sync/accounts/[id]/reconcile` GET) and the six
decisions (`sync/accounts/[id]/reconcile` POST) are in
`rust-api/server/src/routes/reconcile.rs`. The Plaid client is
`rust-api/server/src/plaid.rs`, and the TypeSafe observations are in
`rust-api/server/src/typesafe.rs`. The reconcile suggestion route
(`sync/accounts/[id]/reconcile/suggestion`) is in
`rust-api/server/src/routes/typesafe_suggestion.rs`; see
[the TypeSafe guide](typesafe-experiment.md#rust-port). The Plaid cron runs
in `rust-api/server/src/routes/cron.rs` and calls the same `sync_token()`.
`settings/typesafe` (GET, PATCH, DELETE) runs in
`rust-api/server/src/routes/typesafe.rs`. It checks the ID shape before it
authenticates, and it answers every database failure with 503 `TypeSafe is
temporarily unavailable`, as `typeSafeHttpError` does.
The routes keep these Node rules:

- A connection write needs the owner. Clearing the staged rows of a
  connection needs only write access. The account refresh
  (`POST .../tokens/[id]/accounts/refresh`) is a connection write: it
  rewrites the mappings, deletes the mappings that Plaid no longer reports,
  and calls Plaid with the stored token. Until 2026-10-30 it was
  `GET .../tokens/[id]/accounts?refresh=true`. The cross-origin guard in
  `security.rs` does not examine a GET, and the session cookie is
  `SameSite=Lax`, so a link on another site could start the refresh. A GET
  must not change data. The GET now reads only, and it ignores `refresh`.
- The `[id]` routes read the ID with `parseInt(id, 10)`. A value that is not a
  finite number is a 400. An ID outside the int4 range is 404, with the
  route's not-found message (`Token not found`, `Link session not found`,
  `Linked sync account not found`); `PUT` still reads the body after a NaN
  check, and then answers the 404. `transactions/[id]/plaid` answers `null`
  for an ID that is not a number or is outside the int4 range.
- The item-ID check covers the book only. Item IDs are unique across the
  installation, so a duplicate in another book fails the insert with the 500
  message.
- The access-token mask counts UTF-16 code units, as JavaScript does.
- A refresh repeats the message of its failure. A message that names a Plaid
  variable is a 500, and every other message is a 502. The messages for a
  Plaid error body, an invalid account list, a JSON null body, a null account,
  and a network failure are the Node messages. A database failure is the
  exception: the client gets `DATABASE_FAILURE` (`plaid_sync.rs`), and the
  SQLite text, which names tables and constraints, goes to the log.
- The account assignments report the first zod issue in element and key
  order, then the duplicate checks. The unknown-account check comes before
  the account-type and mapping checks. Every mapping in the request is
  cleared before any is set, in one transaction.
- The stale check uses the stored date of a transaction, not its effective
  date, and the local calendar date of the server.
- Unlink records the TypeSafe `unlink` observations after its own
  transaction commits, as `recordTypeSafeUnlink` does. A failure there is
  logged and does not change the response.
- A sync holds the lease `leases::plaid_sync(token ID)` (a row of
  `job_leases`) and runs every query on one reserved connection. A second sync of the connection gets 409 and does not wait. A
  demo connection is refused before the step that records `last_error`;
  every later failure is recorded there. An ID outside the int4 range is
  404 `Token not found`, before the lease.
- The sync stores `raw_json` as `JSON.stringify(item)` writes it. The server
  crate turns on serde_json's `preserve_order`, and `js_stringify()` lists
  array-index keys first, as a JavaScript object does. `amount_cents` is
  `Math.round(amount * 100)`, so a half rounds toward positive infinity.
  Items are staged account by account, in the order in which each account
  first appears in the Plaid page.
- Plaid leaves out some fields, such as `original_description`, which it
  sends only on request. Node holds such a field as `undefined`: an insert
  stores NULL, an update of a staged row keeps the stored value, and the
  review metadata leaves the key out. Rust keeps the three cases apart for
  the six optional fields (`KEPT_WHEN_MISSING` in `plaid_sync.rs`).
- The `create` decision inserts a new payee without a conflict clause, as
  Node does. It matches a payee with `lower(name)` against the name that Rust
  lowercases. Both sides use Rust's `str::to_lowercase`, so they agree, also
  on a final sigma. When the insert fails on the unique index, the decision
  rolls back with a 500.
- A mutation during pagination restarts the whole fetch from the stored
  cursor, at most twice. The first request of an initial sync asks for seven
  days, and the initial sync drops items older than seven local days.
- Auto-match stamps the transaction with `pickMatchedDate` and chooses the
  candidate nearest that date. It claims the staged row with a guarded
  `UPDATE`, so a row resolved in the meantime is not matched.
- The reconcile POST checks the link before it reads the body. The schema
  runs the action rule only on a body without field issues. The resolver
  reads the staged row inside a `BEGIN IMMEDIATE` transaction, which holds
  the write lock. A floating transaction that is matched
  is settled with `pickMatchedDate`; another transaction keeps its date.
  After the commit, the route records the TypeSafe decision, as
  `recordTypeSafeDecision` does, and sends the event of the action.
- The queue candidates are sorted with a stable sort. An empty payee or
  description is contained in every name, so it counts as `name_similar`, as
  in Node.

These differences from Node remain. Each needs data that Plaid or the Sync
page does not send:

- A mask that splits a UTF-16 surrogate pair has U+FFFD in Rust. Node writes
  the lone surrogate as a JSON escape.
- A Plaid body that is not JSON, and a database failure during a refresh, get
  different messages. Node reported the V8 SyntaxError or the Drizzle "Failed
  query" text.
- A Plaid account field that is an object or an array is stored as
  JavaScript `String(value)`.
- Node reads the pending bank transactions, the earlier TypeSafe decisions,
  the linked accounts and pending rows of a sync, the splits of a candidate,
  and the counterpart splits of a suggestion without an ORDER BY. Rust reads
  them in ID order. The pending list is then sorted by date, newest first,
  with a stable sort in both.
- A database failure in a sync or in the account refresh gets the fixed
  `DATABASE_FAILURE` message in Rust, in the response and in
  `plaid_tokens.last_error`; `database_failure()` logs the SQLite text. Node
  reported the Drizzle "Failed query" text, and the per-link queue and the
  reconcile POST repeat it. A reconcile body that is not JSON is 400
  `Invalid JSON body`. A body ID outside the int4 range names no row: it
  gets the answer of a missing row (404 `Reconciliation row not found`, or
  the 400 of a transaction or counter account that is not there).
- A field of a Plaid transaction that has another JSON type is stored as
  JavaScript `String(value)`.

`tests/http/plaid-tokens.test.ts` and `plaid-sync.test.ts` start a Plaid mock
and give the server its URL in `PLAID_API_URL`.
`tests/http/plaid-reads.test.ts` covers the reads, the link, and unlink.
`tests/http/plaid-reconcile.test.ts` compares the queues and the resolved
items with snapshots.

The `*_mark` triggers count all of these writes in `change_marks`, because
they are database triggers. `tests/http/account-writes.test.ts` reads the
live-update stream of the book to prove that a Rust write sends a hint.

`/api/books` CRUD, `POST /api/books/demo`, and `/api/issue-reports` use the
authenticated principal without a book scope. The Rust demo route runs the seed
in a spawned task, so it commits when the client leaves before the response. Book lists join `book_members`, so a shared book includes
the caller's role. Issue reports filter every read and write by user ID.

`/api/health` is public and returns only `{ ok, db }`, with a 503 response
when the database probe fails. The deploy check reads it. `/health` answers
the `rust-api` container's healthcheck with an empty 200 or 503. `/api/system/status`
requires authentication and reads the job runs (`job_runs`) with the
missing, failed, stale and unverified states of the Node handler. Before any
job has recorded a run (a new install, a development server, the E2E server),
every job is `unknown` and `overall` is `unknown`, so the navbar shows
nothing; a database error also gives every job the state `unknown`.
A Plaid sync or price sync with no secret writes `notConfigured: true` and the
missing setting in `detail`. `evaluate` gives that job the state
`not_configured`. It does not cause `overall: "attention"`. The lot rebuild
has no schedule, so the status lists it (`lot-rebuild`, after the other
jobs) only when it has a record, and never as `stale` or `missing`. A manual
`/api/cron/*` run writes the same record as a scheduled run.
`ledger-cli backup` writes the record only when the backup goes to the
scheduler's own backup directory. That means no `--dir`, or the same directory
(`ledger_db::jobs`). An older release kept the records in files under
`STATUS_DIR` (default `/backups/status`); the server copies them into
`job_runs` when it starts, for each job that has no row yet.

For any route that writes a timestamp column, follow the UTC storage rule in
[the schema guide](schema.md#timezones-and-timestamp-columns). The app's zone
(`APP_TZ`, through `ledger_db::clock::today()`) defines calendar dates, not the representation of
stored instants.

The API gate in `security.rs` applies the common cookie gate before the
router. A request without a cookie or a bearer header is rejected there with
401 `Unauthorized`; the Rust helper's 401 `Not authenticated` covers a request
that reaches a route but has no valid session or API key.

### Rust live updates

`GET /api/b/[bookId]/socket` runs in `routes/socket.rs`, and sends the book's
change hints over a WebSocket (the messages are in
[api-contract.md](api-contract.md#live-updates)). It replaced a server-sent
events stream, because a Durable Object can hibernate with a WebSocket open
and an open event stream keeps it awake. The handler refuses a cookie from
another origin before anything else: a browser applies no same-origin rule
to a WebSocket, so a page of another site could open one with the user's
cookie. It then authenticates with `AccessLevel::Read`; every 500 from that
step becomes 503 `Live updates unavailable`.

The hub reads `change_marks` (see [architecture.md](architecture.md#live-book-updates)).
A new socket waits until the hub has read the counts of its book, then
upgrades. When the counts cannot be read in 10 seconds, the route answers
503. The counts cannot be lost, so the hub never sends `reset`. The hub drops
a subscriber whose queue of eight hints is full: the socket closes with 1013
and the client reconnects.

The socket has no lifetime.
Instead it checks the credential again, and closes with 4000 + the status of
the refusal, when:

- `state.revocations` (`Revocations`, a watch channel) fires. `routes/auth.rs`
  fires it after a logout, after a password change deletes the other
  sessions, and after an API key is deleted. A new route that revokes a
  credential must fire it too.
- a hint names `book_members`. This also covers a member removed by another
  process, since the triggers count every writer.
- five minutes pass: a session that expires closes then.

The handler subscribes to `state.revocations` before it authenticates, so a
revocation between the check and the upgrade still reaches the socket. The
socket checks the credential once more before it sends `ready`: the hub takes
the book's change counts when the subscription becomes ready, so a member
removed between the first check and then makes no hint.

`tests/http/book-socket.test.ts` covers access, the cross-origin refusal, a
hint, a viewer, the close after a key is deleted, after a logout and after a
member is removed, per-book filtering, the windows, the investment tables, a
write that rolls back (no hint), and one hint to every socket of a book. It
runs against the Worker too, except the cases that need a write from this
process to reach the server at once. The Rust unit tests in
`book_changes.rs` cover the triggers of each change table, writes from
another connection and the stalled reader.

On the Worker, the Durable Object serves the route itself
(`rust-api/worker/src/object.rs`, with the logic in
`rust-api/server/src/hosted/sockets.rs`), because a socket that is to
survive hibernation must be accepted with `ctx.acceptWebSocket()`. A timer or
a poll would keep the object awake, so it has neither:

- `App::admit_socket` makes the checks of the native route (the cross-origin
  cookie, the book, the upgrade) and returns the `Attachment`: the book and
  the request's cookie and `Authorization`. The object accepts the socket
  with the tag `book:{id}`, stores the attachment with it, and sends `ready`.
- Before each event (a request or the alarm) the object calls
  `App::watch_books`, which reads the change counts of the books with a
  socket that its memory lacks, as after a wake. After the event it calls
  `App::socket_updates`. A count that moved is a hint, and the credential is
  checked again before the hint goes out, after a revocation in that event,
  and for every socket at each alarm, which is when an expired session
  loses its socket. A refusal closes with 4000 + the status.
- Every write on Cloudflare is an event of the object, so no hint is missed.
  A write to the object's file from outside (only a test does that) waits
  for the next event.
- The runtime answers protocol pings without waking the object; the web
  client sends none of its own.
- A close that the server starts reaches the client at once, but workerd
  leaves the connection for the client to end. Node's WebSocket reports the
  close only when its 10-second wait ends, and Chromium after 2 seconds, so
  the socket test allows 15 seconds on the Worker.

### Rust request validation and references

`rust-api/server/src/validation.rs` has shared JSON body parsing and
first-value query parsing.
Parse every JSON body, and every JSON response from Plaid, Tiingo or
TypeSafe, with `from_json_bytes`, never `serde_json::from_slice`. It reads
the bytes as `request.json()` and `response.json()` do: invalid UTF-8
becomes U+FFFD, and up to two leading byte order marks are removed (undici
removes one, and its `TextDecoder` removes one more). `from_slice` refuses
both, so Node accepts a body that Rust would refuse.
Malformed JSON, or an empty body, receives 400 `Invalid JSON body`. A parsed body with
invalid fields receives a 400 `{ error }`, and only the declared fields go
into a write handler. Unknown JSON keys such as `bookId` and `id` cannot be
passed on to SQL. `require_account_parent` checks `id` **and** `book_id`
before accepting a parent reference. Do not deserialize a raw request object
and spread its keys into an insert. The account GET uses
`first_query_values` before checking its list schema, preserving duplicate,
unknown-key, and date-error behavior.

`JSON.parse` reads a number beyond the double range as Infinity, and a number
below it as 0. The server crate turns on serde_json's `arbitrary_precision`,
so such a body parses and the number stays a JSON number. Read a number with
`js_number()`, which gives the JavaScript double, infinities included.
`Number::as_f64()` gives `None` for an infinity, so a validator that takes
only finite numbers can use it. Name a value in a zod issue with
`zod_type_name()`: zod refuses an infinity where it expects a number and
reports "received Infinity". Before a response repeats a value from a request
or an upstream body, pass it through `js_json()`, which writes an infinity as
null, as `JSON.stringify` does. `tests/http/json-numbers.test.ts` compares
these cases.

Every Rust write handler uses these helpers, account `POST` included.

#### Typed bodies

`rust-api/server/src/body.rs` is a second way to validate a body. Each of the
18 bodies of the API contract uses it: books, securities, accounts, security
prices, transactions (`transaction_input.rs`), payee create and rename, book members,
login, API key create and the Plaid link session. The bodies that are not in
the contract (registration, recurring rules, bank sync) still use the
validators above.

A body is a struct that derives `Deserialize` and `ToSchema`
(`CreateBookBody` in `routes/books.rs`, `UpdateSecurityBody` in
`routes/securities.rs`). The struct is the validator, and
`openapi/schemas.rs` gets the component schema from the same struct with
`schema_of`. A rule is the type of a field, so the rule and its schema
keyword cannot differ:

| Field type | It refuses | In the schema |
| --- | --- | --- |
| `NonBlank` | Text that is empty after a trim of JavaScript white space | `minLength` 1 |
| `NonEmpty` | Empty text. It does not trim: for a password | `minLength` 1 |
| `IntRange<1, 365>` | A number outside the range, or not an integer | `minimum`, `maximum` |
| `PositiveInt` | Zero, a negative number, a fraction, a number above 2^53 - 1 | `exclusiveMinimum` 0 |
| An enum from `string_enum!` | Text that is not one of its texts | `enum` |
| `Nullable<T>` | What `T` refuses; it takes `null` | `anyOf` of `T` and `null` |
| `TextOrNull` | A value that is not a string or `null` | `type` of `string` and `null` |
| `IsoDate` | Text that is not a real date as `YYYY-MM-DD` | `$ref` to `LedgerDate`; with `#[schema(inline)]`, a string with `format: date` |
| `MinItems<T, 2>` | A list with fewer items, or an item that `T` refuses | `array` of `T` with `minItems` (none for 0) |
| `Nested<T>` | What the object `T` refuses; the message names the field in `T` | the schema of `T`, inline |
| `SafeInt` | A fraction, a number beyond ±(2^53 - 1) | `integer` |
| `NonNegativeInt` | What `SafeInt` refuses, and a negative number | `minimum` 0 |
| `IsoTimestamp` | Text that is not a UTC instant with `Z` | a string with `format: date-time` |

- Put each object of a list in `Nested`, so that a refusal reads
  `splits: accountId: must be a positive integer`. Serde alone names only
  the top-level field.

- A list that the route reads item by item, and in which it drops a bad
  item, holds JSON values: see `PriceUpdates` and `set_prices` in
  `routes/security_prices.rs`. `typed_object` reads one item and gives the
  reason as text.

- Read the body with `typed_body(&parse_json_body(&body)?)`. Malformed JSON
  gets 400 `Invalid JSON body`, from `parse_json_body`.
- A refusal is a 400. Its message starts with the field name:
  `name: must not be blank`, `securityType: must be one of: etf,
  mutual_fund, stock`. A required field that is not there gives serde's
  ``missing field `name` ``. The native clients show the message and branch
  only on the status, so the text is free to change; the status is not.
- A key that the struct does not name is ignored, as before. Do not add
  `deny_unknown_fields`: a client can send a field of a newer contract.
- For a field that a client can leave out, use `Option<T>` with
  `#[serde(default, deserialize_with = "present")]`, so that `null` is
  refused and not read as "left out". `Option<Nullable<T>>` with `present`
  keeps three cases apart, for an update where `null` removes a value.
- Do not derive `Debug` on a body that holds a secret: see `LoginBody`.
- A rule across two fields is code after the read: see
  `UpdateBookBody::read` and `UpdateSecurityBody::read`.
- A new field type with its own message must read any value first and apply
  its rule after (see `number` in `body.rs`). If it replaces each serde error
  with its message, it hides "missing field".
- A derived schema must have the shape of the contract. The module text of
  `body.rs` lists the traps (a doc comment on the struct, `null` in the
  type of an optional field, `format` on an integer, a generic field type).
  `npm run openapi:check` fails when a struct changes
  `openapi/openapi.json`.
- The MCP manifest (`mcp-tools.json`) and its message table in
  `mcp/mod.rs` still hold their own copy of each rule.

### Rust rate limiting

`rust-api/server/src/rate_limit.rs` holds one limiter shared by all auth
scopes (`login`, `register`, `password`, `apikey`, `book-member-add`,
`oauth-register`, `oauth-token`). It keeps the Node policy: a 15-minute
window, a five-failure username budget, a twenty-failure IP budget, and
lockouts that grow from one to fifteen minutes. Its state is the table
`rate_limits` (see [schema.md](schema.md)), not memory, so a lockout
survives a restart and a Durable Object that hibernates. Every 512th failure
deletes the expired rows, and so does the daily prune job. Past 10,000 rows
(a flood of distinct buckets inside one window expires nothing) the same
prune evicts the unlocked rows that expire first, down to 9,000. An active
lockout is never deleted, even when that leaves the table above the cap. The time is `platform::timestamp()`, UTC text. A failure
to read or write the table is logged and lets the request through, since the
request then fails on the same database. A good API key clears its bucket
only when a row exists, so the common request does not write.

A route must not read `X-Forwarded-For` for a rate-limit key. A client that
connects directly can write any value in it and get a new IP bucket for each
attempt. `rust-api/server/src/client_ip.rs` runs before every route: it
removes a client's `x-counterpoise-client-ip` and writes the address to use.
Read it with `client_ip::from_headers()`. The value is the rightmost
`X-Forwarded-For` entry only when `TRUST_PROXY=true`. It is also that entry
when `TRUST_PROXY` is unset and the published address is loopback. The
published address is `APP_BIND`, or else the host of `RUST_BIND`. In all other
cases the value is the TCP peer address from `ConnectInfo`. This is why
`serve()` uses `client_ip::service()`.

The value is a rate-limit key, not the address of the client.
`client_ip::rate_limit_key()` keeps an IPv4 address. It maps an IPv4-mapped
IPv6 address to its IPv4 address. It cuts any other IPv6 address to its /64
prefix. A client with a /64 cannot get a new bucket by changing the last 64
bits. Do not log the value. Do not store it as the address of the client.

A server without that
layer, as in a unit test, gives no address, and only the username bucket
applies. With the same decision, the layer removes `X-Forwarded-Host` and
`X-Forwarded-Proto` when it does not trust a proxy, so a route can read them
without a check of its own. The API key authenticator already uses it with an
IP-and-key-prefix bucket, so a revoked key does not lock out its replacement.
Rust caches a verified key digest for five minutes, coalesces concurrent
verification, and still checks the key row on every cache hit so revocation
takes effect on the next request. It writes `last_used_at` at most once per
five minutes per cached key.

Every bearer request reaches Rust, so failed keys have one process-local
rate-limit bucket. Multiple Rust replicas would require a shared throttle
before that topology is used.

`rust-api/server/src/routes/auth.rs` handles login, registration, logout,
identity, password changes, and API-key management. Password changes and key
management require a cookie session; a bearer key cannot mint another key.
The `/api/auth/registration-open` GET exposes the registration gate to the
login and register pages, while registration itself checks the gate again
inside a `BEGIN IMMEDIATE` transaction, so two first registrations cannot
both see no user.

### Rust cron auth and database scopes

`rust-api/server/src/cron_auth.rs` checks the entire `Authorization` header
against `Bearer ${CRON_SECRET}` using fixed-width SHA-256 digests and a
constant-time comparison. `require_cron_secret` returns the existing 401
`{ "error": "Unauthorized" }` response. An unset or empty secret always
denies. Every cron route uses it.

All the cron routes run in Rust: `rust-api/server/src/routes/cron.rs` serves
`plaid-sync`, `price-sync`, `recurring` and `backup`,
`rust-api/server/src/routes/typesafe.rs` serves `typesafe-cleanup`, and
`rust-api/server/src/routes/weekly_review.rs` serves `weekly-review`. Each
one writes on every call.

`GET /api/cron/backup` runs the backup of its target: a snapshot into
`BACKUP_DIR` on the native server, and on the Worker a dump into the export
bucket under a name that does not replace the day's dump
([database-management.md](database-management.md#a-dump-on-demand)). The
backup has no HTTP body of its own, so `scheduler::backup_now` takes the
lease, records the run and makes the answer. Its failure answers 500 with
the cause, which is the `detail` of the status record.

The server runs these jobs on their schedule (`rust-api/server/src/scheduler/mod.rs`);
a route runs one now. One lease per job (`leases::Job` in
`rust-api/server/src/leases.rs`, a row of `job_leases`) keeps two runs of a
job apart, also across processes. A scheduled run does not start a job whose
lease is held, and starts it at a later wake once the lease is free; a manual
run waits for it. A job reports a failure of one token, symbol, or book in
its body and still succeeds, as the Node route did, so such a failure does not
mark the job failed. The weekly review is the exception: a run that leaves a
book with no review of the week (`booksWithoutReview` in its body) still
answers 200, but its status record is a failure
([weekly-review.md](weekly-review.md#schedule)). A scheduled run writes a status record. A manual
`/api/cron/*` run writes the same record. `ledger-cli backup` writes it only
into the scheduler's backup directory. `GET /api/system/status` reads the
records in `rust-api/server/src/routes/system.rs`.

A lease (`rust-api/server/src/leases.rs`) is the scope of a long run. `try_take`
takes a lease without waiting, and `wait` retries until it is free. The
holder renews the lease every 20 seconds, and dropping it releases it, also
on cancellation. A process that dies stops renewing, and its lease lapses
after 60 seconds: the row is not a file lock, which the system would release
at once. A process that stops for longer (a suspended machine) can wake to
find another run holding its lease, so run the work through `Held::guard`,
which drops it at its next await once a renewal finds the lease lost. The
lease alone keeps two runs apart: the Plaid sync runs each of its writes in
its own `Database::transaction` on `state.database`, between its network
calls, and holds no connection across an await. A transaction is
synchronous, so a cancelled run stops between two transactions, never inside
one.

The Rust HTTP contract adapters in `server/src/http_contract_tests.rs` exercise
these helpers against a temporary SQLite database
(`ledger_db::testing::TempDatabase`) without publishing a test route. The suites in `tests/http/` check the HTTP
contract against the real Rust binary, and `tests/e2e/static-client.spec.ts`
checks that the server that serves the E2E client build also answers `/api` on
the same origin.

## Transaction Creation Pattern
The transaction routes in `routes/transactions.rs` hold the write path: the
validation in `transaction_input.rs`, the one database transaction that writes
the transaction, its splits, its investment splits and its lots. The MCP transaction tools send their writes through these
routes, so both surfaces get the same rules. Put creation logic in the route
module, not in a tool.
