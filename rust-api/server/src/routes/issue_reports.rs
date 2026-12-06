use crate::{
    error::{ApiError, ApiResult, error, internal_error},
    platform,
    state::AppState,
    validation::parse_json_body,
};
use axum::{
    Json,
    body::Bytes,
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
};
use chrono::{NaiveDateTime, SecondsFormat};
use ledger_db::{Sql, store::params};
use serde_json::{Value, json};

use crate::auth::session_user;

#[derive(ledger_db::store::FromRow)]
struct ReportRow {
    id: i32,
    user_id: i32,
    description: String,
    r#type: String,
    page: String,
    status: String,
    created_at: NaiveDateTime,
}

fn report_json(row: ReportRow) -> Value {
    json!({
        "id": row.id,
        "userId": row.user_id,
        "description": row.description,
        "type": row.r#type,
        "page": row.page,
        "status": row.status,
        "createdAt": row.created_at.and_utc().to_rfc3339_opts(SecondsFormat::Millis, true),
    })
}

const COLUMNS: &str = "id, user_id, description, type, page, status, created_at";

fn required_text(
    body: &Value,
    key: &str,
    message: &'static str,
    trim: bool,
) -> Result<String, ApiError> {
    let text = body
        .get(key)
        .and_then(Value::as_str)
        .ok_or_else(|| error(StatusCode::BAD_REQUEST, message))?;
    let text = if trim { text.trim() } else { text };
    if text.is_empty() {
        return Err(error(StatusCode::BAD_REQUEST, message));
    }
    Ok(text.to_owned())
}

fn report_type(value: Option<&Value>, default: bool) -> Result<Option<String>, ApiError> {
    match value {
        None if default => Ok(Some("bug".to_owned())),
        None => Ok(None),
        Some(value) => value
            .as_str()
            .filter(|value| ["bug", "improvement", "other"].contains(value))
            .map(|value| Some(value.to_owned()))
            .ok_or_else(|| {
                error(
                    StatusCode::BAD_REQUEST,
                    "Invalid type. Must be one of: bug, improvement, other",
                )
            }),
    }
}

fn report_id(raw: &str) -> Result<i32, ApiError> {
    crate::validation::parse_js_number(raw)
        .filter(|value| {
            value.is_finite()
                && value.fract() == 0.0
                && *value >= i32::MIN as f64
                && *value <= i32::MAX as f64
        })
        .map(|value| value as i32)
        .ok_or_else(|| error(StatusCode::BAD_REQUEST, "Invalid ID"))
}

pub(crate) async fn list_reports(State(state): State<AppState>, headers: HeaderMap) -> ApiResult {
    let user_id = session_user(&state, &headers, "Failed to fetch issue reports").await?;
    let sql = format!(
        "SELECT {COLUMNS} FROM issue_reports WHERE user_id = $1 ORDER BY created_at DESC, id DESC"
    );
    let rows = state
        .database
        .query::<ReportRow>(&sql, &params![user_id])
        .map_err(|cause| internal_error(cause, "Failed to fetch issue reports"))?;
    Ok(Json(Value::Array(
        rows.into_iter().map(report_json).collect(),
    )))
}

pub(crate) async fn create_report(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> ApiResult {
    let user_id = session_user(&state, &headers, "Failed to create issue report").await?;
    crate::credential_limits::refuse_read_only(&state, &headers, "Failed to create issue report")
        .await?;
    let body = parse_json_body(&body, "Failed to create issue report")?;
    let description = required_text(&body, "description", "Description is required", true)?;
    let page = required_text(&body, "page", "Page is required", false)?;
    let report_type = report_type(body.get("type"), true)?.expect("create type");
    // An MCP tool runs this route through the router with a task-local mark
    // that no HTTP client can set. Its report gets a label on GitHub that
    // keeps the issue-fix workflow from acting on it alone.
    let origin = if crate::mcp::in_tool_call() {
        "mcp"
    } else {
        "app"
    };
    let sql = format!(
        "INSERT INTO issue_reports (user_id, description, type, page, created_at, origin) VALUES ($1, $2, $3, $4, $5, $6) RETURNING {COLUMNS}"
    );
    let row = state
        .database
        .query_row::<ReportRow>(
            &sql,
            &params![
                user_id,
                description,
                &report_type,
                &page,
                platform::timestamp(),
                origin
            ],
        )
        .map_err(|cause| internal_error(cause, "Failed to create issue report"))?;
    Ok(Json(report_json(row)))
}

pub(crate) async fn update_report(
    State(state): State<AppState>,
    Path(raw_id): Path<String>,
    headers: HeaderMap,
    body: Bytes,
) -> ApiResult {
    let user_id = session_user(&state, &headers, "Failed to update issue report").await?;
    crate::credential_limits::refuse_read_only(&state, &headers, "Failed to update issue report")
        .await?;
    let id = report_id(&raw_id)?;
    let body = parse_json_body(&body, "Failed to update issue report")?;
    let description = if body.get("description").is_some() {
        Some(required_text(
            &body,
            "description",
            "Description cannot be empty",
            true,
        )?)
    } else {
        None
    };
    let status = match body.get("status") {
        None => None,
        Some(value) => Some(
            value
                .as_str()
                .filter(|value| ["new", "resolved", "wontfix"].contains(value))
                .ok_or_else(|| {
                    error(
                        StatusCode::BAD_REQUEST,
                        "Invalid status. Must be one of: new, resolved, wontfix",
                    )
                })?
                .to_owned(),
        ),
    };
    let report_type = report_type(body.get("type"), false)?;
    if description.is_none() && status.is_none() && report_type.is_none() {
        return Err(error(StatusCode::BAD_REQUEST, "No valid fields to update"));
    }
    // An MCP tool that changes a report makes it an assistant's report, and
    // the mark stays: otherwise an assistant could put its text into a
    // pending report that a person filed, and the fix workflow would act on
    // it alone.
    let by_tool = crate::mcp::in_tool_call();
    // `?N` binds by number. A `$N` name gets the next index where it first
    // appears, so `$6` before `$4` would take the place of `$4`.
    let sql = format!(
        "UPDATE issue_reports SET description = COALESCE(?1, description), status = COALESCE(?2, status), type = COALESCE(?3, type), origin = CASE WHEN ?6 THEN 'mcp' ELSE origin END WHERE id = ?4 AND user_id = ?5 RETURNING {COLUMNS}"
    );
    let row = state
        .database
        .query_optional::<ReportRow>(
            &sql,
            &params![description, status, report_type, id, user_id, by_tool],
        )
        .map_err(|cause| internal_error(cause, "Failed to update issue report"))?
        .ok_or_else(|| error(StatusCode::NOT_FOUND, "Issue report not found"))?;
    Ok(Json(report_json(row)))
}

pub(crate) async fn delete_report(
    State(state): State<AppState>,
    Path(raw_id): Path<String>,
    headers: HeaderMap,
) -> ApiResult {
    let user_id = session_user(&state, &headers, "Failed to delete issue report").await?;
    crate::credential_limits::refuse_read_only(&state, &headers, "Failed to delete issue report")
        .await?;
    let id = report_id(&raw_id)?;
    let result = state
        .database
        .execute(
            "DELETE FROM issue_reports WHERE id = ?1 AND user_id = ?2",
            &params![id, user_id],
        )
        .map_err(|cause| internal_error(cause, "Failed to delete issue report"))?;
    if result == 0 {
        return Err(error(StatusCode::NOT_FOUND, "Issue report not found"));
    }
    Ok(Json(json!({ "success": true })))
}
