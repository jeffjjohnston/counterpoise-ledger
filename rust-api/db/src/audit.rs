//! The ledger audit: a check of the stored data against the rules that only
//! the write paths enforce.
//!
//! The database has no constraint for the zero sum of a transaction's splits,
//! for the rule of two or more splits, or for lots that match their splits.
//! The write paths keep those rules (`validate_splits()`, `BalancedSplits`,
//! the lot rebuild in the same transaction), but a direct SQL change, a
//! restore or a defect can break them with no error. The daily `ledger-audit`
//! job runs [`audit_ledger`] and records a failure when it finds a problem.
//! It changes nothing.

use std::collections::BTreeMap;

use crate::lots::{LotPair, find_all_lot_pairs, replay_pair};
use crate::store::{Database, Error, Sql, params};

/// The most problems of one kind that the report names. The counts are
/// complete.
const MAX_NAMED: usize = 10;

/// What the audit found. Each list holds at most [`MAX_NAMED`] entries; the
/// count holds all of them.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Audit {
    /// (book, transaction, sum of its split amounts) for each transaction
    /// whose splits do not sum to zero.
    pub unbalanced: Vec<(i32, i32, i64)>,
    pub unbalanced_count: usize,
    /// (book, transaction) for each transaction with fewer than two splits
    /// and no investment split. A transaction with investment splits only (a
    /// stock split) needs no ledger split.
    pub too_few_splits: Vec<(i32, i32)>,
    pub too_few_splits_count: usize,
    /// (book, pair) for each pair whose stored lots or allocations differ
    /// from a new replay of its splits.
    pub stale_lots: Vec<(i32, LotPair)>,
    pub stale_lots_count: usize,
    /// The pairs that the audit replayed.
    pub pairs_checked: usize,
}

impl Audit {
    pub fn is_clean(&self) -> bool {
        self.unbalanced_count == 0 && self.too_few_splits_count == 0 && self.stale_lots_count == 0
    }

    /// One line for the job status: the counts, and the first IDs of each
    /// kind of problem.
    pub fn summary(&self) -> String {
        let mut parts = Vec::new();
        if self.unbalanced_count > 0 {
            let named: Vec<String> = self
                .unbalanced
                .iter()
                .map(|(book, transaction, sum)| {
                    format!("transaction {transaction} (book {book}, off by {sum} cents)")
                })
                .collect();
            parts.push(format!(
                "{} unbalanced: {}",
                self.unbalanced_count,
                named.join(", ")
            ));
        }
        if self.too_few_splits_count > 0 {
            let named: Vec<String> = self
                .too_few_splits
                .iter()
                .map(|(book, transaction)| format!("transaction {transaction} (book {book})"))
                .collect();
            parts.push(format!(
                "{} with fewer than 2 splits: {}",
                self.too_few_splits_count,
                named.join(", ")
            ));
        }
        if self.stale_lots_count > 0 {
            let named: Vec<String> = self
                .stale_lots
                .iter()
                .map(|(book, pair)| {
                    format!(
                        "account {} security {} (book {book})",
                        pair.account_id, pair.security_id
                    )
                })
                .collect();
            parts.push(format!(
                "{} lot pairs differ from a replay: {}",
                self.stale_lots_count,
                named.join(", ")
            ));
        }
        if parts.is_empty() {
            format!(
                "every transaction balances; {} lot pairs match a replay",
                self.pairs_checked
            )
        } else {
            parts.join("; ")
        }
    }
}

/// Runs every check in one read transaction, so the checks see one state.
pub fn audit_ledger(database: &Database) -> Result<Audit, Error> {
    database.read_transaction(|tx| audit(tx))
}

fn audit(sql: &impl Sql) -> Result<Audit, Error> {
    let mut audit = Audit::default();

    let unbalanced: Vec<(i32, i32, i64)> = sql.query(
        "SELECT t.book_id, t.id, SUM(s.amount) FROM transactions t
         JOIN transaction_splits s ON s.transaction_id = t.id
         GROUP BY t.id HAVING SUM(s.amount) <> 0
         ORDER BY t.book_id, t.id",
        &[],
    )?;
    audit.unbalanced_count = unbalanced.len();
    audit.unbalanced = unbalanced.into_iter().take(MAX_NAMED).collect();

    let too_few: Vec<(i32, i32)> = sql.query(
        "SELECT t.book_id, t.id FROM transactions t
         WHERE (SELECT COUNT(*) FROM transaction_splits s WHERE s.transaction_id = t.id) < 2
           AND NOT EXISTS (SELECT 1 FROM investment_splits i WHERE i.transaction_id = t.id)
         ORDER BY t.book_id, t.id",
        &[],
    )?;
    audit.too_few_splits_count = too_few.len();
    audit.too_few_splits = too_few.into_iter().take(MAX_NAMED).collect();

    let books: Vec<i32> = sql.query("SELECT id FROM books ORDER BY id", &[])?;
    for book_id in books {
        // The pairs with a buy or a sell, and the pairs with stored lots. A
        // direct delete of a pair's last trade leaves its lots (their
        // references to the split and the transaction are ON DELETE SET
        // NULL); the replay of such a pair has no lots, so it differs.
        let mut pairs: std::collections::BTreeSet<LotPair> =
            find_all_lot_pairs(sql, book_id)?.into_iter().collect();
        let stored: Vec<(i32, i32)> = sql.query(
            "SELECT DISTINCT account_id, security_id FROM investment_lots WHERE book_id = ?1",
            &params![book_id],
        )?;
        pairs.extend(stored.into_iter().map(|(account_id, security_id)| LotPair {
            account_id,
            security_id,
        }));
        for pair in pairs {
            audit.pairs_checked += 1;
            if !pair_matches(sql, book_id, pair)? {
                audit.stale_lots_count += 1;
                if audit.stale_lots.len() < MAX_NAMED {
                    audit.stale_lots.push((book_id, pair));
                }
            }
        }
    }
    Ok(audit)
}

/// One lot as the comparison reads it: everything but the IDs of the rows
/// and `acquired_date`, which is a snapshot of today for a floating buy.
/// The split and transaction references are NULL on a lot whose trade was
/// deleted directly (ON DELETE SET NULL).
type LotKey = (Option<i64>, Option<i64>, Option<i64>, i64, i64, i64, i64);
/// One allocation, keyed by the split that opened its lot.
type AllocationKey = (Option<i64>, Option<i64>, Option<i64>, i64, i64, i64);

/// True when the stored lots and allocations of the pair are what a rebuild
/// would write.
fn pair_matches(sql: &impl Sql, book_id: i32, pair: LotPair) -> Result<bool, Error> {
    let replay = replay_pair(sql, book_id, pair.account_id, pair.security_id)?;
    let opened_by_key: BTreeMap<usize, i64> = replay
        .lots
        .iter()
        .map(|lot| (lot.lot_key, lot.opened_split_id))
        .collect();
    let mut expected_lots: Vec<LotKey> = replay
        .lots
        .iter()
        .map(|lot| {
            (
                Some(lot.opened_split_id),
                Some(lot.opened_transaction_id),
                lot.closed_transaction_id,
                lot.original_shares_micros,
                lot.original_basis_cents,
                lot.remaining_shares_micros,
                lot.remaining_basis_cents,
            )
        })
        .collect();
    let mut expected_allocations: Vec<AllocationKey> = replay
        .allocations
        .iter()
        .map(|allocation| {
            (
                opened_by_key.get(&allocation.lot_key).copied(),
                Some(allocation.sell_split_id),
                Some(allocation.transaction_id),
                allocation.shares_micros,
                allocation.basis_cents,
                allocation.proceeds_cents,
            )
        })
        .collect();

    let mut stored_lots: Vec<LotKey> = sql.query(
        "SELECT opened_split_id, opened_transaction_id, closed_transaction_id,
                original_shares_micros, original_basis_cents,
                remaining_shares_micros, remaining_basis_cents
         FROM investment_lots
         WHERE book_id = ?1 AND account_id = ?2 AND security_id = ?3",
        &params![book_id, pair.account_id, pair.security_id],
    )?;
    let mut stored_allocations: Vec<AllocationKey> = sql.query(
        "SELECT l.opened_split_id, a.sell_split_id, a.transaction_id,
                a.shares_micros, a.basis_cents, a.proceeds_cents
         FROM investment_lot_allocations a
         JOIN investment_lots l ON l.id = a.lot_id
         WHERE l.book_id = ?1 AND l.account_id = ?2 AND l.security_id = ?3",
        &params![book_id, pair.account_id, pair.security_id],
    )?;

    expected_lots.sort_unstable();
    stored_lots.sort_unstable();
    expected_allocations.sort_unstable();
    stored_allocations.sort_unstable();
    Ok(expected_lots == stored_lots && expected_allocations == stored_allocations)
}

#[cfg(all(test, feature = "native"))]
mod tests {
    use super::*;
    use crate::testing::TempDatabase;

    fn seeded() -> TempDatabase {
        let file = TempDatabase::new();
        let database = file.database();
        database
            .exec_batch(
                "INSERT INTO users (id, username, password_hash, created_at)
                   VALUES (1, 'u', 'h', '2025-01-01 00:00:00');
                 INSERT INTO books (id, user_id, name, created_at, updated_at)
                   VALUES (1, 1, 'A', '2025-01-01 00:00:00', '2025-01-01 00:00:00');",
            )
            .unwrap();
        database
            .transaction(|tx| {
                crate::seed::seed_book(
                    tx,
                    1,
                    crate::seed::DemoDataset::Household,
                    chrono::NaiveDate::from_ymd_opt(2025, 12, 31).unwrap(),
                    &mut |_| {},
                )
            })
            .unwrap();
        file
    }

    #[test]
    fn a_seeded_book_is_clean() {
        let file = seeded();
        let audit = audit_ledger(file.database()).unwrap();
        assert!(audit.is_clean(), "{}", audit.summary());
        assert!(audit.pairs_checked > 0, "the seed has lot pairs");
        assert!(audit.summary().starts_with("every transaction balances"));
    }

    #[test]
    fn lots_left_by_a_deleted_trade_are_found() {
        let file = seeded();
        let database = file.database();
        // Delete every investment split of one pair directly, as a script
        // might; its lots stay.
        let (account_id, security_id): (i32, i32) = database
            .query_row(
                "SELECT account_id, security_id FROM investment_lots WHERE book_id = 1 LIMIT 1",
                &[],
            )
            .unwrap();
        database
            .execute(
                "DELETE FROM investment_splits WHERE account_id = ?1 AND security_id = ?2",
                &params![account_id, security_id],
            )
            .unwrap();
        let audit = audit_ledger(database).unwrap();
        let pair = LotPair {
            account_id,
            security_id,
        };
        assert!(audit.stale_lots.contains(&(1, pair)), "{}", audit.summary());
    }

    #[test]
    fn each_kind_of_problem_is_found_and_named() {
        let file = seeded();
        let database = file.database();
        let (unbalanced, single): (i32, i32) = database
            .query_row(
                "SELECT MIN(t.id), MAX(t.id) FROM transactions t
                 WHERE NOT EXISTS (SELECT 1 FROM investment_splits i WHERE i.transaction_id = t.id)",
                &[],
            )
            .unwrap();
        // One split one cent off; the other transaction loses all but one split.
        database
            .execute(
                "UPDATE transaction_splits SET amount = amount + 1
                 WHERE id = (SELECT MIN(id) FROM transaction_splits WHERE transaction_id = ?1)",
                &params![unbalanced],
            )
            .unwrap();
        database
            .execute(
                "DELETE FROM transaction_splits WHERE transaction_id = ?1
                   AND id <> (SELECT MIN(id) FROM transaction_splits WHERE transaction_id = ?1)",
                &params![single],
            )
            .unwrap();
        // A stored lot a cent off.
        database
            .execute(
                "UPDATE investment_lots SET remaining_basis_cents = remaining_basis_cents + 1
                 WHERE id = (SELECT MIN(id) FROM investment_lots)",
                &[],
            )
            .unwrap();

        let audit = audit_ledger(database).unwrap();
        assert!(!audit.is_clean());
        assert_eq!(audit.unbalanced_count, 2, "{}", audit.summary());
        assert!(audit.unbalanced.contains(&(1, unbalanced, 1)));
        assert_eq!(audit.too_few_splits, vec![(1, single)]);
        assert_eq!(audit.stale_lots_count, 1);
        let summary = audit.summary();
        assert!(summary.contains(&format!(
            "transaction {unbalanced} (book 1, off by 1 cents)"
        )));
        assert!(summary.contains("1 with fewer than 2 splits"));
        assert!(summary.contains("1 lot pairs differ from a replay"));
    }
}
