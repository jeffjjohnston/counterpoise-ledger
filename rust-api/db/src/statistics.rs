//! The query planner's statistics (`sqlite_stat1`).
//!
//! Without them SQLite guesses, and some guesses are slow: on a large book,
//! the auto-match check of a pending bank row is about a hundred times
//! slower than after `ANALYZE`. A dump holds no
//! `sqlite_*` table, so a file or a Durable Object loaded from one starts
//! with none. The daily prune job and each load therefore call [`refresh`].

use crate::store::{Error, Sql};

/// `PRAGMA optimize` with mask `0x10002`: `0x2` runs `ANALYZE` on each table
/// that may need it (no statistics yet, or a row count that changed about
/// 25 times since the last run), and `0x10000` checks every table, not only
/// those that this connection has queried. A Durable Object allows
/// `optimize`. On a book whose statistics are current it reads only the
/// row counts.
pub const OPTIMIZE: &str = "PRAGMA optimize=0x10002";

/// The rows of `sqlite_stat1` before and after a [`refresh`]: zero before
/// means the planner had no statistics.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Refreshed {
    pub before: i64,
    pub after: i64,
}

impl Refreshed {
    /// The job record's detail.
    pub fn summary(&self) -> String {
        format!(
            "planner statistics: {} rows before, {} after",
            self.before, self.after
        )
    }
}

/// Runs [`OPTIMIZE`] and counts the statistics rows on either side of it.
pub fn refresh(sql: &impl Sql) -> Result<Refreshed, Error> {
    let before = rows(sql)?;
    sql.exec_batch(OPTIMIZE)?;
    Ok(Refreshed {
        before,
        after: rows(sql)?,
    })
}

/// The rows of `sqlite_stat1`, which exists only after the first `ANALYZE`.
fn rows(sql: &impl Sql) -> Result<i64, Error> {
    let exists: i64 = sql.query_row(
        "SELECT count(*) FROM sqlite_schema WHERE type = 'table' AND name = 'sqlite_stat1'",
        &[],
    )?;
    if exists == 0 {
        return Ok(0);
    }
    sql.query_row("SELECT count(*) FROM sqlite_stat1", &[])
}

#[cfg(all(test, feature = "native"))]
mod tests {
    use super::*;
    use crate::Database;

    #[test]
    fn a_database_with_no_statistics_gets_them_and_a_second_run_keeps_them() {
        let database = Database::open_in_memory().unwrap();
        crate::migrate(&database).unwrap();
        // ANALYZE writes no row for an empty table; give a few tables rows.
        database
            .exec_batch(
                "INSERT INTO users (id, username, password_hash, created_at)
                   VALUES (1, 'u', 'h', '2026-01-01 00:00:00');
                 INSERT INTO books (id, user_id, name, created_at, updated_at)
                   VALUES (1, 1, 'A', '2026-01-01 00:00:00', '2026-01-01 00:00:00');
                 INSERT INTO accounts (id, book_id, name, type, is_active, created_at, updated_at)
                   VALUES (1, 1, 'Checking', 'asset', 1, '2026-01-01 00:00:00', '2026-01-01 00:00:00'),
                          (2, 1, 'Salary', 'income', 1, '2026-01-01 00:00:00', '2026-01-01 00:00:00');",
            )
            .unwrap();

        let first = refresh(&database).unwrap();
        assert_eq!(first.before, 0);
        assert!(first.after > 0, "{first:?}");

        let second = refresh(&database).unwrap();
        assert_eq!(second.before, first.after);
        assert_eq!(second.after, first.after);
    }
}
