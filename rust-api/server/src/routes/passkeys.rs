//! Passkey sign-in for the iOS app (WebAuthn, with webauthn-rs).
//!
//! A passkey takes the place of the password step only. After a passkey
//! sign-in the app has the same cookie session as after `POST
//! /api/auth/login`, and mints its API key as before.
//!
//! `COUNTERPOISE_PASSKEY_RP_ID` turns the routes on. It is the relying party
//! ID, the domain that the app's associated domains name (for example
//! `books.example.com`), and the expected origin is
//! `https://<rp-id>`. The server can have another host: the RP ID is not
//! compared with the request. Without the setting each route answers 404.
//!
//! A ceremony has two requests. The options request stores the state in
//! `passkey_challenges` for 5 minutes; the finish request finds the row by
//! the challenge in the client data of the credential, and deletes it, so a
//! challenge is used once. The state is in the database and not in memory
//! because a Durable Object can be evicted between the two requests.

use crate::{
    client_ip, platform,
    rate_limit::{Keys, Scope},
    routes::auth::{Proof, cookie_session, create_session, db_error, fail, iso_timestamp},
    state::AppState,
    validation::parse_json_body,
};
use axum::{
    body::Bytes,
    extract::{Path, State},
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use chrono::{Duration, NaiveDateTime};
use ledger_db::{Sql, store::params};
use serde::de::DeserializeOwned;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::sync::Arc;
use webauthn_rs::prelude::{
    DiscoverableAuthentication, Passkey, PasskeyRegistration, PublicKeyCredential,
    RegisterPublicKeyCredential, Url, Uuid, Webauthn, WebauthnBuilder,
};

const RP_ID_VARIABLE: &str = "COUNTERPOISE_PASSKEY_RP_ID";
/// How long a challenge is good for.
const CHALLENGE_SECONDS: i64 = 5 * 60;
/// The sign-in challenges that may wait at one time, from one client and in
/// all. The options request needs no sign-in, so without a cap a client
/// could fill the table; with only the cap for all, one client could use it
/// up and stop every other sign-in.
const MAX_SIGN_IN_CHALLENGES_PER_CLIENT: i64 = 10;
const MAX_SIGN_IN_CHALLENGES: i64 = 1000;
const MAX_NAME_CHARS: usize = 100;
const DEFAULT_NAME: &str = "Passkey";

/// The relying party of `COUNTERPOISE_PASSKEY_RP_ID`: `None` when the
/// setting is empty or not set. A value that is not a domain is an error,
/// which stops the native server at start.
pub(crate) fn from_env() -> Result<Option<Webauthn>, String> {
    match ledger_db::env::var(RP_ID_VARIABLE) {
        Ok(value) if !value.trim().is_empty() => relying_party(value.trim()).map(Some),
        _ => Ok(None),
    }
}

fn relying_party(rp_id: &str) -> Result<Webauthn, String> {
    let invalid = |reason: &str| {
        format!(
            "{RP_ID_VARIABLE} must be a domain, such as books.example.com, with no scheme, \
             port or path: {reason}"
        )
    };
    let origin =
        Url::parse(&format!("https://{rp_id}")).map_err(|_| invalid("it is not a domain"))?;
    if origin.host_str() != Some(rp_id) || origin.port().is_some() || origin.path() != "/" {
        return Err(invalid("it is not a domain"));
    }
    WebauthnBuilder::new(rp_id, &origin)
        .and_then(|builder| {
            builder
                .rp_name("Counterpoise")
                .timeout(std::time::Duration::from_secs(
                    CHALLENGE_SECONDS.unsigned_abs(),
                ))
                .build()
        })
        .map_err(|cause| invalid(&cause.to_string()))
}

/// The relying party, or the 404 of a server with passkeys off.
#[allow(clippy::result_large_err)]
fn relying(state: &AppState) -> Result<Arc<Webauthn>, Response> {
    state
        .passkeys
        .clone()
        .ok_or_else(|| fail(StatusCode::NOT_FOUND, "Passkeys are off"))
}

fn internal(failure: &'static str) -> Response {
    crate::error::error(StatusCode::INTERNAL_SERVER_ERROR, failure).into_response()
}

fn to_json(value: &impl serde::Serialize, failure: &'static str) -> Result<Value, Response> {
    serde_json::to_value(value).map_err(|cause| {
        tracing::error!(error = %cause, "Could not serialize passkey data");
        internal(failure)
    })
}

/// The challenge of an options response, as the client data names it.
fn challenge_of(options: &Value) -> Option<String> {
    options["publicKey"]["challenge"]
        .as_str()
        .map(|text| text.trim_end_matches('=').to_owned())
}

/// The challenge in the client data of a credential, base64url without
/// padding, or `None` when the client data is not JSON with a challenge.
fn client_challenge(client_data_json: &[u8]) -> Option<String> {
    let data: Value = serde_json::from_slice(client_data_json).ok()?;
    let text = data.get("challenge")?.as_str()?.trim_end_matches('=');
    // Decode and encode again, so that the text is in the stored form.
    let bytes = URL_SAFE_NO_PAD.decode(text).ok()?;
    Some(URL_SAFE_NO_PAD.encode(bytes))
}

/// A request body as a WebAuthn type, or 400.
#[allow(clippy::result_large_err)]
fn credential_body<T: DeserializeOwned>(body: &Bytes) -> Result<T, Response> {
    let value = parse_json_body(body).map_err(IntoResponse::into_response)?;
    if !value.is_object() {
        return Err(fail(
            StatusCode::BAD_REQUEST,
            "The request body must be a JSON object",
        ));
    }
    serde_json::from_value(value)
        .map_err(|_| fail(StatusCode::BAD_REQUEST, "Invalid passkey credential"))
}

/// Deletes the expired challenges, then stores one.
#[allow(clippy::too_many_arguments)]
fn store_challenge(
    state: &AppState,
    challenge: &str,
    kind: &str,
    user_id: Option<i32>,
    user_handle: Option<&str>,
    name: Option<&str>,
    client_key: Option<&str>,
    ceremony: &Value,
) -> Result<(), ledger_db::store::Error> {
    let now = platform::timestamp();
    state.database.execute(
        "DELETE FROM passkey_challenges WHERE expires_at <= ?1",
        &params![now],
    )?;
    state.database.execute(
        "INSERT INTO passkey_challenges
           (challenge, kind, user_id, user_handle, name, client_key, state, expires_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        &params![
            challenge,
            kind,
            user_id,
            user_handle,
            name,
            client_key,
            ceremony.to_string(),
            now + Duration::seconds(CHALLENGE_SECONDS)
        ],
    )?;
    Ok(())
}

type Taken = (Option<i32>, Option<String>, Option<String>, String);

/// Takes the live challenge of a finish request: deletes it and gives its
/// user, handle, name and state. `None` when there is none: a wrong or
/// used challenge, or one that expired.
fn take_challenge(
    state: &AppState,
    challenge: &str,
    kind: &str,
) -> Result<Option<Taken>, ledger_db::store::Error> {
    state.database.query_optional(
        "DELETE FROM passkey_challenges
         WHERE challenge = ?1 AND kind = ?2 AND expires_at > ?3
         RETURNING user_id, user_handle, name, state",
        &params![challenge, kind, platform::timestamp()],
    )
}

/// The user of the cookie session, or the 401 of a request without one. A
/// bearer key does not count: a key must not add a way to sign in.
async fn session_user(
    state: &AppState,
    headers: &HeaderMap,
    failure: &'static str,
) -> Result<i32, Response> {
    match cookie_session(state, headers).await {
        Ok(Some((user_id, _))) => Ok(user_id),
        Ok(None) => Err(fail(StatusCode::UNAUTHORIZED, "Not authenticated")),
        Err(cause) => Err(db_error(cause, failure).into_response()),
    }
}

fn registration_name(body: &Bytes) -> Result<String, Response> {
    if body.iter().all(u8::is_ascii_whitespace) {
        return Ok(DEFAULT_NAME.to_owned());
    }
    let value = parse_json_body(body).map_err(IntoResponse::into_response)?;
    let Some(object) = value.as_object() else {
        return Err(fail(
            StatusCode::BAD_REQUEST,
            "The request body must be a JSON object",
        ));
    };
    match object.get("name") {
        None | Some(Value::Null) => Ok(DEFAULT_NAME.to_owned()),
        Some(Value::String(text)) => {
            let name = text.trim();
            if name.is_empty() {
                Err(fail(StatusCode::BAD_REQUEST, "name: must not be blank"))
            } else if name.chars().count() > MAX_NAME_CHARS {
                Err(fail(
                    StatusCode::BAD_REQUEST,
                    "name: must be 100 characters or fewer",
                ))
            } else {
                Ok(name.to_owned())
            }
        }
        Some(_) => Err(fail(StatusCode::BAD_REQUEST, "name: must be a string")),
    }
}

/// A new WebAuthn user handle: a random version 4 UUID.
fn new_user_handle() -> Result<Uuid, getrandom::Error> {
    let mut bytes = [0; 16];
    platform::random(&mut bytes)?;
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    Ok(Uuid::from_bytes(bytes))
}

/// `POST /api/auth/passkeys/registration/options`: the options for a new
/// passkey of the signed-in user. The body may name the passkey.
pub(crate) async fn registration_options(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    const FAILURE: &str = "Failed to start passkey registration";
    let webauthn = match relying(&state) {
        Ok(webauthn) => webauthn,
        Err(response) => return response,
    };
    let user_id = match session_user(&state, &headers, FAILURE).await {
        Ok(user_id) => user_id,
        Err(response) => return response,
    };
    let name = match registration_name(&body) {
        Ok(name) => name,
        Err(response) => return response,
    };
    let username: Option<String> = match state.database.query_optional(
        "SELECT username FROM users WHERE id = ?1",
        &params![user_id],
    ) {
        Ok(username) => username,
        Err(cause) => return db_error(cause, FAILURE).into_response(),
    };
    let Some(username) = username else {
        return fail(StatusCode::UNAUTHORIZED, "Not authenticated");
    };
    let existing: Vec<(String, String)> = match state.database.query(
        "SELECT credential_id, user_handle FROM passkeys WHERE user_id = ?1 ORDER BY id",
        &params![user_id],
    ) {
        Ok(rows) => rows,
        Err(cause) => return db_error(cause, FAILURE).into_response(),
    };
    // All the passkeys of a user share one handle: an authenticator keeps one
    // passkey per relying party and handle.
    let handle = match existing.first() {
        Some((_, handle)) => match Uuid::parse_str(handle) {
            Ok(handle) => handle,
            Err(_) => return internal(FAILURE),
        },
        None => match new_user_handle() {
            Ok(handle) => handle,
            Err(cause) => {
                tracing::error!(error = %cause, "Could not generate a passkey user handle");
                return internal(FAILURE);
            }
        },
    };
    // The authenticator refuses to make a second passkey for this account.
    let exclude: Vec<_> = existing
        .iter()
        .filter_map(|(id, _)| URL_SAFE_NO_PAD.decode(id).ok())
        .collect();
    let (options, registration) = match webauthn.start_passkey_registration(
        handle,
        &username,
        &username,
        (!exclude.is_empty()).then_some(exclude),
    ) {
        Ok(started) => started,
        Err(cause) => {
            tracing::error!(error = %cause, "Could not start a passkey registration");
            return internal(FAILURE);
        }
    };
    let mut options = match to_json(&options, FAILURE) {
        Ok(options) => options,
        Err(response) => return response,
    };
    // Sign-in is discoverable (no username first), so the passkey must be a
    // resident key. webauthn-rs asks for one only as a preference.
    if let Some(selection) = options["publicKey"]["authenticatorSelection"].as_object_mut() {
        selection.insert("residentKey".to_owned(), json!("required"));
        selection.insert("requireResidentKey".to_owned(), json!(true));
    } else {
        tracing::error!("Passkey options have no authenticatorSelection");
        return internal(FAILURE);
    }
    let (Some(challenge), Ok(ceremony)) = (challenge_of(&options), to_json(&registration, FAILURE))
    else {
        return internal(FAILURE);
    };
    if let Err(cause) = store_challenge(
        &state,
        &challenge,
        "registration",
        Some(user_id),
        Some(&handle.to_string()),
        Some(&name),
        None,
        &ceremony,
    ) {
        return db_error(cause, FAILURE).into_response();
    }
    crate::routes::auth::json_response(options)
}

/// `POST /api/auth/passkeys/registration`: checks the new credential against
/// the stored challenge and stores the passkey.
pub(crate) async fn register(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    const FAILURE: &str = "Failed to register passkey";
    let webauthn = match relying(&state) {
        Ok(webauthn) => webauthn,
        Err(response) => return response,
    };
    let user_id = match session_user(&state, &headers, FAILURE).await {
        Ok(user_id) => user_id,
        Err(response) => return response,
    };
    let credential: RegisterPublicKeyCredential = match credential_body(&body) {
        Ok(credential) => credential,
        Err(response) => return response,
    };
    let Some(challenge) = client_challenge(&credential.response.client_data_json) else {
        return fail(StatusCode::BAD_REQUEST, "Invalid passkey credential");
    };
    let taken = match take_challenge(&state, &challenge, "registration") {
        Ok(taken) => taken,
        Err(cause) => return db_error(cause, FAILURE).into_response(),
    };
    // A challenge of another user is not this user's to finish.
    let Some((Some(owner), Some(handle), Some(name), ceremony)) =
        taken.filter(|(owner, ..)| *owner == Some(user_id))
    else {
        return fail(
            StatusCode::BAD_REQUEST,
            "The passkey challenge is not valid or has expired",
        );
    };
    let Ok(registration) = serde_json::from_str::<PasskeyRegistration>(&ceremony) else {
        return internal(FAILURE);
    };
    let passkey = match webauthn.finish_passkey_registration(&credential, &registration) {
        Ok(passkey) => passkey,
        Err(cause) => {
            tracing::info!(error = %cause, "Passkey registration refused");
            return fail(StatusCode::BAD_REQUEST, "The passkey could not be verified");
        }
    };
    let credential_id = URL_SAFE_NO_PAD.encode(passkey.cred_id());
    let Ok(stored) = to_json(&passkey, FAILURE) else {
        return internal(FAILURE);
    };
    let now = platform::timestamp();
    // A credential ID that is stored already, for this user or another,
    // inserts no row. ON CONFLICT, and not the error, tells it: the error
    // text of a unique violation differs on the Worker.
    let row: Result<Option<(i64, NaiveDateTime)>, _> = state.database.query_optional(
        "INSERT INTO passkeys (user_id, credential_id, user_handle, credential, name, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)
         ON CONFLICT (credential_id) DO NOTHING
         RETURNING id, created_at",
        &params![
            owner,
            &credential_id,
            &handle,
            stored.to_string(),
            &name,
            now
        ],
    );
    match row {
        Ok(Some((id, created_at))) => crate::routes::auth::json_response(json!({
            "id": id,
            "name": name,
            "createdAt": iso_timestamp(created_at),
            "lastUsedAt": null,
        })),
        Ok(None) => fail(StatusCode::CONFLICT, "This passkey is already registered"),
        Err(cause) => db_error(cause, FAILURE).into_response(),
    }
}

/// `GET /api/auth/passkeys`: the passkeys of the signed-in user, newest
/// first.
pub(crate) async fn list(State(state): State<AppState>, headers: HeaderMap) -> Response {
    const FAILURE: &str = "Failed to fetch passkeys";
    if let Err(response) = relying(&state) {
        return response;
    }
    let user_id = match session_user(&state, &headers, FAILURE).await {
        Ok(user_id) => user_id,
        Err(response) => return response,
    };
    type Row = (i64, String, NaiveDateTime, Option<NaiveDateTime>);
    match state.database.query::<Row>(
        "SELECT id, name, created_at, last_used_at FROM passkeys WHERE user_id = ?1
         ORDER BY created_at DESC, id DESC",
        &params![user_id],
    ) {
        Ok(rows) => crate::routes::auth::json_response(Value::Array(
            rows.into_iter()
                .map(|(id, name, created_at, last_used_at)| {
                    json!({
                        "id": id,
                        "name": name,
                        "createdAt": iso_timestamp(created_at),
                        "lastUsedAt": last_used_at.map(iso_timestamp),
                    })
                })
                .collect(),
        )),
        Err(cause) => db_error(cause, FAILURE).into_response(),
    }
}

/// `DELETE /api/auth/passkeys/{id}`: deletes a passkey of the signed-in
/// user. The sessions that it started stay.
pub(crate) async fn delete(
    State(state): State<AppState>,
    Path(id): Path<String>,
    headers: HeaderMap,
) -> Response {
    const FAILURE: &str = "Failed to delete passkey";
    if let Err(response) = relying(&state) {
        return response;
    }
    let user_id = match session_user(&state, &headers, FAILURE).await {
        Ok(user_id) => user_id,
        Err(response) => return response,
    };
    let Ok(id) = id.parse::<i64>() else {
        return fail(StatusCode::BAD_REQUEST, "Invalid passkey ID");
    };
    match state.database.query_optional::<i64>(
        "DELETE FROM passkeys WHERE id = ?1 AND user_id = ?2 RETURNING id",
        &params![id, user_id],
    ) {
        Ok(Some(_)) => crate::routes::auth::json_response(json!({ "success": true })),
        Ok(None) => fail(StatusCode::NOT_FOUND, "Passkey not found"),
        Err(cause) => db_error(cause, FAILURE).into_response(),
    }
}

/// Stores the use of a passkey: the time, and the credential when its
/// counter or backup state changed. Only while the stored credential is still
/// `read`, the one that the assertion was checked against: the native server
/// runs requests at the same time, and a second sign-in with the same passkey
/// could otherwise pass on the old counter, or write a counter back over a
/// newer one. `false` when another sign-in (or a delete) came first.
fn record_use(
    state: &AppState,
    passkey_id: i64,
    read: &str,
    updated: Option<&str>,
) -> Result<bool, ledger_db::store::Error> {
    let changed = state.database.execute(
        "UPDATE passkeys SET last_used_at = ?1, credential = COALESCE(?2, credential)
         WHERE id = ?3 AND credential = ?4",
        &params![platform::timestamp(), updated, passkey_id, read],
    )?;
    Ok(changed == 1)
}

fn sign_in_keys(headers: &HeaderMap) -> Keys<'_> {
    Keys {
        username: None,
        ip: client_ip::from_headers(headers),
    }
}

/// `POST /api/auth/passkeys/login/options`: a challenge for a discoverable
/// sign-in, with an empty `allowCredentials`. No session is needed.
pub(crate) async fn login_options(State(state): State<AppState>, headers: HeaderMap) -> Response {
    const FAILURE: &str = "Failed to start passkey sign-in";
    let webauthn = match relying(&state) {
        Ok(webauthn) => webauthn,
        Err(response) => return response,
    };
    let keys = sign_in_keys(&headers);
    if let Err(denied) = state
        .rate_limits
        .enforce(Scope::Login, &keys, platform::timestamp())
    {
        return denied.into_response();
    }
    let client_key = hex::encode(Sha256::digest(keys.ip.unwrap_or("").as_bytes()));
    let waiting: Result<(i64, i64), _> = state.database.query_row(
        "SELECT COUNT(*), COALESCE(SUM(client_key = ?2), 0) FROM passkey_challenges
         WHERE kind = 'authentication' AND expires_at > ?1",
        &params![platform::timestamp(), &client_key],
    );
    match waiting {
        Ok((all, client))
            if all >= MAX_SIGN_IN_CHALLENGES || client >= MAX_SIGN_IN_CHALLENGES_PER_CLIENT =>
        {
            let mut response = fail(
                StatusCode::TOO_MANY_REQUESTS,
                "Too many passkey sign-ins are waiting. Try again in a few minutes.",
            );
            response
                .headers_mut()
                .insert(header::RETRY_AFTER, CHALLENGE_SECONDS.into());
            return response;
        }
        Ok(_) => {}
        Err(cause) => return db_error(cause, FAILURE).into_response(),
    }
    let (options, authentication) = match webauthn.start_discoverable_authentication() {
        Ok(started) => started,
        Err(cause) => {
            tracing::error!(error = %cause, "Could not start a passkey sign-in");
            return internal(FAILURE);
        }
    };
    let mut options = match to_json(&options, FAILURE) {
        Ok(options) => options,
        Err(response) => return response,
    };
    // webauthn-rs asks for conditional mediation (the autofill of a browser).
    // The app chooses how to show the request, so the answer does not say.
    if let Some(object) = options.as_object_mut() {
        object.remove("mediation");
    }
    let (Some(challenge), Ok(ceremony)) =
        (challenge_of(&options), to_json(&authentication, FAILURE))
    else {
        return internal(FAILURE);
    };
    if let Err(cause) = store_challenge(
        &state,
        &challenge,
        "authentication",
        None,
        None,
        None,
        Some(&client_key),
        &ceremony,
    ) {
        return db_error(cause, FAILURE).into_response();
    }
    crate::routes::auth::json_response(options)
}

/// `POST /api/auth/passkeys/login`: checks the assertion and starts the same
/// cookie session as `POST /api/auth/login`.
pub(crate) async fn login(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    const FAILURE: &str = "Failed to sign in with passkey";
    let webauthn = match relying(&state) {
        Ok(webauthn) => webauthn,
        Err(response) => return response,
    };
    let keys = sign_in_keys(&headers);
    if let Err(denied) = state
        .rate_limits
        .enforce(Scope::Login, &keys, platform::timestamp())
    {
        return denied.into_response();
    }
    let refused = |state: &AppState| {
        state
            .rate_limits
            .failure(Scope::Login, &keys, platform::timestamp());
        fail(StatusCode::UNAUTHORIZED, "Passkey sign-in failed")
    };
    let credential: PublicKeyCredential = match credential_body(&body) {
        Ok(credential) => credential,
        Err(response) => return response,
    };
    let Some(challenge) = client_challenge(&credential.response.client_data_json) else {
        return refused(&state);
    };
    let ceremony = match take_challenge(&state, &challenge, "authentication") {
        Ok(Some((.., ceremony))) => ceremony,
        Ok(None) => return refused(&state),
        Err(cause) => return db_error(cause, FAILURE).into_response(),
    };
    let Ok(authentication) = serde_json::from_str::<DiscoverableAuthentication>(&ceremony) else {
        return internal(FAILURE);
    };
    let Ok((handle, credential_id)) = webauthn.identify_discoverable_authentication(&credential)
    else {
        return refused(&state);
    };
    type Row = (i64, i32, String, String, String);
    let row: Option<Row> = match state.database.query_optional(
        "SELECT p.id, p.user_id, p.user_handle, p.credential, u.username
         FROM passkeys p JOIN users u ON u.id = p.user_id
         WHERE p.credential_id = ?1",
        &params![URL_SAFE_NO_PAD.encode(credential_id)],
    ) {
        Ok(row) => row,
        Err(cause) => return db_error(cause, FAILURE).into_response(),
    };
    let Some((passkey_id, user_id, stored_handle, stored, username)) = row else {
        return refused(&state);
    };
    if Uuid::parse_str(&stored_handle).ok() != Some(handle) {
        return refused(&state);
    }
    let Ok(mut passkey) = serde_json::from_str::<Passkey>(&stored) else {
        return internal(FAILURE);
    };
    let result =
        match webauthn.finish_discoverable_authentication_v2(&credential, authentication, &passkey)
        {
            Ok(result) => result,
            Err(cause) => {
                tracing::info!(error = %cause, "Passkey sign-in refused");
                return refused(&state);
            }
        };
    // The sign counter, and the backup state, can change at each use.
    let updated = if passkey.update_credential(&result) == Some(true) {
        match to_json(&passkey, FAILURE) {
            Ok(value) => Some(value.to_string()),
            Err(response) => return response,
        }
    } else {
        None
    };
    match record_use(&state, passkey_id, &stored, updated.as_deref()) {
        Ok(true) => {}
        Ok(false) => return refused(&state),
        Err(cause) => return db_error(cause, FAILURE).into_response(),
    }
    let cookie = match create_session(
        &state,
        &headers,
        user_id,
        Proof::Passkey(passkey_id),
        FAILURE,
    )
    .await
    {
        Ok(Some(cookie)) => cookie,
        Ok(None) => return refused(&state),
        Err(cause) => return cause.into_response(),
    };
    state.rate_limits.success(Scope::Login, &keys);
    let mut response =
        crate::routes::auth::json_response(json!({ "id": user_id, "username": username }));
    response.headers_mut().insert(header::SET_COOKIE, cookie);
    response
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_rp_id_is_a_bare_domain() {
        assert!(relying_party("books.example.com").is_ok());
        for value in [
            "https://books.example.com",
            "books.example.com:443",
            "books.example.com/app",
            "books example",
        ] {
            let message = relying_party(value).err().unwrap_or_default();
            assert!(message.contains(RP_ID_VARIABLE), "{value}: {message}");
        }
    }

    #[test]
    fn a_use_is_stored_only_over_the_credential_that_was_read() {
        let state = AppState::in_memory();
        state
            .database
            .exec_batch(
                "INSERT INTO users (id, username, password_hash, created_at)
                   VALUES (1, 'u', 'h', '2026-01-01 00:00:00');
                 INSERT INTO passkeys (id, user_id, credential_id, user_handle, credential, name, created_at)
                   VALUES (1, 1, 'c', 'h', '{\"counter\":1}', 'n', '2026-01-01 00:00:00');",
            )
            .unwrap();
        let stored = || -> String {
            state
                .database
                .query_row("SELECT credential FROM passkeys WHERE id = 1", &[])
                .unwrap()
        };
        // Another sign-in stored counter 1 after this one read counter 0.
        assert!(!record_use(&state, 1, r#"{"counter":0}"#, Some(r#"{"counter":0}"#)).unwrap());
        assert_eq!(stored(), r#"{"counter":1}"#);
        assert!(record_use(&state, 1, r#"{"counter":1}"#, Some(r#"{"counter":2}"#)).unwrap());
        assert_eq!(stored(), r#"{"counter":2}"#);
        // No change of the credential: only the time.
        assert!(record_use(&state, 1, r#"{"counter":2}"#, None).unwrap());
        assert_eq!(stored(), r#"{"counter":2}"#);
        assert!(!record_use(&state, 2, r#"{"counter":2}"#, None).unwrap());
    }

    #[test]
    fn the_client_challenge_is_read_without_padding() {
        let data = br#"{"type":"webauthn.get","challenge":"AQID","origin":"https://x"}"#;
        assert_eq!(client_challenge(data).as_deref(), Some("AQID"));
        let padded = br#"{"challenge":"AQI="}"#;
        assert_eq!(client_challenge(padded).as_deref(), Some("AQI"));
        assert_eq!(client_challenge(b"not json"), None);
        assert_eq!(client_challenge(br#"{"challenge":"!!"}"#), None);
    }
}
