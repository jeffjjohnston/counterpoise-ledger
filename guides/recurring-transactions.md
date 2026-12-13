# Recurring Transactions

One of the guides [CLAUDE.md](../CLAUDE.md) points to. Read that file first;
it carries the rules that apply everywhere and says when to come here.

## How Recurring Rules Work
- Stored in `recurring_rules` table with frequency and date settings
- Template splits stored in `recurring_template_splits`
- `nextDate` field tracks next due date
- `autoCreateDaysBefore` (default 0) lets a rule's transaction be auto-created up to N days before it's due
- `businessDaysOnly` (default false) shifts an occurrence that lands on a weekend to the following Monday — see Business-Day Occurrences below
- Process via POST to `/api/b/[bookId]/recurring/process`
- The server runs the recurring job hourly (`rust-api/server/src/scheduler/mod.rs`; it also runs Plaid sync — see [guides/plaid-sync.md](plaid-sync.md)). `/api/cron/recurring` runs the same job now. Rust serves it from `rust-api/server/src/routes/cron.rs`, which calls `process_all()` in `routes/recurring.rs` for each book. A failure in one book is logged, and the job continues with the next book. In a book, a rule that fails is reported in `skipped` and the rules after it still run. The job status records a failure when a book could not be read (`failedBookIds`) or a rule stays due (`skipped`): such a rule makes nothing until someone fixes it, so a green status would hide it. `tests/http/cron.test.ts` covers it
- `rust-api/server/src/routes/recurring.rs` is the single home for rule CRUD, processing and projections. It serves the `/api/b/[bookId]/recurring/**` routes, the MCP recurring tools send their requests through those routes, and the cron calls its `process_all()`. `tests/http/recurring.test.ts` covers the routes. See [the Rust book routes](api-route-patterns.md)
- The date rules are in `ledger_core::recurring` (`rust-api/core/src/recurring.rs`). The browser runs the same code as WASM through `lib/wasm-client.ts`. `lib/recurring.ts` and `lib/accounting.ts` hold only the TypeScript types of those functions

## Processing Due Rules
1. Check if the *observed* date (`occurrence_date(next_date, business_days_only)`) is `<= today` (plus `autoCreateDaysBefore`)
2. Create new transaction from template, dated the observed date
3. Calculate next date using `next_date()` — from the **scheduled** `nextDate`, never the observed one
4. Update rule's `nextDate`
5. If past `endDate`, deactivate rule

`process_all()` reads the active rules once, but that read only selects the
rules to look at. Each rule is read again in the write transaction that claims
it, and the run uses only that row. A pause or a template edit can commit while
the run posts an earlier rule (the run takes the write lock once per rule). A
paused rule then posts nothing and keeps its `nextDate`, and an edited template
posts as it is at the claim. The claim (`next_date` must still hold the due
date) stays, so two runs never post one due date twice. Processing one rule by
ID still posts whether or not the rule is active.

A rule whose stored `nextDate` is before today is a catch-up: each missed
occurrence is posted. A create, or an update that changes the schedule, does
not store such a date: `advance_next_date_to_future()` walks to the first
occurrence whose observed date is not before today. The walk has no step limit,
because each step moves the date forward by one day or more. A limit of 10,000
steps once stored a date that was still overdue for an old daily rule, and the
next run posted the old occurrences.

A schedule with an interval below 1 does not advance, so the walk would stop
at a date before today. Create and update refuse such an interval with a 400
(`interval must be at least 1`) before they write: a number below 1, or text
that the integer column reads as one (`recurring_input.rs`). An update that
recomputes the schedule of a rule that stores such an interval (a rule saved
before this check) gets the same 400 until the request gives an interval of 1
or more. The MCP manifest gives `interval` the `minimum` 1, and the recurring
form starts at 1 for such a rule. Processing still skips a stored rule that does
not advance (`schedule does not advance`). A daily schedule skips the occurrences
that are a week or more before today in one step, with the same result. The
Moneydance reminder import uses the same function.

## Days 29, 30 and 31
A monthly rule with no day list and a yearly rule repeat the day of their
current date. After a short month that day is clamped: a rule on the 31st
is due on February 28. Without more, the next date would repeat the 28th,
and the rule would stay on the 28th from then on.

`RecurrenceConfig::anchor_day` (`anchorDay` in `lib/accounting.ts`) is the day
of the month of the rule's start date. When the current date is the last day of
its month and that day is less than the anchor day, the next date uses the
anchor day again (clamped to the length of its month). So a rule that starts on
January 31 gives February 28, March 31, April 30. A yearly rule on February 29
gives February 28 in the years that are not leap years, and February 29 in the
leap years. It does not roll into March.

The anchor applies only to a clamped month end. A next date that someone moved
by hand to another day keeps its day. The server takes the anchor from
`start_date` in `stored_config()`, in the create route and in the update route.
The browser gets it from `buildRuleRecurrenceConfig()`, which reads `startDate`
from the rule. The form preview (`previewOccurrences()`) takes the anchor from
the start date when the config has none, so it shows the dates that the saved
rule makes. A config with no anchor (an old caller) keeps the day of the
current date, as before.

## Business-Day Occurrences
`occurrence_date(scheduled, business_days_only)` in `ledger_core::recurring` is
the single place the shift is applied. The pages call it as
`getOccurrenceDate()` from `lib/wasm-client.ts`. The shift is applied
at *read* time — when a scheduled date becomes a transaction date — never
written back into the rule. Storing the shifted date in `nextDate` would make
`next_date()` compute the following occurrence from the Monday, so a rule due
on the 15th would creep to the 17th and stay there.

Everything that turns a rule into dates goes through it: `process_rule()` and
`process_all()` and the `projected` route in `rust-api/server/src/routes/recurring.rs`,
the recurring page's due badge, "Next:" line and calendar, and the global
search page's "Next Date" column (the search route in
`rust-api/server/src/routes/search.rs` carries `businessDaysOnly` through so the
two pages cannot disagree). `is_recurring_rule_due()` (`isRecurringRuleDue()`
in `lib/wasm-client.ts`) takes `businessDaysOnly` and compares the observed date, so a
rule whose occurrence falls on a Saturday is not due — and is not created —
until the Monday it will be dated.

`advance_next_date_to_future()` needs the observed date too,
for the opposite reason: it decides which scheduled occurrence to *store* when a
rule is created or its schedule is edited. Comparing raw dates against today
threw away a Saturday occurrence for a rule created on that Sunday or Monday,
even though the rule would still have created the transaction on the Monday.
The function takes `business_days_only` and compares the observed date. The
form preview (`previewOccurrences()` in `lib/wasm-client.ts`) calls it the
same way.

Two consequences worth knowing:
- **Weekends are the whole definition of "non-business day."** Bank holidays are
  not modeled, the same limitation `get_next_business_day()` in
  `ledger_core::recurring` (`getNextBusinessDay()` in `lib/wasm-client.ts`)
  documents. `advance_to_business_day()` next to it is the "when is this
  observed?" variant — it leaves a weekday alone, where
  `get_next_business_day()` always moves.
- **Two occurrences can collapse onto one observed date.** A daily rule's Saturday
  and Sunday both land on Monday, and both transactions are created. That is two
  occurrences observed the same day, not a duplicate.

`endDate` still bounds the **scheduled** date, not the observed one: an occurrence
scheduled on or before `endDate` counts even when its shift lands past it.
