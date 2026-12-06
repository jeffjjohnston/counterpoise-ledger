//! Tests of migration 0022, whose triggers refuse the delete of a security or
//! an account that has investment splits, and let a book delete through.

use crate::{
    store::{Sql, params},
    testing::TempDatabase,
};

fn seeded() -> TempDatabase {
    let file = TempDatabase::new();
    let database = file.database();
    database
        .exec_batch(
            "INSERT INTO users (id, username, password_hash, created_at)
               VALUES (1, 'u', 'h', '2025-01-01 00:00:00');
             INSERT INTO books (id, user_id, name, created_at, updated_at)
               VALUES (1, 1, 'A', '2025-01-01 00:00:00', '2025-01-01 00:00:00'),
                      (2, 1, 'B', '2025-01-01 00:00:00', '2025-01-01 00:00:00');",
        )
        .unwrap();
    for book_id in [1, 2] {
        database
            .transaction(|tx| {
                crate::seed::seed_book(
                    tx,
                    book_id,
                    crate::seed::DemoDataset::Household,
                    chrono::NaiveDate::from_ymd_opt(2025, 12, 31).unwrap(),
                    &mut |_| {},
                )
            })
            .unwrap();
    }
    file
}

fn count(database: &crate::Database, sql: &str, book_id: i32) -> i64 {
    database.query_row(sql, &params![book_id]).unwrap()
}

#[test]
fn a_security_or_account_with_investment_splits_cannot_be_deleted() {
    let file = seeded();
    let database = file.database();
    let (security_id, account_id): (i32, i32) = database
        .query_row(
            "SELECT security_id, account_id FROM investment_splits
             WHERE book_id = 1 AND account_id IS NOT NULL LIMIT 1",
            &[],
        )
        .unwrap();
    let before = count(
        database,
        "SELECT COUNT(*) FROM investment_splits WHERE book_id = ?1",
        1,
    );

    let security = database
        .execute(
            "DELETE FROM securities WHERE id = ?1",
            &params![security_id],
        )
        .unwrap_err();
    assert!(
        security.to_string().contains("investment history"),
        "{security}"
    );
    // The ledger splits are on the account too, so its foreign key may stop
    // the delete first; either way nothing is deleted.
    database
        .execute("DELETE FROM accounts WHERE id = ?1", &params![account_id])
        .unwrap_err();
    // An account with investment splits and no ledger split: the trigger is
    // what stops it.
    database
        .exec_batch(&format!(
            "PRAGMA foreign_keys = OFF;
             DELETE FROM transaction_splits WHERE account_id = {account_id};
             PRAGMA foreign_keys = ON;"
        ))
        .unwrap();
    let account = database
        .execute("DELETE FROM accounts WHERE id = ?1", &params![account_id])
        .unwrap_err();
    assert!(
        account.to_string().contains("investment history"),
        "{account}"
    );
    assert_eq!(
        count(
            database,
            "SELECT COUNT(*) FROM investment_splits WHERE book_id = ?1",
            1
        ),
        before
    );
}

#[test]
fn a_book_delete_still_removes_its_investment_history() {
    let file = seeded();
    let database = file.database();
    assert!(
        count(
            database,
            "SELECT COUNT(*) FROM investment_splits WHERE book_id = ?1",
            2
        ) > 0
    );
    database
        .execute("DELETE FROM books WHERE id = ?1", &params![2])
        .unwrap();
    for table in [
        "investment_splits",
        "securities",
        "accounts",
        "transactions",
    ] {
        assert_eq!(
            count(
                database,
                &format!("SELECT COUNT(*) FROM {table} WHERE book_id = ?1"),
                2
            ),
            0,
            "{table}"
        );
    }
    // The other book keeps its rows.
    assert!(
        count(
            database,
            "SELECT COUNT(*) FROM investment_splits WHERE book_id = ?1",
            1
        ) > 0
    );
}
