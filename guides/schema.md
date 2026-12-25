# Database Schema Reference

One of the guides [CLAUDE.md](../CLAUDE.md) points to. Read that file first;
it carries the rules that apply everywhere — the Critical Accounting Rules
among them — and says when to come here.

## Core Tables

The entries below use the camelCase names of the API and the client. The SQL
tables and columns use snake_case (`investmentSplits.sharesMicros` is
`investment_splits.shares_micros`).

### Timezones and timestamp columns

The schema is the SQL in `rust-api/db/migrations/`. See
[database-management.md](database-management.md) for the type rules.

A timestamp column is `TEXT` that holds a **UTC wall-clock value**
(`YYYY-MM-DD HH:MM:SS[.fff]`). The Rust code always binds it: the server
uses `platform::timestamp()` (`rust-api/server/src/platform.rs`) for new rows
and updates. When you read one in Rust,
`.and_utc()` is correct only because the stored value is already UTC. No
column has a SQL default for a timestamp. Do not write one from SQL
(`CURRENT_TIMESTAMP`, `datetime('now')`) either: bind the value from Rust, as
every write path does.

A calendar date is `TEXT` `YYYY-MM-DD` in the app's local day. Today is
`ledger_db::clock::today()`, in the app's zone: `APP_TZ`, else `TZ`, else the
system's zone, else `America/New_York`. Bind it, or put it in with
`ledger_db::sql::today_literal()` or `EFFECTIVE_DATE`; no SQL function gives
it. SQLite's own `CURRENT_DATE` and `date('now')` give the UTC date, which
is a different day for some hours of each day. A wrong date moves a floating
transaction, a recurring rule or a cleanup cutoff by one day. The `books`
insert trigger also copies `books.created_at` into the creator's
`book_members.created_at`, so a bad book timestamp propagates to membership
ordering.

Test timestamp writes with the server set to an explicit non-UTC zone such as
`America/New_York`. Assert the returned instant falls between timestamps
taken immediately before and after the request, and check ordering against
rows that a TypeScript script or test helper writes. For calendar-date behavior, pin both
the instant and the timezone near a midnight boundary; an ambient-clock test
can pass while the conversion is wrong.

### References between rows of one book

A row of a book must refer only to rows of the same book. The database
enforces this in two ways:

- A **composite foreign key** on `(book_id, id)`: the splits, the investment
  splits, the template splits, `security_prices` and `accounts.parent_id`.
  `tests/db/book-scoped-composite-fks.test.ts` tests them.
- A **trigger** where the key has one column, because a composite key with
  `ON DELETE SET NULL` would also set `book_id` to null. Migration
  `0006_book_reference_checks.sql` adds a `BEFORE INSERT` and a
  `BEFORE UPDATE OF <column>, book_id` trigger, named `*_in_book_*`, for
  `transactions.payee_id`, `transactions.recurring_rule_id`,
  `recurring_rules.payee_id`, `plaid_accounts.token_id`,
  `plaid_accounts.counterpoise_account_id`,
  `plaid_transaction_reconciliation.plaid_account_link_id` and
  `.matched_transaction_id` (and `.linked_account_id`, migration 0020), and `plaid_link_sessions.token_id` and
  `.result_token_id`. Its error text starts with `cross-book reference:`.
  `tests/db/book-reference-triggers.test.ts` tests them.

The routes still check an ID before they write, and give 400 or 404. A
trigger error is a 500 and means that a writer skipped its check. A new
single-column reference between two book tables needs a trigger of the same
kind. The lot tables and the TypeSafe records have none: only the server
writes their references.

- **books**: `weeklyReviewEnabled` and `weeklyReviewRevision` are the opt-in of the weekly review and its revision ([weekly-review.md](weekly-review.md)). `userId` is the user who created the book. It is not the access
  list. `book_members` decides who can open the book and at what role.
  `typesafeReconciliationEnabled` and `typesafeEntryEnabled` default to
  false; `typesafeRevision`, which both share, invalidates in-flight and
  cached experiment results across settings changes. The dedicated Settings API is the only opt-in surface.

- **book_members**: This table is the only source of book access. It has
  these columns:
  - `bookId`: FK to `books.id`, ON DELETE CASCADE.
  - `userId`: FK to `users.id`, ON DELETE CASCADE.
  - `role`: `owner`, `editor`, or `viewer`. A CHECK constraint limits it to
    these values.
  - `createdAt`.

  The primary key is `(bookId, userId)`. Thus a user has a maximum of one
  role in each book. An index on `userId` serves the book list query.

  An `AFTER INSERT` trigger on `books` adds the creator as owner. The trigger
  is `book_creator_owner`, in `0001_baseline.sql`. Thus no path that inserts a
  book can make a book without an owner row. This applies to a route, an MCP
  tool, the seed, the importer, and raw SQL.

  `book_members` also has the `*_mark` triggers that count changes in
  `change_marks`. The table is in `CHANGE_TABLES` in
  `rust-api/server/src/book_changes.rs`. Thus an open page sees a role
  change.

  Each book must keep one owner or more. The member routes enforce this rule
  in `rust-api/server/src/routes/members.rs` ("A book must keep at least one
  owner"). No database constraint enforces it.

- **typesafeEvaluations / typesafeDecisions / typesafeQuotas / typesafeAggregates**:
  Book-scoped experiment evidence, explicit UI outcomes, request budgets, and
  text-free retained counts. All cascade on book deletion. Clear-data preserves
  quota counters; hourly cleanup expires detailed records after 30 days. See
  [TypeSafe experiment](typesafe-experiment.md).
  `typesafeEvaluations.answers` holds every answer of a v2 request
  (`match`, `payee`, `category`); `choice`/`probabilities`/`confidence` keep
  the match answer only. `typesafeDecisions.proposalPayeeKept` and
  `proposalCategoryKept` are set only for a create after a visible proposal.
  `typesafeEvaluations.status` is `pending`, `ready`, `skipped`, `error` or
  `stale`. A CHECK constraint (migration 0019) refuses any other value, as
  the CHECK of `typesafeEntryEvaluations.status` does.
- **typesafeEntryEvaluations / typesafeEntryOutcomes**: the records of the
  entry suggestions ([TypeSafe experiment](typesafe-experiment.md)). One
  evaluation per book and fingerprint; `baselineKey` is the newest pattern.
  `accountId`, `payeeId` and `typesafeEntryOutcomes.transactionId` have no
  foreign key, so a record never blocks a delete. `typesafeEntryOutcomes.evaluationId`
  is set to null when its evaluation is deleted: the cleanup counts and
  deletes old evaluations and old outcomes apart.
- **accounts**: Chart of accounts with hierarchical structure (parent-child)
  - Types: `asset`, `liability`, `equity`, `income`, `expense`
  - Subtypes: `bank`, `credit_card`, `loan`, `investment`, `cash`, `other`
  - Special field: `isInvestmentCash` for auto-created investment cash accounts
  - `icon` (nullable): one emoji grapheme. **`null` means "inherit from the parent account" — never "no icon".** Resolved at render time by `resolveAccountIconSource()`; only `income`/`expense` accounts show a picker or resolve an icon for display
  - `owner` (nullable, migration 0032): whose account this is, a free-text label such as a name or "Joint", trimmed, at most 40 characters. **It is a label only: it changes no one's access** (`book_members` decides that). `null` means none, and a sub-account with no owner shows its nearest ancestor's (`resolveAccountOwner()` in `lib/account-owners.ts`), so an investment account's cash follows it. The form offers it for `asset`/`liability` accounts; names that differ only in letter case are one owner. The transaction view's account list shows it under the name, one color per owner

- **payees**: `name` stores the normalized spelling from creation or the latest
  rename. Names match without letter case within a book.
  `payees_name_book_unique` refuses an exact repeat, and
  `payees_book_name_nocase` (migration 0009, `name COLLATE NOCASE`) refuses an
  ASCII case variant in the same book. A lookup compares `name_fold`. See
  [patterns-and-gotchas.md](patterns-and-gotchas.md).
- **Folded columns** (migration 0012): `transactions.description_fold`,
  `notes_fold` and `check_number_fold`, `payees.name_fold`,
  `accounts.name_fold`, `securities.symbol_fold`, and
  `recurring_rules.name_fold` and `template_description_fold`. Each holds
  `ledger_core::names::fold()` (Unicode lowercase) of its column, or NULL when
  the column is NULL. **Every insert and update of the column writes its fold
  in the same statement.** A lookup or search reads the fold, never `lower()`
  of the column. They are derived state: see
  [database-management.md](database-management.md#folded-columns).
  `plaid_transaction_reconciliation.merchant_key` (migration 0013) is derived
  the same way, from `merchant_name` and `name`.
- **transactions**: Main transaction records with date, description, payee
  - Links to `payees` (optional) and `recurringRules` (optional)
  - `createdBy` / `updatedBy` (nullable, FK `users.id`, ON DELETE SET NULL):
    who made the write. Null means a system write (recurring processing,
    Plaid auto-match, the importer, the seed) or a row from before this
    feature. A transaction create in `rust-api/server/src/routes/transactions.rs`
    sets both, and an update sets `updatedBy`, to the authenticated user. The
    Plaid reconcile (`routes/reconcile.rs`) and the transaction unlink
    (`routes/sync.rs`) set `updatedBy`, and `createdBy` when they create a
    row.
  - `idx_transactions_payee_date_id_floating` (payee_id, date, id,
    is_floating, migration 0017) covers the payee list's count and last
    effective date. The effective date needs `is_floating`: without it in
    the index, the list read each transaction row of the book. A test in
    `routes/payees.rs` asserts the query plan
  - `idx_transactions_book_floating` (book_id, partial: `WHERE
    is_floating`, migration 0033) holds only the floating rows. A query that
    filters by effective date reads the settled rows by their stored date
    through `idx_transactions_book_date_id` and the floating rows through
    this index, because no date index can test the effective-date `CASE`.
    The reconcile queue's candidate query (`candidate_sql()` in
    `routes/reconcile.rs`) does this, and a test there asserts its plan

- **transactionSplits**: Double-entry splits (debits/credits)
  - Positive amounts = debits, negative = credits
  - Must sum to zero per transaction
  - `idx_transaction_splits_book_account` (book_id, account_id,
    transaction_id, amount) covers the balance sums of the account list and
    the income statement. Those queries join `transactions` only when a date
    filter needs it: the join reads each transaction row, and it made the
    account list five times slower on a large book. The income statement
    joins with `s.book_id = a.book_id AND s.account_id = a.id` so that it can
    use this index. Tests in `routes/accounts.rs` and `routes/reports.rs`
    assert the query plans

- **securities**: Investment securities (stocks, ETFs, mutual funds)
  - Fields: name, symbol, securityType (etf/mutual_fund/stock), fetchPrices, fixedPriceMicros, promptPrices
  - `fixedPriceMicros` (nullable): a price that never moves — a money market fund at a $1.00 NAV. Non-null means fixed-price (see Fixed-Price Securities in [guides/securities-and-prices.md](securities-and-prices.md)); null means the price comes from `securityPrices`
  - `promptPrices` (default true, migration 0031): false keeps the security out of the prices-due list. It does not change the valuation, which stays the newest recorded price

- **securityPrices**: Historical price data per security per date
  - Composite key: securityId + priceDate

- **investmentSplits**: Investment-specific transaction data
  - Actions: `buy`, `sell`, `dividend`, `capGain`, `fee`, `split`
  - Links to `securities` and accounts. It does **not** link to `investmentLots`:
    lots point back at the split that opened them (`openedSplitId`), never the
    other way round
  - Stores shares and prices in micros (1,000,000 = 1 share/dollar)
  - It cascades from `securities` and `accounts` (`ON DELETE CASCADE`), so a
    delete of either would erase investment history and leave the
    transactions. Migration 0022 adds triggers that refuse such a delete
    while the book exists (a book delete still cascades). The delete routes
    check first and give their 400, in the same transaction as the delete

- **investmentLots**: FIFO lot tracking, scoped to (book, account, security)
  - Quantities live on the row: `originalSharesMicros`/`originalBasisCents` and `remainingSharesMicros`/`remainingBasisCents`
  - `acquiredDate` drives the short vs long-term holding period
- **investmentLotAllocations**: which lots a sell consumed, and how much of each
  - One row per (sell split, lot): `sharesMicros`, `basisCents`, `proceedsCents`
  - Realized gain is always `proceedsCents - basisCents`; never stored

- **idempotencyKeys**: The `Idempotency-Key` of each `POST` for a day
  (migration 0023, `rust-api/server/src/idempotency.rs`). `scope` is
  `user:<id>`, the user that the route's own authentication found;
  `(scope, idempotencyKey)` is unique. A
  row with no `status` is a request still running; a 2xx answer is stored in
  `status`, `contentType` and `body`; a failed request deletes its row. The
  prune job deletes rows older than a day, and a dump leaves the table out.
  `accessLevel` (migration 0026) is the highest level (`read`, `write`,
  `owner`) that the route's own checks accepted for the stored answer. A
  replay asks for it again, so an owner-only answer goes only to an owner.
  NULL (a row from before 0026) asks for write access only.

- **transactionChanges**: The change log of the delta sync
  (`GET /api/b/{bookId}/transactions/changes`). Fields: `seq` (the cursor),
  `bookId`, `transactionId`. It has no foreign key and no timestamp.
  - Migration `0003_transaction_changes.sql` adds insert, update and delete
    triggers on `transactions`, `transaction_splits` and `investment_splits`.
    A split row logs the ID of its parent transaction. An update that moves a
    row to a different transaction or book logs the old and the new IDs.
  - A row with `bookId` 0 is a floor marker, not a change. The migration and
    each snapshot add one. A delta cursor below the newest marker gets 410.
  - Do not write to this table, and do not prune it. A pruned row is a change
    that a client never sees.
  - A deleted book keeps its log rows. `resetTestDatabase` deletes them
    after the cascade, because they have no foreign key.
  - A change to a payee, an account or a security does not log the
    transactions that embed it. A client reads those tables again.

- **recurringRules** / **recurringTemplateSplits**: Recurring transaction templates

- **apiKeys**: User API keys for MCP server authentication
  - Fields: `userId`, `name`, `keyHash` (scrypt), `keyPrefix` (first 8 chars for lookup), `lastUsedAt`

- **passkeys** / **passkeyChallenges** (migration 0029): passkey sign-in for the iOS app ([api-contract.md](api-contract.md#passkey-sign-in))
  - `passkeys`: `credentialId` (base64url, no padding, unique across all users), `userHandle` (the WebAuthn user ID, a UUID; the same for all the passkeys of a user), `credential` (the serialized webauthn-rs `Passkey`: the public key and the sign counter), `name`, `lastUsedAt`. Deleting the user deletes them
  - `passkeyChallenges`: the state of a ceremony between its two requests, keyed by `challenge`. `kind` is `registration` or `authentication`; `userId`, `userHandle` and `name` are set for a registration only; `clientKey` for a sign-in only (the SHA-256 hex of the client's rate-limit key, never the address), for the cap of 10 waiting challenges per client. A finish deletes its row; a row is good until `expiresAt` (5 minutes), and each new challenge deletes the expired rows. A dump leaves the table out

- **oauthClients** / **oauthGrants** / **oauthCodes** / **oauthTokens**: OAuth for `/api/mcp` (migration 0004, [mcp-server.md](mcp-server.md#oauth-for-custom-connectors))
  - `oauthClients` has no `userId`: any user can grant a client access. `clientId` is the HTTPS URL of a Client ID Metadata Document (`metadataDocument` 1, `fetchedAt` set) or a `cpc_` ID from registration. `redirectUris` is a JSON array. `resetTestDatabase` deletes these rows itself, because the `users` cascade does not reach them
  - `oauthGrants`: one approval on the consent page (`userId`, `clientId` → `oauthClients.id`). `resource` is the canonical MCP URI at grant time; a token whose grant has another `resource` is refused. To revoke deletes the grant, and its codes and tokens cascade
  - `oauthCodes` / `oauthTokens`: `codeHash` / `tokenHash` are SHA-256 hex digests, never the secret. `usedAt` marks the one exchange of a code or a refresh token; a later use revokes the grant. `oauthTokens.kind` is `access` or `refresh`

- **issueReports**: In-app issue reports (meta table — scoped to `userId`, not `bookId`)
  - Fields: `userId`, `description`, `type` (`bug`/`improvement`/`other`), `page`, `status` (`new`/`resolved`/`wontfix`), `githubIssueNumber` (nullable)
  - `status` has a CHECK constraint (migration 0019): only `new`, `resolved` and `wontfix`. `type` has none: the route validates it
  - Written by `ReportIssueModal`; read when triaging reports
  - `githubIssueNumber` is set only by the `issue-sync` job: the issue it opened in the configured GitHub repo. The HTTP and MCP routes do not return it. See [issue-sync.md](issue-sync.md)
  - `origin` (`app`/`mcp`, migration 0021) records whether a person in the app or an MCP tool filed the report. The create route sets it from `crate::mcp::in_tool_call()`, and an update by an MCP tool sets it to `mcp` for good (an assistant must not put its text into a pending report that a person filed); no request field sets it. The routes do not return it. The issue-sync job labels an `mcp` report `from-assistant`

- **plaidTokens** / **plaidAccounts** / **plaidTransactionReconciliation**: Plaid bank sync integration
  - `plaidTokens`: Stores Plaid access tokens and `syncCursor` for incremental transaction sync. `access_token` is ciphertext whenever `access_token_key` (the sealing key's ID) is set; read and write it only through `Plaid::open_token()` and `Plaid::seal_token()` (see "Access tokens at rest" in [plaid-sync.md](plaid-sync.md))
  - `plaidAccounts`: Links Plaid accounts to Counterpoise accounts (`counterpoiseAccountId`). `backfillPending` (migration 0027) is set when an account with no mapping gets one, and the next sync fetches its recent rows from the start (see "A new mapping fetches the recent rows of its account again" in [plaid-sync.md](plaid-sync.md))
  - `plaidTransactionReconciliation`: Staged Plaid transactions awaiting reconciliation
    - `resolutionStatus`: `pending`, `matched`, `created`, `ignored`
    - `reviewReason`: NULL, `plaid_modified` or `plaid_removed` (flags items needing human review)
    - CHECK constraints (migration 0019) limit both columns to these values. A write of another value fails with `CHECK constraint failed`. To add a value, add a migration that makes the table again with the new list (see [database-management.md](database-management.md#making-a-table-again)), and change the Rust code that reads the column in the same release
    - `matchedTransactionId`: FK to local transaction when matched (manually or auto-matched). `plaid_recon_matched_txn_idx` (migration 0030) leads with it: the auto-matcher's EXISTS check and the ON DELETE SET NULL action of a transaction delete look a bank row up by this column alone, and the older `(plaid_account_link_id, matched_transaction_id)` index cannot serve that. Keep the column first in any index that replaces it
    - `linkedAccountId` (migration 0020): the Counterpoise account that the link was made on. Each writer that links a row (the reconcile decisions and the auto-matcher) sets it, and each writer that removes a link (`UNLINK_SET`, Ignore, the transaction delete) sets it to NULL. The amount checks of a link (`LINK_AMOUNTS` in `reconcile.rs`, Keep) use it, not the current `plaidAccounts.counterpoiseAccountId`: a remap of the bank account to another account must not break the old links. A NULL on a linked row (a deleted account, or a row a test wrote) falls back to the current mapping. It has the cross-book triggers of 0006
  - `weeklyReviews` (migration 0007): one run of the weekly review
    ([weekly-review.md](weekly-review.md)). `source` is `schedule` or `manual`
    (not `trigger`, an SQL keyword). `status` is `running`, `complete` or
    `failed`; a partial unique index allows one `running` review per book.
    `revision` is the book's `weeklyReviewRevision` at the start: a different
    value at the save discards the result. `model` is the model that answered
    (a fallback can change it).
  - `weeklyReviewItems`: the items of a review, in the model's order
    (`position`). `transactionIds` is a JSON array that the server checked
    against the book. `recurringRuleId` has no foreign key, so a deleted rule
    does not delete the record. `fingerprint` is kind, category and the
    sorted IDs: a dismissed fingerprint keeps the same item out of later
    reviews. Only the server writes these two tables, so they have no
    cross-book triggers.
  - `weeklyReviewNotes` (migration 0028): an owner note that the weekly
    review sends to the model. `applies_until` is a local date (the last day
    the note applies), not a timestamp; NULL means no end. `source` is a
    copy of the alert that the note came from, not a reference, because the
    prune deletes old items. `kept_at` is a UTC timestamp. Keep sets it, and
    an edit of the note sets it too. `weeklyReviews.staleNotes` (same
    migration) is a JSON array `[{noteId, reason}]` that the server checked
    against the book.
  - `plaidLinkSessions` (migration 0005): one Plaid Hosted Link session of the
    Sync page. `tokenId` is null for a new connection and names the connection
    in update mode; `resultTokenId` is the connection that the session made or
    reconnected. `linkToken` goes only to Plaid: no response contains it.
    `status` is `pending`, `completing` (the claim of the one request that
    exchanges the result), `complete`, `expired` or `failed`. `expiresAt` is
    at most four hours after `createdAt`. The table never holds an access
    token. See [plaid-sync.md](plaid-sync.md#connect-and-reconnect-hosted-link)
- **jobLeases** / **jobRuns** (migration 0014): the state of the scheduled
  jobs, which an older release kept in files beside the database
  (`ledger_db::jobs`). Neither has a `bookId`.
  - `jobLeases`: one row per held lease, by `name` (`job:<job>` or
    `plaid-sync:<token id>`). `holder` is the run that holds it. `expiresAt`
    moves forward while the run renews it; a lease past `expiresAt` is free,
    so a crashed run holds it up for at most a minute. Take one only with
    `jobs::acquire()`, whose one statement is the whole race.
  - `jobRuns`: the last run of each job that records status, by `job`.
    `lastOkAt` is null for a failed run. `notConfigured` marks a run that
    had no secret and did nothing; `/api/system/status` does not count it as
    a success.
- **rateLimits** (migration 0016): the failure counters and lockouts of
  `rust-api/server/src/rate_limit.rs`, which an older release kept in
  memory. No `bookId`. One row per (`scope`, `bucket`): the scope is
  `login`, `apikey` and so on, and the bucket is `user:<lowercased name>` or
  `ip:<rate-limit key>` (for an API key, the address and the key's prefix).
  `lockedUntil` past now means locked. `expiresAt` is the later of the
  window's end (`windowStarted` + 15 minutes) and `lockedUntil`; a row past
  it holds nothing, and the limiter deletes it every 512 failures and in
  the daily prune job. The row holds the address only as the limiter's key:
  do not read it as the address of a client.
