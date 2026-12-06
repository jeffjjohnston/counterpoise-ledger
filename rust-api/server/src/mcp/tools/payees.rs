//! The payee tools.

use axum::http::Method;
use rmcp::model::CallToolResult;
use serde_json::{Map, Value, json};

use crate::{
    mcp::call::{
        Caller, Level, ToolResult, fail, integer, invalid_arguments, ok, thrown, with_query,
        write_access,
    },
    routes::payees::{create_exact, normalize_name},
};

fn payees_path(book_id: i64) -> String {
    format!("/api/b/{book_id}/payees")
}

pub(super) async fn list(
    caller: &Caller,
    arguments: &Map<String, Value>,
) -> ToolResult<CallToolResult> {
    let book_id = integer(arguments, "bookId");
    caller.book(book_id, Level::Read).await?;
    let path = with_query(payees_path(book_id), arguments, &["search", "limit"]);
    Ok(ok(&caller.request(Method::GET, &path, None).await?))
}

/// The payee and its `lastAccountId`. The web UI reads these with two
/// requests; the tool gives them as one object.
pub(super) async fn get(
    caller: &Caller,
    arguments: &Map<String, Value>,
) -> ToolResult<CallToolResult> {
    let book_id = integer(arguments, "bookId");
    let payee_id = integer(arguments, "payeeId");
    caller.book(book_id, Level::Read).await?;
    let path = format!("{}/{payee_id}", payees_path(book_id));
    let Some(mut payee) = caller.find(&path).await? else {
        return Err(fail(&format!("Payee with id {payee_id} not found")).into());
    };
    let last = caller
        .request(Method::GET, &format!("{path}/last-account"), None)
        .await?;
    if let Some(payee) = payee.as_object_mut() {
        payee.insert("lastAccountId".to_owned(), last["accountId"].clone());
    }
    Ok(ok(&payee))
}

/// The manifest checks the string length. Check for whitespace-only names
/// here so both tools report an input error before checking book access.
fn required_name(tool: &str, arguments: &Map<String, Value>) -> ToolResult<String> {
    let raw = arguments
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let name = normalize_name(raw);
    if name.is_empty() {
        return Err(invalid_arguments(tool, &["name: Name is required".to_owned()]).into());
    }
    Ok(name)
}

/// Unlike `POST /payees`, the tool does not return a payee that already
/// exists: it fails and names it. A name matches without letter case, so
/// "Ikea" after "IKEA" fails as an exact repeat does.
pub(super) async fn create(
    caller: &Caller,
    arguments: &Map<String, Value>,
) -> ToolResult<CallToolResult> {
    let book_id = integer(arguments, "bookId");
    let name = required_name("create_payee", arguments)?;
    let book = caller.book(book_id, Level::Write).await?;
    let access = write_access(&book)?;
    match create_exact(&caller.state().database, &access, &name) {
        Ok(Ok(payee)) => Ok(ok(&payee)),
        Ok(Err(existing)) => Err(fail(&format!(
            "A payee named \"{}\" already exists in this book",
            existing["name"].as_str().unwrap_or(&name)
        ))
        .into()),
        Err(cause) => Err(thrown(&cause.to_string()).into()),
    }
}

pub(super) async fn update(
    caller: &Caller,
    arguments: &Map<String, Value>,
) -> ToolResult<CallToolResult> {
    let book_id = integer(arguments, "bookId");
    let payee_id = integer(arguments, "payeeId");
    let name = required_name("update_payee", arguments)?;
    caller.book(book_id, Level::Write).await?;
    let payee = caller
        .request(
            Method::PATCH,
            &format!("{}/{payee_id}", payees_path(book_id)),
            Some(&json!({ "name": name })),
        )
        .await?;
    Ok(ok(&payee))
}

pub(super) async fn delete(
    caller: &Caller,
    arguments: &Map<String, Value>,
) -> ToolResult<CallToolResult> {
    let book_id = integer(arguments, "bookId");
    let payee_id = integer(arguments, "payeeId");
    caller.book(book_id, Level::Write).await?;
    caller
        .request(
            Method::DELETE,
            &format!("{}/{payee_id}", payees_path(book_id)),
            None,
        )
        .await?;
    Ok(ok(&json!({ "success": true, "payeeId": payee_id })))
}
