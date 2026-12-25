//! Job alerts: an issue in the issue-sync repo for each scheduled job that
//! failed, is stale or is unverified (a backup whose copy failed its check,
//! or whose dump failed), closed again when the job is ok.
//!
//! The status page shows a failed job only to someone who opens it. GitHub
//! sends the owner an email for each new issue and each close, so this turns
//! the status into a notice with no other service and no other secret: the
//! issue-sync job already holds the repo and its token, and the repo is
//! private (`require_private_repo`). The issues have the label `job-alert`,
//! not `from-app`, so the issue-fix workflow does not act on them.
//!
//! One open issue per job at most. The last line of its body is a marker,
//! `<!-- counterpoise-job-alert:<job> -->`, which finds it again. A job that
//! is missing (a new job before its first run), unknown or not configured
//! gets no alert, and keeps an open alert open until it is ok. The
//! issue-sync job itself gets none: it is what would post it.

use serde_json::Value;

use super::github::{GitHub, NewIssue};

pub(crate) const ALERT_LABEL: &str = "job-alert";
const MARKER_START: &str = "<!-- counterpoise-job-alert:";
const MARKER_END: &str = " -->";

/// The job of an alert issue, from the marker on the last line of its body.
fn marker_job(body: &str) -> Option<&str> {
    body.trim_end()
        .lines()
        .last()?
        .strip_prefix(MARKER_START)?
        .strip_suffix(MARKER_END)
}

fn needs_alert(job: &Value) -> bool {
    job["job"] != "issue-sync"
        && matches!(
            job["state"].as_str(),
            Some("failed" | "stale" | "unverified")
        )
}

/// The most characters of a job's detail in the body. GitHub refuses a body
/// over 65,536 characters, and a detail can list every skipped rule; the
/// rest of the body is short.
const DETAIL_CHARS: usize = 20_000;

fn body_of(job: &Value) -> String {
    let name = job["job"].as_str().unwrap_or_default();
    let full = job["detail"].as_str().unwrap_or("(no detail)");
    let detail = match full.char_indices().nth(DETAIL_CHARS) {
        Some((end, _)) => format!(
            "{}\n… (cut: the status page has the full detail)",
            &full[..end]
        ),
        None => full.to_owned(),
    };
    let last_ok = job["lastOk"].as_str().unwrap_or("never");
    format!(
        "The scheduled job **{label}** ({name}) is {state}.\n\n\
         - Schedule: {schedule}\n\
         - Last success: {last_ok}\n\n\
         Detail:\n\n\
         ```text\n{detail}\n```\n\n\
         The issue closes by itself when the job runs successfully again. \
         The status page has the current state.\n\n\
         {MARKER_START}{name}{MARKER_END}\n",
        label = job["label"].as_str().unwrap_or(name),
        state = job["state"].as_str().unwrap_or("not ok"),
        schedule = job["schedule"].as_str().unwrap_or("?"),
        detail = detail.replace("```", "'''"),
    )
}

#[derive(Debug, Default)]
pub(crate) struct AlertCounts {
    pub(crate) opened: u64,
    pub(crate) closed: u64,
}

/// Opens an issue for each job that needs one and has none, and closes the
/// issue of each job that is ok again. `status` is `system::evaluate_now()`.
pub(crate) async fn sync_alerts(github: &GitHub, status: &Value) -> Result<AlertCounts, String> {
    let mut counts = AlertCounts::default();
    let jobs = status["jobs"].as_array().cloned().unwrap_or_default();
    let open: Vec<(String, i64)> = github
        .open_issues(ALERT_LABEL)
        .await?
        .into_iter()
        .filter_map(|issue| {
            let job = marker_job(issue.body.as_deref()?)?.to_owned();
            Some((job, issue.number))
        })
        .collect();
    let mut label_checked = false;
    for job in &jobs {
        let name = job["job"].as_str().unwrap_or_default();
        let existing = open.iter().find(|(open_job, _)| open_job == name);
        if needs_alert(job) && existing.is_none() {
            // GitHub drops a label that does not exist, and the next run
            // would then not find the issue and post it again.
            if !label_checked {
                github.require_label(ALERT_LABEL).await?;
                label_checked = true;
            }
            let issue = github
                .create_issue(&NewIssue {
                    title: format!(
                        "Job alert: {} is {}",
                        job["label"].as_str().unwrap_or(name),
                        job["state"].as_str().unwrap_or("not ok")
                    ),
                    body: body_of(job),
                    labels: vec![ALERT_LABEL.to_owned()],
                })
                .await?;
            if !issue.labels.iter().any(|label| label.name == ALERT_LABEL) {
                return Err(format!(
                    "GitHub did not set the label {ALERT_LABEL} on issue {}. Give the token permission to set it",
                    issue.number
                ));
            }
            counts.opened += 1;
        } else if let Some((_, number)) = existing
            && job["state"] == "ok"
        {
            github
                .close_issue(
                    *number,
                    "The job ran successfully again. This alert is closed.",
                )
                .await?;
            counts.closed += 1;
        }
    }
    Ok(counts)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::issue_sync::fake_github::FakeGitHub;
    use serde_json::json;

    fn status(jobs: Value) -> Value {
        json!({ "overall": "attention", "jobs": jobs })
    }

    fn job(name: &str, state: &str) -> Value {
        json!({
            "job": name, "label": format!("Label of {name}"), "schedule": "Daily",
            "state": state, "lastOk": null, "ageMs": null, "detail": format!("{name} detail"),
        })
    }

    #[test]
    fn the_marker_names_the_job() {
        let body = body_of(&job("backup", "failed"));
        assert_eq!(marker_job(&body), Some("backup"));
        assert!(body.contains("backup detail"));
        assert_eq!(
            marker_job("text\n<!-- counterpoise-job-alert:x --> more"),
            None
        );
    }

    #[test]
    fn a_long_detail_is_cut_and_the_marker_stays_last() {
        let mut long = job("recurring", "failed");
        long["detail"] = json!("rule 1 (x), ".repeat(10_000));
        let body = body_of(&long);
        assert!(body.chars().count() < 25_000, "{}", body.chars().count());
        assert!(body.contains("… (cut: the status page has the full detail)"));
        assert_eq!(marker_job(&body), Some("recurring"));
    }

    #[tokio::test]
    async fn a_failed_job_opens_one_issue_and_an_ok_job_closes_it() {
        let fake = FakeGitHub::start(true).await;
        let github = fake.client();
        let failing = status(json!([
            job("backup", "failed"),
            job("prune", "stale"),
            job("recurring", "ok"),
            job("ledger-audit", "missing"),
            job("issue-sync", "failed"),
        ]));
        let counts = sync_alerts(&github, &failing).await.unwrap();
        assert_eq!((counts.opened, counts.closed), (2, 0));
        // The next run finds them and posts nothing again.
        let counts = sync_alerts(&github, &failing).await.unwrap();
        assert_eq!((counts.opened, counts.closed), (0, 0));
        {
            let world = fake.world.lock().unwrap();
            let titles: Vec<&str> = world
                .issues
                .iter()
                .map(|issue| issue["title"].as_str().unwrap())
                .collect();
            assert_eq!(
                titles,
                [
                    "Job alert: Label of backup is failed",
                    "Job alert: Label of prune is stale"
                ]
            );
        }

        // backup is ok again; prune is still stale.
        let better = status(json!([job("backup", "ok"), job("prune", "stale")]));
        let counts = sync_alerts(&github, &better).await.unwrap();
        assert_eq!((counts.opened, counts.closed), (0, 1));
        let world = fake.world.lock().unwrap();
        assert_eq!(world.issues[0]["state"], "closed");
        assert_eq!(world.issues[1]["state"], "open");
    }

    #[tokio::test]
    async fn an_unverified_backup_opens_one_issue_and_an_ok_one_closes_it() {
        let fake = FakeGitHub::start(true).await;
        let github = fake.client();
        let unverified = status(json!([job("backup", "unverified")]));
        let counts = sync_alerts(&github, &unverified).await.unwrap();
        assert_eq!((counts.opened, counts.closed), (1, 0));
        let counts = sync_alerts(&github, &unverified).await.unwrap();
        assert_eq!((counts.opened, counts.closed), (0, 0));
        {
            let world = fake.world.lock().unwrap();
            assert_eq!(world.issues.len(), 1);
            assert_eq!(
                world.issues[0]["title"],
                "Job alert: Label of backup is unverified"
            );
            assert_eq!(world.issues[0]["state"], "open");
        }
        let counts = sync_alerts(&github, &status(json!([job("backup", "ok")])))
            .await
            .unwrap();
        assert_eq!((counts.opened, counts.closed), (0, 1));
        assert_eq!(fake.world.lock().unwrap().issues[0]["state"], "closed");
    }

    #[tokio::test]
    async fn no_alert_is_posted_without_its_label() {
        let fake = FakeGitHub::start(true).await;
        fake.world.lock().unwrap().missing_labels = vec![ALERT_LABEL.into()];
        let failure = sync_alerts(&fake.client(), &status(json!([job("backup", "failed")])))
            .await
            .unwrap_err();
        assert!(failure.contains("has no label job-alert"), "{failure}");
        assert!(fake.world.lock().unwrap().issues.is_empty());
    }
}
