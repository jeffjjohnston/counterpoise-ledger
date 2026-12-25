//! GET /records/changes: the delta sync of the accounts, payees and
//! securities of a book, for a native client that works offline.
//!
//! Without `since`, the route gives every record of the three kinds. With
//! `since`, it gives the records that changed after that cursor, from the
//! change log of migrations 0003 and 0025, and the IDs of the deleted ones.
//! The log is the one of `/transactions/changes`, so the two routes share a
//! cursor and the restore markers: a client can keep one cursor for both.

use crate::{
    book_auth::{AccessLevel, authenticate_book},
    db_scope::read_transaction,
    error::{ApiError, ApiResult, error, internal_error},
    routes::transaction_changes::{FUTURE_CURSOR, RESTORED, RESYNC, non_negative},
    state::AppState,
    validation::first_query_values,
};
use axum::{
    Json,
    extract::{Path, RawQuery, State},
    http::{HeaderMap, StatusCode},
};
use chrono::{NaiveDateTime, SecondsFormat};
use ledger_db::store::{Sql, params};
use ledger_db::sync_floor::SYNC_FLOOR_BOOK_ID;
use serde_json::{Value, json};
use std::collections::HashSet;

const FAILURE: &str = "Failed to fetch record changes";
/// A delta with more changed records than this is refused, as on
/// `/transactions/changes`: the full lists cost less then.
const MAX_DELTA: usize = 5000;
const TOO_MANY_CHANGES: &str =
    "Too many records changed since the sync cursor. Download all records again.";

fn iso(value: NaiveDateTime) -> String {
    value.and_utc().to_rfc3339_opts(SecondsFormat::Millis, true)
}

/// The rows of a book, or only those whose ID is in `ids` (a JSON array).
const ONLY: &str = "AND (?2 IS NULL OR id IN (SELECT value FROM json_each(?2)))";

fn load_accounts(
    sql: &impl Sql,
    book_id: i32,
    ids: Option<&str>,
) -> Result<Vec<Value>, ledger_db::store::Error> {
    type Row = (
        i32,
        String,
        String,
        Option<String>,
        Option<i32>,
        bool,
        bool,
        bool,
        Option<String>,
        Option<String>,
        NaiveDateTime,
        NaiveDateTime,
    );
    let rows: Vec<Row> = sql.query(
        &format!(
            "SELECT id, name, type, subtype, parent_id, is_active, is_favorite, is_investment_cash, icon, owner, created_at, updated_at
             FROM accounts WHERE book_id = ?1 {ONLY} ORDER BY id"
        ),
        &params![book_id, ids],
    )?;
    Ok(rows
        .into_iter()
        .map(|(id, name, kind, subtype, parent_id, is_active, is_favorite, is_investment_cash, icon, owner, created_at, updated_at)| {
            json!({
                "id": id, "name": name, "type": kind, "subtype": subtype, "parentId": parent_id,
                "isActive": is_active, "isFavorite": is_favorite, "isInvestmentCash": is_investment_cash,
                "icon": icon, "owner": owner, "createdAt": iso(created_at), "updatedAt": iso(updated_at),
            })
        })
        .collect())
}

fn load_payees(
    sql: &impl Sql,
    book_id: i32,
    ids: Option<&str>,
) -> Result<Vec<Value>, ledger_db::store::Error> {
    let rows: Vec<(i32, String, NaiveDateTime)> = sql.query(
        &format!("SELECT id, name, created_at FROM payees WHERE book_id = ?1 {ONLY} ORDER BY id"),
        &params![book_id, ids],
    )?;
    Ok(rows
        .into_iter()
        .map(|(id, name, created_at)| json!({ "id": id, "name": name, "createdAt": iso(created_at) }))
        .collect())
}

fn load_securities(
    sql: &impl Sql,
    book_id: i32,
    ids: Option<&str>,
) -> Result<Vec<Value>, ledger_db::store::Error> {
    type Row = (
        i32,
        String,
        String,
        String,
        bool,
        Option<i64>,
        bool,
        NaiveDateTime,
    );
    let rows: Vec<Row> = sql.query(
        &format!(
            "SELECT id, name, symbol, security_type, fetch_prices, fixed_price_micros,
                    prompt_prices, created_at
             FROM securities WHERE book_id = ?1 {ONLY} ORDER BY id"
        ),
        &params![book_id, ids],
    )?;
    Ok(rows
        .into_iter()
        .map(
            |(
                id,
                name,
                symbol,
                security_type,
                fetch_prices,
                fixed_price_micros,
                prompt_prices,
                created_at,
            )| {
                json!({
                    "id": id, "name": name, "symbol": symbol, "securityType": security_type,
                    "fetchPrices": fetch_prices, "fixedPriceMicros": fixed_price_micros,
                    "promptPrices": prompt_prices,
                    "createdAt": iso(created_at),
                })
            },
        )
        .collect())
}

/// The IDs of one kind in the log after `since`.
fn changed(
    sql: &impl Sql,
    book_id: i32,
    kind: &str,
    since: i64,
) -> Result<Vec<i32>, ledger_db::store::Error> {
    sql.query(
        "SELECT DISTINCT transaction_id FROM transaction_changes
         WHERE book_id = ?1 AND seq > ?2 AND kind = ?3 ORDER BY transaction_id LIMIT ?4",
        &params![book_id, since, kind, MAX_DELTA as i64 + 1],
    )
}

/// The IDs of `ids` that `rows` do not hold: the deleted records.
fn deleted(ids: &[i32], rows: &[Value]) -> Vec<i32> {
    let found: HashSet<i64> = rows.iter().filter_map(|row| row["id"].as_i64()).collect();
    ids.iter()
        .copied()
        .filter(|id| !found.contains(&i64::from(*id)))
        .collect()
}

pub(crate) async fn list_record_changes(
    State(state): State<AppState>,
    Path(raw_book_id): Path<String>,
    RawQuery(raw_query): RawQuery,
    headers: HeaderMap,
) -> ApiResult {
    let book =
        authenticate_book(&state, &headers, &raw_book_id, AccessLevel::Read, FAILURE).await?;
    let query = first_query_values(raw_query.as_deref());
    if let Some(name) = query.keys().find(|name| name.as_str() != "since") {
        return Err(crate::error::error_owned(
            StatusCode::BAD_REQUEST,
            format!("Unknown parameter: {name}"),
        ));
    }
    let since = query
        .get("since")
        .map(|value| non_negative(value, "Invalid since"))
        .transpose()?;
    let book_id = book.book_id();
    fn db_error(cause: impl std::fmt::Display) -> ApiError {
        internal_error(cause, FAILURE)
    }

    let body = read_transaction(&state.database, FAILURE, |tx| {
        // The first read takes the snapshot of the transaction.
        let cursor: i64 = tx
            .query_row("SELECT coalesce(max(seq), 0) FROM transaction_changes", &[])
            .map_err(db_error)?;
        let Some(since) = since else {
            return Ok(json!({
                "cursor": cursor,
                "accounts": load_accounts(tx, book_id, None).map_err(db_error)?,
                "payees": load_payees(tx, book_id, None).map_err(db_error)?,
                "securities": load_securities(tx, book_id, None).map_err(db_error)?,
                "deleted": { "accounts": [], "payees": [], "securities": [] },
            }));
        };
        if since > cursor {
            return Err(error(StatusCode::GONE, FUTURE_CURSOR).with_code(RESYNC));
        }
        let floor: i64 = tx
            .query_row(
                "SELECT coalesce(max(seq), 0) FROM transaction_changes WHERE book_id = ?1",
                &params![SYNC_FLOOR_BOOK_ID],
            )
            .map_err(db_error)?;
        if since < floor {
            return Err(error(StatusCode::GONE, RESTORED).with_code(RESYNC));
        }
        let account_ids = changed(tx, book_id, "account", since).map_err(db_error)?;
        let payee_ids = changed(tx, book_id, "payee", since).map_err(db_error)?;
        let security_ids = changed(tx, book_id, "security", since).map_err(db_error)?;
        if account_ids.len() + payee_ids.len() + security_ids.len() > MAX_DELTA {
            return Err(error(StatusCode::GONE, TOO_MANY_CHANGES).with_code(RESYNC));
        }
        let list = |ids: &[i32]| serde_json::to_string(ids).expect("a list of integers is JSON");
        let accounts = load_accounts(tx, book_id, Some(&list(&account_ids))).map_err(db_error)?;
        let payees = load_payees(tx, book_id, Some(&list(&payee_ids))).map_err(db_error)?;
        let securities =
            load_securities(tx, book_id, Some(&list(&security_ids))).map_err(db_error)?;
        Ok(json!({
            "cursor": cursor,
            "deleted": {
                "accounts": deleted(&account_ids, &accounts),
                "payees": deleted(&payee_ids, &payees),
                "securities": deleted(&security_ids, &securities),
            },
            "accounts": accounts,
            "payees": payees,
            "securities": securities,
        }))
    })?;
    Ok(Json(body))
}
