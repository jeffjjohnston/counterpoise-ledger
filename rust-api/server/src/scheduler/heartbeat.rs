//! The heartbeat: a dead-man's switch for the scheduler itself.
//!
//! The job alerts (`crate::issue_sync::alerts`) are posted by the issue-sync
//! job, which runs in the same scheduler as the jobs it watches. When the
//! scheduler stops (a crash loop, `COUNTERPOISE_SCHEDULER` off, a Durable
//! Object whose alarm keeps failing) or the GitHub token is revoked, no
//! alert goes out, and nothing else says so.
//!
//! So each issue-sync run that succeeds, with its settings present, sends a
//! GET to `HEARTBEAT_URL` when that setting is set: a check at an outside
//! service such as Healthchecks.io, which alerts the owner when no ping comes
//! in its period. One successful issue-sync run proves that the scheduler
//! runs, that the GitHub token works, and that every other job's alert would
//! go out. The issue-sync job runs hourly, so a period of an hour with a
//! grace of an hour or two fits.
//!
//! The ping never fails the job: a failure is logged and the next run pings
//! again. Without `HEARTBEAT_URL` nothing is sent.

use super::Report;
use std::time::Duration;

/// The setting that names the check's URL. It is a secret on the Worker:
/// whoever has it can ping the check.
pub(super) const SETTING: &str = "HEARTBEAT_URL";

/// The job whose success the heartbeat reports.
const WATCHED: &str = "issue-sync";

const TIMEOUT: Duration = Duration::from_secs(10);

/// Whether the end of a run of `job` with `outcome` sends the heartbeat.
pub(super) fn beats(job: &str, outcome: &Result<Report, String>) -> bool {
    job == WATCHED && matches!(outcome, Ok(report) if !report.not_configured)
}

/// Sends the heartbeat after a run of `job`, when it [`beats`] and
/// `HEARTBEAT_URL` is set.
pub(super) async fn after_run(job: &str, outcome: &Result<Report, String>) {
    if !beats(job, outcome) {
        return;
    }
    let Some(url) = ledger_db::env::var(SETTING)
        .ok()
        .filter(|url| !url.trim().is_empty())
    else {
        return;
    };
    if let Err(failure) = ping(url.trim()).await {
        tracing::warn!(error = %failure, "The heartbeat was not sent");
    }
}

/// Sends one GET to `url`. The error never holds the URL, which is a secret.
pub(super) async fn ping(url: &str) -> Result<(), String> {
    let client = crate::platform::http_client();
    let url = url.to_owned();
    crate::platform::outbound(async move {
        let response = client
            .get(url)
            .timeout(TIMEOUT)
            .send()
            .await
            .map_err(|_| "the heartbeat URL could not be reached".to_owned())?;
        let status = response.status();
        if status.is_success() {
            Ok(())
        } else {
            Err(format!("the heartbeat URL answered {}", status.as_u16()))
        }
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    fn ok() -> Result<Report, String> {
        Ok(Report::default())
    }

    #[test]
    fn only_a_configured_issue_sync_run_that_succeeded_beats() {
        assert!(beats("issue-sync", &ok()));
        assert!(!beats("issue-sync", &Err("GitHub answered 401".to_owned())));
        let skipped = Ok(Report {
            not_configured: true,
            ..Report::default()
        });
        assert!(!beats("issue-sync", &skipped));
        // Another job's success says nothing about the alerts.
        assert!(!beats("backup", &ok()));
        assert!(!beats("recurring", &ok()));
    }

    /// A server that answers each request with `status` and sends the
    /// request line of each to the receiver.
    async fn server(status: u16) -> (String, tokio::sync::mpsc::UnboundedReceiver<String>) {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let (sender, receiver) = tokio::sync::mpsc::unbounded_channel();
        tokio::spawn(async move {
            while let Ok((mut socket, _)) = listener.accept().await {
                let mut buffer = vec![0; 4096];
                let read = socket.read(&mut buffer).await.unwrap_or(0);
                let request = String::from_utf8_lossy(&buffer[..read]).into_owned();
                let _ = sender.send(request.lines().next().unwrap_or_default().to_owned());
                let answer = format!(
                    "HTTP/1.1 {status} X\r\ncontent-length: 0\r\nconnection: close\r\n\r\n"
                );
                let _ = socket.write_all(answer.as_bytes()).await;
            }
        });
        (format!("http://{address}/ping/check-id"), receiver)
    }

    #[tokio::test]
    async fn a_ping_is_one_get_to_the_url() {
        let (url, mut requests) = server(200).await;
        ping(&url).await.unwrap();
        assert_eq!(
            requests.recv().await.unwrap(),
            "GET /ping/check-id HTTP/1.1"
        );
    }

    #[tokio::test]
    async fn a_refused_ping_names_the_status_and_not_the_url() {
        let (url, _requests) = server(404).await;
        let failure = ping(&url).await.unwrap_err();
        assert_eq!(failure, "the heartbeat URL answered 404");

        // Nothing listens on the port of a dropped listener.
        let closed = {
            let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            listener.local_addr().unwrap()
        };
        let failure = ping(&format!("http://{closed}/ping/check-id"))
            .await
            .unwrap_err();
        assert!(!failure.contains("check-id"), "{failure}");
    }
}
