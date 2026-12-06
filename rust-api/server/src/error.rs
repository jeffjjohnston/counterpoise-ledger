use axum::{
    Json,
    http::StatusCode,
    response::{IntoResponse, Response},
};
use serde_json::{Value, json};
use std::borrow::Cow;

#[derive(Debug)]
pub(crate) struct ApiError {
    status: StatusCode,
    message: Cow<'static, str>,
    /// A stable name for an error that a client must tell apart from others
    /// of the same status ([`codes`]). Most errors have none: the status and
    /// the message are enough.
    code: Option<&'static str>,
}

/// The values of `code` in an error body (`ApiError` in the contract). A
/// client treats a value it does not know as no code.
pub(crate) mod codes {
    /// 409: the row changed after the client loaded it (`expectedUpdatedAt`).
    pub(crate) const STALE_WRITE: &str = "stale_write";
    /// 410: the delta cursor is not usable; download in full again.
    pub(crate) const RESYNC_REQUIRED: &str = "resync_required";
    /// 426: the client's contract is below the server's minimum.
    pub(crate) const CLIENT_TOO_OLD: &str = "client_too_old";
    /// 409: a request with the same Idempotency-Key is still running.
    pub(crate) const IDEMPOTENCY_IN_PROGRESS: &str = "idempotency_in_progress";
    /// 422: the Idempotency-Key was used for another request.
    pub(crate) const IDEMPOTENCY_KEY_REUSED: &str = "idempotency_key_reused";
}

impl ApiError {
    pub(crate) fn status(&self) -> StatusCode {
        self.status
    }

    pub(crate) fn message(&self) -> &str {
        &self.message
    }

    /// The error with a stable `code` in its body.
    pub(crate) fn with_code(mut self, code: &'static str) -> Self {
        self.code = Some(code);
        self
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let body = match self.code {
            Some(code) => json!({ "error": self.message, "code": code }),
            None => json!({ "error": self.message }),
        };
        (self.status, Json(body)).into_response()
    }
}

pub(crate) type ApiResult = Result<Json<Value>, ApiError>;

pub(crate) fn error(status: StatusCode, message: &'static str) -> ApiError {
    ApiError {
        status,
        message: Cow::Borrowed(message),
        code: None,
    }
}

/// A message built from the request, such as a zod "expected X, received Y"
/// issue. Use `error` for a fixed message.
pub(crate) fn error_owned(status: StatusCode, message: String) -> ApiError {
    ApiError {
        status,
        message: Cow::Owned(message),
        code: None,
    }
}

pub(crate) fn internal_error(cause: impl std::fmt::Display, message: &'static str) -> ApiError {
    tracing::error!(error = %cause, "Rust API database request failed");
    error(StatusCode::INTERNAL_SERVER_ERROR, message)
}

#[cfg(test)]
mod tests {
    use axum::{body::to_bytes, response::IntoResponse};

    use super::{StatusCode, error};

    #[tokio::test]
    async fn error_body_matches_next_handler_shape() {
        let response = error(StatusCode::NOT_FOUND, "Book not found").into_response();
        assert_eq!(response.status(), StatusCode::NOT_FOUND);
        let body = to_bytes(response.into_body(), 1024).await.expect("body");
        assert_eq!(body.as_ref(), br#"{"error":"Book not found"}"#);
    }

    #[tokio::test]
    async fn a_code_goes_after_the_message() {
        let response = error(StatusCode::CONFLICT, "Changed")
            .with_code(super::codes::STALE_WRITE)
            .into_response();
        let body = to_bytes(response.into_body(), 1024).await.expect("body");
        assert_eq!(
            body.as_ref(),
            br#"{"error":"Changed","code":"stale_write"}"#
        );
    }
}
