//! `GET /api/auth/access-handoff`: gives a native client its Cloudflare Access
//! token.
//!
//! A native client opens this route in the system browser's sign-in sheet.
//! Access signs the user in before the request arrives, and forwards its
//! application token in `Cf-Access-Jwt-Assertion`. The route sends the browser
//! on to `counterpoise://access` with that token and the client's `state`. The
//! client then sends the token in the `cf-access-token` header, which Access
//! accepts in place of its cookie, until the Access session ends.
//!
//! A client that asks with `callback=https` gets an https callback instead:
//! `/api/auth/access-handoff/done` on this host, with the token and state in
//! the fragment. `ASWebAuthenticationSession`'s https callback takes that
//! navigation only for the app that the domain names in its
//! `apple-app-site-association` (`webcredentials`, from `APPLE_APP_IDS`), so
//! no other app on the device can claim it, as it can claim the
//! `counterpoise://` scheme. The fragment never goes to a server, so the token
//! is in no request line and no log, even when a browser loads the page.
//!
//! Only a server behind Access gets the header. The native server, and a
//! Worker request without the header, answer 404 as an unknown API path does.
//! The route never checks the token: it only hands back what Access forwarded,
//! to the one callback scheme, and Access checks the token on every later
//! request.

use axum::{
    extract::Query,
    http::{HeaderMap, HeaderValue, StatusCode, header},
    response::{IntoResponse, Response},
};
use std::collections::HashMap;

/// The client's callback. A fixed scheme: the route never redirects to a
/// target that the request names.
const CALLBACK: &str = "counterpoise://access";
/// The https callback on this host (`callback=https`).
pub(crate) const HTTPS_CALLBACK: &str = "/api/auth/access-handoff/done";
/// The variable that names the apps of `apple-app-site-association`: a comma
/// list of `TEAMID.bundle.id`.
const APP_IDS_VARIABLE: &str = "APPLE_APP_IDS";
/// The header in which Access forwards its application token.
const ASSERTION: &str = "cf-access-jwt-assertion";
/// An Access token is a few kilobytes at most.
const MAX_TOKEN: usize = 8192;

pub(crate) async fn access_handoff(
    Query(query): Query<HashMap<String, String>>,
    headers: HeaderMap,
) -> Response {
    if cfg!(feature = "native") {
        return StatusCode::NOT_FOUND.into_response();
    }
    let assertion = headers.get(ASSERTION).and_then(|value| value.to_str().ok());
    let https = query.get("callback").map(String::as_str) == Some("https");
    match location(assertion, query.get("state").map(String::as_str), https) {
        Ok(location) => {
            let mut response = StatusCode::SEE_OTHER.into_response();
            let headers = response.headers_mut();
            headers.insert(
                header::LOCATION,
                HeaderValue::from_str(&location).expect("a checked location"),
            );
            headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
            // The security layer's `same-origin` Referrer-Policy keeps this
            // URL out of the Referer of any later request.
            response
        }
        Err(Refusal::NoAccess) => StatusCode::NOT_FOUND.into_response(),
        Err(Refusal::State) => {
            crate::error::error(StatusCode::BAD_REQUEST, "Invalid state").into_response()
        }
    }
}

#[derive(Debug, PartialEq, Eq)]
enum Refusal {
    /// No Access token: the request did not come through Access.
    NoAccess,
    /// The client's `state` is missing or malformed.
    State,
}

/// The callback URL for this token and state. Both are checked to hold only
/// URL-safe characters, so neither needs encoding.
fn location(assertion: Option<&str>, state: Option<&str>, https: bool) -> Result<String, Refusal> {
    let token = assertion
        .filter(|token| is_jwt(token))
        .ok_or(Refusal::NoAccess)?;
    let state = state
        .filter(|state| (16..=128).contains(&state.len()) && state.bytes().all(is_base64url))
        .ok_or(Refusal::State)?;
    Ok(if https {
        format!("{HTTPS_CALLBACK}#token={token}&state={state}")
    } else {
        format!("{CALLBACK}?token={token}&state={state}")
    })
}

/// `GET /api/auth/access-handoff/done`: the https callback. The app's
/// authentication session takes the navigation before it loads. A browser
/// that loads it all the same gets a page that says to go back to the app;
/// the token stays in the fragment, which the page does not read.
pub(crate) async fn access_handoff_done() -> Response {
    let mut response = (
        StatusCode::OK,
        [(header::CONTENT_TYPE, "text/html; charset=utf-8")],
        "<!doctype html><meta charset=\"utf-8\"><title>Counterpoise</title>\
         <p>Sign-in is complete. Return to the Counterpoise app.</p>",
    )
        .into_response();
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response
}

/// `GET /.well-known/apple-app-site-association`: the apps that may take the
/// https callback, from `APPLE_APP_IDS`. Without the variable, 404.
pub(crate) async fn apple_app_site_association() -> Response {
    match association(ledger_db::env::var(APP_IDS_VARIABLE).ok().as_deref()) {
        Some(body) => (
            StatusCode::OK,
            [(header::CONTENT_TYPE, "application/json")],
            body.to_string(),
        )
            .into_response(),
        None => StatusCode::NOT_FOUND.into_response(),
    }
}

/// The document for a comma list of app IDs (`TEAMID.bundle.id`), or None
/// when the list holds none. An entry that is not an app ID is left out.
fn association(app_ids: Option<&str>) -> Option<serde_json::Value> {
    let apps: Vec<&str> = app_ids?
        .split(',')
        .map(str::trim)
        .filter(|id| {
            id.split_once('.').is_some_and(|(team, bundle)| {
                team.len() == 10
                    && team
                        .bytes()
                        .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit())
                    && !bundle.is_empty()
                    && bundle
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-')
            })
        })
        .collect();
    (!apps.is_empty()).then(|| serde_json::json!({ "webcredentials": { "apps": apps } }))
}

/// Three non-empty base64url segments, as a JWT has.
fn is_jwt(token: &str) -> bool {
    token.len() <= MAX_TOKEN
        && token.split('.').count() == 3
        && token
            .split('.')
            .all(|part| !part.is_empty() && part.bytes().all(is_base64url))
}

fn is_base64url(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_'
}

#[cfg(test)]
mod tests {
    use super::*;

    const TOKEN: &str = "header.payload.signature";
    const STATE: &str = "aB3-_xYz0123456789";

    #[test]
    fn hands_the_token_and_state_to_the_callback() {
        assert_eq!(
            location(Some(TOKEN), Some(STATE), false),
            Ok(format!("counterpoise://access?token={TOKEN}&state={STATE}"))
        );
    }

    #[test]
    fn hands_them_in_the_fragment_of_the_https_callback() {
        assert_eq!(
            location(Some(TOKEN), Some(STATE), true),
            Ok(format!(
                "/api/auth/access-handoff/done#token={TOKEN}&state={STATE}"
            ))
        );
    }

    #[test]
    fn lists_only_well_formed_app_ids() {
        assert_eq!(association(None), None);
        assert_eq!(association(Some(" , nope")), None);
        assert_eq!(
            association(Some(
                "ABCDE12345.com.example.ios, ABCDE12345.com.example.mac,bad id"
            )),
            Some(serde_json::json!({ "webcredentials": { "apps": [
                "ABCDE12345.com.example.ios",
                "ABCDE12345.com.example.mac",
            ] } }))
        );
    }

    #[test]
    fn needs_a_token_shaped_like_a_jwt() {
        for token in [
            None,
            Some(""),
            Some("a.b"),
            Some("a..c"),
            Some("a.b.c d"),
            Some("a.b.c&x=y"),
        ] {
            assert_eq!(
                location(token, Some(STATE), false),
                Err(Refusal::NoAccess),
                "{token:?}"
            );
        }
        let long = format!("{}.b.c", "a".repeat(MAX_TOKEN));
        assert_eq!(
            location(Some(&long), Some(STATE), false),
            Err(Refusal::NoAccess)
        );
    }

    #[test]
    fn needs_a_url_safe_state_of_16_to_128_characters() {
        let long = "a".repeat(129);
        for state in [
            None,
            Some("short"),
            Some(long.as_str()),
            Some("0123456789abcdef&evil=1"),
        ] {
            assert_eq!(
                location(Some(TOKEN), state, false),
                Err(Refusal::State),
                "{state:?}"
            );
        }
        assert!(location(Some(TOKEN), Some(&"a".repeat(128)), false).is_ok());
    }
}
