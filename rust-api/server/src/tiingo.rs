//! Tiingo end-of-day prices. The manual
//! Update Prices route and the price-sync cron use this module.
//!
//! Each failure message is the one the Node function reports. A TypeError in
//! Node names a variable, which the Next build minifies. This module uses the
//! names in the TypeScript source. A body that is not JSON gets a different
//! message from the Node SyntaxError.

use crate::validation::{from_json_bytes, js_json, js_string};
use futures_util::{
    FutureExt,
    stream::{FuturesUnordered, StreamExt},
};
use reqwest::{
    Client,
    header::{AUTHORIZATION, HeaderValue},
};
use serde::Serialize;
use serde_json::Value;
use std::{fmt, future::Future, time::Duration};

const DEFAULT_BASE_URL: &str = "https://api.tiingo.com";
/// How long one symbol's request may take.
const TIMEOUT: Duration = Duration::from_secs(60);

/// The key is not set, so no request can go to Tiingo.
#[derive(Debug)]
pub(crate) struct NotConfigured;

impl fmt::Display for NotConfigured {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("TIINGO_API_KEY environment variable not configured")
    }
}

#[derive(Clone)]
pub(crate) struct Tiingo {
    client: Client,
    key: Option<String>,
    base_url: String,
}

#[derive(Debug, PartialEq, Serialize)]
pub(crate) struct LatestPrice {
    pub(crate) symbol: String,
    /// The `adjClose` value as Tiingo sent it. An infinity stays an
    /// infinity here, because the price-sync cron calculates with it. It is
    /// written as `JSON.stringify` writes it: an infinity is null, and an
    /// undefined property is not written.
    #[serde(
        skip_serializing_if = "Option::is_none",
        serialize_with = "serialize_js_json"
    )]
    pub(crate) price: Option<Value>,
    pub(crate) date: String,
}

fn serialize_js_json<S: serde::Serializer>(
    value: &Option<Value>,
    serializer: S,
) -> Result<S::Ok, S::Error> {
    value.as_ref().map(js_json).serialize(serializer)
}

#[derive(Debug, PartialEq, Serialize)]
pub(crate) struct SymbolError {
    /// The symbol as the caller sent it, which need not be a string. An
    /// infinity is null, as `JSON.stringify` writes it.
    pub(crate) symbol: Value,
    pub(crate) error: String,
    /// The response does not include it.
    #[serde(skip)]
    pub(crate) kind: FailureKind,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum FailureKind {
    /// Tiingo answered 404: it has no ticker of this name.
    NotFound,
    /// Tiingo answered 429: the hourly or daily request limit is used up.
    RateLimited,
    /// No request was sent, because Tiingo answered 429 before.
    NotSent,
    Other,
}

/// The failure of one symbol, before the symbol is attached.
struct Failure {
    error: String,
    kind: FailureKind,
}

impl From<String> for Failure {
    fn from(error: String) -> Self {
        Self {
            error,
            kind: FailureKind::Other,
        }
    }
}

impl Tiingo {
    pub(crate) fn from_env() -> Self {
        Self::new(
            ledger_db::env::var("TIINGO_API_KEY").ok(),
            ledger_db::env::var("TIINGO_API_URL").ok(),
        )
    }

    /// `TIINGO_API_URL` replaces the Tiingo origin. The HTTP parity tests
    /// point it at a local mock.
    pub(crate) fn new(key: Option<String>, base_url: Option<String>) -> Self {
        Self {
            // Node's fetch has no deadline of its own. This one stops a
            // stalled request from holding the route open.
            client: crate::platform::http_client(),
            key: key.filter(|key| !key.is_empty()),
            base_url: base_url
                .filter(|url| !url.is_empty())
                .unwrap_or_else(|| DEFAULT_BASE_URL.to_owned()),
        }
    }

    pub(crate) fn is_configured(&self) -> bool {
        self.key.is_some()
    }

    /// `fetchLatestTiingoPrices`: the newest adjusted close of each symbol.
    /// At most `concurrency` requests run at the same time, in the input
    /// order. A failure goes into the errors for its symbol and does not stop
    /// the batch, except a 429: each request counts against the Tiingo limit,
    /// so no request starts after one. The symbols not sent get a `NotSent`
    /// error. Both lists keep the input order.
    pub(crate) async fn fetch_latest_prices(
        &self,
        symbols: &[Value],
        concurrency: usize,
    ) -> Result<(Vec<LatestPrice>, Vec<SymbolError>), NotConfigured> {
        let key = self.key.as_deref().ok_or(NotConfigured)?;
        let authorization = authorization(key);
        let outcomes = run_batch(symbols.len(), concurrency, |index| {
            let symbol = &symbols[index];
            let valid = is_ticker(symbol);
            // The symbol goes into the URL path with no encoding, so only a
            // ticker of letters, digits, `.`, `-` and `_` gets that far: a
            // `/`, `?` or `..` would reach another Tiingo endpoint with the
            // household's key.
            let url = format!(
                "{}/tiingo/daily/{}/prices",
                self.base_url,
                js_string(symbol)
            );
            let client = &self.client;
            let authorization = &authorization;
            async move {
                if !valid {
                    return Err(Failure {
                        error: INVALID_SYMBOL.to_owned(),
                        kind: FailureKind::Other,
                    });
                }
                fetch_symbol(client, &url, authorization, symbol).await
            }
        })
        .await;
        let mut prices = Vec::new();
        let mut errors = Vec::new();
        for (outcome, symbol) in outcomes.into_iter().zip(symbols) {
            let outcome = outcome.unwrap_or_else(|| {
                Err(Failure {
                    error: "Not fetched: the Tiingo request limit was reached".to_owned(),
                    kind: FailureKind::NotSent,
                })
            });
            match outcome {
                Ok(price) => prices.push(price),
                Err(failure) => errors.push(SymbolError {
                    symbol: js_json(symbol),
                    error: failure.error,
                    kind: failure.kind,
                }),
            }
        }
        Ok((prices, errors))
    }
}

/// The most symbols that one request to the Tiingo route or the
/// fetch_tiingo_prices tool can ask for. Each symbol is a Tiingo request, and
/// the household's key has an hourly limit.
pub(crate) const MAX_SYMBOLS: usize = 50;

/// The error of a symbol that is not a ticker. No request is sent for it.
pub(crate) const INVALID_SYMBOL: &str = "Invalid symbol: a ticker has 1 to 20 letters, digits, '.', '-' or '_'. It was not sent to Tiingo";

/// True for a string of 1 to 20 ASCII letters, digits, `.`, `-` and `_`
/// that does not start with `.` and has no `..`: a ticker such as `BRK-B`,
/// `BF.B` or `VFIAX`, and never a path or a query.
pub(crate) fn is_ticker(symbol: &Value) -> bool {
    symbol.as_str().is_some_and(|text| {
        (1..=20).contains(&text.len())
            && !text.starts_with('.')
            && !text.contains("..")
            && text
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'-' | b'_'))
    })
}

/// The `Authorization` header that carries the key: `Token <key>`.
///
/// THE KEY NEVER GOES INTO THE URL. Tiingo also takes it as the query
/// parameter `token`, but a URL is what logs and traces record: Workers
/// traces keep the URL of each outgoing request. The header is marked
/// sensitive, so the HTTP client does not show it in its debug output.
fn authorization(key: &str) -> Result<HeaderValue, String> {
    let mut value = HeaderValue::from_str(&format!("Token {key}"))
        .map_err(|_| "TIINGO_API_KEY is not a valid HTTP header value".to_owned())?;
    value.set_sensitive(true);
    Ok(value)
}

/// Runs `start(index)` for each index below `count`, at most `concurrency`
/// at a time, in index order, and gives each outcome at its index. After a
/// 429 nothing more starts, and the indexes not started stay `None`.
///
/// The requests run as futures of this one, not as tasks: Workers has no
/// threads to spawn onto. Before the batch is refilled, every request that
/// has finished is taken, so a 429 that finished alongside a success still
/// stops the batch.
async fn run_batch<T, F>(
    count: usize,
    concurrency: usize,
    mut start: impl FnMut(usize) -> F,
) -> Vec<Option<Result<T, Failure>>>
where
    F: Future<Output = Result<T, Failure>>,
{
    let concurrency = concurrency.max(1);
    let mut outcomes: Vec<Option<Result<T, Failure>>> = (0..count).map(|_| None).collect();
    let mut running = FuturesUnordered::new();
    let mut next = 0;
    let mut limited = false;
    loop {
        while !limited && running.len() < concurrency && next < count {
            let work = start(next);
            let index = next;
            running.push(async move { (index, work.await) });
            next += 1;
        }
        let Some(first) = running.next().await else {
            break;
        };
        let mut finished = vec![first];
        while let Some(Some(done)) = running.next().now_or_never() {
            finished.push(done);
        }
        for (index, result) in finished {
            if matches!(&result, Err(failure) if failure.kind == FailureKind::RateLimited) {
                limited = true;
            }
            outcomes[index] = Some(result);
        }
    }
    outcomes
}

/// JavaScript truthiness of a parsed JSON value.
fn truthy(value: &Value) -> bool {
    match value {
        Value::Null => false,
        Value::Bool(value) => *value,
        Value::Number(number) => number.as_f64() != Some(0.0),
        Value::String(value) => !value.is_empty(),
        Value::Array(_) | Value::Object(_) => true,
    }
}

/// `data.length === 0`. Only an array, a string, and an object with a
/// `length` property have a length.
fn has_zero_length(value: &Value) -> bool {
    match value {
        Value::Array(items) => items.is_empty(),
        Value::String(text) => text.is_empty(),
        Value::Object(object) => object
            .get("length")
            .and_then(Value::as_f64)
            .is_some_and(|length| length == 0.0),
        _ => false,
    }
}

/// `data[0]`. `None` is undefined.
fn first_element(value: &Value) -> Option<Value> {
    match value {
        Value::Array(items) => items.first().cloned(),
        Value::String(text) => text.chars().next().map(|first| Value::String(first.into())),
        Value::Object(object) => object.get("0").cloned(),
        _ => None,
    }
}

/// `value.<property>`, which only an object has here. `None` is undefined.
fn property(value: &Value, name: &str) -> Option<Value> {
    value
        .as_object()
        .and_then(|object| object.get(name))
        .cloned()
}

/// The V8 TypeError for a property read on null or undefined.
fn unreadable(value: Option<&Value>, name: &str) -> String {
    let base = if value.is_some() { "null" } else { "undefined" };
    format!("Cannot read properties of {base} (reading '{name}')")
}

/// The body of the async callback in `fetchLatestTiingoPrices`, in its
/// order of evaluation.
async fn fetch_symbol(
    client: &Client,
    url: &str,
    authorization: &Result<HeaderValue, String>,
    symbol: &Value,
) -> Result<LatestPrice, Failure> {
    crate::platform::outbound(async {
        let text = js_string(symbol);
        let authorization = authorization.clone().map_err(|error| Failure {
            error,
            kind: FailureKind::Other,
        })?;
        // `fetch` rejects every network failure with this message.
        let response = client
            .get(url)
            .header(AUTHORIZATION, authorization)
            .timeout(TIMEOUT)
            .send()
            .await
            .map_err(|_| "fetch failed".to_owned())?;
        let status = response.status();
        if !status.is_success() {
            // `statusText` is the phrase on the status line, as the server sent it.
            // reqwest's wasm32 response does not carry it, so there it is the
            // standard phrase.
            #[cfg(not(target_arch = "wasm32"))]
            let sent = response
                .extensions()
                .get::<hyper::ext::ReasonPhrase>()
                .map(|reason| String::from_utf8_lossy(reason.as_bytes()).into_owned());
            #[cfg(target_arch = "wasm32")]
            let sent: Option<String> = None;
            let reason = sent
                .or_else(|| status.canonical_reason().map(str::to_owned))
                .unwrap_or_default();
            return Err(Failure {
                error: format!("Failed to fetch price for {text}: {reason}"),
                kind: match status {
                    reqwest::StatusCode::NOT_FOUND => FailureKind::NotFound,
                    reqwest::StatusCode::TOO_MANY_REQUESTS => FailureKind::RateLimited,
                    _ => FailureKind::Other,
                },
            });
        }
        Ok(latest_price(response, symbol).await?)
    })
    .await
}

/// The newest price in a successful response.
async fn latest_price(response: reqwest::Response, symbol: &Value) -> Result<LatestPrice, String> {
    let text = js_string(symbol);
    let body = response
        .bytes()
        .await
        .map_err(|_| "fetch failed".to_owned())?;
    let data: Value = from_json_bytes(&body)
        .map_err(|cause| format!("Tiingo sent a body that is not JSON for {text}: {cause}"))?;
    if !truthy(&data) || has_zero_length(&data) {
        return Err(format!("No price data available for {text}"));
    }
    let latest = first_element(&data);
    let symbol = match symbol {
        Value::String(symbol) => symbol.to_uppercase(),
        Value::Null => return Err(unreadable(Some(symbol), "toUpperCase")),
        _ => return Err("symbol.toUpperCase is not a function".to_owned()),
    };
    let latest = match latest {
        Some(Value::Null) | None => return Err(unreadable(latest.as_ref(), "adjClose")),
        Some(latest) => latest,
    };
    let date = match property(&latest, "date") {
        Some(Value::String(date)) => date.split('T').next().unwrap_or_default().to_owned(),
        date @ (Some(Value::Null) | None) => return Err(unreadable(date.as_ref(), "split")),
        Some(_) => return Err("latestPrice.date.split is not a function".to_owned()),
    };
    Ok(LatestPrice {
        symbol,
        price: property(&latest, "adjClose"),
        date,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_ticker_goes_into_the_url() {
        for good in [
            "VTI",
            "bnd",
            "BRK-B",
            "BF.B",
            "VFIAX",
            "A_B",
            "12345678901234567890",
        ] {
            assert!(is_ticker(&Value::from(good)), "{good}");
        }
        for bad in [
            "",
            "../x",
            "X?y=1",
            "a/b",
            "BRK B",
            ".VTI",
            "A..B",
            "ß",
            "A%2F",
            "VTI#",
            "123456789012345678901",
        ] {
            assert!(!is_ticker(&Value::from(bad)), "{bad}");
        }
        assert!(!is_ticker(&Value::from(5)));
        assert!(!is_ticker(&Value::Null));
    }
    use serde_json::json;
    use std::sync::Arc;

    #[test]
    fn javascript_checks_on_the_response_body() {
        for value in [json!(null), json!(false), json!(0), json!(""), json!([])] {
            assert!(!truthy(&value) || has_zero_length(&value), "{value}");
        }
        assert!(has_zero_length(&json!({ "length": 0 })));
        assert!(!has_zero_length(&json!({ "length": "0" })));
        assert_eq!(first_element(&json!("abc")), Some(json!("a")));
        assert_eq!(first_element(&json!({ "0": 7 })), Some(json!(7)));
        assert_eq!(first_element(&json!(5)), None);
        assert_eq!(
            unreadable(None, "adjClose"),
            "Cannot read properties of undefined (reading 'adjClose')"
        );
    }

    #[tokio::test]
    async fn starts_no_request_after_a_429() {
        use axum::{Router, extract::Path, http::StatusCode, response::IntoResponse, routing::get};
        use std::sync::Mutex;

        let requests = Arc::new(Mutex::new(Vec::new()));
        let seen = requests.clone();
        let app = Router::new().route(
            "/tiingo/daily/{symbol}/prices",
            get(move |Path(symbol): Path<String>| {
                let seen = seen.clone();
                async move {
                    seen.lock().unwrap().push(symbol.clone());
                    match symbol.as_str() {
                        "LIMITED" => StatusCode::TOO_MANY_REQUESTS.into_response(),
                        // Still running when the 429 comes back.
                        _ => {
                            tokio::time::sleep(Duration::from_millis(300)).await;
                            axum::Json(json!([{ "date": "2026-07-02", "adjClose": 1 }]))
                                .into_response()
                        }
                    }
                }
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let host = format!("http://{}", listener.local_addr().unwrap());
        let server = tokio::spawn(axum::serve(listener, app).into_future());

        let tiingo = Tiingo::new(Some("key".into()), Some(host));
        let symbols = [
            json!("LIMITED"),
            json!("SLOW"),
            json!("LATER"),
            json!("LAST"),
        ];
        let (prices, errors) = tiingo.fetch_latest_prices(&symbols, 2).await.unwrap();
        server.abort();

        // Two requests start at once. The third waits for a permit, and the
        // 429 gives one back first.
        let mut requested = requests.lock().unwrap().clone();
        requested.sort();
        assert_eq!(requested, ["LIMITED", "SLOW"]);
        assert_eq!(prices.len(), 1);
        let kinds: Vec<_> = errors.iter().map(|error| error.kind).collect();
        assert_eq!(
            kinds,
            [
                FailureKind::RateLimited,
                FailureKind::NotSent,
                FailureKind::NotSent
            ]
        );
        assert_eq!(
            errors[1].error,
            "Not fetched: the Tiingo request limit was reached"
        );
    }

    #[tokio::test]
    async fn a_429_that_finished_with_a_success_stops_the_batch() {
        use std::sync::Mutex;

        // Both first requests are done before the batch looks at either, and
        // the success comes out first. The 429 behind it must still be seen
        // before a third request starts.
        let started = Mutex::new(Vec::new());
        let outcomes = run_batch(4, 2, |index| {
            started.lock().unwrap().push(index);
            async move {
                match index {
                    1 => Err(Failure {
                        error: "429".to_owned(),
                        kind: FailureKind::RateLimited,
                    }),
                    _ => Ok(index),
                }
            }
        })
        .await;
        assert_eq!(*started.lock().unwrap(), [0, 1]);
        assert!(matches!(outcomes[0], Some(Ok(0))));
        assert!(
            matches!(&outcomes[1], Some(Err(failure)) if failure.kind == FailureKind::RateLimited)
        );
        assert!(outcomes[2].is_none() && outcomes[3].is_none());
    }

    #[tokio::test]
    async fn needs_a_key_and_reports_a_network_failure_as_fetch_does() {
        let unset = Tiingo::new(Some(String::new()), None);
        assert!(!unset.is_configured());
        assert!(unset.fetch_latest_prices(&[json!("VTI")], 1).await.is_err());

        // Nothing listens on the discard port of the loopback address.
        let tiingo = Tiingo::new(Some("key".into()), Some("http://127.0.0.1:9".into()));
        let (prices, errors) = tiingo
            .fetch_latest_prices(&[json!("VTI")], 1)
            .await
            .unwrap();
        assert!(prices.is_empty());
        assert_eq!(
            errors,
            vec![SymbolError {
                symbol: json!("VTI"),
                error: "fetch failed".into(),
                kind: FailureKind::Other,
            }]
        );
    }
}
