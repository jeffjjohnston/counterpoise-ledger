//! Plaid connections, account mappings, and the sync read routes.

use crate::validation::path_row_id_number;
use crate::{
    book_auth::{AccessLevel, authenticate_book},
    book_scope::{BookAccess, Owner},
    db_scope::{write_transaction, write_transaction_or},
    error::{ApiError, ApiResult, error, error_owned, internal_error},
    plaid::{Plaid, is_configuration_error},
    plaid_token_keys::{Binding, key_failure},
    platform,
    routes::plaid_sync::{SYNC_RUNNING, connection_lease, database_failure},
    routes::reconcile::{UNLINK_SET, unlink_allowed_from},
    routes::transactions::{AccountRow, now_millis, serialize_timestamp},
    state::AppState,
    typesafe::record_unlink,
    validation::{
        first_query_values, is_js_whitespace, js_number, js_string, parse_int_prefix_number,
        parse_js_number, parse_json_body,
    },
};
use axum::{
    Json,
    body::Bytes,
    extract::{Path, RawQuery, State},
    http::{HeaderMap, StatusCode},
};
use chrono::{Days, NaiveDateTime, SecondsFormat};
use ledger_db::sql;
use ledger_db::{Sql, store::params};
use serde::Serialize;
use serde_json::{Map, Value, json, to_value};
use std::collections::{HashMap, HashSet};

pub(crate) fn bad_request(message: &'static str) -> ApiError {
    error(StatusCode::BAD_REQUEST, message)
}

pub(crate) fn iso_timestamp(value: NaiveDateTime) -> String {
    value.and_utc().to_rfc3339_opts(SecondsFormat::Millis, true)
}

/// `parseInt(raw, 10)` with the `Number.isFinite` check of `parseTokenId`.
/// The number is not yet converted: a value outside the int4 range passes
/// here, and PostgreSQL refuses it only when a query binds it.
pub(crate) fn finite_path_id(raw: &str, invalid_message: &'static str) -> Result<f64, ApiError> {
    parse_int_prefix_number(raw)
        .filter(|value| value.is_finite())
        .ok_or_else(|| bad_request(invalid_message))
}

/// Node binds the parsed number to an `integer` column. PostgreSQL rejects a
/// value outside the int4 range, and the route returns its 500 message.
pub(crate) fn database_id(value: f64, failure_message: &'static str) -> Result<i32, ApiError> {
    if (f64::from(i32::MIN)..=f64::from(i32::MAX)).contains(&value) {
        // The value is a whole number, so this conversion is exact.
        Ok(value as i32)
    } else {
        Err(error(StatusCode::INTERNAL_SERVER_ERROR, failure_message))
    }
}

// ---------------------------------------------------------------------------
// Pending count
// ---------------------------------------------------------------------------

pub(crate) async fn pending_count(
    State(state): State<AppState>,
    Path(raw_book_id): Path<String>,
    headers: HeaderMap,
) -> ApiResult {
    let book = authenticate_book(
        &state,
        &headers,
        &raw_book_id,
        AccessLevel::Read,
        "Failed to fetch pending count",
    )
    .await?;
    let count: i32 = state
        .database
        .query_row(
            "SELECT CAST(COUNT(*) AS integer)
         FROM plaid_transaction_reconciliation r
         JOIN plaid_accounts a ON a.id = r.plaid_account_link_id
         WHERE r.book_id = ?1
           AND a.counterpoise_account_id IS NOT NULL
           AND ((r.resolution_status = 'pending' AND r.review_reason IS NULL)
                OR r.review_reason IS NOT NULL)",
            &params![book.book_id()],
        )
        .map_err(|cause| internal_error(cause, "Failed to fetch pending count"))?;
    Ok(Json(json!({ "count": count })))
}

// ---------------------------------------------------------------------------
// Connections (Plaid tokens)
// ---------------------------------------------------------------------------

const INVALID_TOKEN_ID: &str = "Invalid token id";
pub(crate) const TOKEN_NOT_FOUND: &str = "Token not found";
pub(crate) const DUPLICATE_ITEM: &str = "A token with this itemId already exists";
const CREATE_TOKEN_REQUIRED: &str = "financialInstitution, itemId, and accessToken are required";
const UPDATE_TOKEN_REQUIRED: &str = "financialInstitution and itemId are required";

const TOKEN_COLUMNS: &str = "id, financial_institution, item_id, access_token, access_token_key, created_at, updated_at, is_demo, book_id";

#[derive(ledger_db::store::FromRow)]
struct TokenRow {
    id: i32,
    financial_institution: String,
    item_id: String,
    /// The stored text: ciphertext, or plaintext when `access_token_key` is
    /// null (`plaid_token_keys.rs`). Read it with [`TokenRow::access_token`].
    access_token: String,
    access_token_key: Option<String>,
    created_at: NaiveDateTime,
    updated_at: NaiveDateTime,
    is_demo: bool,
    book_id: i32,
}

impl TokenRow {
    /// The row that its ciphertext is bound to.
    fn binding(&self) -> Binding<'_> {
        Binding {
            book_id: i64::from(self.book_id),
            item_id: &self.item_id,
        }
    }

    /// The plaintext access token.
    fn access_token(&self, plaid: &Plaid) -> Result<String, ApiError> {
        plaid
            .open_token(
                &self.access_token,
                self.access_token_key.as_deref(),
                self.binding(),
            )
            .map_err(key_failure)
    }
}

/// `maskAccessToken`: the first and last four characters, with at least
/// eight asterisks between them. JavaScript counts UTF-16 code units.
fn mask_access_token(token: &str) -> String {
    let units: Vec<u16> = token.encode_utf16().collect();
    if units.len() <= 8 {
        return "*".repeat(units.len());
    }
    let prefix = String::from_utf16_lossy(&units[..4]);
    let suffix = String::from_utf16_lossy(&units[units.len() - 4..]);
    let middle = "*".repeat((units.len() - 8).max(8));
    format!("{prefix}{middle}{suffix}")
}

/// `toTokenListItem`: never the access token itself.
fn token_item(plaid: &Plaid, row: &TokenRow) -> Result<Map<String, Value>, ApiError> {
    let mut item = Map::new();
    item.insert("id".into(), json!(row.id));
    item.insert(
        "financialInstitution".into(),
        json!(row.financial_institution),
    );
    item.insert("itemId".into(), json!(row.item_id));
    item.insert(
        "accessTokenMasked".into(),
        json!(mask_access_token(&row.access_token(plaid)?)),
    );
    item.insert("createdAt".into(), json!(iso_timestamp(row.created_at)));
    item.insert("updatedAt".into(), json!(iso_timestamp(row.updated_at)));
    // A demo connection has no Plaid Item, so the client does not offer
    // Reconnect for it (POST sync/link-sessions refuses it).
    item.insert("isDemo".into(), json!(row.is_demo));
    Ok(item)
}

/// `z.string().trim().min(1)` with one message for every failure. The body
/// is a JSON object, or every field fails with the same message.
fn required_text(body: &Value, key: &str, message: &'static str) -> Result<String, ApiError> {
    body.as_object()
        .and_then(|object| object.get(key))
        .and_then(Value::as_str)
        .map(|value| value.trim_matches(is_js_whitespace))
        .filter(|value| !value.is_empty())
        .map(str::to_owned)
        .ok_or_else(|| bad_request(message))
}

pub(crate) async fn list_tokens(
    State(state): State<AppState>,
    Path(raw_book_id): Path<String>,
    headers: HeaderMap,
) -> ApiResult {
    const FAILURE: &str = "Failed to fetch sync tokens";
    let book =
        authenticate_book(&state, &headers, &raw_book_id, AccessLevel::Read, FAILURE).await?;
    let tokens: Vec<TokenRow> = state
        .database
        .query(
            &format!(
                "SELECT {TOKEN_COLUMNS} FROM plaid_tokens WHERE book_id = ?1
         ORDER BY financial_institution, item_id"
            ),
            &params![book.book_id()],
        )
        .map_err(|cause| internal_error(cause, FAILURE))?;
    // COUNT(column) counts the values that are not null, which is the
    // number of accounts that are mapped.
    let counts: Vec<(i32, i32, i32)> = state.database.query("SELECT token_id, CAST(COUNT(*) AS integer), CAST(COUNT(counterpoise_account_id) AS integer)
         FROM plaid_accounts WHERE book_id = ?1 GROUP BY token_id",&params![book.book_id()])
    .map_err(|cause| internal_error(cause, FAILURE))?;
    let counts: HashMap<i32, (i32, i32)> = counts
        .into_iter()
        .map(|(token_id, total, mapped)| (token_id, (total, mapped)))
        .collect();
    let items = tokens
        .iter()
        .map(|token| {
            let (total, mapped) = counts.get(&token.id).copied().unwrap_or_default();
            let mut item = token_item(&state.plaid, token)?;
            item.insert("totalAccountCount".into(), json!(total));
            item.insert("mappedAccountCount".into(), json!(mapped));
            Ok(Value::Object(item))
        })
        .collect::<Result<Vec<Value>, ApiError>>()?;
    Ok(Json(Value::Array(items)))
}

pub(crate) async fn create_token(
    State(state): State<AppState>,
    Path(raw_book_id): Path<String>,
    headers: HeaderMap,
    body: Bytes,
) -> ApiResult {
    const FAILURE: &str = "Failed to create sync token";
    let book =
        authenticate_book(&state, &headers, &raw_book_id, AccessLevel::Owner, FAILURE).await?;
    let body = parse_json_body(&body)?;
    let institution = required_text(&body, "financialInstitution", CREATE_TOKEN_REQUIRED)?;
    let item_id = required_text(&body, "itemId", CREATE_TOKEN_REQUIRED)?;
    let access_token = required_text(&body, "accessToken", CREATE_TOKEN_REQUIRED)?;

    // Item IDs are unique across the installation. This check covers the
    // book; a duplicate in another book fails the insert with the 500.
    let duplicate: bool = state
        .database
        .query_row(
            "SELECT EXISTS (SELECT 1 FROM plaid_tokens WHERE book_id = ?1 AND item_id = ?2)",
            &params![book.book_id(), &item_id],
        )
        .map_err(|cause| internal_error(cause, FAILURE))?;
    if duplicate {
        return Err(error(StatusCode::CONFLICT, DUPLICATE_ITEM));
    }
    let binding = Binding {
        book_id: i64::from(book.book_id()),
        item_id: &item_id,
    };
    let sealed = state
        .plaid
        .seal_token(&access_token, binding)
        .map_err(key_failure)?;
    let now = now_millis();
    let token: TokenRow = state.database.query_row(&format!(
        "INSERT INTO plaid_tokens
           (financial_institution, item_id, access_token, access_token_key, book_id, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6) RETURNING {TOKEN_COLUMNS}"
    ), &params![&institution, &item_id, &sealed.text, &sealed.key_id, book.book_id(), now])
    .map_err(|cause| internal_error(cause, FAILURE))?;
    Ok(Json(Value::Object(token_item(&state.plaid, &token)?)))
}

/// The connection with this ID in this book, if there is one.
async fn token_in_book(
    state: &AppState,
    book_id: i32,
    token_id: i32,
    failure_message: &'static str,
) -> Result<Option<TokenRow>, ApiError> {
    state
        .database
        .query_optional(
            &format!("SELECT {TOKEN_COLUMNS} FROM plaid_tokens WHERE id = ?1 AND book_id = ?2"),
            &params![token_id, book_id],
        )
        .map_err(|cause| internal_error(cause, failure_message))
}

pub(crate) async fn update_token(
    State(state): State<AppState>,
    Path((raw_book_id, raw_id)): Path<(String, String)>,
    headers: HeaderMap,
    body: Bytes,
) -> ApiResult {
    const FAILURE: &str = "Failed to update sync token";
    let book =
        authenticate_book(&state, &headers, &raw_book_id, AccessLevel::Owner, FAILURE).await?;
    let token_id = finite_path_id(&raw_id, INVALID_TOKEN_ID)?;
    let body = parse_json_body(&body)?;
    let institution = required_text(&body, "financialInstitution", UPDATE_TOKEN_REQUIRED)?;
    let item_id = required_text(&body, "itemId", UPDATE_TOKEN_REQUIRED)?;
    // A value that is not a string, or is blank after trimming, keeps the
    // access token on file.
    let access_token = body
        .get("accessToken")
        .and_then(Value::as_str)
        .map(|value| value.trim_matches(is_js_whitespace))
        .filter(|value| !value.is_empty());

    let token_id = path_row_id_number(token_id, TOKEN_NOT_FOUND)?;
    let Some(stored) = token_in_book(&state, book.book_id(), token_id, FAILURE).await? else {
        return Err(error(StatusCode::NOT_FOUND, TOKEN_NOT_FOUND));
    };
    let duplicate: bool = state.database.query_row("SELECT EXISTS (SELECT 1 FROM plaid_tokens WHERE book_id = ?1 AND item_id = ?2 AND id <> ?3)",&params![book.book_id(), &item_id, token_id])
    .map_err(|cause| internal_error(cause, FAILURE))?;
    if duplicate {
        return Err(error(StatusCode::CONFLICT, DUPLICATE_ITEM));
    }
    // The ciphertext is bound to the Item, so a new Item ID seals the stored
    // token again for it, when the token opens and is encrypted. A token
    // that does not open is kept as it is: it did not open before either.
    let binding = Binding {
        book_id: i64::from(book.book_id()),
        item_id: &item_id,
    };
    let resealed =
        (access_token.is_none() && item_id != stored.item_id && stored.access_token_key.is_some())
            .then(|| stored.access_token(&state.plaid).ok())
            .flatten();
    let sealed = access_token
        .or(resealed.as_deref())
        .map(|token| state.plaid.seal_token(token, binding))
        .transpose()
        .map_err(key_failure)?;
    let (sealed_text, sealed_key) = sealed.map(|sealed| (sealed.text, sealed.key_id)).unzip();
    // A cursor belongs to one Item, so a new Item or a new access token
    // starts from no cursor. A stored token that does not open counts as
    // changed.
    let new_item = item_id != stored.item_id
        || access_token
            .is_some_and(|token| stored.access_token(&state.plaid).ok().as_deref() != Some(token));
    // The edit can move the cursor, so it does not run during a sync.
    let _lease = connection_lease(&state.database, token_id)
        .map_err(|cause| internal_error(cause, FAILURE))?
        .ok_or_else(|| error(StatusCode::CONFLICT, SYNC_RUNNING))?;
    let token: TokenRow = state
        .database
        .query_row(
            &format!(
                "UPDATE plaid_tokens SET financial_institution = ?1, item_id = ?2,
                access_token = COALESCE(?3, access_token),
                access_token_key = CASE WHEN ?3 IS NULL THEN access_token_key ELSE ?7 END,
                sync_cursor = CASE WHEN ?8 THEN NULL ELSE sync_cursor END,
                updated_at = ?4
         WHERE id = ?5 AND book_id = ?6 RETURNING {TOKEN_COLUMNS}"
            ),
            &params![
                &institution,
                &item_id,
                sealed_text,
                now_millis(),
                token_id,
                book.book_id(),
                sealed_key,
                new_item
            ],
        )
        .map_err(|cause| internal_error(cause, FAILURE))?;
    Ok(Json(Value::Object(token_item(&state.plaid, &token)?)))
}

/// Deletes a connection. The foreign keys cascade to its account mappings
/// and its staged bank transactions. The delete does not run during a sync
/// of the connection.
pub(crate) async fn delete_token(
    State(state): State<AppState>,
    Path((raw_book_id, raw_id)): Path<(String, String)>,
    headers: HeaderMap,
) -> ApiResult {
    const FAILURE: &str = "Failed to delete sync token";
    let book =
        authenticate_book(&state, &headers, &raw_book_id, AccessLevel::Owner, FAILURE).await?;
    let token_id = path_row_id_number(finite_path_id(&raw_id, INVALID_TOKEN_ID)?, TOKEN_NOT_FOUND)?;
    // The lease name has no book in it, so prove the book first. A member of
    // another book must not hold the lease of this connection.
    if token_in_book(&state, book.book_id(), token_id, FAILURE)
        .await?
        .is_none()
    {
        return Err(error(StatusCode::NOT_FOUND, TOKEN_NOT_FOUND));
    }
    let _lease = connection_lease(&state.database, token_id)
        .map_err(|cause| internal_error(cause, FAILURE))?
        .ok_or_else(|| error(StatusCode::CONFLICT, SYNC_RUNNING))?;
    let deleted: Option<i32> = state
        .database
        .query_optional(
            "DELETE FROM plaid_tokens WHERE id = ?1 AND book_id = ?2 RETURNING id",
            &params![token_id, book.book_id()],
        )
        .map_err(|cause| internal_error(cause, FAILURE))?;
    if deleted.is_none() {
        return Err(error(StatusCode::NOT_FOUND, TOKEN_NOT_FOUND));
    }
    Ok(Json(json!({ "success": true })))
}

/// `clearSyncData`: discards the staged rows that are still pending and
/// resets the cursor, so the next sync fetches from the start. Both writes
/// are in one transaction: staged rows left on a cursor that has moved past
/// them could not come back. The reset holds the lease of the connection, so
/// it does not run during a sync: that sync would save its cursor after the
/// reset, past the rows that the reset deleted. The caller gets 409 and
/// tries again after the sync.
pub(crate) async fn clear_sync_data(
    State(state): State<AppState>,
    Path((raw_book_id, raw_id)): Path<(String, String)>,
    headers: HeaderMap,
) -> ApiResult {
    const FAILURE: &str = "Failed to reset sync";
    let book =
        authenticate_book(&state, &headers, &raw_book_id, AccessLevel::Write, FAILURE).await?;
    let token_id = path_row_id_number(finite_path_id(&raw_id, INVALID_TOKEN_ID)?, TOKEN_NOT_FOUND)?;
    if token_in_book(&state, book.book_id(), token_id, FAILURE)
        .await?
        .is_none()
    {
        return Err(error(StatusCode::NOT_FOUND, TOKEN_NOT_FOUND));
    }
    fn database(cause: impl std::fmt::Display) -> ApiError {
        internal_error(cause, FAILURE)
    }
    let _lease = connection_lease(&state.database, token_id)
        .map_err(database)?
        .ok_or_else(|| error(StatusCode::CONFLICT, SYNC_RUNNING))?;
    write_transaction(&state.database, FAILURE, |tx| {
        tx.execute(
            "DELETE FROM plaid_transaction_reconciliation
             WHERE resolution_status = 'pending'
               AND plaid_account_link_id IN (SELECT id FROM plaid_accounts WHERE token_id = ?1)",
            &params![token_id],
        )
        .map_err(database)?;
        tx.execute(
            "UPDATE plaid_tokens SET sync_cursor = NULL, last_synced_at = NULL, last_error = NULL,
                    updated_at = ?2
             WHERE id = ?1",
            &params![token_id, now_millis()],
        )
        .map_err(database)?;
        Ok(())
    })?;
    Ok(Json(json!({ "success": true })))
}

// ---------------------------------------------------------------------------
// Account mappings of one connection
// ---------------------------------------------------------------------------

const ASSIGNMENTS_ARRAY: &str = "assignments must be an array";
const PLAID_ACCOUNT_ID_REQUIRED: &str = "Each assignment must include plaidAccountId";
const COUNTERPOISE_ACCOUNT_ID_INVALID: &str =
    "counterpoiseAccountId must be a positive integer or null";
const DUPLICATE_PLAID_ACCOUNT_ID: &str = "Duplicate plaidAccountId in assignments";
const DUPLICATE_COUNTERPOISE_ACCOUNT_ID: &str =
    "A Counterpoise account cannot be assigned to more than one Plaid account";
const ONLY_ASSET_OR_LIABILITY: &str =
    "Only asset or liability Counterpoise accounts can be synchronized with Plaid";

#[derive(ledger_db::store::FromRow, Serialize)]
#[serde(rename_all = "camelCase")]
struct PlaidAccountRow {
    plaid_account_id: String,
    name: String,
    official_name: Option<String>,
    mask: Option<String>,
    #[serde(rename = "type")]
    account_type: String,
    subtype: Option<String>,
    counterpoise_account_id: Option<i32>,
}

async fn token_accounts(
    state: &AppState,
    token_id: i32,
    failure_message: &'static str,
) -> Result<Vec<PlaidAccountRow>, ApiError> {
    state
        .database
        .query(
            "SELECT plaid_account_id, name, official_name, mask, type AS account_type, subtype,
                counterpoise_account_id
         FROM plaid_accounts WHERE token_id = ?1 ORDER BY name, plaid_account_id",
            &params![token_id],
        )
        .map_err(|cause| internal_error(cause, failure_message))
}

/// A field of a Plaid account as Node binds it to a text column: a string
/// as sent, another value as `String(value)`, and null or a missing field as
/// NULL.
fn plaid_text(account: &Value, key: &str) -> Option<String> {
    match account.as_object().and_then(|object| object.get(key)) {
        None | Some(Value::Null) => None,
        Some(Value::String(text)) => Some(text.clone()),
        Some(other) => Some(js_string(other)),
    }
}

/// `refreshPlaidAccounts`: upserts every account that Plaid reports for the
/// Item. With `prune`, it also deletes the mappings of accounts that Plaid no
/// longer reports. The delete cascades to the staged bank transactions of
/// those accounts, so the Hosted Link completion does not prune: a reconnect
/// must keep the account links and their history.
pub(crate) async fn refresh_accounts(
    state: &AppState,
    access: &BookAccess<'_, Owner>,
    token_id: i32,
    access_token: &str,
    prune: bool,
) -> Result<(), String> {
    let book_id = access.book_id();
    let accounts = state.plaid.fetch_accounts(access_token).await?;
    if accounts.iter().any(Value::is_null) {
        return Err("Cannot read properties of null (reading 'account_id')".to_owned());
    }
    let column = |key: &str| -> Vec<Option<String>> {
        accounts
            .iter()
            .map(|account| plaid_text(account, key))
            .collect()
    };
    let incoming_ids = column("account_id");
    let now = now_millis();
    state
        .database
        .transaction(|tx| {
            if !accounts.is_empty() {
                let columns = [
                    column("name"),
                    column("official_name"),
                    column("mask"),
                    column("type"),
                    column("subtype"),
                ];
                let rows: Vec<Vec<&Option<String>>> = incoming_ids
                    .iter()
                    .enumerate()
                    .map(|(index, id)| {
                        std::iter::once(id)
                            .chain(columns.iter().map(|values| &values[index]))
                            .collect()
                    })
                    .collect();
                tx.execute(
                    &format!(
            "INSERT INTO plaid_accounts (book_id, token_id, plaid_account_id, name, official_name,
                                         mask, type, subtype, created_at, updated_at)
             {}
             ON CONFLICT (plaid_account_id) DO UPDATE SET
               token_id = excluded.token_id, name = excluded.name,
               official_name = excluded.official_name, mask = excluded.mask,
               type = excluded.type, subtype = excluded.subtype,
               updated_at = excluded.updated_at",
            sql::json_rows(
                &["?1", "?2", "#0", "#1", "#2", "#3", "#4", "#5", "?3", "?3"],
                "?4"
            )
        ),
                    &params![book_id, token_id, now, sql::json_array(&rows)],
                )?;
            }
            if prune {
                // `NOT IN` a list that holds a null matches no row, as `<> ALL` does.
                tx.execute(&format!(
            "DELETE FROM plaid_accounts WHERE token_id = ?1 AND plaid_account_id NOT {}",
            sql::in_texts("?2")
        ), &params![token_id, sql::json_array(&incoming_ids)])?;
            }
            Ok::<_, ledger_db::store::Error>(())
        })
        .map_err(database_failure)
}

pub(crate) async fn list_token_accounts(
    State(state): State<AppState>,
    Path((raw_book_id, raw_id)): Path<(String, String)>,
    headers: HeaderMap,
) -> ApiResult {
    const FAILURE: &str = "Failed to fetch token Plaid accounts";
    let book =
        authenticate_book(&state, &headers, &raw_book_id, AccessLevel::Read, FAILURE).await?;
    let token_id = path_row_id_number(finite_path_id(&raw_id, INVALID_TOKEN_ID)?, TOKEN_NOT_FOUND)?;
    token_in_book(&state, book.book_id(), token_id, FAILURE)
        .await?
        .ok_or_else(|| error(StatusCode::NOT_FOUND, TOKEN_NOT_FOUND))?;
    let accounts = token_accounts(&state, token_id, FAILURE).await?;
    Ok(Json(to_value(accounts).expect("Plaid accounts serialize")))
}

/// `POST .../tokens/[id]/accounts/refresh`: gets the accounts of the Item
/// from Plaid, writes the mappings, deletes the mappings that Plaid no
/// longer reports, and gives the new list. Until 2026-10-30, this was the
/// GET with `?refresh=true`. The cross-origin guard does not examine a GET,
/// so another site could start the refresh with a link.
pub(crate) async fn refresh_token_accounts(
    State(state): State<AppState>,
    Path((raw_book_id, raw_id)): Path<(String, String)>,
    headers: HeaderMap,
) -> ApiResult {
    const FAILURE: &str = "Failed to fetch token Plaid accounts";
    let book =
        authenticate_book(&state, &headers, &raw_book_id, AccessLevel::Owner, FAILURE).await?;
    let owner = book.owner()?;
    let token_id = path_row_id_number(finite_path_id(&raw_id, INVALID_TOKEN_ID)?, TOKEN_NOT_FOUND)?;
    let token = token_in_book(&state, book.book_id(), token_id, FAILURE)
        .await?
        .ok_or_else(|| error(StatusCode::NOT_FOUND, TOKEN_NOT_FOUND))?;
    if let Err(message) = refresh_accounts(
        &state,
        &owner,
        token_id,
        &token.access_token(&state.plaid)?,
        true,
    )
    .await
    {
        // A refresh failure repeats its message. A configuration fault is
        // the installation's, and anything else is reported as Plaid's.
        let status = if is_configuration_error(&message) {
            StatusCode::INTERNAL_SERVER_ERROR
        } else {
            StatusCode::BAD_GATEWAY
        };
        tracing::error!(error = %message, "Plaid account refresh failed");
        return Err(error_owned(status, message));
    }
    let accounts = token_accounts(&state, token_id, FAILURE).await?;
    Ok(Json(to_value(accounts).expect("Plaid accounts serialize")))
}

struct Assignment {
    plaid_account_id: String,
    counterpoise_account_id: Option<f64>,
}

/// `assignAccountsSchema`: the first issue in element and key order, then the
/// two duplicate checks.
fn validate_assignments(body: &Value) -> Result<Vec<Assignment>, ApiError> {
    let elements = body
        .as_object()
        .and_then(|object| object.get("assignments"))
        .and_then(Value::as_array)
        .ok_or_else(|| bad_request(ASSIGNMENTS_ARRAY))?;
    let mut assignments = Vec::with_capacity(elements.len());
    for element in elements {
        let object = element
            .as_object()
            .ok_or_else(|| bad_request(PLAID_ACCOUNT_ID_REQUIRED))?;
        let plaid_account_id = object
            .get("plaidAccountId")
            .and_then(Value::as_str)
            .map(|value| value.trim_matches(is_js_whitespace))
            .filter(|value| !value.is_empty())
            .ok_or_else(|| bad_request(PLAID_ACCOUNT_ID_REQUIRED))?
            .to_owned();
        // A positive safe integer, or null. The key is required.
        let counterpoise_account_id = match object.get("counterpoiseAccountId") {
            Some(Value::Null) => None,
            Some(Value::Number(number)) => {
                let value = js_number(number);
                if value.fract() != 0.0 || value <= 0.0 || value > 9_007_199_254_740_991.0 {
                    return Err(bad_request(COUNTERPOISE_ACCOUNT_ID_INVALID));
                }
                Some(value)
            }
            _ => return Err(bad_request(COUNTERPOISE_ACCOUNT_ID_INVALID)),
        };
        assignments.push(Assignment {
            plaid_account_id,
            counterpoise_account_id,
        });
    }
    let plaid_ids: HashSet<&str> = assignments
        .iter()
        .map(|assignment| assignment.plaid_account_id.as_str())
        .collect();
    if plaid_ids.len() != assignments.len() {
        return Err(bad_request(DUPLICATE_PLAID_ACCOUNT_ID));
    }
    let requested: Vec<u64> = assignments
        .iter()
        .filter_map(|assignment| assignment.counterpoise_account_id)
        .map(|id| id as u64)
        .collect();
    if requested.iter().collect::<HashSet<_>>().len() != requested.len() {
        return Err(bad_request(DUPLICATE_COUNTERPOISE_ACCOUNT_ID));
    }
    Ok(assignments)
}

pub(crate) async fn set_token_accounts(
    State(state): State<AppState>,
    Path((raw_book_id, raw_id)): Path<(String, String)>,
    headers: HeaderMap,
    body: Bytes,
) -> ApiResult {
    const FAILURE: &str = "Failed to save Plaid account assignments";
    let book =
        authenticate_book(&state, &headers, &raw_book_id, AccessLevel::Owner, FAILURE).await?;
    let token_id = finite_path_id(&raw_id, INVALID_TOKEN_ID)?;
    let body = parse_json_body(&body)?;
    let assignments = validate_assignments(&body)?;
    let token_id = path_row_id_number(token_id, TOKEN_NOT_FOUND)?;
    if token_in_book(&state, book.book_id(), token_id, FAILURE)
        .await?
        .is_none()
    {
        return Err(error(StatusCode::NOT_FOUND, TOKEN_NOT_FOUND));
    }

    let known: HashSet<String> = token_accounts(&state, token_id, FAILURE)
        .await?
        .into_iter()
        .map(|account| account.plaid_account_id)
        .collect();
    if let Some(unknown) = assignments
        .iter()
        .find(|assignment| !known.contains(&assignment.plaid_account_id))
    {
        return Err(error_owned(
            StatusCode::BAD_REQUEST,
            format!(
                "Unknown plaidAccountId for token: {}",
                unknown.plaid_account_id
            ),
        ));
    }

    let plaid_ids: Vec<&str> = assignments
        .iter()
        .map(|assignment| assignment.plaid_account_id.as_str())
        .collect();
    let requested = assignments
        .iter()
        .filter_map(|assignment| assignment.counterpoise_account_id)
        .map(|id| database_id(id, FAILURE))
        .collect::<Result<Vec<i32>, _>>()?;
    if !requested.is_empty() {
        let types: Vec<String> = state
            .database
            .query(
                &format!(
                    "SELECT type FROM accounts WHERE book_id = ?1 AND id {in2}",
                    in2 = sql::in_integers("?2")
                ),
                &params![book.book_id(), sql::json_array(&requested)],
            )
            .map_err(|cause| internal_error(cause, FAILURE))?;
        if types.len() != requested.len() {
            return Err(bad_request(
                "One or more counterpoiseAccountId values are invalid",
            ));
        }
        // A mapping to an income or expense account would save here and
        // then fail every sync, so it is refused with the sync's own message.
        if types
            .iter()
            .any(|kind| kind != "asset" && kind != "liability")
        {
            return Err(bad_request(ONLY_ASSET_OR_LIABILITY));
        }
        let conflict: bool = state
            .database
            .query_row(
                &format!(
                    "SELECT EXISTS (SELECT 1 FROM plaid_accounts
                            WHERE counterpoise_account_id {in1} AND plaid_account_id NOT {in2})",
                    in1 = sql::in_integers("?1"),
                    in2 = sql::in_texts("?2")
                ),
                &params![sql::json_array(&requested), sql::json_array(&plaid_ids)],
            )
            .map_err(|cause| internal_error(cause, FAILURE))?;
        if conflict {
            return Err(bad_request(
                "One or more Counterpoise accounts are already mapped to another Plaid account",
            ));
        }
    }

    // Clear every mapping that the request touches before it sets any.
    // counterpoise_account_id has a unique index, so a swap of two accounts
    // would otherwise collide with the mapping that it is about to move.
    fn database(cause: impl std::fmt::Display) -> ApiError {
        internal_error(cause, FAILURE)
    }
    let now = now_millis();
    write_transaction_or(&state.database, database, |tx| {
        // The accounts that have no mapping before this request. A sync
        // dropped their rows and moved the shared cursor past them, so the
        // next sync must fetch them again (`backfill_pending`, migration
        // 0027).
        let unmapped: Vec<String> = if plaid_ids.is_empty() {
            Vec::new()
        } else {
            tx.query(
                &format!(
                    "SELECT plaid_account_id FROM plaid_accounts
                     WHERE token_id = ?1 AND plaid_account_id {in2}
                       AND counterpoise_account_id IS NULL",
                    in2 = sql::in_texts("?2")
                ),
                &params![token_id, sql::json_array(&plaid_ids)],
            )
            .map_err(database)?
        };
        if !plaid_ids.is_empty() {
            tx.execute(
                &format!(
                    "UPDATE plaid_accounts SET counterpoise_account_id = NULL, updated_at = ?3
                     WHERE token_id = ?1 AND plaid_account_id {in2}",
                    in2 = sql::in_texts("?2")
                ),
                &params![token_id, sql::json_array(&plaid_ids), now],
            )
            .map_err(database)?;
        }
        for assignment in &assignments {
            // Each ID passed `database_id` above.
            let account_id = assignment.counterpoise_account_id.map(|id| id as i32);
            let backfill = account_id.is_some() && unmapped.contains(&assignment.plaid_account_id);
            tx.execute(
                "UPDATE plaid_accounts SET counterpoise_account_id = ?3, updated_at = ?4,
                        backfill_pending = CASE WHEN ?5 THEN 1 ELSE backfill_pending END
                 WHERE token_id = ?1 AND plaid_account_id = ?2",
                &params![
                    token_id,
                    &assignment.plaid_account_id,
                    account_id,
                    now,
                    backfill
                ],
            )
            .map_err(database)?;
        }
        Ok(())
    })?;
    let accounts = token_accounts(&state, token_id, FAILURE).await?;
    Ok(Json(to_value(accounts).expect("Plaid accounts serialize")))
}

// ---------------------------------------------------------------------------
// Book-wide reads
// ---------------------------------------------------------------------------

#[derive(ledger_db::store::FromRow, Serialize)]
#[serde(rename_all = "camelCase")]
struct AssignedAccountRow {
    plaid_link_id: i32,
    financial_institution: String,
    token_id: i32,
    item_id: String,
    plaid_account_id: String,
    plaid_account_name: String,
    plaid_account_mask: Option<String>,
    counterpoise_account_id: Option<i32>,
    counterpoise_account_name: String,
    #[serde(serialize_with = "serialize_optional_timestamp")]
    last_synced_at: Option<NaiveDateTime>,
    last_error: Option<String>,
    pending_count: i32,
    review_count: i32,
    /// A demo connection cannot be reconnected.
    is_demo: bool,
}

fn serialize_optional_timestamp<S: serde::Serializer>(
    value: &Option<NaiveDateTime>,
    serializer: S,
) -> Result<S::Ok, S::Error> {
    match value {
        Some(value) => serialize_timestamp(value, serializer),
        None => serializer.serialize_none(),
    }
}

/// `getAssignedAccounts`: each mapped Plaid account with its queue counts.
pub(crate) async fn assigned_accounts(
    State(state): State<AppState>,
    Path(raw_book_id): Path<String>,
    headers: HeaderMap,
) -> ApiResult {
    const FAILURE: &str = "Failed to fetch assigned sync accounts";
    let book =
        authenticate_book(&state, &headers, &raw_book_id, AccessLevel::Read, FAILURE).await?;
    let rows: Vec<AssignedAccountRow> = state.database.query("SELECT pa.id AS plaid_link_id, t.financial_institution, t.id AS token_id, t.item_id,
                pa.plaid_account_id, pa.name AS plaid_account_name, pa.mask AS plaid_account_mask,
                pa.counterpoise_account_id, a.name AS counterpoise_account_name,
                t.last_synced_at, t.last_error, t.is_demo,
                CAST(COALESCE(SUM(CASE WHEN r.resolution_status = 'pending' AND r.review_reason IS NULL
                                       THEN 1 ELSE 0 END), 0) AS integer) AS pending_count,
                CAST(COALESCE(SUM(CASE WHEN r.review_reason IS NOT NULL THEN 1 ELSE 0 END), 0)
                     AS integer) AS review_count
         FROM plaid_accounts pa
         JOIN plaid_tokens t ON pa.token_id = t.id
         JOIN accounts a ON pa.counterpoise_account_id = a.id
         LEFT JOIN plaid_transaction_reconciliation r ON r.plaid_account_link_id = pa.id
         WHERE t.book_id = ?1 AND pa.counterpoise_account_id IS NOT NULL
         GROUP BY pa.id, t.financial_institution, t.item_id, pa.plaid_account_id, pa.name, pa.mask,
                  pa.counterpoise_account_id, a.name, t.id, t.last_synced_at, t.last_error, t.is_demo
         ORDER BY t.financial_institution, t.item_id, pa.name",&params![book.book_id()])
    .map_err(|cause| internal_error(cause, FAILURE))?;
    Ok(Json(to_value(rows).expect("assigned accounts serialize")))
}

/// The unmatched local transactions of each Plaid-linked account, from
/// ?3 up to (not including) ?2. The CROSS JOIN keeps the transactions of
/// the window as the outer loop, and the `+` keeps the planner from finding
/// the splits by book, which reads every split of the book: the splits are
/// found by transaction.
const STALE_UNMATCHED: &str = "SELECT a.id AS account_id, a.name AS account_name,
                CAST(COUNT(DISTINCT t.id) AS integer) AS count, MIN(t.date) AS oldest_date
         FROM transactions t
         CROSS JOIN transaction_splits s ON s.transaction_id = t.id AND +s.book_id = ?1
         JOIN accounts a ON s.account_id = a.id AND a.book_id = ?1
         JOIN plaid_accounts pa ON pa.counterpoise_account_id = a.id AND pa.book_id = ?1
         WHERE t.book_id = ?1 AND t.is_reconciled = false AND t.date < ?2 AND t.date >= ?3
           AND NOT EXISTS (
             SELECT 1 FROM plaid_transaction_reconciliation r
             WHERE r.book_id = ?1 AND r.plaid_account_link_id = pa.id
               AND r.matched_transaction_id = t.id)
         GROUP BY a.id, a.name
         ORDER BY a.name, a.id";

/// Unmatched local transactions older than this many days are flagged.
const STALE_AGE_DAYS: u64 = 9;
/// Transactions older than this many days are ignored.
const LOOKBACK_DAYS: u64 = 60;

fn local_days_ago(days: u64) -> String {
    (platform::today() - Days::new(days))
        .format("%Y-%m-%d")
        .to_string()
}

#[derive(ledger_db::store::FromRow, Serialize)]
#[serde(rename_all = "camelCase")]
struct StaleAccountRow {
    account_id: i32,
    account_name: String,
    count: i32,
    oldest_date: Option<String>,
}

/// `getStaleUnmatched`: local transactions on synced accounts that no bank
/// transaction has matched. The stored date is used, not the effective
/// date: a floating transaction's effective date is always today, which
/// would exempt the entries that never posted.
pub(crate) async fn stale_unmatched(
    State(state): State<AppState>,
    Path(raw_book_id): Path<String>,
    headers: HeaderMap,
) -> ApiResult {
    const FAILURE: &str = "Failed to fetch stale unmatched transactions";
    let book =
        authenticate_book(&state, &headers, &raw_book_id, AccessLevel::Read, FAILURE).await?;
    let rows: Vec<StaleAccountRow> = state
        .database
        .query(
            STALE_UNMATCHED,
            &params![
                book.book_id(),
                local_days_ago(STALE_AGE_DAYS),
                local_days_ago(LOOKBACK_DAYS)
            ],
        )
        .map_err(|cause| internal_error(cause, FAILURE))?;
    let total: i64 = rows.iter().map(|row| i64::from(row.count)).sum();
    // Links whose amounts are different. The reconcile and edit paths refuse
    // to make one, so each entry is from before that rule, and the user
    // must correct it.
    let mismatched: Vec<Value> =
        crate::routes::reconcile::mismatched_links(&state.database, book.book_id())
            .map_err(|cause| internal_error(cause, FAILURE))?
            .into_iter()
            .map(|link| {
                json!({
                    "transactionId": link.matched_transaction_id,
                    "accountId": link.account_id,
                    "bankAmount": -i64::from(link.bank_cents),
                    "linkedAmount": link.linked_cents,
                })
            })
            .collect();
    Ok(Json(json!({
        "totalCount": total,
        "accounts": rows,
        "mismatchedLinks": mismatched,
    })))
}

// ---------------------------------------------------------------------------
// Pending bank transactions shown in the register
// ---------------------------------------------------------------------------

/// Keeps the IDs of the pending rows clear of the negative IDs of the
/// projected recurring transactions.
const PLAID_PENDING_ID_OFFSET: i64 = 1_000_000_000_000;
const EPOCH: &str = "1970-01-01T00:00:00.000Z";

/// `formatCategory`: "FOOD_AND_DRINK" is "Food And Drink". JavaScript
/// changes the case of the first UTF-16 code unit, which cannot change a
/// character outside the Basic Multilingual Plane.
fn format_category(category: Option<&str>) -> Option<String> {
    let category = category.filter(|category| !category.is_empty())?;
    let words: Vec<String> = category
        .to_lowercase()
        .split('_')
        .map(|word| {
            let mut characters = word.chars();
            match characters.next() {
                Some(first) if u32::from(first) <= 0xFFFF => {
                    first.to_uppercase().chain(characters).collect()
                }
                _ => word.to_owned(),
            }
        })
        .collect();
    Some(words.join(" "))
}

#[derive(ledger_db::store::FromRow)]
struct PendingRow {
    id: i32,
    date: String,
    authorized_date: Option<String>,
    amount_cents: i32,
    name: String,
    merchant_name: Option<String>,
    category_primary: Option<String>,
    account_id: i32,
}

/// `listPendingPlaidTransactions`: the unmatched bank transactions as
/// display transactions, at their authorized date, newest first.
pub(crate) async fn pending_transactions(
    State(state): State<AppState>,
    Path(raw_book_id): Path<String>,
    RawQuery(raw_query): RawQuery,
    headers: HeaderMap,
) -> ApiResult {
    const FAILURE: &str = "Failed to fetch pending Plaid transactions";
    let book =
        authenticate_book(&state, &headers, &raw_book_id, AccessLevel::Read, FAILURE).await?;
    // `z.coerce.number().int()`: `Number(value)`, which must be a safe
    // integer. An empty value is no filter.
    let account_id = match first_query_values(raw_query.as_deref()).get("accountId") {
        None => None,
        Some(value) if value.is_empty() => None,
        Some(value) => {
            let number = parse_js_number(value)
                .filter(|number| {
                    number.is_finite()
                        && number.fract() == 0.0
                        && number.abs() <= 9_007_199_254_740_991.0
                })
                .ok_or_else(|| bad_request("Invalid accountId"))?;
            Some(database_id(number, FAILURE)?)
        }
    };
    let mut rows: Vec<PendingRow> = state
        .database
        .query(
            "SELECT r.id, r.date, r.authorized_date, r.amount_cents, r.name, r.merchant_name,
                r.category_primary, a.id AS account_id
         FROM plaid_transaction_reconciliation r
         JOIN plaid_accounts pa ON r.plaid_account_link_id = pa.id AND pa.book_id = ?1
         JOIN accounts a ON pa.counterpoise_account_id = a.id AND a.book_id = ?1
         WHERE r.book_id = ?1 AND r.resolution_status = 'pending' AND r.review_reason IS NULL
           AND (?2 IS NULL OR a.id = ?2)
         ORDER BY r.id",
            &params![book.book_id(), account_id],
        )
        .map_err(|cause| internal_error(cause, FAILURE))?;
    let account_ids: Vec<i32> = rows.iter().map(|row| row.account_id).collect();
    let accounts: Vec<AccountRow> = state
        .database
        .query(
            &format!(
                "SELECT id, book_id, name, type AS account_type, subtype, parent_id, is_active,
                is_favorite, is_investment_cash, icon, owner, created_at, updated_at
         FROM accounts WHERE id {in1}",
                in1 = sql::in_integers("?1")
            ),
            &params![sql::json_array(&account_ids)],
        )
        .map_err(|cause| internal_error(cause, FAILURE))?;
    let accounts: HashMap<i32, AccountRow> = accounts
        .into_iter()
        .map(|account| (account.id, account))
        .collect();

    // A stable sort, as `Array.prototype.sort` is.
    rows.sort_by(|a, b| {
        let date = |row: &PendingRow| row.authorized_date.clone().unwrap_or(row.date.clone());
        date(b).cmp(&date(a))
    });
    let pending: Vec<Value> = rows
        .iter()
        .map(|row| {
            let id = -(PLAID_PENDING_ID_OFFSET + i64::from(row.id));
            let payee_name = row.merchant_name.as_deref().unwrap_or(&row.name);
            json!({
                "id": id,
                "bookId": book.book_id(),
                "date": row.authorized_date.as_deref().unwrap_or(&row.date),
                "description": row.name,
                "checkNumber": null,
                "notes": null,
                "payeeId": null,
                "isReconciled": false,
                "isFloating": false,
                "recurringRuleId": null,
                "createdBy": null,
                "updatedBy": null,
                "createdAt": EPOCH,
                "updatedAt": EPOCH,
                "payee": { "id": id, "bookId": book.book_id(), "name": payee_name, "createdAt": EPOCH },
                "splits": [{
                    "id": id,
                    "bookId": book.book_id(),
                    "transactionId": id,
                    "accountId": row.account_id,
                    // Plaid amounts are positive for money out; the split on
                    // the asset account is the negation.
                    "amount": -i64::from(row.amount_cents),
                    "account": accounts.get(&row.account_id),
                }],
                "investmentSplits": [],
                "isPlaidPending": true,
                "plaidCategory": format_category(row.category_primary.as_deref()),
            })
        })
        .collect();
    Ok(Json(Value::Array(pending)))
}

// ---------------------------------------------------------------------------
// The bank transaction linked to one transaction
// ---------------------------------------------------------------------------

#[derive(ledger_db::store::FromRow, Serialize)]
#[serde(rename_all = "camelCase")]
struct PlaidLinkRow {
    id: i32,
    plaid_transaction_id: String,
    date: String,
    authorized_date: Option<String>,
    amount_cents: i32,
    name: String,
    merchant_name: Option<String>,
    original_description: Option<String>,
    pending: bool,
    iso_currency_code: Option<String>,
    category_primary: Option<String>,
    category_detailed: Option<String>,
    raw_json: String,
}

/// `getTransactionPlaidLink`: the staged bank transaction matched to this
/// transaction, or null. An ID that is not a number is also null.
pub(crate) async fn transaction_plaid_link(
    State(state): State<AppState>,
    Path((raw_book_id, raw_id)): Path<(String, String)>,
    headers: HeaderMap,
) -> ApiResult {
    const FAILURE: &str = "Failed to fetch Plaid link";
    let book =
        authenticate_book(&state, &headers, &raw_book_id, AccessLevel::Read, FAILURE).await?;
    // An ID that is not a number, or is outside the int4 range, names no
    // transaction, so it has no link.
    let Some(transaction_id) = parse_int_prefix_number(&raw_id)
        .filter(|id| (f64::from(i32::MIN)..=f64::from(i32::MAX)).contains(id))
        .map(|id| id as i32)
    else {
        return Ok(Json(Value::Null));
    };
    let row: Option<PlaidLinkRow> = state.database.query_optional("SELECT id, plaid_transaction_id, date, authorized_date, amount_cents, name, merchant_name,
                original_description, pending, iso_currency_code, category_primary,
                category_detailed, raw_json
         FROM plaid_transaction_reconciliation
         WHERE matched_transaction_id = ?1 AND book_id = ?2
         LIMIT 1",&params![transaction_id, book.book_id()])
    .map_err(|cause| internal_error(cause, FAILURE))?;
    Ok(Json(to_value(row).expect("Plaid link serializes")))
}

/// `unlinkPlaidTransaction`: every staged row matched to this transaction
/// goes back to pending, and the transaction is no longer reconciled. The
/// write is the Unlink of the transition table (`reconcile.rs`,
/// `guides/plaid-sync.md`): it applies only to a matched or created row, and
/// the flag of a row that the bank removed stays.
pub(crate) async fn unlink_transaction(
    State(state): State<AppState>,
    Path((raw_book_id, raw_id)): Path<(String, String)>,
    headers: HeaderMap,
) -> ApiResult {
    const FAILURE: &str = "Failed to unlink from Plaid";
    let book =
        authenticate_book(&state, &headers, &raw_book_id, AccessLevel::Write, FAILURE).await?;
    let access = book.write()?;
    let transaction_id =
        parse_int_prefix_number(&raw_id).ok_or_else(|| bad_request("Invalid transaction ID"))?;
    let transaction_id = path_row_id_number(transaction_id, "No Plaid link found")?;
    fn database(cause: impl std::fmt::Display) -> ApiError {
        internal_error(cause, FAILURE)
    }
    let linked: Vec<i32> = state
        .database
        .query(
            "SELECT id FROM plaid_transaction_reconciliation
         WHERE matched_transaction_id = ?1 AND book_id = ?2",
            &params![transaction_id, book.book_id()],
        )
        .map_err(database)?;
    if linked.is_empty() {
        return Err(error(StatusCode::NOT_FOUND, "No Plaid link found"));
    }
    let now = now_millis();
    write_transaction(&state.database, FAILURE, |tx| {
        tx.execute(
            &format!(
                "UPDATE plaid_transaction_reconciliation SET {UNLINK_SET}
                 WHERE id {in1} AND book_id = ?2 AND {allowed}",
                in1 = sql::in_integers("?1"),
                allowed = unlink_allowed_from()
            ),
            &params![sql::json_array(&linked), book.book_id(), now],
        )
        .map_err(database)?;
        tx.execute(
            "UPDATE transactions SET is_reconciled = false, updated_at = ?3, updated_by = ?4
             WHERE id = ?1 AND book_id = ?2",
            &params![transaction_id, book.book_id(), now, book.user_id()],
        )
        .map_err(database)?;
        Ok(())
    })?;

    record_unlink(&state.database, &access, transaction_id);
    Ok(Json(json!({ "success": true })))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The query starts from the transactions of the date window and finds
    /// their splits by transaction, so its cost follows the window, not the
    /// book's history. Started from the book's splits, it read every split
    /// of the book on each page load.
    #[test]
    fn stale_unmatched_reads_only_the_date_window() {
        let database = crate::routes::accounts::tests::balance_fixture();
        let steps: Vec<String> = database
            .query::<(i64, i64, i64, String)>(
                &format!("EXPLAIN QUERY PLAN {STALE_UNMATCHED}"),
                &params![1, "2025-03-01", "2025-01-01"],
            )
            .unwrap()
            .into_iter()
            .map(|(_, _, _, detail)| detail)
            .collect();
        assert_eq!(
            steps[..2],
            [
                "SEARCH t USING INDEX idx_transactions_book_date_id (book_id=? AND date>? AND date<?)",
                "SEARCH s USING INDEX idx_transaction_splits_txn_amount (transaction_id=?)",
            ],
            "{steps:?}"
        );
    }

    #[test]
    fn access_tokens_are_masked_as_javascript_counts_them() {
        assert_eq!(mask_access_token(""), "");
        assert_eq!(mask_access_token("12345678"), "********");
        assert_eq!(mask_access_token("123456789"), "1234********6789");
        assert_eq!(
            mask_access_token("access-sandbox-123456789"),
            "acce****************6789"
        );
        // Two UTF-16 code units each.
        assert_eq!(mask_access_token("😀😀😀😀😀"), "😀😀********😀😀");
    }

    #[test]
    fn categories_read_as_node_formats_them() {
        assert_eq!(
            format_category(Some("FOOD_AND_DRINK")).as_deref(),
            Some("Food And Drink")
        );
        assert_eq!(format_category(Some("")), None);
        assert_eq!(format_category(None), None);
        assert_eq!(format_category(Some("A__B")).as_deref(), Some("A  B"));
        assert_eq!(format_category(Some("ßIG")).as_deref(), Some("SSig"));
        assert_eq!(format_category(Some("𐐀X")).as_deref(), Some("𐐨x"));
    }

    #[test]
    fn assignments_report_the_first_zod_issue() {
        let message = |body: Value| match validate_assignments(&body) {
            Ok(_) => "ok".to_owned(),
            Err(error) => format!("{error:?}"),
        };
        for (body, expected) in [
            (json!([]), ASSIGNMENTS_ARRAY),
            (json!({ "assignments": "x" }), ASSIGNMENTS_ARRAY),
            (json!({ "assignments": [null] }), PLAID_ACCOUNT_ID_REQUIRED),
            (
                json!({ "assignments": [{ "plaidAccountId": " " }] }),
                PLAID_ACCOUNT_ID_REQUIRED,
            ),
            (
                json!({ "assignments": [{ "plaidAccountId": "a" }] }),
                COUNTERPOISE_ACCOUNT_ID_INVALID,
            ),
            (
                json!({ "assignments": [{ "plaidAccountId": "a", "counterpoiseAccountId": 1.5 }] }),
                COUNTERPOISE_ACCOUNT_ID_INVALID,
            ),
            (
                json!({ "assignments": [{ "plaidAccountId": "a", "counterpoiseAccountId": 0 }] }),
                COUNTERPOISE_ACCOUNT_ID_INVALID,
            ),
            (
                json!({ "assignments": [
                    { "plaidAccountId": "a", "counterpoiseAccountId": 1 },
                    { "plaidAccountId": " a ", "counterpoiseAccountId": 1 },
                ] }),
                DUPLICATE_PLAID_ACCOUNT_ID,
            ),
            (
                json!({ "assignments": [
                    { "plaidAccountId": "a", "counterpoiseAccountId": 1 },
                    { "plaidAccountId": "b", "counterpoiseAccountId": 1.0 },
                ] }),
                DUPLICATE_COUNTERPOISE_ACCOUNT_ID,
            ),
        ] {
            assert!(message(body.clone()).contains(expected), "{body}");
        }
        assert_eq!(
            message(json!({ "assignments": [
                { "plaidAccountId": "a", "counterpoiseAccountId": null },
                { "plaidAccountId": "b", "counterpoiseAccountId": null },
            ] })),
            "ok"
        );
    }
}
