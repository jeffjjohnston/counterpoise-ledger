//! Security price routes: the price history, one price entry, the prices due
//! for the navbar pill, the bulk write, and the Tiingo fetch.

use super::{
    investments::positions,
    securities::{find_security, page_param, security_path_id},
};
use crate::{
    body::{IsoDate, PositiveInt, Symbols, TextOrNull, typed_body, typed_object},
    book_auth::{AccessLevel, authenticate_book},
    book_scope::{BookAccess, Write},
    error::{ApiError, ApiResult, error, error_owned, internal_error},
    platform,
    state::AppState,
    validation::{first_query_values, parse_int_prefix, parse_json_body, query_date_param},
};
use axum::{
    Json,
    body::Bytes,
    extract::{Path, RawQuery, State},
    http::{HeaderMap, StatusCode},
};
use chrono::{Datelike, Weekday};
use ledger_core::collation::compare_names;
use ledger_db::sql;
use ledger_db::store::{self, Sql, params};
use serde::{Deserialize, Deserializer, de::Error as _};
use serde_json::{Value, json};
use std::collections::HashSet;
use utoipa::{
    PartialSchema, ToSchema,
    openapi::{
        Ref, RefOr,
        schema::{ArrayBuilder, Schema},
    },
};

fn bad_request(message: &'static str) -> ApiError {
    error(StatusCode::BAD_REQUEST, message)
}

/// The values of a price update, as the route writes them.
#[derive(Debug, PartialEq)]
struct PriceUpdate {
    price_date: String,
    price_micros: i64,
    source: Option<String>,
}

/// A valid item of a bulk write.
#[derive(Debug, PartialEq)]
struct PriceItem {
    security_id: i64,
    price_micros: i64,
    price_date: String,
}

/// An item of a bulk write, or the message of why it is dropped.
fn price_item(item: &Value) -> Result<PriceItem, String> {
    let item: BulkPriceUpdate = typed_object(item)?;
    Ok(PriceItem {
        security_id: item.security_id.get(),
        price_micros: item.price_micros.get(),
        price_date: item.price_date.into_string(),
    })
}

// The body of `PUT /api/b/{bookId}/securities/{id}/prices/{date}`, and
// `PutSecurityPriceBody` in the API contract: see `crate::body`.
#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PutSecurityPriceBody {
    /// The new date of the entry. The path date when the entry stays on its date. A different date moves the entry.
    price_date: IsoDate,
    /// Price per share, in micros. Must be positive.
    #[schema(inline)]
    price_micros: PositiveInt,
    /// Where the price came from. Leave it out, or send null, to clear the source.
    // No `present`: `null` and a field that is not there both clear it.
    #[serde(default)]
    #[schema(inline, nullable = false)]
    source: Option<TextOrNull>,
}

// An item of `BulkUpdatePricesBody`, and `BulkPriceUpdate` in the API
// contract. The bulk route drops an item that this struct refuses.
#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BulkPriceUpdate {
    /// A security of the book.
    #[schema(inline)]
    security_id: PositiveInt,
    /// Price per share, in micros. Must be positive.
    #[schema(inline)]
    price_micros: PositiveInt,
    /// The date of the price. An entry on this date is replaced.
    price_date: IsoDate,
}

/// The items of a bulk write, each still a JSON value: `set_prices` reads
/// each item, and drops an item that it cannot read. In the schema: an
/// array of `BulkPriceUpdate`.
#[derive(Debug)]
pub(crate) struct PriceUpdates(Vec<Value>);

impl<'de> Deserialize<'de> for PriceUpdates {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        // Read any value, then apply the rule: see `number` in `crate::body`.
        match Value::deserialize(deserializer)? {
            Value::Array(items) => Ok(Self(items)),
            _ => Err(D::Error::custom("must be an array")),
        }
    }
}

impl PartialSchema for PriceUpdates {
    fn schema() -> RefOr<Schema> {
        ArrayBuilder::new()
            .items(Ref::from_schema_name(BulkPriceUpdate::name()))
            .into()
    }
}

impl ToSchema for PriceUpdates {}

// The body of `POST /api/b/{bookId}/security-prices/bulk`, and
// `BulkUpdatePricesBody` in the API contract.
#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BulkUpdatePricesBody {
    /// Prices to write. The server drops an item that is not valid and does not report it.
    #[schema(inline)]
    price_updates: PriceUpdates,
}

// The body of `POST /api/b/{bookId}/security-prices/tiingo`, and
// `FetchTiingoPricesBody` in the API contract.
#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub(crate) struct FetchTiingoPricesBody {
    /// Ticker symbols to look up, at most 50. Each item is a string; another value is refused (HTTP 400). A ticker has 1 to 20 letters, digits, '.', '-' or '_'. Any other string gets an error in errors and is not sent to Tiingo.
    #[schema(inline)]
    symbols: Symbols,
}

pub(crate) async fn price_history(
    State(state): State<AppState>,
    Path((raw_book_id, raw_id)): Path<(String, String)>,
    RawQuery(raw_query): RawQuery,
    headers: HeaderMap,
) -> ApiResult {
    const FAILURE: &str = "Failed to fetch security price history";
    let book =
        authenticate_book(&state, &headers, &raw_book_id, AccessLevel::Read, FAILURE).await?;
    fn failed(cause: impl std::fmt::Display) -> ApiError {
        internal_error(cause, FAILURE)
    }
    let security_id = security_path_id(&raw_id, FAILURE)?;
    find_security(&*state.database, book.book_id(), security_id, FAILURE)?;
    let params = first_query_values(raw_query.as_deref());
    // The price chart asks for up to 5000 rows. The price list pages by 50.
    let limit = page_param(params.get("limit"), 1.0).map_or(50, |limit| limit.min(5000));
    let offset = page_param(params.get("offset"), 0.0).unwrap_or(0);
    let start_date = query_date_param(&params, "startDate")?;
    let end_date = query_date_param(&params, "endDate")?;
    if let (Some(start), Some(end)) = (&start_date, &end_date)
        && start > end
    {
        return Err(bad_request("startDate must not be after endDate"));
    }

    let prices: Vec<(String, i64, Option<String>)> = state
        .database
        .query(
            "SELECT price_date, price_micros, source FROM security_prices
         WHERE security_id = ?1 AND book_id = ?2
           AND (?5 IS NULL OR price_date >= ?5) AND (?6 IS NULL OR price_date <= ?6)
         ORDER BY price_date DESC LIMIT COALESCE(?3, -1) OFFSET COALESCE(?4, 0)",
            &params![
                security_id,
                book.book_id(),
                limit,
                offset,
                &start_date,
                &end_date
            ],
        )
        .map_err(failed)?;
    let total: i32 = state
        .database
        .query_row(
            "SELECT CAST(COUNT(*) AS integer) FROM security_prices
         WHERE security_id = ?1 AND book_id = ?2
           AND (?3 IS NULL OR price_date >= ?3) AND (?4 IS NULL OR price_date <= ?4)",
            &params![security_id, book.book_id(), &start_date, &end_date],
        )
        .map_err(failed)?;
    let has_more = offset + (prices.len() as i64) < i64::from(total);
    let prices: Vec<Value> = prices
        .into_iter()
        .map(|(price_date, price_micros, source)| {
            json!({ "priceDate": price_date, "priceMicros": price_micros, "source": source })
        })
        .collect();
    Ok(Json(json!({
        "prices": prices,
        "totalCount": total,
        "hasMore": has_more,
    })))
}

/// `updateSecurityPrice`. A new `priceDate` moves the entry: the key is
/// (security, date), so a move deletes the old row and inserts a new one.
pub(crate) async fn update_price(
    State(state): State<AppState>,
    Path((raw_book_id, raw_id, current_date)): Path<(String, String, String)>,
    headers: HeaderMap,
    body: Bytes,
) -> ApiResult {
    const FAILURE: &str = "Failed to update security price";
    let book =
        authenticate_book(&state, &headers, &raw_book_id, AccessLevel::Write, FAILURE).await?;
    fn failed(cause: impl std::fmt::Display) -> ApiError {
        internal_error(cause, FAILURE)
    }
    // Node checks the ID for NaN, then reads and validates the body. An ID
    // outside the int4 range fails later, at the database.
    let security_id =
        parse_int_prefix(&raw_id).ok_or_else(|| bad_request("Invalid security id"))?;
    let input: PutSecurityPriceBody = typed_body(&parse_json_body(&body, FAILURE)?)?;
    let input = PriceUpdate {
        price_date: input.price_date.into_string(),
        price_micros: input.price_micros.get(),
        source: input.source.and_then(TextOrNull::into_option),
    };
    let security_id = i32::try_from(security_id)
        .map_err(|_| error(StatusCode::INTERNAL_SERVER_ERROR, FAILURE))?;
    find_security(&*state.database, book.book_id(), security_id, FAILURE)?;

    let entry_exists = |date: &str| {
        state.database.query_row::<bool>(
            "SELECT EXISTS (SELECT 1 FROM security_prices
               WHERE security_id = ?1 AND price_date = ?2)",
            &params![security_id, date],
        )
    };
    if !entry_exists(&current_date).map_err(failed)? {
        return Err(error(StatusCode::NOT_FOUND, "Price entry not found"));
    }
    if input.price_date == current_date {
        state
            .database
            .execute(
                "UPDATE security_prices SET price_micros = ?1, source = ?2
             WHERE security_id = ?3 AND price_date = ?4",
                &params![
                    input.price_micros,
                    &input.source,
                    security_id,
                    &current_date
                ],
            )
            .map_err(failed)?;
        return Ok(Json(json!({ "success": true })));
    }

    let conflict = || {
        error_owned(
            StatusCode::CONFLICT,
            format!("A price already exists for {}", input.price_date),
        )
    };
    // Checked before the transaction, so that the delete never runs.
    if entry_exists(&input.price_date).map_err(failed)? {
        return Err(conflict());
    }
    let moved = state.database.transaction(|tx| {
        tx.execute(
            "DELETE FROM security_prices WHERE security_id = ?1 AND price_date = ?2",
            &params![security_id, &current_date],
        )?;
        tx.execute(
            "INSERT INTO security_prices (security_id, price_date, price_micros, source, book_id)
             VALUES (?1, ?2, ?3, ?4, ?5)",
            &params![
                security_id,
                &input.price_date,
                input.price_micros,
                &input.source,
                book.book_id()
            ],
        )?;
        Ok::<_, store::Error>(())
    });
    match moved {
        Ok(()) => Ok(Json(json!({ "success": true }))),
        // A concurrent move onto the same date passes the check above and
        // collides here. The rollback restores the deleted row.
        Err(cause) if cause.is_unique_violation() => Err(conflict()),
        Err(cause) => Err(failed(cause)),
    }
}

pub(crate) async fn delete_price(
    State(state): State<AppState>,
    Path((raw_book_id, raw_id, price_date)): Path<(String, String, String)>,
    headers: HeaderMap,
) -> ApiResult {
    const FAILURE: &str = "Failed to delete security price";
    let book =
        authenticate_book(&state, &headers, &raw_book_id, AccessLevel::Write, FAILURE).await?;
    let security_id = security_path_id(&raw_id, FAILURE)?;
    find_security(&*state.database, book.book_id(), security_id, FAILURE)?;
    let deleted = state
        .database
        .execute(
            "DELETE FROM security_prices WHERE security_id = ?1 AND price_date = ?2",
            &params![security_id, &price_date],
        )
        .map_err(|cause| internal_error(cause, FAILURE))?;
    if deleted == 0 {
        return Err(error(StatusCode::NOT_FOUND, "Price entry not found"));
    }
    Ok(Json(json!({ "success": true })))
}

/// `lastWeekdayOnOrBefore(new Date())` in the server time zone.
fn last_weekday() -> String {
    let mut date = platform::today();
    while matches!(date.weekday(), Weekday::Sat | Weekday::Sun) {
        date = date.pred_opt().expect("a date before today");
    }
    date.format("%Y-%m-%d").to_string()
}

/// `listPricesDue`: manually priced securities with an open position and no
/// price for the last market day.
pub(crate) async fn prices_due(
    State(state): State<AppState>,
    Path(raw_book_id): Path<String>,
    headers: HeaderMap,
) -> ApiResult {
    const FAILURE: &str = "Failed to fetch securities needing prices";
    let book =
        authenticate_book(&state, &headers, &raw_book_id, AccessLevel::Read, FAILURE).await?;
    fn failed(cause: impl std::fmt::Display) -> ApiError {
        internal_error(cause, FAILURE)
    }
    // A fixed-price security is never prompted for, so it is not in this
    // population at all.
    let manual: HashSet<i64> = state
        .database
        .query::<i32>(
            "SELECT id FROM securities
         WHERE book_id = ?1 AND fetch_prices = false AND fixed_price_micros IS NULL",
            &params![book.book_id()],
        )
        .map_err(failed)?
        .into_iter()
        .map(i64::from)
        .collect();
    if manual.is_empty() {
        return Ok(Json(json!({ "dueDate": null, "securities": [] })));
    }

    // The newest price of a fetched security is the last market day. A book
    // with no fetched prices uses the last calendar weekday.
    let newest: Option<String> = state
        .database
        .query_row(
            "SELECT max(p.price_date) FROM security_prices p
         JOIN securities s ON p.security_id = s.id
         WHERE s.book_id = ?1 AND s.fetch_prices = true",
            &params![book.book_id()],
        )
        .map_err(failed)?;
    let due_date = newest.unwrap_or_else(last_weekday);

    let mut due: Vec<_> = positions(&*state.database, book.book_id(), None)
        .map_err(failed)?
        .into_iter()
        .filter(|position| {
            manual.contains(&position.security_id)
                && position.shares_micros > 0
                && position
                    .price_date
                    .as_deref()
                    .is_none_or(|date| date < due_date.as_str())
        })
        .collect();
    due.sort_by(|left, right| compare_names(&left.security_name, &right.security_name));
    let securities: Vec<Value> = due
        .into_iter()
        .map(|position| {
            json!({
                "securityId": position.security_id,
                "name": position.security_name,
                "symbol": position.security_symbol,
                "lastPriceMicros": position.price_micros,
                "lastPriceDate": position.price_date,
            })
        })
        .collect();
    Ok(Json(
        json!({ "dueDate": due_date, "securities": securities }),
    ))
}

/// Why `set_prices` wrote nothing.
pub(crate) enum SetPricesError {
    /// The message of a `SecurityValidationError`.
    Invalid(&'static str),
    /// A security ID outside the int4 range. Node sends it to an integer
    /// column, and PostgreSQL refuses it.
    OutOfRange,
    Database(store::Error),
}

/// The items that `set_prices` wrote, and the ones it skipped.
pub(crate) struct SetPrices {
    /// `{ securityId, priceMicros, priceDate }` of each valid item.
    pub(crate) written: Vec<Value>,
    /// `{ index, reason }`: the item's position, and why `BulkPriceUpdate`
    /// refused it.
    pub(crate) discarded: Vec<Value>,
}

/// Upserts the valid items as manual prices in one transaction. An update
/// changes the price and keeps the source; an insert has the source
/// `manual`. It refuses the batch when no item is valid, or when a security
/// is not in this book. The bulk route reports only the count; the MCP tool
/// also reports what it skipped.
pub(crate) fn set_prices(
    database: &ledger_db::Database,
    access: &BookAccess<'_, Write>,
    items: &[Value],
) -> Result<SetPrices, SetPricesError> {
    let book_id = access.book_id();
    let mut updates = Vec::new();
    let mut written = Vec::new();
    let mut discarded = Vec::new();
    for (index, item) in items.iter().enumerate() {
        match price_item(item) {
            Ok(update) => {
                written.push(json!({
                    "securityId": update.security_id,
                    "priceMicros": update.price_micros,
                    "priceDate": update.price_date,
                }));
                updates.push(update);
            }
            Err(reason) => discarded.push(json!({ "index": index, "reason": reason })),
        }
    }
    if updates.is_empty() {
        return Err(SetPricesError::Invalid("No valid price updates provided"));
    }

    let mut security_ids = updates
        .iter()
        .map(|update| i32::try_from(update.security_id))
        .collect::<Result<Vec<_>, _>>()
        .map_err(|_| SetPricesError::OutOfRange)?;
    security_ids.sort_unstable();
    security_ids.dedup();
    let owned: i32 = database
        .query_row(
            &format!(
                "SELECT CAST(COUNT(*) AS integer) FROM securities WHERE book_id = ?1 AND id {in2}",
                in2 = sql::in_integers("?2")
            ),
            &params![book_id, sql::json_array(&security_ids)],
        )
        .map_err(SetPricesError::Database)?;
    if owned as usize != security_ids.len() {
        return Err(SetPricesError::Invalid(
            "One or more securities do not belong to this book",
        ));
    }

    database
        .transaction(|tx| {
            for update in &updates {
                // The key is (security, date). The security belongs to this
                // book, so a conflicting row does too.
                tx.execute(
                    "INSERT INTO security_prices
                       (security_id, price_date, price_micros, source, book_id)
                     VALUES (?1, ?2, ?3, 'manual', ?4)
                     ON CONFLICT (security_id, price_date)
                     DO UPDATE SET price_micros = EXCLUDED.price_micros",
                    &params![
                        update.security_id as i32,
                        &update.price_date,
                        update.price_micros,
                        book_id
                    ],
                )?;
            }
            Ok(())
        })
        .map_err(SetPricesError::Database)?;
    Ok(SetPrices { written, discarded })
}

pub(crate) async fn bulk_prices(
    State(state): State<AppState>,
    Path(raw_book_id): Path<String>,
    headers: HeaderMap,
    body: Bytes,
) -> ApiResult {
    const FAILURE: &str = "Failed to update security prices";
    let book =
        authenticate_book(&state, &headers, &raw_book_id, AccessLevel::Write, FAILURE).await?;
    let access = book.write()?;
    fn failed(cause: impl std::fmt::Display) -> ApiError {
        internal_error(cause, FAILURE)
    }
    let body: BulkUpdatePricesBody = typed_body(&parse_json_body(&body, FAILURE)?)?;
    let written = set_prices(&state.database, &access, &body.price_updates.0)
        .map_err(|cause| match cause {
            SetPricesError::Invalid(message) => bad_request(message),
            SetPricesError::OutOfRange => error(StatusCode::INTERNAL_SERVER_ERROR, FAILURE),
            SetPricesError::Database(cause) => failed(cause),
        })?
        .written;
    let count = written.len();
    Ok(Json(json!({
        "message": format!("Successfully updated {count} price(s)"),
        "count": count,
    })))
}

/// The Update Prices modal fetches here, then saves the reviewed values
/// through the bulk route. No price is written. A symbol that Tiingo does not
/// know (404) turns off price fetching for the securities of this book with
/// that symbol, as in the price-sync cron, and `fetchDisabled` lists it.
/// Each symbol is one Tiingo request against the household's hourly limit.
pub(crate) const TOO_MANY_SYMBOLS: &str = "symbols must have at most 50 entries";

pub(crate) async fn tiingo_prices(
    State(state): State<AppState>,
    Path(raw_book_id): Path<String>,
    headers: HeaderMap,
    body: Bytes,
) -> ApiResult {
    const FAILURE: &str = "Failed to fetch prices from Tiingo";
    let book =
        authenticate_book(&state, &headers, &raw_book_id, AccessLevel::Write, FAILURE).await?;
    let not_configured = |cause: crate::tiingo::NotConfigured| {
        error_owned(StatusCode::INTERNAL_SERVER_ERROR, cause.to_string())
    };
    // Node checks the key before it reads the body.
    if !state.tiingo.is_configured() {
        return Err(not_configured(crate::tiingo::NotConfigured));
    }
    let body: FetchTiingoPricesBody = typed_body(&parse_json_body(&body, FAILURE)?)?;
    // The MCP tool takes symbols of any type, so the fetch reads JSON values.
    let symbols: Vec<Value> = body
        .symbols
        .into_vec()
        .into_iter()
        .map(Value::String)
        .collect();
    if symbols.len() > crate::tiingo::MAX_SYMBOLS {
        return Err(bad_request(TOO_MANY_SYMBOLS));
    }
    let (prices, errors) = state
        .tiingo
        .fetch_latest_prices(&symbols, 8)
        .await
        .map_err(not_configured)?;

    let not_found: Vec<&str> = errors
        .iter()
        .filter(|error| error.kind == crate::tiingo::FailureKind::NotFound)
        .filter_map(|error| error.symbol.as_str())
        .collect();
    let rate_limited = errors
        .iter()
        .any(|error| error.kind == crate::tiingo::FailureKind::RateLimited);
    let mut result = json!({ "prices": prices, "errors": errors });
    // The price editor asks in batches. After a 429 it must send no more.
    if rate_limited {
        result["rateLimited"] = json!(true);
    }
    if not_found.is_empty() {
        return Ok(Json(result));
    }
    fn failed(cause: impl std::fmt::Display) -> ApiError {
        internal_error(cause, FAILURE)
    }
    let fetching: Vec<(i32, String)> = state
        .database
        .query(
            "SELECT id, symbol FROM securities WHERE book_id = ?1 AND fetch_prices = true",
            &params![book.book_id()],
        )
        .map_err(failed)?;
    let mut disabled_ids = Vec::new();
    let mut disabled_symbols = Vec::new();
    for symbol in not_found {
        let upper = symbol.to_uppercase();
        let ids: Vec<i32> = fetching
            .iter()
            .filter(|(_, stored)| stored.to_uppercase() == upper)
            .map(|(id, _)| *id)
            .collect();
        if !ids.is_empty() {
            disabled_ids.extend(ids);
            disabled_symbols.push(symbol);
        }
    }
    if !disabled_ids.is_empty() {
        state
            .database
            .execute(
                &format!(
                    "UPDATE securities SET fetch_prices = false WHERE id {}",
                    sql::in_integers("?1")
                ),
                &params![sql::json_array(&disabled_ids)],
            )
            .map_err(failed)?;
        result["fetchDisabled"] = json!(disabled_symbols);
    }
    Ok(Json(result))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn refusal<T: serde::de::DeserializeOwned + std::fmt::Debug>(body: Value) -> String {
        let error = typed_body::<T>(&body).unwrap_err();
        assert_eq!(error.status(), StatusCode::BAD_REQUEST, "{body}");
        error.message().to_owned()
    }

    #[test]
    fn a_price_update_reads_its_fields() {
        let read = |body: Value| typed_body::<PutSecurityPriceBody>(&body).unwrap();
        let update =
            read(json!({"priceDate": "2024-02-29", "priceMicros": 2.0, "source": "manual"}));
        assert_eq!(update.price_date.into_string(), "2024-02-29");
        assert_eq!(update.price_micros.get(), 2);
        assert_eq!(
            update.source.and_then(TextOrNull::into_option).as_deref(),
            Some("manual")
        );
        // `null` and a source that is not there both clear the source.
        for body in [
            json!({"priceDate": "2024-02-29", "priceMicros": 2, "source": null}),
            json!({"priceDate": "2024-02-29", "priceMicros": 2}),
        ] {
            assert_eq!(read(body).source.and_then(TextOrNull::into_option), None);
        }
        for (body, message) in [
            (json!(null), "The request body must be a JSON object"),
            (json!({"priceMicros": 1}), "missing field `priceDate`"),
            (
                json!({"priceDate": "2024-02-29"}),
                "missing field `priceMicros`",
            ),
            (
                json!({"priceDate": "2024-02-30", "priceMicros": 1}),
                "priceDate: must be a date as YYYY-MM-DD",
            ),
            (
                json!({"priceDate": 20_240_229, "priceMicros": 1}),
                "priceDate: must be a date as YYYY-MM-DD",
            ),
            (
                json!({"priceDate": "2024-02-29", "priceMicros": 1.5}),
                "priceMicros: must be a positive integer",
            ),
            (
                json!({"priceDate": "2024-02-29", "priceMicros": 1, "source": [1, "b"]}),
                "source: must be a string or null",
            ),
        ] {
            assert_eq!(refusal::<PutSecurityPriceBody>(body), message);
        }
    }

    #[test]
    fn a_bulk_item_that_fails_is_dropped_with_its_reason() {
        let valid =
            json!({ "securityId": 3, "priceMicros": 1e3, "priceDate": "2025-01-02", "x": 1 });
        assert_eq!(
            price_item(&valid),
            Ok(PriceItem {
                security_id: 3,
                price_micros: 1000,
                price_date: "2025-01-02".into(),
            })
        );
        for (item, reason) in [
            (json!(null), "must be an object"),
            (json!([3, 1, "2025-01-02"]), "must be an object"),
            (
                json!({ "securityId": "3", "priceMicros": 1, "priceDate": "2025-01-02" }),
                "securityId: must be a positive integer",
            ),
            (
                json!({ "securityId": 3, "priceMicros": -1, "priceDate": "2025-01-02" }),
                "priceMicros: must be a positive integer",
            ),
            (
                json!({ "securityId": 3, "priceMicros": 1, "priceDate": "2025-1-02" }),
                "priceDate: must be a date as YYYY-MM-DD",
            ),
            (
                json!({ "securityId": 3, "priceMicros": 1 }),
                "missing field `priceDate`",
            ),
        ] {
            assert_eq!(price_item(&item), Err(reason.to_owned()), "{item}");
        }
    }

    #[test]
    fn a_bulk_body_needs_an_array() {
        for (body, message) in [
            (json!({}), "missing field `priceUpdates`"),
            (
                json!({"priceUpdates": {}}),
                "priceUpdates: must be an array",
            ),
            (
                json!({"priceUpdates": null}),
                "priceUpdates: must be an array",
            ),
        ] {
            assert_eq!(refusal::<BulkUpdatePricesBody>(body), message);
        }
        let body: BulkUpdatePricesBody =
            typed_body(&json!({"priceUpdates": [5, {"securityId": 1}]})).unwrap();
        assert_eq!(body.price_updates.0.len(), 2);
    }

    #[test]
    fn a_tiingo_body_needs_one_string_or_more() {
        let body: FetchTiingoPricesBody = typed_body(&json!({"symbols": ["VTI", "ß"]})).unwrap();
        assert_eq!(body.symbols.into_vec(), ["VTI", "ß"]);
        for (body, message) in [
            (json!({}), "missing field `symbols`"),
            (json!({"symbols": []}), "symbols: must have at least 1 item"),
            (
                json!({"symbols": "VTI"}),
                "symbols: invalid type: string \"VTI\", expected a sequence",
            ),
            (
                json!({"symbols": ["VTI", 5]}),
                "symbols: invalid type: number, expected a string",
            ),
        ] {
            assert_eq!(refusal::<FetchTiingoPricesBody>(body), message);
        }
    }
}
