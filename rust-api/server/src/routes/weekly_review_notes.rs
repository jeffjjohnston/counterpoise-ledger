//! The owner notes of the weekly review (guides/weekly-review.md): list,
//! add, edit, delete and keep. A note tells the review about an earlier
//! alert. The review sends the live notes to the model, and the model can
//! name a note that no longer applies (`weekly_reviews.stale_notes`).

use super::weekly_review::{FAILURE, ITEM_NOT_FOUND, authenticate, failed, no_store};
use crate::{
    book_auth::AccessLevel,
    book_scope::{BookAccess, Write},
    db_scope::write_transaction,
    error::{ApiError, error, error_owned},
    platform,
    routes::{sync::iso_timestamp, transactions::now_millis},
    state::AppState,
    validation::{from_json_bytes, is_js_whitespace, valid_iso_date},
};
use axum::{
    Json,
    body::Bytes,
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
};
use chrono::{NaiveDate, NaiveDateTime};
use ledger_db::{
    Sql, sql,
    store::{FromRow, params},
};
use serde_json::{Value, json};

/// The most text in a note, in UTF-16 units after a trim: the unit of a
/// textarea `maxLength`.
pub(crate) const MAX_TEXT: usize = 500;
/// The most notes in one book.
pub(crate) const MAX_NOTES: i64 = 50;

const NOTE_NOT_FOUND: &str = "Note not found";
const TOO_MANY: &str = "A book can have at most 50 notes";

#[derive(FromRow)]
struct NoteRow {
    id: i64,
    text: String,
    applies_until: Option<String>,
    source: Option<String>,
    created_at: NaiveDateTime,
    updated_at: NaiveDateTime,
    kept_at: Option<NaiveDateTime>,
}

const NOTE_COLUMNS: &str = "id, text, applies_until, source, created_at, updated_at, kept_at";

/// `true` when the last day of the note is before `today`. The caller gives
/// the local today (`platform::today()`, the date in `APP_TZ`), not the UTC
/// date.
fn expired(applies_until: Option<&str>, today: NaiveDate) -> bool {
    applies_until
        .and_then(|day| NaiveDate::parse_from_str(day, "%Y-%m-%d").ok())
        .is_some_and(|day| day < today)
}

fn note_json(row: &NoteRow, today: NaiveDate) -> Value {
    let source: Value = row
        .source
        .as_deref()
        .and_then(|text| serde_json::from_str(text).ok())
        .unwrap_or(Value::Null);
    json!({
        "id": row.id,
        "text": row.text,
        "appliesUntil": row.applies_until,
        "source": source,
        "createdAt": iso_timestamp(row.created_at),
        "updatedAt": iso_timestamp(row.updated_at),
        "keptAt": row.kept_at.map(iso_timestamp),
        "expired": expired(row.applies_until.as_deref(), today),
    })
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

/// The fields of a note body. `applies_until` is `Some(None)` for a
/// `null`, which removes the date.
#[derive(Default)]
struct NoteFields {
    text: Option<String>,
    applies_until: Option<Option<String>>,
    item_id: Option<i64>,
}

fn bad_request(message: &'static str) -> ApiError {
    error(StatusCode::BAD_REQUEST, message)
}

/// Reads a body that may hold only the keys in `allowed`. Each field gets
/// its rule here; the caller adds the rules of its route.
fn read_fields(body: &Bytes, allowed: &[&str]) -> Result<NoteFields, ApiError> {
    let body: Value = from_json_bytes(body).map_err(|_| bad_request("Invalid JSON"))?;
    let object = body
        .as_object()
        .ok_or_else(|| bad_request("Expected a JSON object"))?;
    let mut fields = NoteFields::default();
    for (key, value) in object {
        if !allowed.contains(&key.as_str()) {
            return Err(error_owned(
                StatusCode::BAD_REQUEST,
                format!("{key}: is not a field of a note"),
            ));
        }
        match key.as_str() {
            "text" => {
                let text = value
                    .as_str()
                    .ok_or_else(|| bad_request("text: must be a string"))?
                    .trim_matches(is_js_whitespace);
                if text.is_empty() {
                    return Err(bad_request("text: must not be blank"));
                }
                if text.encode_utf16().count() > MAX_TEXT {
                    return Err(bad_request("text: must be at most 500 UTF-16 units"));
                }
                fields.text = Some(text.to_owned());
            }
            "appliesUntil" => {
                fields.applies_until = Some(match value {
                    Value::Null => None,
                    Value::String(day) if valid_iso_date(day) => Some(day.clone()),
                    _ => {
                        return Err(bad_request(
                            "appliesUntil: must be a date (YYYY-MM-DD) or null",
                        ));
                    }
                });
            }
            "itemId" => {
                let id = value
                    .as_i64()
                    .filter(|id| *id > 0)
                    .ok_or_else(|| bad_request("itemId: must be a positive integer"))?;
                fields.item_id = Some(id);
            }
            // A key in `allowed` that has no rule here: refuse it, as an
            // unknown key.
            _ => {
                return Err(error_owned(
                    StatusCode::BAD_REQUEST,
                    format!("{key}: is not a field of a note"),
                ));
            }
        }
    }
    Ok(fields)
}

/// Refuses a last day before the local today. A new date must not make the
/// note expired at once. A note that expires later keeps its date, and an
/// edit that sends the same date again is not a new date.
fn refuse_past(applies_until: Option<&str>) -> Result<(), ApiError> {
    if expired(applies_until, platform::today()) {
        return Err(bad_request("appliesUntil: choose today or a later date"));
    }
    Ok(())
}

fn note_id(raw_id: &str) -> Result<i64, ApiError> {
    raw_id
        .parse()
        .ok()
        .filter(|id| *id > 0)
        .ok_or_else(|| bad_request("Invalid note ID"))
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

/// `GET /api/b/{bookId}/weekly-review/notes`: `{notes, today}`, the notes
/// in ID order.
pub(crate) async fn list_weekly_review_notes(
    State(state): State<AppState>,
    Path(raw_book_id): Path<String>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let book = authenticate(&state, &headers, &raw_book_id, AccessLevel::Read).await?;
    let rows: Vec<NoteRow> = state
        .database
        .query(
            &format!(
                "SELECT {NOTE_COLUMNS} FROM weekly_review_notes WHERE book_id = ?1 ORDER BY id"
            ),
            &params![book.book_id()],
        )
        .map_err(failed)?;
    let today = platform::today();
    let notes: Vec<Value> = rows.iter().map(|row| note_json(row, today)).collect();
    // `today` is in the app's zone: the note form takes its first allowed
    // date from it, not from the browser's zone.
    Ok(no_store(
        json!({ "notes": notes, "today": today.to_string() }),
    ))
}

/// `POST /api/b/{bookId}/weekly-review/notes`: `{text, appliesUntil?,
/// itemId?}`. With `itemId`, the note gets a copy of the item's alert, and
/// the item is dismissed, in the same transaction. `dismissedItemId` is the
/// item ID only when this request dismissed the item, else null.
pub(crate) async fn create_weekly_review_note(
    State(state): State<AppState>,
    Path(raw_book_id): Path<String>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Response, ApiError> {
    let book = authenticate(&state, &headers, &raw_book_id, AccessLevel::Write).await?;
    let access = book.write()?;
    let fields = read_fields(&body, &["text", "appliesUntil", "itemId"])?;
    let text = fields
        .text
        .ok_or_else(|| bad_request("text: is required"))?;
    let applies_until = fields.applies_until.flatten();
    refuse_past(applies_until.as_deref())?;
    let (row, dismissed) = write_transaction(&state.database, FAILURE, |tx| {
        let count: i64 = tx
            .query_row(
                "SELECT COUNT(*) FROM weekly_review_notes WHERE book_id = ?1",
                &params![access.book_id()],
            )
            .map_err(failed)?;
        if count >= MAX_NOTES {
            return Err(error(StatusCode::CONFLICT, TOO_MANY));
        }
        let (source, dismissed) = match fields.item_id {
            Some(item_id) => {
                let (source, dismissed) = dismiss_into_source(tx, &access, item_id)?;
                (Some(source), dismissed.then_some(item_id))
            }
            None => (None, None),
        };
        let now = now_millis();
        let row = tx
            .query_row::<NoteRow>(
                &format!(
                    "INSERT INTO weekly_review_notes
                   (book_id, text, applies_until, source, created_by, created_at, updated_at)
                 VALUES (?1, ?2, ?3, {}, ?5, ?6, ?6)
                 RETURNING {NOTE_COLUMNS}",
                    sql::json("?4")
                ),
                &params![
                    access.book_id(),
                    &text,
                    applies_until,
                    source.map(|source| source.to_string()),
                    access.user_id(),
                    now
                ],
            )
            .map_err(failed)?;
        Ok((row, dismissed))
    })?;
    let note = note_json(&row, platform::today());
    let answer = json!({ "note": note, "dismissedItemId": dismissed });
    Ok((StatusCode::CREATED, Json(answer)).into_response())
}

#[derive(FromRow)]
struct AlertRow {
    kind: String,
    category: String,
    title: String,
    transaction_ids: String,
    recurring_rule_id: Option<i64>,
    period_start: String,
}

/// Dismisses the item of this book (when it is not dismissed yet) and gives
/// the record of its alert: `{kind, category, title, payees, recurringRuleId,
/// periodStart}`. The payees are the names of the item's transactions that
/// still exist. The note keeps a copy, because the prune deletes old items.
/// The `bool` is `true` when this call dismissed the item, and `false`
/// when the item was already dismissed.
fn dismiss_into_source(
    tx: &impl Sql,
    access: &BookAccess<'_, Write>,
    item_id: i64,
) -> Result<(Value, bool), ApiError> {
    let book_id = access.book_id();
    let item: Option<AlertRow> = tx
        .query_optional(
            "SELECT i.kind, i.category, i.title, i.transaction_ids, i.recurring_rule_id,
                    r.period_start
             FROM weekly_review_items i
             JOIN weekly_reviews r ON r.id = i.review_id AND r.book_id = i.book_id
             WHERE i.book_id = ?1 AND i.id = ?2",
            &params![book_id, item_id],
        )
        .map_err(failed)?;
    let item = item.ok_or_else(|| error(StatusCode::NOT_FOUND, ITEM_NOT_FOUND))?;
    let payees: Vec<String> = tx
        .query(
            &format!(
                "SELECT DISTINCT p.name FROM transactions t
                 JOIN payees p ON p.id = t.payee_id AND p.book_id = t.book_id
                 WHERE t.book_id = ?1 AND t.id {}
                 ORDER BY p.name",
                sql::in_integers("?2")
            ),
            &params![book_id, &item.transaction_ids],
        )
        .map_err(failed)?;
    let dismissed = tx
        .execute(
            "UPDATE weekly_review_items SET dismissed_at = ?3, dismissed_by = ?4
             WHERE book_id = ?1 AND id = ?2 AND dismissed_at IS NULL",
            &params![book_id, item_id, now_millis(), access.user_id()],
        )
        .map_err(failed)?;
    let source = json!({
        "kind": item.kind,
        "category": item.category,
        "title": item.title,
        "payees": payees,
        "recurringRuleId": item.recurring_rule_id,
        "periodStart": item.period_start,
    });
    Ok((source, dismissed > 0))
}

/// `PATCH /api/b/{bookId}/weekly-review/notes/{id}`: one or both of
/// `{text, appliesUntil}`. An edit also counts as Keep: it sets `kept_at`.
pub(crate) async fn update_weekly_review_note(
    State(state): State<AppState>,
    Path((raw_book_id, raw_id)): Path<(String, String)>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Response, ApiError> {
    let book = authenticate(&state, &headers, &raw_book_id, AccessLevel::Write).await?;
    let access = book.write()?;
    let id = note_id(&raw_id)?;
    let fields = read_fields(&body, &["text", "appliesUntil"])?;
    if fields.text.is_none() && fields.applies_until.is_none() {
        return Err(bad_request("Expected text or appliesUntil"));
    }
    let now = now_millis();
    let row = write_transaction(&state.database, FAILURE, |tx| {
        let stored: Option<NoteRow> = tx
            .query_optional(
                &format!(
                    "SELECT {NOTE_COLUMNS} FROM weekly_review_notes WHERE book_id = ?1 AND id = ?2"
                ),
                &params![access.book_id(), id],
            )
            .map_err(failed)?;
        let stored = stored.ok_or_else(|| error(StatusCode::NOT_FOUND, NOTE_NOT_FOUND))?;
        // The edit form sends the date again with the text. The stored date of
        // an expired note is past, and the owner must still be able to edit
        // the text. Thus only a changed date must be today or later.
        if let Some(day) = &fields.applies_until
            && *day != stored.applies_until
        {
            refuse_past(day.as_deref())?;
        }
        // `?4` is 1 when the body names `appliesUntil`, so that a null removes
        // the date and a missing key keeps it.
        tx.query_optional::<NoteRow>(
            &format!(
                "UPDATE weekly_review_notes
                 SET text = COALESCE(?3, text),
                     applies_until = CASE WHEN ?4 THEN ?5 ELSE applies_until END,
                     updated_at = ?6, kept_at = ?6
                 WHERE book_id = ?1 AND id = ?2
                 RETURNING {NOTE_COLUMNS}"
            ),
            &params![
                access.book_id(),
                id,
                &fields.text,
                fields.applies_until.is_some(),
                fields.applies_until.clone().flatten(),
                now
            ],
        )
        .map_err(failed)
    })?;
    answer_note(row)
}

/// `DELETE /api/b/{bookId}/weekly-review/notes/{id}`: 204.
pub(crate) async fn delete_weekly_review_note(
    State(state): State<AppState>,
    Path((raw_book_id, raw_id)): Path<(String, String)>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let book = authenticate(&state, &headers, &raw_book_id, AccessLevel::Write).await?;
    let access = book.write()?;
    let id = note_id(&raw_id)?;
    let deleted = state
        .database
        .execute(
            "DELETE FROM weekly_review_notes WHERE book_id = ?1 AND id = ?2",
            &params![access.book_id(), id],
        )
        .map_err(failed)?;
    if deleted == 0 {
        return Err(error(StatusCode::NOT_FOUND, NOTE_NOT_FOUND));
    }
    Ok(StatusCode::NO_CONTENT.into_response())
}

/// `POST /api/b/{bookId}/weekly-review/notes/{id}/keep`: the owner says
/// that a stale note still applies. The card stops showing it as stale, and
/// a review does not name it again for `output::KEEP_QUIET`.
pub(crate) async fn keep_weekly_review_note(
    State(state): State<AppState>,
    Path((raw_book_id, raw_id)): Path<(String, String)>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let book = authenticate(&state, &headers, &raw_book_id, AccessLevel::Write).await?;
    let access = book.write()?;
    let id = note_id(&raw_id)?;
    let row: Option<NoteRow> = state
        .database
        .query_optional(
            &format!(
                "UPDATE weekly_review_notes SET kept_at = ?3
                 WHERE book_id = ?1 AND id = ?2
                 RETURNING {NOTE_COLUMNS}"
            ),
            &params![access.book_id(), id, now_millis()],
        )
        .map_err(failed)?;
    answer_note(row)
}

fn answer_note(row: Option<NoteRow>) -> Result<Response, ApiError> {
    let row = row.ok_or_else(|| error(StatusCode::NOT_FOUND, NOTE_NOT_FOUND))?;
    Ok(Json(note_json(&row, platform::today())).into_response())
}

// ---------------------------------------------------------------------------
// The stale notes of the latest review
// ---------------------------------------------------------------------------

/// `latest.staleNotes` of the GET route: `[{noteId, text, reason}]`, in the
/// order that the review gave. An entry stays only when its note is still in
/// the book and the owner did not keep or edit it after the review
/// completed. Stored JSON that does not parse gives `[]` and a warning.
pub(crate) fn stale_notes(
    snapshot: &impl Sql,
    book_id: i32,
    review_id: i64,
    stored: Option<&str>,
    completed_at: Option<NaiveDateTime>,
) -> Result<Value, ApiError> {
    let parsed: Vec<Value> = match stored.map(serde_json::from_str::<Vec<Value>>) {
        None => Vec::new(),
        Some(Ok(entries)) => entries,
        Some(Err(_)) => {
            // The log has the IDs only: the column holds the model's text.
            tracing::warn!(
                book_id,
                review_id,
                "The stale notes of a weekly review do not parse"
            );
            Vec::new()
        }
    };
    let entries: Vec<(i64, String)> = parsed
        .iter()
        .filter_map(|entry| {
            Some((
                entry["noteId"].as_i64()?,
                entry["reason"].as_str()?.to_owned(),
            ))
        })
        .collect();
    if entries.is_empty() {
        return Ok(json!([]));
    }
    let ids: Vec<i64> = entries.iter().map(|(id, _)| *id).collect();
    let texts: Vec<(i64, String)> = snapshot
        .query(
            &format!(
                "SELECT id, text FROM weekly_review_notes
                 WHERE book_id = ?1 AND id {} AND (kept_at IS NULL OR kept_at < ?3)",
                sql::in_integers("?2")
            ),
            &params![book_id, sql::json_array(&ids), completed_at],
        )
        .map_err(failed)?;
    let texts: std::collections::HashMap<i64, String> = texts.into_iter().collect();
    Ok(entries
        .into_iter()
        .filter_map(|(id, reason)| {
            let text = texts.get(&id)?;
            Some(json!({ "noteId": id, "text": text, "reason": reason }))
        })
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::{TimeZone, Utc};

    #[test]
    fn expired_compares_with_the_local_today_and_not_the_utc_date() {
        // 03:30 UTC on 2026-10-21 is still 2026-10-20 in New York.
        let zone: ledger_db::clock::Tz = "America/New_York".parse().unwrap();
        let instant = Utc.with_ymd_and_hms(2026, 10, 21, 3, 30, 0).unwrap();
        let local_today = instant.with_timezone(&zone).date_naive();
        let utc_today = instant.date_naive();
        assert_ne!(local_today, utc_today);

        // A note whose last day is the local today still applies, although
        // the UTC date is one day later.
        assert!(!expired(Some("2026-10-20"), local_today));
        assert!(expired(Some("2026-10-20"), utc_today));
        assert!(expired(Some("2026-10-19"), local_today));
        assert!(!expired(None, local_today));

        let row = NoteRow {
            id: 1,
            text: "Trip".into(),
            applies_until: Some("2026-10-20".into()),
            source: None,
            created_at: instant.naive_utc(),
            updated_at: instant.naive_utc(),
            kept_at: None,
        };
        assert_eq!(note_json(&row, local_today)["expired"], json!(false));
        assert_eq!(note_json(&row, utc_today)["expired"], json!(true));
    }

    #[test]
    fn an_allowed_key_without_a_rule_is_a_400_and_not_a_panic() {
        let body = Bytes::from_static(br#"{"other": 1}"#);
        let Err(refused) = read_fields(&body, &["text", "other"]) else {
            panic!("a key without a rule must be refused");
        };
        assert_eq!(refused.status(), StatusCode::BAD_REQUEST);
        assert_eq!(refused.message(), "other: is not a field of a note");
    }

    #[test]
    fn the_length_message_names_the_unit() {
        let body = Bytes::from(json!({ "text": "a".repeat(MAX_TEXT + 1) }).to_string());
        let Err(refused) = read_fields(&body, &["text"]) else {
            panic!("501 units must be refused");
        };
        assert_eq!(refused.message(), "text: must be at most 500 UTF-16 units");
    }
}
