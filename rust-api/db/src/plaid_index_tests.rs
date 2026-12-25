//! Tests of migration 0030: the lookups of a bank row by its matched
//! transaction seek on `plaid_recon_matched_txn_idx`. Before it, the only
//! index with the column had it second, and each lookup read every bank row
//! of the book (or of every book). The plans are read with no `sqlite_stat1`,
//! as on a database that nothing has analyzed yet (an object or a file
//! before its first prune job, `crate::statistics`): that is where the
//! planner chose `book_id` and read the whole book.

use crate::{
    store::{Sql, params},
    testing::TempDatabase,
};

const INDEX: &str = "plaid_recon_matched_txn_idx (matched_transaction_id=?)";

fn plan(database: &TempDatabase, sql: &str) -> Vec<String> {
    database
        .database()
        .query::<(i64, i64, i64, String)>(&format!("EXPLAIN QUERY PLAN {sql}"), &params![1, 2])
        .unwrap()
        .into_iter()
        .map(|(_, _, _, detail)| detail)
        .collect()
}

#[test]
fn a_new_database_has_no_planner_statistics() {
    let database = TempDatabase::new();
    let tables: i64 = database
        .database()
        .query_row(
            "SELECT COUNT(*) FROM sqlite_schema WHERE name = 'sqlite_stat1'",
            &[],
        )
        .unwrap();
    assert_eq!(tables, 0);
}

/// The auto-matcher's candidate query (`auto_match` in `plaid_sync.rs`),
/// reduced to its joins: a reconciled candidate qualifies when a bank row
/// links it.
const AUTO_MATCH: &str = "SELECT t.id
     FROM transaction_splits s JOIN transactions t ON s.transaction_id = t.id
     WHERE s.account_id = ?1 AND t.book_id = ?2
       AND (t.is_reconciled = false
            OR EXISTS (SELECT 1 FROM plaid_transaction_reconciliation l
                       WHERE l.matched_transaction_id = t.id AND l.book_id = ?2))
     GROUP BY t.id";

fn exists_step(steps: &[String]) -> &str {
    steps
        .iter()
        .find(|step| step.starts_with("SEARCH l "))
        .unwrap_or_else(|| panic!("no step for the EXISTS: {steps:?}"))
}

#[test]
fn the_auto_match_exists_check_seeks_on_the_matched_transaction() {
    let steps = plan(&TempDatabase::new(), AUTO_MATCH);
    assert!(exists_step(&steps).ends_with(INDEX), "{steps:?}");

    // Before the index, the same check read the book's bank rows by book_id.
    let steps = plan(&TempDatabase::at_version(29), AUTO_MATCH);
    assert!(
        exists_step(&steps)
            .ends_with("plaid_transaction_reconciliation_book_merchant_key (book_id=?)"),
        "{steps:?}"
    );
}

/// The lookup by the column alone: the reset on a transaction delete, and
/// the same lookup that the ON DELETE SET NULL foreign-key action makes.
#[test]
fn a_lookup_by_the_matched_transaction_alone_seeks_on_it() {
    let database = TempDatabase::new();
    let steps = plan(
        &database,
        "UPDATE plaid_transaction_reconciliation SET matched_transaction_id = NULL
         WHERE matched_transaction_id = ?1 AND book_id = ?2",
    );
    assert_eq!(
        steps,
        [format!(
            "SEARCH plaid_transaction_reconciliation USING INDEX {INDEX}"
        )],
    );
    let steps = plan(
        &database,
        "SELECT id FROM plaid_transaction_reconciliation
         WHERE matched_transaction_id = ?1 OR ?2 = 0",
    );
    // A disjunction the index cannot serve still scans: the check above is
    // not true of every query by accident.
    assert!(steps[0].starts_with("SCAN"), "{steps:?}");
}
