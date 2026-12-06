# Investment Transaction Handling

One of the guides [CLAUDE.md](../CLAUDE.md) points to. Read that file first;
it carries the rules that apply everywhere and says when to come here.

## Creating Investment Transactions
Use the builder functions of `rust-api/core/src/accounting.rs`. The browser
calls them through `lib/wasm-client.ts`:
```typescript
// Buy 100 shares at $50.00 with $10 fee
const splits = buildBuySplits({
  securityAccountId: 5,
  cashAccountId: 6,
  feeAccountId: 7,
  sharesMicros: 100_000_000,  // 100 shares
  priceMicros: 50_000_000,    // $50.00
  feesCents: 1000,            // $10.00
});
```

## Reinvested dividends (DRIP)

A dividend `D` that buys shares is **one transaction** with two investment
splits of the same security: a `dividend` split with no shares and no price,
and a `buy` split with the shares, the price and the fee `F`. There is no
`reinvest` action: a new enum value would break a client that decodes
`InvestmentSplitRow.action`, and an older binary could not read the rows.

| Ledger leg | Amount |
| --- | --- |
| Investment account | `+G`, where `G = gross_amount_cents(shares, price)` |
| Fee expense account (only when `F > 0`) | `+F` |
| Income account | `-D` |
| Investment cash account (only when `R != 0`) | `+R`, where `R = D - G - F` |

`R` must not be negative. Do not write a cash leg in and a cash leg out for the
same money. `build_reinvest_splits()` in `rust-api/core/src/accounting.rs`
(`buildReinvestSplits()` in `lib/wasm-client.ts`) builds the legs and the two
investment splits, and refuses a bad input. `reinvest_price_micros()` gives
the price `(D - F) / shares`, rounded down to micros, so that `R` is not
negative.

What reads the shape:
- The lot rebuild opens one lot from the `buy` split, with the basis `G + F`.
  It ignores the `dividend` split.
- The income statement counts the `-D` income leg.
- The security income (`incomeCents`, `cashAmountCents`, and the MCP security
  detail) is the income legs less the expense legs of the transaction,
  negated: `D - F`. It does not read the asset legs, so a client that writes
  gross cash legs gets the same value (`income_by_transaction()` in
  `rust-api/server/src/routes/securities.rs`).
- The Moneydance importer writes a reinvested dividend in the same shape (see
  [moneydance-import.md](moneydance-import.md)).

In the form, the Action "Dividend Reinvest" is a UI value only
(`useInvestmentEntry`). It fills the price from the dividend, the fee and the
shares until the user types a price, shows the cash remainder, and refuses a
negative remainder.

The API and MCP clients write a DRIP with `create_transaction` or
`update_transaction`; the `investmentSplits` description of each states the
shape.

## Editing a transaction with more than one investment split

The investment mode of `TransactionForm` shows one investment split, and its
save replaces all the investment splits of the transaction. A transaction
with more than one investment split therefore opens in journal mode
(`editFieldsFromTransaction()` in
`components/transactions/transaction-form-fields.ts`). The exception is a
reinvested dividend that Dividend Reinvest saves again with the same ledger
legs: it opens as Dividend Reinvest (`reinvestFieldsFromTransaction()`). An
imported reinvestment keeps its fee in the investment leg, so the form would
add a fee leg; it opens in journal mode. A journal save sends
no `investmentSplits` key, and the update route keeps the investment splits
that the transaction has. Before this rule, a save from investment mode
deleted the splits that the form did not show.

A transaction with one investment split opens in investment mode only when
the save of the restored fields writes the same ledger splits and the same
investment split again (`investmentSaveKeeps()`, with
`buildInvestmentEntry()`, the builder that `useInvestmentEntry` saves with).
Investment mode writes the cash leg to the cash account of the investment
account. An imported trade can have its cash leg in another account, for
example `Buy CCC from Checking` in `tests/fixtures/moneydance-edge-cases.json`.
A save from investment mode moved that leg to the brokerage cash account.
Such a transaction now opens in journal mode, and so
does any other transaction with investment splits that investment mode
cannot write again unchanged.

The update route refuses splits that leave out the investment account of a
stored investment split, when the request sends no `investmentSplits`. The
investment cash child counts as its parent, because a dividend stores the
brokerage on its investment split and has only the cash leg. The check runs
after the conflict check, so a stale edit gets 409, not 400. The
ledger would move to another account while the shares and the lots stay in
the old one. "Make recurring" is hidden for a transaction with investment
splits, because a recurring rule copies only the ledger splits.

## Investment Split Validation
Before creating investment transactions, validate:
1. Investment account exists and is active
2. Security exists
3. Shares and prices are positive and finite
4. For sells: lot matching will be applied (FIFO)

## Lot Tracking

Lots and allocations are **derived state**, not something any write path is
meant to populate directly. The lot rebuild is the only code that **inserts**
rows into `investment_lots` or `investment_lot_allocations`. It is
`rebuild_lots()` in `rust-api/db/src/lots.rs` (the `ledger-db` crate). Every
write path runs it: the transaction routes, the Moneydance importer, the seed,
the lot backfill at server startup, and `ledger-cli rebuild-lots`.

The rebuild is not the only thing that writes those tables. One other path
touches them:
- Rows disappear via FK cascade (`ON DELETE CASCADE` in
  `rust-api/db/migrations/`)
  wherever a transaction, investment split, or lot is deleted, without going
  through the rebuild at all: deleting a transaction cascades to its
  investment splits and their lot allocations (the transaction DELETE route,
  `tests/helpers/db-utils.ts` test teardown); deleting a lot cascades to its
  allocations (`overwrite_book()` in `rust-api/cli/src/import_moneydance/mod.rs`,
  which deletes `investment_lots` directly and never touches
  `investment_lot_allocations` itself). Grepping the code for
  `insert`/`update`/`delete` cannot see a cascade declared in the DDL — check
  the schema, not only the call sites.

Aside from that path, the rebuild is the sole writer. It deletes and
regenerates one (account, security) pair by replaying that pair's investment
splits through the pure `replay_lots()` engine in `rust-api/core/src/lots.rs`.

The Rust transaction routes (`rust-api/server/src/routes/transactions.rs`) run
the rebuild inside the same database transaction as the write itself:
`collect_affected_pairs()` then `rebuild_lots_for_pairs()` on create, update
(for both the prior and current pairs, since an edit can move a split to a
different security or account), and delete.

**The importer and the seed are the exceptions.** Both write splits first and
rebuild afterwards, per pair, in their own transactions — the importer in
phase 6.5, after stock splits are in. A rebuild that fails there leaves the
splits it was rebuilding from already committed. Recompute-over-increment is deliberate: transactions are freely
backdated, so an incremental engine has no cheap way to answer which existing
allocations a newly inserted earlier buy invalidates — recomputing the whole
pair from its splits sidesteps that question entirely.


The rows that the rebuild inserts are computed from its read of the pair's
splits, so the read must be protected too. Two concurrent rebuilds of the same
pair must not each read a stale view and then both write from it. The
protection is the write transaction: every caller runs the rebuild inside a
transaction that opened with `BEGIN IMMEDIATE`, a `Database::transaction`
of the synchronous API. That
transaction holds the write lock of the database file from its first
statement until it commits, so no other writer runs between the read and the
inserts. A caller that runs the rebuild outside such a transaction gets no
protection across its statements.

The lot backfill (`backfill_lots()`, run by the server at startup after the
migrations, and by `ledger-cli rebuild-lots`, guarded — see the Critical Files
Reference table in [guides/library-reference.md](library-reference.md)) does
every book and pair inside **one transaction**, not one per pair. Without
`--force`, it does nothing when allocations already exist or when no buy or
sell exists. Thus it runs on a converted or restored database that has splits
and no lots. That's what makes its
"allocations already exist" guard trustworthy: with per-pair commits, a crash
partway through followed by the next run (the container's
`restart: unless-stopped`, or the next deploy) would let the guard see partial
progress as "already populated" and silently skip the
remaining pairs — serving zero cost basis for them while reporting success. A
failure stops the server before it serves a request. This is on purpose, because the alternative is
serving that zero cost basis with no visible error. Note that this only
catches a rebuild that *fails*. A rebuild that succeeds and is wrong — say
from a bug in the replay engine — starts up cleanly and serves incorrect cost
basis and realized gains with no error anywhere, which no automated signal
here can distinguish from a correct one.

The cost basis of a partial sell and the proceeds of each allocation are
`a × b / c` with cents and micros, a product that passes 2^53 for a large lot.
`mul_div_round()` in `rust-api/core/src/accounting.rs` computes them in `i128`
with `Math.round` ties; `f64` lost a cent there. The daily ledger audit
compares the stored lots with a new replay, so a stored lot that an older
build wrote a cent off shows on the status page until a write to its pair
rebuilds it (or `ledger-cli rebuild-lots --force`).

Short positions (sell-to-open) are **not** modeled — the `action` enum has no
open/close discriminator, `rust-api/core/src/investments.rs` skips positions
with `sharesMicros <= 0` in two places, and short-lot economics invert the normal
basis/proceeds relationship. Adding them is not a matter of relaxing that
filter: the enum, the lot matching and the gain calculation each need a
direction before any of it means anything.

**Floating transactions drift, latently.** The rebuild materializes the
effective date (`EFFECTIVE_DATE`) into `investment_lots.acquiredDate` at rebuild time — a
snapshot, not a live value. A **floating** transaction's effective date
advances to today every day until it's reconciled, but a floating buy's
persisted `acquiredDate` freezes at whatever "today" was on the last rebuild
and does not follow it. Left open, the lot looks older than it actually is
(biasing term classification toward long-term) and its FIFO ordering can drift
relative to fixed-date trades. The drift is latent until an installation
actually holds a floating investment transaction, and a ledger with none is
unaffected. The pair self-heals on any write that triggers the rebuild for
it — there is nothing to migrate ahead of time. A bank match that settles a
floating trade is such a write: `mark_matched` in
`rust-api/server/src/routes/reconcile.rs` and the automatic match in
`rust-api/server/src/routes/plaid_sync.rs` rebuild the pairs of the
transaction in the same database transaction as the date change.

The Moneydance importer writes investment splits only; lots and allocations come
from the rebuild alone.

### The lot rebuild

`rust-api/db/src/lots.rs` holds `rebuild_lots()`, `rebuild_lots_for_pairs()`,
`find_all_lot_pairs()`, `collect_affected_pairs()`, `backfill_lots()` and
`rebuild_lots_step()`. The last is the backfill in steps, for a Durable
Object, whose events have a time limit: the scheduler's lot-rebuild job
keeps where the next step starts in its slot's cursor, because the guard
(`lots_missing()`) reads a half-done rebuild as done. For the same reason,
a rebuild that the scheduler stopped after 3 failed starts of one step is
asked for again from its failed status record, not from the guard
([architecture.md](architecture.md#scheduled-jobs)).
The rules above apply to each: the caller passes a connection inside a
`BEGIN IMMEDIATE` transaction, and the backfill is one transaction for every
book. The rebuild evaluates the effective date with `EFFECTIVE_DATE`, which
puts in today in the app's zone (`ledger_db::clock`).

`ledger-cli rebuild-lots [--force]` (`npm run db:rebuild-lots`) runs the
backfill and exits 1 on failure. An update collects the pairs before and
after it replaces the splits, because a replaced account or security still
needs a rebuild.

`tests/http/rebuild-lots.test.ts` seeds and imports through `ledger-cli`, adds
edge cases, runs `ledger-cli rebuild-lots`, and requires the same
rows as before. It also checks the guard and that a failed pair exits 1. Run
the same comparison on a production-shaped copy before a change to the engine
ships.

The Rust routes that read lots — positions, account values, security detail,
security lots, and realized gains — keep two JavaScript details. The security
detail route values a position with a floating-point product, not the exact
micros product. The realized-gain term adds one year with `setUTCFullYear`, so
a lot bought on 29 February reaches one year on 1 March.

- **`tests/fixtures/moneydance-sample.json` is the control for importer lot
  changes.** Compare `investment_lots` and `investment_lot_allocations` before
  and after the change. The fixture holds a 2-for-1 split between the buys and
  the sell, so the rebuild must apply the corporate action to get the sell's
  basis correct.
- **Dropping the `lotId` column (migration 0020) shipped alone.** Adding the lots tables was backward
  compatible, so that release could be rolled back from. This one could not:
  the TypeScript server of that time read splits with Drizzle's relational
  `with: { investmentSplits: … }`, which selects every column, so the previous
  image's SQL still named `lot_id` on every transaction read and would 500
  against the new schema — the same trap
  [guides/release-and-deploy.md](release-and-deploy.md) records for the
  session-hash migration. Nothing else went in the release.
