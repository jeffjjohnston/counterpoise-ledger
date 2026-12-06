//! The limits of the credential that a request signs in with (migration
//! 0024): the books it may reach, and whether it may only read.
//!
//! A session (the owner in the browser) has none. An API key and an OAuth
//! grant (an MCP client) can name their books and be read-only; with
//! neither set they reach what the user reaches, as before. The routes
//! check a book through `book_auth::authenticate_book` and the MCP tools
//! through `mcp::call::Caller::book`; both apply these limits after the
//! membership check. A book outside the list answers as a book the user is
//! not a member of, and a write with a read-only credential as a viewer's.
//!
//! The credential is found as `auth::principal_with` finds the user: a
//! valid session cookie first, then the bearer value. A bearer key that no
//! longer resolves gets limits that allow nothing, so a race with a revoke
//! cannot widen access.

use axum::http::{HeaderMap, StatusCode};
use ledger_db::store::{self, Sql, params};
use serde_json::Value;
use sha2::{Digest, Sha256};

use crate::{
    auth::{bearer_token, cookie_token, token_hash, valid_key_shape},
    error::{ApiError, error, internal_error},
    platform,
    state::AppState,
};

/// The most books that one credential can name.
const MAX_BOOKS: usize = 100;

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct Limits {
    /// The books the credential may reach; `None` for every book.
    books: Option<Vec<i32>>,
    read_only: bool,
}

impl Limits {
    pub(crate) fn allows_book(&self, book_id: i32) -> bool {
        self.books
            .as_ref()
            .is_none_or(|books| books.contains(&book_id))
    }

    pub(crate) fn read_only(&self) -> bool {
        self.read_only
    }

    /// True when the credential cannot do all that the user can, such as
    /// make a book.
    pub(crate) fn is_limited(&self) -> bool {
        self.books.is_some() || self.read_only
    }

    fn nothing() -> Self {
        Self {
            books: Some(Vec::new()),
            read_only: true,
        }
    }

    fn from_columns(book_ids: Option<String>, read_only: bool) -> Self {
        let books =
            book_ids.map(|text| serde_json::from_str::<Vec<i32>>(&text).unwrap_or_default());
        Self { books, read_only }
    }
}

/// The limits of the request's credential.
pub(crate) async fn limits_of(
    state: &AppState,
    headers: &HeaderMap,
) -> Result<Limits, store::Error> {
    let database = &*state.database;
    let now = platform::timestamp();
    if let Some(token) = cookie_token(headers) {
        let session: Option<i32> = database.query_optional(
            "SELECT user_id FROM sessions WHERE token_hash = ?1 AND expires_at > ?2",
            &params![token_hash(&token), now],
        )?;
        if session.is_some() {
            return Ok(Limits::default());
        }
    }
    let Some(bearer) = bearer_token(headers) else {
        return Ok(Limits::default());
    };
    if bearer.starts_with(crate::oauth::ACCESS_TOKEN_PREFIX) {
        let row: Option<(Option<String>, bool)> = database.query_optional(
            "SELECT g.book_ids, g.read_only
             FROM oauth_tokens t JOIN oauth_grants g ON g.id = t.grant_id
             WHERE t.token_hash = ?1 AND t.kind = 'access'",
            &params![token_hash(bearer)],
        )?;
        return Ok(row.map_or_else(Limits::nothing, |(books, read_only)| {
            Limits::from_columns(books, read_only)
        }));
    }
    if valid_key_shape(bearer) {
        let digest: crate::api_key_cache::KeyDigest = Sha256::digest(bearer.as_bytes()).into();
        // The sign-in check put the key in the cache. If the entry has gone
        // since (its 5 minutes ended, or a full cache was cleared), the key
        // is checked again, so that a valid key is not refused.
        let principal = match state.api_keys.verified(digest, database)? {
            Some(principal) => Some(principal),
            None => crate::auth::resolve_api_key(state, bearer, digest).await?,
        };
        let Some(principal) = principal else {
            return Ok(Limits::nothing());
        };
        let row: Option<(Option<String>, bool)> = database.query_optional(
            "SELECT book_ids, read_only FROM api_keys WHERE id = ?1",
            &params![principal.key_id],
        )?;
        return Ok(row.map_or_else(Limits::nothing, |(books, read_only)| {
            Limits::from_columns(books, read_only)
        }));
    }
    Ok(Limits::nothing())
}

/// Refuses a change that is not to a book (an issue report) with a
/// read-only credential. A book route checks this in `authenticate_book`.
pub(crate) async fn refuse_read_only(
    state: &AppState,
    headers: &HeaderMap,
    failure: &'static str,
) -> Result<(), ApiError> {
    let limits = limits_of(state, headers)
        .await
        .map_err(|cause| internal_error(cause, failure))?;
    if limits.read_only() {
        return Err(error(
            StatusCode::FORBIDDEN,
            crate::book_auth::READ_ONLY_CREDENTIAL,
        ));
    }
    Ok(())
}

/// The `book_ids` column of a new key or grant: `None` for every book, else
/// the JSON array of the named books, sorted, with no duplicates. Each book
/// must be one that `user_id` is a member of, and the list cannot be empty.
pub(crate) fn book_list(
    sql: &impl Sql,
    user_id: i32,
    ids: Option<Vec<i32>>,
    failure: &'static str,
) -> Result<Option<String>, ApiError> {
    let Some(mut ids) = ids else {
        return Ok(None);
    };
    ids.sort_unstable();
    ids.dedup();
    if ids.is_empty() || ids.len() > MAX_BOOKS {
        return Err(error(
            StatusCode::BAD_REQUEST,
            "bookIds must name 1 to 100 books, or be left out for every book",
        ));
    }
    let text = serde_json::to_string(&ids).expect("a list of integers is JSON");
    let members: i64 = sql
        .query_row(
            "SELECT COUNT(*) FROM book_members
             WHERE user_id = ?1 AND book_id IN (SELECT value FROM json_each(?2))",
            &params![user_id, &text],
        )
        .map_err(|cause| internal_error(cause, failure))?;
    if members != ids.len() as i64 {
        return Err(error(
            StatusCode::BAD_REQUEST,
            "bookIds names a book that you are not a member of",
        ));
    }
    Ok(Some(text))
}

/// `bookIds` of a JSON body that is not typed: absent or null for every
/// book, else an array of book IDs.
pub(crate) fn book_ids_field(body: &Value) -> Result<Option<Vec<i32>>, ApiError> {
    match body.get("bookIds") {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Array(items)) => items
            .iter()
            .map(|item| item.as_i64().and_then(|id| i32::try_from(id).ok()))
            .collect::<Option<Vec<_>>>()
            .map(Some)
            .ok_or_else(|| {
                error(
                    StatusCode::BAD_REQUEST,
                    "bookIds must be an array of book IDs",
                )
            }),
        Some(_) => Err(error(
            StatusCode::BAD_REQUEST,
            "bookIds must be an array of book IDs",
        )),
    }
}

/// The `bookIds` of a stored key or grant, for a response.
pub(crate) fn book_ids_json(column: Option<&str>) -> Value {
    column
        .and_then(|text| serde_json::from_str::<Value>(text).ok())
        .unwrap_or(Value::Null)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_book_list_and_read_only_limit_the_credential() {
        let all = Limits::default();
        assert!(all.allows_book(4) && !all.read_only() && !all.is_limited());
        let household = Limits::from_columns(Some("[2]".into()), true);
        assert!(household.allows_book(2));
        assert!(!household.allows_book(4));
        assert!(household.read_only() && household.is_limited());
        let nothing = Limits::nothing();
        assert!(!nothing.allows_book(2) && nothing.read_only());
    }
}
