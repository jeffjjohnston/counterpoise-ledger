//! The `Idempotency-Key` header of a `POST` (migration 0023).
//!
//! A native client that sends a create and loses the answer sends it again
//! with the same key. The first request claims the key before it runs, so a
//! second request that comes while the first runs gets 409 and creates
//! nothing. When the first request ends with 2xx, its status, content type
//! and body are stored, and a later request with the same key and the same
//! method, path and body gets them again, with `Idempotent-Replayed: true`.
//! The same key with another request gets 422. A request that does not end
//! with 2xx frees the key, so the client can send it again. A key is kept for
//! a day ([`prune`]).
//!
//! Only a `POST` to a book route (`/api/b/{bookId}/...`) takes part. The
//! middleware authenticates it as the routes do (`authenticate_book`, write
//! access) before it claims a key or answers from one: a session that ended,
//! a key that was revoked, or a member who lost write access gets no stored
//! answer, and the request goes on to the route, which refuses it. Write
//! access is not enough for each route: the route's own checks can ask for
//! the owner (a Plaid Hosted Link session). The middleware stores the
//! highest level that those checks accepted with the answer
//! (`book_auth::record_levels`, migration 0026), and a replay asks for that
//! level again. An owner who became an editor thus gets the route's own
//! refusal, not the stored answer. When either check fails for another cause
//! (a database error), the middleware answers with that error and does not
//! run the route, because the route's own check could pass and run the
//! request a second time. The key
//! belongs to the user that the authentication found, with the precedence of
//! `auth::principal` (the session cookie, then the bearer key). A request
//! without the header, a request that does not authenticate, and every
//! other method and path pass untouched.

use axum::{
    body::{Body, Bytes, to_bytes},
    extract::{Request, State},
    http::{HeaderValue, Method, StatusCode, header},
    middleware::Next,
    response::{IntoResponse, Response},
};
use chrono::{Duration, NaiveDateTime};
use ledger_db::{
    Database,
    store::{Sql, params},
};
use sha2::{Digest, Sha256};

use crate::{
    book_auth::{AccessLevel, authenticate_book, record_levels},
    error::{codes, error},
    state::AppState,
};

pub(crate) const HEADER: &str = "idempotency-key";
pub(crate) const REPLAYED: &str = "idempotent-replayed";
/// How long a key is kept.
const KEPT_FOR: Duration = Duration::hours(24);
/// How long a claim may wait for its answer: longer than the slowest book
/// route runs (a Tiingo fetch of 50 symbols, 8 at a time, 60 seconds each,
/// is under 7 minutes). A claim with no answer after this is abandoned (the
/// store failed, or the process stopped), and the next request with the key
/// runs. If the abandoned request had committed, that run is a second
/// create: the cost of a store that failed right after a commit. A handler
/// that still runs past it cannot write into the new claim: its writes
/// name its own claim's row.
const ABANDONED_AFTER: Duration = Duration::minutes(15);
/// The largest body that the middleware reads: the limit that the book
/// routes have anyway, axum's `DefaultBodyLimit` of 2 MiB
/// (`hosted::body_limit::BODY_BYTES` on the Worker).
const MAX_BODY: usize = 2 * 1024 * 1024;

/// The key: 1 to 255 visible ASCII characters.
fn key_of(request: &Request) -> Option<String> {
    let value = request.headers().get(HEADER)?.to_str().ok()?.trim();
    (!value.is_empty() && value.len() <= 255 && value.bytes().all(|byte| byte.is_ascii_graphic()))
        .then(|| value.to_owned())
}

/// The book of a book route, as the path writes it.
fn book_of(path: &str) -> Option<&str> {
    let rest = path.strip_prefix("/api/b/")?;
    let (book, rest) = rest.split_once('/')?;
    (!book.is_empty() && !rest.is_empty()).then_some(book)
}

/// A refusal passes to the route. Internal errors stop the request before
/// either a claim or a replay so a retry cannot bypass the key.
const CHECK_FAILURE: &str = "Failed to check the Idempotency-Key";

/// True when a book check refused the caller (no session or key, no access
/// to the book, too low a level), not when the check itself failed.
fn is_refusal(status: StatusCode) -> bool {
    matches!(
        status,
        StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN | StatusCode::NOT_FOUND
    )
}

fn request_hash(method: &Method, target: &str, body: &[u8]) -> String {
    let mut digest = Sha256::new();
    digest.update(method.as_str().as_bytes());
    digest.update([0]);
    digest.update(target.as_bytes());
    digest.update([0]);
    digest.update(body);
    hex::encode(digest.finalize())
}

type Stored = (
    String,
    Option<i64>,
    Option<String>,
    Option<Vec<u8>>,
    Option<String>,
    NaiveDateTime,
);

enum Claim {
    /// The key is ours: run the request. The ID of the claim's row fences
    /// the later writes, so that only this request can answer this claim.
    Claimed(i64),
    /// The answer of an earlier request with this key and this request, and
    /// the level that the route's checks accepted for it (`None` for a row
    /// from before migration 0026, or a route that checked no level).
    Replay(Response, Option<AccessLevel>),
    /// Another answer: 409 (still running) or 422 (another request).
    Refused(Response),
}

fn claim(
    database: &Database,
    scope: &str,
    key: &str,
    hash: &str,
) -> Result<Claim, ledger_db::store::Error> {
    let now = crate::platform::timestamp();
    // A key past its day is free again, whatever the prune job has done. So
    // is a claim that has had no answer for longer than any request runs:
    // its request ended without storing one (the store failed, or the
    // process stopped), and without this the key would answer 409 for a day.
    database.execute(
        "DELETE FROM idempotency_keys WHERE scope = ?1 AND idempotency_key = ?2
           AND (created_at < ?3 OR (status IS NULL AND created_at < ?4))",
        &params![scope, key, now - KEPT_FOR, now - ABANDONED_AFTER],
    )?;
    let claimed: Option<i64> = database.query_optional(
        "INSERT INTO idempotency_keys (scope, idempotency_key, request_hash, created_at)
         VALUES (?1, ?2, ?3, ?4) ON CONFLICT (scope, idempotency_key) DO NOTHING RETURNING id",
        &params![scope, key, hash, now],
    )?;
    if let Some(claim_id) = claimed {
        return Ok(Claim::Claimed(claim_id));
    }
    let Some((stored_hash, status, content_type, body, level, _)) = database
        .query_optional::<Stored>(
            "SELECT request_hash, status, content_type, body, access_level, created_at
         FROM idempotency_keys WHERE scope = ?1 AND idempotency_key = ?2",
            &params![scope, key],
        )?
    else {
        // Deleted between the insert and the read: a failed first request.
        return Ok(Claim::Refused(in_progress()));
    };
    if stored_hash != hash {
        return Ok(Claim::Refused(
            error(
                StatusCode::UNPROCESSABLE_ENTITY,
                "This Idempotency-Key was used for another request.",
            )
            .with_code(codes::IDEMPOTENCY_KEY_REUSED)
            .into_response(),
        ));
    }
    let Some(status) = status.and_then(|status| u16::try_from(status).ok()) else {
        return Ok(Claim::Refused(in_progress()));
    };
    let mut response = Response::new(Body::from(body.unwrap_or_default()));
    *response.status_mut() = StatusCode::from_u16(status).unwrap_or(StatusCode::OK);
    if let Some(content_type) = content_type.and_then(|value| HeaderValue::from_str(&value).ok()) {
        response
            .headers_mut()
            .insert(header::CONTENT_TYPE, content_type);
    }
    response
        .headers_mut()
        .insert(REPLAYED, HeaderValue::from_static("true"));
    // The CHECK of migration 0026 allows only the three names. Another value
    // asks for the highest level, not the lowest.
    let level = level.map(|name| AccessLevel::from_name(&name).unwrap_or(AccessLevel::Owner));
    Ok(Claim::Replay(response, level))
}

fn in_progress() -> Response {
    error(
        StatusCode::CONFLICT,
        "A request with this Idempotency-Key is still running. Try again in a moment.",
    )
    .with_code(codes::IDEMPOTENCY_IN_PROGRESS)
    .into_response()
}

/// The middleware. See the module documentation.
pub(crate) async fn layer(State(state): State<AppState>, request: Request, next: Next) -> Response {
    if request.method() != Method::POST {
        return next.run(request).await;
    }
    let Some(key) = key_of(&request) else {
        return next.run(request).await;
    };
    // Copies: the request itself is not `Sync`, so the future may not hold a
    // reference to it across the await.
    let (path, headers) = (request.uri().path().to_owned(), request.headers().clone());
    let Some(book) = book_of(&path) else {
        return next.run(request).await;
    };
    let scope =
        match authenticate_book(&state, &headers, book, AccessLevel::Write, CHECK_FAILURE).await {
            Ok(authenticated) => format!("user:{}", authenticated.user_id()),
            Err(failure) if is_refusal(failure.status()) => return next.run(request).await,
            Err(failure) => return failure.into_response(),
        };
    let database = state.database.clone();
    let (parts, body) = request.into_parts();
    let Ok(bytes) = to_bytes(body, MAX_BODY).await else {
        return error(
            StatusCode::PAYLOAD_TOO_LARGE,
            "The request body is too large.",
        )
        .into_response();
    };
    let target = parts
        .uri
        .path_and_query()
        .map_or_else(|| parts.uri.path().to_owned(), ToString::to_string);
    let hash = request_hash(&parts.method, &target, &bytes);
    let claim_id = match claim(&database, &scope, &key, &hash) {
        Ok(Claim::Claimed(claim_id)) => claim_id,
        Ok(Claim::Replay(response, level)) => {
            // The initial check proved write access. A route that accepted the
            // caller at a higher level (an owner-only route) needs that
            // level again now. When the check refuses the caller, the
            // request goes on to the route, which refuses it with its own
            // answer. The route's answer is not stored. Another failure of
            // the check (an internal error) is not a refusal: the route's
            // own check can pass, and then the request runs a second time.
            // Thus that error is the answer, and the route does not run.
            if let Some(level) = level.filter(|level| *level > AccessLevel::Write)
                && let Err(failure) =
                    authenticate_book(&state, &headers, book, level, CHECK_FAILURE).await
            {
                if is_refusal(failure.status()) {
                    return next
                        .run(Request::from_parts(parts, Body::from(bytes)))
                        .await;
                }
                return failure.into_response();
            }
            return response;
        }
        Ok(Claim::Refused(response)) => return response,
        Err(cause) => {
            return crate::error::internal_error(cause, "Failed to read the Idempotency-Key")
                .into_response();
        }
    };

    let (response, level) =
        record_levels(next.run(Request::from_parts(parts, Body::from(bytes)))).await;
    let (parts, body) = response.into_parts();
    let stored: Result<Bytes, _> = if parts.status.is_success() {
        to_bytes(body, usize::MAX).await
    } else {
        // Not stored: the client may try again with the same key.
        if let Err(cause) = database.execute(
            "DELETE FROM idempotency_keys WHERE id = ?1 AND status IS NULL",
            &params![claim_id],
        ) {
            tracing::warn!(error = %cause, "Could not free an Idempotency-Key");
        }
        return Response::from_parts(parts, body);
    };
    let bytes = match stored {
        Ok(bytes) => bytes,
        Err(cause) => {
            tracing::error!(error = %cause, "Could not read the answer to store for an Idempotency-Key");
            return StatusCode::INTERNAL_SERVER_ERROR.into_response();
        }
    };
    let content_type = parts
        .headers
        .get(header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .map(str::to_owned);
    if let Err(cause) = database.execute(
        "UPDATE idempotency_keys SET status = ?1, content_type = ?2, body = ?3, access_level = ?5
         WHERE id = ?4 AND status IS NULL",
        &params![
            i64::from(parts.status.as_u16()),
            content_type,
            bytes.to_vec(),
            claim_id,
            level.map(AccessLevel::as_str)
        ],
    ) {
        // The answer still goes out; a retry would then run again.
        tracing::warn!(error = %cause, "Could not store the answer of an Idempotency-Key");
    }
    Response::from_parts(parts, Body::from(bytes))
}

/// Deletes the keys older than a day. The prune job runs it.
pub(crate) fn prune(database: &Database) -> Result<u64, ledger_db::store::Error> {
    database.execute(
        "DELETE FROM idempotency_keys WHERE created_at < ?1",
        &params![crate::platform::timestamp() - KEPT_FOR],
    )
}

#[cfg(test)]
mod tests {
    //! The level of a replay, through a router of synthetic routes with the
    //! middleware on it.
    use super::{REPLAYED, layer};
    use crate::{
        book_auth::{AccessLevel, authenticate_book},
        error::ApiError,
        state::AppState,
    };
    use axum::{
        Json, Router,
        body::{Body, to_bytes},
        extract::{Path, State},
        http::{HeaderMap, Request, StatusCode},
        middleware::from_fn_with_state,
        routing::post,
    };
    use ledger_db::store::{Sql, params};
    use serde_json::{Value, json};
    use std::sync::atomic::{AtomicU64, Ordering};
    use tower::ServiceExt;

    /// Each run of a handler gives a new value, so a replay shows.
    static RUNS: AtomicU64 = AtomicU64::new(0);

    fn run_value() -> u64 {
        RUNS.fetch_add(1, Ordering::SeqCst)
    }

    /// An owner-only route with synthetic data: a link that only an owner
    /// may see.
    async fn owner_route(
        State(state): State<AppState>,
        Path(book): Path<String>,
        headers: HeaderMap,
    ) -> Result<Json<Value>, ApiError> {
        authenticate_book(&state, &headers, &book, AccessLevel::Owner, "Failed").await?;
        Ok(Json(
            json!({"hostedLinkUrl": format!("https://link.example.test/{}", run_value())}),
        ))
    }

    /// A route that authenticates with write access, then asks for the
    /// owner in memory, as a handler that calls `AuthenticatedBook::owner`.
    async fn owner_in_memory(
        State(state): State<AppState>,
        Path(book): Path<String>,
        headers: HeaderMap,
    ) -> Result<Json<Value>, ApiError> {
        let book = authenticate_book(&state, &headers, &book, AccessLevel::Write, "Failed").await?;
        book.owner()?;
        Ok(Json(json!({"secret": run_value()})))
    }

    /// The runs of `counted_owner_route`. It has its own counter, because the
    /// tests run in parallel.
    static COUNTED_RUNS: AtomicU64 = AtomicU64::new(0);

    /// An owner-only route that counts each run before its check. Thus a test
    /// sees that the route ran, also when its check failed.
    async fn counted_owner_route(
        State(state): State<AppState>,
        Path(book): Path<String>,
        headers: HeaderMap,
    ) -> Result<Json<Value>, ApiError> {
        let run = COUNTED_RUNS.fetch_add(1, Ordering::SeqCst);
        authenticate_book(&state, &headers, &book, AccessLevel::Owner, "Failed").await?;
        Ok(Json(
            json!({"hostedLinkUrl": format!("https://link.example.test/{run}")}),
        ))
    }

    /// An ordinary ledger create: write access.
    async fn write_route(
        State(state): State<AppState>,
        Path(book): Path<String>,
        headers: HeaderMap,
    ) -> Result<Json<Value>, ApiError> {
        authenticate_book(&state, &headers, &book, AccessLevel::Write, "Failed").await?;
        Ok(Json(json!({"id": run_value()})))
    }

    /// Book 7 has the owner 1 (the creator), the second owner 2 and the
    /// editor 3. The session token of each user is its name.
    fn app() -> (Router, AppState) {
        let state = AppState::in_memory();
        state
            .database
            .exec_batch(
                "INSERT INTO users (id, username, password_hash, created_at) VALUES
                   (1, 'owner', 'unused', '2026-12-01 00:00:00'),
                   (2, 'second', 'unused', '2026-12-01 00:00:00'),
                   (3, 'editor', 'unused', '2026-12-01 00:00:00');
                 INSERT INTO books (id, user_id, name, created_at, updated_at)
                   VALUES (7, 1, 'Shared', '2026-12-01 00:00:00', '2026-12-01 00:00:00');
                 INSERT INTO book_members (book_id, user_id, role, created_at) VALUES
                   (7, 2, 'owner', '2026-12-01 00:00:00'),
                   (7, 3, 'editor', '2026-12-01 00:00:00');",
            )
            .unwrap();
        for (token, user_id) in [("owner", 1), ("second", 2), ("editor", 3)] {
            use sha2::{Digest, Sha256};
            state
                .database
                .execute(
                    "INSERT INTO sessions (token_hash, user_id, expires_at, created_at)
                     VALUES (?1, ?2, ?3, '2026-12-01 00:00:00')",
                    &params![
                        hex::encode(Sha256::digest(token.as_bytes())),
                        user_id,
                        (chrono::Utc::now() + chrono::Duration::hours(1)).naive_utc()
                    ],
                )
                .unwrap();
        }
        let router = Router::new()
            .route("/api/b/{book}/owner", post(owner_route))
            .route("/api/b/{book}/owner-in-memory", post(owner_in_memory))
            .route("/api/b/{book}/write", post(write_route))
            .route("/api/b/{book}/counted-owner", post(counted_owner_route))
            .with_state(state.clone())
            .layer(from_fn_with_state(state.clone(), layer));
        (router, state)
    }

    struct Answer {
        status: StatusCode,
        replayed: bool,
        body: Value,
    }

    async fn send(router: &Router, path: &str, token: &str, key: Option<&str>) -> Answer {
        let mut request = Request::post(path)
            .header("cookie", format!("counterpoise_session={token}"))
            .header("content-type", "application/json");
        if let Some(key) = key {
            request = request.header("idempotency-key", key);
        }
        let response = router
            .clone()
            .oneshot(request.body(Body::from("{}")).unwrap())
            .await
            .unwrap();
        let status = response.status();
        let replayed = response.headers().get(REPLAYED).is_some();
        let bytes = to_bytes(response.into_body(), 1 << 20).await.unwrap();
        Answer {
            status,
            replayed,
            body: serde_json::from_slice(&bytes).unwrap(),
        }
    }

    fn execute(state: &AppState, sql: &str) {
        state.database.execute(sql, &[]).unwrap();
    }

    fn stored_level(state: &AppState, key: &str) -> Option<String> {
        state
            .database
            .query_row(
                "SELECT access_level FROM idempotency_keys WHERE idempotency_key = ?1",
                &params![key],
            )
            .unwrap()
    }

    #[tokio::test]
    async fn an_owner_only_answer_replays_only_to_an_owner() {
        let (router, state) = app();
        for path in ["/api/b/7/owner", "/api/b/7/owner-in-memory"] {
            let key = format!("key-{path}");
            let first = send(&router, path, "owner", Some(&key)).await;
            assert_eq!(first.status, StatusCode::OK, "{path}");
            assert!(!first.replayed);
            assert_eq!(stored_level(&state, &key).as_deref(), Some("owner"));

            // An owner gets the stored answer.
            let again = send(&router, path, "owner", Some(&key)).await;
            assert_eq!(again.status, StatusCode::OK);
            assert!(again.replayed);
            assert_eq!(again.body, first.body);

            // An owner who is now an editor gets the route's own refusal.
            execute(
                &state,
                "UPDATE book_members SET role = 'editor' WHERE book_id = 7 AND user_id = 1",
            );
            let refused = send(&router, path, "owner", Some(&key)).await;
            let route = send(&router, path, "owner", None).await;
            assert_eq!(refused.status, StatusCode::FORBIDDEN);
            assert!(!refused.replayed);
            assert_eq!(refused.body, json!({"error": "Only an owner can do this"}));
            assert_eq!((refused.status, refused.body), (route.status, route.body));

            // A user who left the book gets the route's 404.
            execute(
                &state,
                "DELETE FROM book_members WHERE book_id = 7 AND user_id = 1",
            );
            let gone = send(&router, path, "owner", Some(&key)).await;
            assert_eq!(gone.status, StatusCode::NOT_FOUND);
            assert!(!gone.replayed);
            assert_eq!(gone.body, json!({"error": "Book not found"}));

            // An owner again: the stored answer comes back.
            execute(
                &state,
                "INSERT INTO book_members (book_id, user_id, role, created_at)
                 VALUES (7, 1, 'owner', '2026-12-01 00:00:00')",
            );
            let restored = send(&router, path, "owner", Some(&key)).await;
            assert_eq!(restored.status, StatusCode::OK);
            assert!(restored.replayed);
            assert_eq!(restored.body, first.body);
        }
    }

    #[tokio::test]
    async fn a_write_answer_replays_to_an_editor() {
        let (router, state) = app();
        let first = send(&router, "/api/b/7/write", "editor", Some("create")).await;
        assert_eq!(first.status, StatusCode::OK);
        assert_eq!(stored_level(&state, "create").as_deref(), Some("write"));
        let again = send(&router, "/api/b/7/write", "editor", Some("create")).await;
        assert_eq!(again.status, StatusCode::OK);
        assert!(again.replayed);
        assert_eq!(again.body, first.body);
        // An owner who becomes an editor keeps the answer of a write.
        let owned = send(&router, "/api/b/7/write", "second", Some("create")).await;
        execute(
            &state,
            "UPDATE book_members SET role = 'editor' WHERE book_id = 7 AND user_id = 2",
        );
        let kept = send(&router, "/api/b/7/write", "second", Some("create")).await;
        assert!(kept.replayed);
        assert_eq!(kept.body, owned.body);
    }

    #[tokio::test]
    async fn an_internal_error_before_claim_stops_the_write() {
        let (router, state) = app();
        let path = "/api/b/7/write";
        state
            .database
            .exec_batch(
                "PRAGMA ignore_check_constraints = ON;
             UPDATE book_members SET role = 'unknown' WHERE book_id = 7 AND user_id = 3;",
            )
            .unwrap();
        let failed = send(&router, path, "editor", Some("create")).await;
        assert_eq!(failed.status, StatusCode::INTERNAL_SERVER_ERROR);
        // The route itself would give "Failed" if it ran.
        assert_eq!(
            failed.body,
            json!({"error": "Failed to check the Idempotency-Key"})
        );
        let keys: i64 = state
            .database
            .query_row("SELECT COUNT(*) FROM idempotency_keys", &[])
            .unwrap();
        assert_eq!(keys, 0);
        state
            .database
            .exec_batch(
                "PRAGMA ignore_check_constraints = OFF;
             UPDATE book_members SET role = 'editor' WHERE book_id = 7 AND user_id = 3;",
            )
            .unwrap();
        let first = send(&router, path, "editor", Some("create")).await;
        assert_eq!(first.status, StatusCode::OK);
        assert!(!first.replayed);
        let retry = send(&router, path, "editor", Some("create")).await;
        assert!(retry.replayed);
        assert_eq!(retry.body, first.body);
    }

    /// An internal error in the check before a replay is not a refusal. The
    /// middleware gives that error and does not run the route: the route's
    /// own check can pass, and then the request runs a second time.
    #[tokio::test]
    async fn an_internal_error_before_a_replay_does_not_run_the_route() {
        let (router, state) = app();
        let path = "/api/b/7/counted-owner";
        let first = send(&router, path, "owner", Some("link")).await;
        assert_eq!(first.status, StatusCode::OK);
        assert_eq!(stored_level(&state, "link").as_deref(), Some("owner"));
        let runs = COUNTED_RUNS.load(Ordering::SeqCst);

        // The claim of a replay gives the owner's member row a role that the
        // server does not know. The write check of the middleware ran before
        // the claim, so only the check before the replay fails (500).
        state
            .database
            .exec_batch(
                "PRAGMA ignore_check_constraints = ON;
                 CREATE TRIGGER break_role BEFORE INSERT ON idempotency_keys
                 WHEN EXISTS (SELECT 1 FROM idempotency_keys
                              WHERE scope = NEW.scope AND idempotency_key = NEW.idempotency_key)
                 BEGIN
                   UPDATE book_members SET role = 'unknown' WHERE book_id = 7 AND user_id = 1;
                 END;",
            )
            .unwrap();
        let failed = send(&router, path, "owner", Some("link")).await;
        assert_eq!(failed.status, StatusCode::INTERNAL_SERVER_ERROR);
        assert!(!failed.replayed);
        assert_eq!(
            failed.body,
            json!({"error": "Failed to check the Idempotency-Key"})
        );
        assert_eq!(
            COUNTED_RUNS.load(Ordering::SeqCst),
            runs,
            "the route must not run"
        );

        // The stored answer stays. When the check passes again, it replays.
        state
            .database
            .exec_batch(
                "DROP TRIGGER break_role;
                 PRAGMA ignore_check_constraints = OFF;
                 UPDATE book_members SET role = 'owner' WHERE book_id = 7 AND user_id = 1;",
            )
            .unwrap();
        let again = send(&router, path, "owner", Some("link")).await;
        assert_eq!(again.status, StatusCode::OK);
        assert!(again.replayed);
        assert_eq!(again.body, first.body);
        assert_eq!(COUNTED_RUNS.load(Ordering::SeqCst), runs);
    }

    /// A row from before migration 0026 has no level: write access is
    /// enough, as before.
    #[tokio::test]
    async fn a_row_without_a_level_needs_write_access() {
        let (router, state) = app();
        let first = send(&router, "/api/b/7/write", "editor", Some("old")).await;
        execute(&state, "UPDATE idempotency_keys SET access_level = NULL");
        let again = send(&router, "/api/b/7/write", "editor", Some("old")).await;
        assert!(again.replayed);
        assert_eq!(again.body, first.body);
    }
}
