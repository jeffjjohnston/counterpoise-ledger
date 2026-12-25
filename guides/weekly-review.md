# Weekly review

One of the guides [CLAUDE.md](../CLAUDE.md) points to. Read that file first;
it carries the rules that apply everywhere and says when to come here.

## What it does

Once a week, for each book that opts in, the server sends the activity of the
week and a summary of its history to Claude. It stores the answer: a summary
of the week in 1 to 3 sentences, and at most 12 items. The dashboard shows
them as a card.

- A **check** item is a probable error to fix: `duplicate`, `missed_payment`,
  `unusual_amount` or `other`.
- An **insight** item is information that needs no fix: `price_change`,
  `new_recurring`, `spending_change` or `other`.

Each item names the transactions or the recurring rule that it is about, and
the card links to them. An editor or an owner can attach a note to an item
([Notes](#notes)). The review only suggests. It never writes a
transaction, a rule or a payee: the user fixes a problem through the usual
pages and routes.

## Policy

- This is the first AI call that a scheduled job makes. The TypeSafe rule "no
  call from cron" ([typesafe-experiment.md](typesafe-experiment.md)) stays
  true for TypeSafe. The weekly review has its own opt-in, separate from
  TypeSafe.
- Every book starts off. An editor or an owner turns it on in the book
  settings. A server without `ANTHROPIC_API_KEY` cannot turn it on (409), and
  the card is hidden.
- A user can also start a review with "Review now". There is no daily limit in
  this version (a later option). Only one review of a book runs at a time.

## Data sent

One request per review. The user content is one JSON document
(`input::document()` in `rust-api/server/src/weekly_review/input.rs`):

- `period`: the first and the last day (local dates).
- `accounts`: the ID, name, type and parent name of each account.
- `transactions`: each transaction whose effective date is in the period,
  at most 1000 (`truncated` says when the week was cut): ID, effective date,
  payee, description, memo, `isFloating`, `isReconciled`, recurring rule ID,
  its splits (account ID and amount in cents), and for an investment split the
  action, the symbol and the shares.
- `history`: for each of the 13 whole calendar months before the month of the
  period, the total and the count of the income and expense splits per payee
  and per account. The days of the period's month before the period are not
  sent: a part of a month would look low next to whole months.
- `recurringRules`: each active rule with its payee, frequency, interval, next
  date, `businessDaysOnly`, `expectedDate` and template amounts.
  `expectedDate` is the next date moved to a business day when the rule asks
  for that (`occurrence_date()`). The model must not call a payment missed
  before its `expectedDate`.
- `notes`: each note of the book whose `applies_until` is NULL or on or after
  the first day of the period. A note has `id`, `text`, `appliesUntil`,
  `writtenOn` (the local date of its last edit, from `updated_at`) and `fromAlert` (or null). The
  `fromAlert` object has only keys from an allowlist: `kind`, `category`,
  `title`, `payees`, `recurringRuleId` and `periodStart`.

Memos and real account names are sent: the owner chose that for a better
review. Every name, description and memo passes `redact_text()`
(`typesafe_questions.rs`), the TypeSafe rule: an email address becomes
`[email]`, a run of 7 or more digits becomes `[reference]`, and the text is
cut to 160 UTF-16 units. Plaid IDs, bank descriptions and Plaid account
numbers are not sent.

A note passes `redact_unbounded()`: the same email and digit redaction, with no
cut to 160 units. The save route limits a note to 500 units.

## The call

`anthropic::ask()` in `rust-api/server/src/weekly_review/anthropic.rs` sends
raw HTTP: Anthropic has no Rust SDK.

- `POST {ANTHROPIC_API_URL}/v1/messages`, with `x-api-key`,
  `anthropic-version: 2023-06-01` and
  `anthropic-beta: server-side-fallback-2026-07-01`.
- Model `claude-opus-5-5`, `max_tokens` 16000, effort `medium`, structured
  output (`output_config.format`, the schema of `output::schema()`), and
  `fallbacks: "default"`: when the model declines, the API runs the same
  request on a fallback model in the same call. The review stores the model
  that answered.
- A 5-minute timeout, one try, no retry in the call. A later run of the
  scheduled job on the same Monday, or "Try again", is the retry (see
  [Schedule](#schedule)).
- No request body and no response body go to a log. A log line has the error
  code, the book ID and the review ID. An error status also logs its number.
- `ANTHROPIC_API_KEY` is read on every use. `ANTHROPIC_API_URL` replaces
  `https://api.anthropic.com` for a test mock.

## Life of a review

`rust-api/server/src/weekly_review/mod.rs`:

1. `start()` locks the book row, refuses when the book has not opted in or a
   review runs, and inserts a `running` review for `date(today, '-7 days')`
   to `date(today, '-1 day')`, with today from `ledger_db::clock`. On Monday
   this is Monday to Sunday
   of the previous week.
2. `run()` reads the data in one read transaction, then calls Claude with no
   transaction open.
3. `save()` locks the book row and compares its `weekly_review_revision` with
   the revision at the start. A change (the user turned the feature off, or
   cleared it) makes the review `failed` with `discarded`. Otherwise it checks
   the answer (`output::checked()`) and writes the items:
   - it removes each transaction ID and rule ID that is not in the book;
   - it drops a check item that names no valid ID;
   - it drops an item whose fingerprint (kind, category, sorted IDs) matches
     an item that a user dismissed; an item with no ID cannot be matched;
   - it keeps the first 12;
   - it checks `staleNotes` ([Notes](#notes)).
4. `prune()` keeps the newest 12 reviews of the book. Their items go with them.
   "Newest" is the order of the ids, here and in the read route. `started_at`
   is the system clock, and a clock that steps back gives a later review an
   earlier time. The prune runs after the save commits.
   A review that holds a dismissed item stays, so that its fingerprint keeps
   the item out of later reviews.

At startup, `mark_interrupted()` makes each `running` review `failed` with
`interrupted`, so that a restart does not block a book. `start()` does the
same for a `running` review older than 15 minutes: its save was lost (a busy
database, a panic), and it must not block the book until the next restart. The
GET route does not report such a run as `running`, so the card offers "Review
now", whose start marks it `interrupted`. A clear deletes the
reviews of the book; a run in flight then finds no row and writes nothing.

The GET route reads the settings, `latest`, `running` and `lastFailure` in one
read transaction. With separate reads, a save that committed between them took
the review out of `running` before `latest` showed it: the card showed no
review until its next load, and a test that waits for the end of a run saw
`latest: null`.

## Error codes

| Code | Card text (`lib/weekly-review.ts`) |
| --- | --- |
| `not_configured` | The server has no Anthropic API key |
| `network_error` | The server could not reach Anthropic |
| `timeout` | Anthropic did not answer in time |
| `rate_limited` | Anthropic asked the server to wait (429) |
| `invalid_api_key` | Anthropic refused the server's API key (401, 403) |
| `provider_unavailable` | Anthropic is busy or down (5xx, 529) |
| `provider_error` | Anthropic returned an error (another status) |
| `refusal` | The model declined to review this week |
| `invalid_response` | The answer could not be read (also a cut answer, `max_tokens`) |
| `discarded` | The setting changed during the review |
| `interrupted` | The server restarted during the review |
| `database_error` | The server could not read or save the review |

## Schedule

The scheduler job `weekly-review` runs on Monday at 05:00 in `TZ`, and
again at 06:00 and 07:00 (`scheduler/mod.rs`). It reviews each book that
opted in, one book per step, so that one step fits in a Workers alarm; the
failure of one book does not stop the others. A book that already has a
complete scheduled review of this week (`source = 'schedule'`, `status =
'complete'`, this `period_start`) is left out, so a run that starts again
does not ask Claude twice, and the runs at 06:00 and 07:00 ask nothing when
each book has its review.

A failed scheduled review does not count as the review of the week. That
includes a review that a restart or a Worker eviction stopped
(`interrupted`). A later run tries the book again, until the book has 3
failed scheduled reviews of the week (`SCHEDULED_ATTEMPTS`); each one is a
paid call. `start()` applies the limit in its transaction, after it marks a
stale `running` review `interrupted`, so that review counts as an attempt. A book whose manual review runs at that time is not reviewed in
that run, and a later run tries it again. All the runs are on the Monday,
because the period of a review comes from the day on which it starts.

The last step of a run counts the books that opted in and have no complete
scheduled review of the week (`booksWithoutReview`). When that count is not
zero, the scheduler records the run as failed ("1 book that opted in has no
review of this week"), and the System page shows the job as failed until a
later run leaves no such book. Without the key the job records "not
configured". `GET /api/cron/weekly-review` runs the same job, every book in
one call, and requires `CRON_SECRET`; its answer counts `booksReviewed`
(complete), `booksFailed` (a failed start or a failed review) and
`booksWithoutReview`. The System page marks the job stale after 8 days.

## Routes and MCP

`rust-api/server/src/routes/weekly_review.rs`:

| Route | Level |
| --- | --- |
| `GET /api/b/{bookId}/settings/weekly-review` | Read |
| `PATCH /api/b/{bookId}/settings/weekly-review` (exactly `{enabled}`) | Write |
| `DELETE /api/b/{bookId}/settings/weekly-review` (off, and delete the reviews) | Write |
| `GET /api/b/{bookId}/weekly-review` | Read |
| `POST /api/b/{bookId}/weekly-review/run` (202) | Write |
| `POST /api/b/{bookId}/weekly-review/items/{id}/dismiss` | Write |
| `POST /api/b/{bookId}/weekly-review/items/{id}/restore` | Write |
| `GET /api/b/{bookId}/weekly-review/notes` | Read |
| `POST /api/b/{bookId}/weekly-review/notes` | Write |
| `PATCH /api/b/{bookId}/weekly-review/notes/{id}` | Write |
| `DELETE /api/b/{bookId}/weekly-review/notes/{id}` | Write |
| `POST /api/b/{bookId}/weekly-review/notes/{id}/keep` | Write |
| `GET /api/cron/weekly-review` | `CRON_SECRET` |

The note routes are in `routes/weekly_review_notes.rs` (handlers
`weeklyreview.notes`, `.createnote`, `.updatenote`, `.deletenote` and
`.keepnote`).

The MCP tool `get_weekly_review` reads the GET route, and it also returns
`notes`. The other routes have waivers in `tests/mcp/route-coverage.ts`: a run
is a paid AI call that an AI client must not start, a dismissal is the user's
judgment in the card, and a note is the user's judgment, as a dismissal is.

## Notes

A dismissal hides only an item with the same fingerprint. A new transaction
makes a new ID, and the same item comes back. A note is the reason of an editor or an owner that
the model reads in every later review, so that it does not raise an item that
the note explains.

- Table `weekly_review_notes` (migration 0028) and the column
  `weekly_reviews.stale_notes`. See [schema.md](schema.md).
- Limits: a note has 1 to 500 UTF-16 units after a trim, and a book has at
  most 50 notes (409 past that). `applies_until` is a local date or NULL.
  A new end date must be today or later in the app's zone. A note that
  expires stays in settings but no longer goes to the model. A `PATCH` may
  send the stored past date again: the edit form sends the date with the
  text, and the text of an expired note must stay editable. Only a changed
  date must be today or later.
- `GET /weekly-review` and `GET .../notes` give `today`, the date in the
  app's zone. The note form takes its first allowed date from it, because
  the browser's zone can be on another day. An expired note's form permits
  its stored date only while that date is unchanged; a changed date must
  be `today` or later, as on the server.
- `POST` with an `itemId` dismisses that item in the same transaction, and
  copies `{kind, category, title, payees, recurringRuleId, periodStart}` of the
  item into `source`. A copy is needed because the prune deletes old items.
  The answer is `{note, dismissedItemId}`. `dismissedItemId` is the item ID
  only when this request dismissed the item; for an item that was already
  dismissed it is null.
- `PATCH` sets `kept_at`: an edit counts as Keep. `POST .../keep` sets it too.
- The model answers `staleNotes: [{noteId, reason}]`: notes that the data shows
  as out of date. `save()` keeps an entry only when the note was sent in this
  review, is still in the book, and has `kept_at` NULL or older than 56 days.
  It keeps at most 5 entries.
- `GET /weekly-review` gives `latest.staleNotes = [{noteId, text, reason}]`,
  without a note that was deleted or kept since the review.
- A clear (`DELETE .../settings/weekly-review`) deletes the notes. Turning the
  feature off keeps them.

## Client

- `components/settings/WeeklyReviewSettings.tsx`: the opt-in in the Features
  section of the book settings page, for editors and owners.
- `components/dashboard/WeeklyReviewCard.tsx`: the card, above the net worth
  chart. It loads on mount and on window focus, and asks every 5 seconds while
  a review runs. Each item of the GET route has `transactions: [{id,
  accountId, date, payee}]`: the register account of each transaction (its
  first asset or liability account), its effective date and its payee. The link
  adds `accountId`, because the register without it opens the favorite account
  and loses `highlight`. The link reads "Costco, Oct 5" (`transactionLabel()`),
  never the ID: an ID means nothing to the user. A deleted transaction has a
  null date and shows as text, not a link. For the same reason, the prompt
  tells the model not to write an ID in its text. A viewer can hide it (local storage). The invitation to turn
  it on opens the book settings with the window event
  `counterpoise:open-book-settings`.
- On the card, an editor or an owner has "Add note" on each item. The form is
  `components/dashboard/WeeklyReviewNoteForm.tsx`. Save dismisses the item and
  stores the note. Undo deletes the note, then restores the item if that
  request dismissed it (another tab can dismiss it first). When the
  delete fails, nothing changed and Undo stays. When only the restore fails,
  the error says that the note is deleted. The "Note saved. Undo" line is a
  live region (`role="status"`). Under the items, the stale list "These notes
  may be out of date" has Delete, which asks for a confirmation, and Keep.
- In the book settings, `WeeklyReviewSettings.tsx` has a "Review notes" list
  for editors and owners. A viewer does not see it: `BookFeaturesSettings` hides
  the Features section from a viewer. A viewer reads the notes through
  `get_weekly_review`.
- After a save, the settings section sends the window event
  `counterpoise:weekly-review-settings`, and the card loads again. The card
  ignores an answer for a book that it no longer shows, and Undo belongs to
  the review that held the item. A read that started before a dismissal or a
restore is dropped, so it cannot bring back the old list.

## Tests

No test calls the real API.

- Rust unit tests in `weekly_review/{output,input,anthropic}.rs` and the
  `due` test in `scheduler/mod.rs`.
- `tests/http/weekly-review.test.ts` starts an Anthropic mock and points
  `ANTHROPIC_API_URL` at it. It covers a run, the request body, failures,
  409s, the revision check, a clear during a run, a restart, dismissals,
  retention, access levels and the cron route, with its retries of a failed
  scheduled review and their limit.
- `tests/http/weekly-review-notes.test.ts` covers the note routes, the access
  levels, the source copy, the data sent, the stale list, Keep, the clear and
  the limit of 50.
- `tests/db/weekly-review-schema.test.ts`, the component tests, and
  `tests/mcp/mcp-weekly-review-tools.test.ts`.
