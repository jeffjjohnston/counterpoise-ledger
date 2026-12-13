//! The weekly review tool: a read of the newest review. It cannot start a
//! review: that is a paid AI call, which the user starts in the app.

use axum::http::Method;
use rmcp::model::CallToolResult;
use serde_json::{Map, Value};

use crate::mcp::call::{Caller, Level, ToolResult, integer, ok, thrown};

pub(super) async fn get(
    caller: &Caller,
    arguments: &Map<String, Value>,
) -> ToolResult<CallToolResult> {
    let book_id = integer(arguments, "bookId");
    caller.book(book_id, Level::Read).await?;
    let mut review = caller
        .request(
            Method::GET,
            &format!("/api/b/{book_id}/weekly-review"),
            None,
        )
        .await?;
    // The notes come from their own route. Merge them beside the review.
    let notes = caller
        .request(
            Method::GET,
            &format!("/api/b/{book_id}/weekly-review/notes"),
            None,
        )
        .await?;
    let notes = notes
        .get("notes")
        .filter(|value| value.is_array())
        .ok_or_else(|| thrown("Invalid weekly review notes response"))?;
    let object = review
        .as_object_mut()
        .ok_or_else(|| thrown("Invalid weekly review response"))?;
    object.insert("notes".to_string(), notes.clone());
    Ok(ok(&review))
}
