#[cfg(test)]
mod tests {
    use super::{AccessLevel, BookRole, denial};
    use axum::{body::to_bytes, http::StatusCode, response::IntoResponse};

    #[test]
    fn roles_match_the_node_access_matrix() {
        for role in [BookRole::Owner, BookRole::Editor, BookRole::Viewer] {
            assert!(role.satisfies(AccessLevel::Read));
        }
        assert!(BookRole::Owner.satisfies(AccessLevel::Write));
        assert!(BookRole::Editor.satisfies(AccessLevel::Write));
        assert!(!BookRole::Viewer.satisfies(AccessLevel::Write));
        assert!(BookRole::Owner.satisfies(AccessLevel::Owner));
        assert!(!BookRole::Editor.satisfies(AccessLevel::Owner));
        assert!(!BookRole::Viewer.satisfies(AccessLevel::Owner));
        assert_eq!(AccessLevel::default(), AccessLevel::Write);
    }

    #[tokio::test]
    async fn denial_bodies_match_node() {
        for (role, level, status, body) in [
            (
                None,
                AccessLevel::Read,
                StatusCode::NOT_FOUND,
                r#"{"error":"Book not found"}"#,
            ),
            (
                Some(BookRole::Viewer),
                AccessLevel::Write,
                StatusCode::FORBIDDEN,
                r#"{"error":"You have read-only access to this book"}"#,
            ),
            (
                Some(BookRole::Editor),
                AccessLevel::Owner,
                StatusCode::FORBIDDEN,
                r#"{"error":"Only an owner can do this"}"#,
            ),
        ] {
            let response = denial(role, level).into_response();
            assert_eq!(response.status(), status);
            assert_eq!(
                to_bytes(response.into_body(), 1024).await.unwrap().as_ref(),
                body.as_bytes()
            );
        }
    }
}
use crate::{
    auth::session_user,
    error::{ApiError, error, internal_error},
    state::AppState,
    validation::{database_integer, parse_int_prefix},
};
use axum::http::{HeaderMap, StatusCode};
use ledger_db::{
    Sql,
    store::{self, params},
};

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum BookRole {
    Owner,
    Editor,
    Viewer,
}

impl BookRole {
    fn from_database(value: &str) -> Option<Self> {
        match value {
            "owner" => Some(Self::Owner),
            "editor" => Some(Self::Editor),
            "viewer" => Some(Self::Viewer),
            _ => None,
        }
    }

    pub(crate) fn satisfies(self, level: AccessLevel) -> bool {
        match level {
            AccessLevel::Read => true,
            AccessLevel::Write => self != Self::Viewer,
            AccessLevel::Owner => self == Self::Owner,
        }
    }
}

// Write is the safe default, as in authenticateBookRequest. A GET route must
// explicitly ask for Read; owner-only operations explicitly ask for Owner.
// The order of the variants is the order of the levels: Owner is the highest.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq, PartialOrd, Ord)]
pub(crate) enum AccessLevel {
    Read,
    #[default]
    Write,
    Owner,
}

impl AccessLevel {
    /// The name in `idempotency_keys.access_level`.
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::Read => "read",
            Self::Write => "write",
            Self::Owner => "owner",
        }
    }

    pub(crate) fn from_name(name: &str) -> Option<Self> {
        match name {
            "read" => Some(Self::Read),
            "write" => Some(Self::Write),
            "owner" => Some(Self::Owner),
            _ => None,
        }
    }
}

tokio::task_local! {
    /// The highest level that a book check accepted while a request ran.
    /// Only `record_levels` sets it: the Idempotency-Key middleware stores
    /// the level with the answer, and asks for it again before a replay.
    ///
    /// A task-local needs no tokio runtime (see `mcp::call::TOOL_CALL`), so
    /// it holds on Workers too.
    static ACCEPTED_LEVEL: std::cell::Cell<Option<AccessLevel>>;
}

/// Notes that a book check accepted the caller at `level`. Each check that
/// accepts a caller calls it: `authenticate_book_membership`, the in-memory
/// checks of `AuthenticatedBook`, and the MCP gate. Outside
/// `record_levels` it does nothing.
pub(crate) fn note_accepted(level: AccessLevel) {
    let _ = ACCEPTED_LEVEL.try_with(|accepted| {
        accepted.set(Some(
            accepted.get().map_or(level, |earlier| earlier.max(level)),
        ));
    });
}

/// Runs `future` and gives its output with the highest level that a book
/// check accepted while it ran, or `None` when no check ran.
pub(crate) async fn record_levels<F: std::future::Future>(
    future: F,
) -> (F::Output, Option<AccessLevel>) {
    ACCEPTED_LEVEL
        .scope(std::cell::Cell::new(None), async {
            let output = future.await;
            (output, ACCEPTED_LEVEL.with(std::cell::Cell::get))
        })
        .await
}

pub(crate) fn denial(role: Option<BookRole>, level: AccessLevel) -> ApiError {
    match role {
        None => error(StatusCode::NOT_FOUND, "Book not found"),
        Some(_) if level == AccessLevel::Owner => {
            error(StatusCode::FORBIDDEN, "Only an owner can do this")
        }
        Some(_) => error(
            StatusCode::FORBIDDEN,
            "You have read-only access to this book",
        ),
    }
}

/// `parseInt(raw, 10)` with the NaN check of `authenticateBookRequest`. A
/// value outside the int4 range passes this check. The caller converts it
/// with `database_integer`, because in Node PostgreSQL rejects it and the
/// route returns its 500 message.
pub(crate) fn parse_book_id(raw: &str) -> Result<i64, ApiError> {
    parse_int_prefix(raw).ok_or_else(|| error(StatusCode::BAD_REQUEST, "Invalid book ID"))
}

pub(crate) async fn authenticate_book(
    state: &AppState,
    headers: &HeaderMap,
    raw_book_id: &str,
    level: AccessLevel,
    failure_message: &'static str,
) -> Result<AuthenticatedBook, ApiError> {
    let user_id = session_user(state, headers, failure_message).await?;
    let book_id = database_integer(parse_book_id(raw_book_id)?, failure_message)?;
    let book =
        authenticate_book_membership(state, user_id, book_id, level, failure_message).await?;
    check_credential_limits(state, headers, book_id, level, failure_message).await?;
    Ok(book)
}

/// Refuses a book that the request's API key or MCP connection may not
/// reach, and a write with one that may only read (credential_limits.rs).
/// Every route that checks a book's membership with the user's ID calls it.
pub(crate) async fn check_credential_limits(
    state: &AppState,
    headers: &HeaderMap,
    book_id: i32,
    level: AccessLevel,
    failure_message: &'static str,
) -> Result<(), ApiError> {
    let limits = crate::credential_limits::limits_of(state, headers)
        .await
        .map_err(|cause| internal_error(cause, failure_message))?;
    if !limits.allows_book(book_id) {
        return Err(denial(None, level));
    }
    if limits.read_only() && level != AccessLevel::Read {
        return Err(error(StatusCode::FORBIDDEN, READ_ONLY_CREDENTIAL));
    }
    Ok(())
}

/// The refusal of a write with a read-only API key or MCP connection.
pub(crate) const READ_ONLY_CREDENTIAL: &str = "This key or connection can only read";

pub(crate) async fn authenticate_book_membership(
    state: &AppState,
    user_id: i32,
    book_id: i32,
    level: AccessLevel,
    failure_message: &'static str,
) -> Result<AuthenticatedBook, ApiError> {
    let membership: Option<String> = state
        .database
        .query_optional(
            "SELECT bm.role FROM books b JOIN book_members bm ON bm.book_id = b.id
         WHERE b.id = ?1 AND bm.user_id = ?2",
            &params![book_id, user_id],
        )
        .map_err(|cause| internal_error(cause, failure_message))?;
    let role = match membership {
        None => None,
        Some(role) => Some(
            BookRole::from_database(&role)
                .ok_or_else(|| error(StatusCode::INTERNAL_SERVER_ERROR, failure_message))?,
        ),
    };
    match role {
        Some(role) if role.satisfies(level) => {
            note_accepted(level);
            Ok(AuthenticatedBook {
                book_id,
                user_id,
                role,
            })
        }
        _ => Err(denial(role, level)),
    }
}

/// The member row of a user in a book, with no level check.
pub(crate) enum Membership {
    /// The user is not a member of the book.
    None,
    /// A stored role that this server does not know.
    UnknownRole(String),
    Member(AuthenticatedBook),
}

/// The membership of `user_id` in `book_id`. The MCP gate
/// (`mcp::call::Caller::book`) uses this and then checks the level itself,
/// because its refusals are tool errors, not HTTP responses.
pub(crate) fn book_membership(
    sql: &impl Sql,
    user_id: i32,
    book_id: i32,
) -> Result<Membership, store::Error> {
    let role: Option<String> = sql.query_optional(
        "SELECT role FROM book_members WHERE book_id = ?1 AND user_id = ?2",
        &params![book_id, user_id],
    )?;
    Ok(match role {
        None => Membership::None,
        Some(role) => match BookRole::from_database(&role) {
            Some(role) => Membership::Member(AuthenticatedBook {
                book_id,
                user_id,
                role,
            }),
            None => Membership::UnknownRole(role),
        },
    })
}

/// Carries the identity and role a write handler needs for auditing
/// without a second authentication query.
///
/// The fields are private. Only this module makes the value, so a value
/// is proof that `authenticate_book` or `book_membership` found the caller
/// as a member of this book with this role.
#[derive(Debug)]
pub(crate) struct AuthenticatedBook {
    book_id: i32,
    user_id: i32,
    role: BookRole,
}

impl AuthenticatedBook {
    pub(crate) fn book_id(&self) -> i32 {
        self.book_id
    }

    pub(crate) fn user_id(&self) -> i32 {
        self.user_id
    }

    pub(crate) fn role(&self) -> BookRole {
        self.role
    }

    /// A test value that `authenticate_book` did not make.
    #[cfg(test)]
    pub(crate) fn unchecked(book_id: i32, user_id: i32, role: BookRole) -> Self {
        Self {
            book_id,
            user_id,
            role,
        }
    }
}
