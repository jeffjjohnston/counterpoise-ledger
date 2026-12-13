//! What a weekly review sends to Claude. `load` reads it from the book in
//! one read transaction. `document` makes the JSON document. Every name and
//! memo passes `redact_text`, as the text that goes to TypeSafe does. The
//! text of a note, and the title and payees of its alert, pass
//! `redact_unbounded`.

use crate::typesafe_questions::{redact_text, redact_unbounded};
use chrono::{Datelike, NaiveDateTime};
use ledger_db::{
    Database, Sql,
    sql::EFFECTIVE_DATE,
    store::{self, params},
};
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashSet};

/// A larger week is cut, and the document says so (`truncated`).
pub(crate) const MAX_TRANSACTIONS: i64 = 1000;

#[derive(Debug, Clone, ledger_db::store::FromRow)]
pub(crate) struct AccountRow {
    pub(crate) id: i64,
    pub(crate) name: String,
    #[row(rename = "type")]
    pub(crate) kind: String,
    pub(crate) parent: Option<String>,
}

#[derive(Debug, Clone, ledger_db::store::FromRow)]
pub(crate) struct TransactionRow {
    pub(crate) id: i64,
    /// The effective date.
    pub(crate) day: String,
    pub(crate) payee: Option<String>,
    pub(crate) description: Option<String>,
    pub(crate) notes: Option<String>,
    pub(crate) is_floating: bool,
    pub(crate) is_reconciled: bool,
    pub(crate) recurring_rule_id: Option<i64>,
}

#[derive(Debug, Clone, ledger_db::store::FromRow)]
pub(crate) struct SplitRow {
    pub(crate) transaction_id: i64,
    pub(crate) account_id: i64,
    pub(crate) amount: i64,
}

#[derive(Debug, Clone, ledger_db::store::FromRow)]
pub(crate) struct InvestmentRow {
    pub(crate) transaction_id: i64,
    pub(crate) action: String,
    pub(crate) symbol: String,
    pub(crate) shares_micros: i64,
}

/// One month of one payee or one account: the sum of the income and
/// expense splits, in cents, and the number of transactions.
#[derive(Debug, Clone, ledger_db::store::FromRow)]
pub(crate) struct HistoryRow {
    pub(crate) month: String,
    pub(crate) name: String,
    pub(crate) total: i64,
    pub(crate) count: i64,
}

#[derive(Debug, Clone, ledger_db::store::FromRow)]
pub(crate) struct RuleRow {
    pub(crate) id: i64,
    pub(crate) name: String,
    pub(crate) payee: Option<String>,
    pub(crate) frequency: String,
    pub(crate) interval: i64,
    pub(crate) next_date: String,
    pub(crate) business_days_only: bool,
}

#[derive(Debug, Clone, ledger_db::store::FromRow)]
pub(crate) struct TemplateRow {
    pub(crate) recurring_rule_id: i64,
    pub(crate) account_id: i64,
    pub(crate) amount: i64,
}

/// An owner note that applies to this review.
#[derive(Debug, Clone, ledger_db::store::FromRow)]
pub(crate) struct NoteRow {
    pub(crate) id: i64,
    pub(crate) text: String,
    pub(crate) applies_until: Option<String>,
    /// JSON: the alert that the note came from, or NULL.
    pub(crate) source: Option<String>,
    /// UTC: the time of the last edit (the time of creation for a note
    /// that has no edit).
    pub(crate) updated_at: NaiveDateTime,
}

#[derive(Debug, Clone, Default)]
pub(crate) struct ReviewInput {
    pub(crate) period_start: String,
    pub(crate) period_end: String,
    pub(crate) truncated: bool,
    pub(crate) accounts: Vec<AccountRow>,
    pub(crate) transactions: Vec<TransactionRow>,
    pub(crate) splits: Vec<SplitRow>,
    pub(crate) investments: Vec<InvestmentRow>,
    pub(crate) payee_history: Vec<HistoryRow>,
    pub(crate) account_history: Vec<HistoryRow>,
    pub(crate) rules: Vec<RuleRow>,
    pub(crate) templates: Vec<TemplateRow>,
    pub(crate) notes: Vec<NoteRow>,
}

/// Reads the data of one review. The history covers the 13 calendar months
/// before the month of `period_start`, up to the day before `period_start`.
pub(crate) fn load(
    database: &Database,
    book_id: i32,
    period_start: &str,
    period_end: &str,
) -> Result<ReviewInput, store::Error> {
    database.read_transaction(|tx| load_in(tx, book_id, period_start, period_end))
}

fn load_in(
    tx: &impl Sql,
    book_id: i32,
    period_start: &str,
    period_end: &str,
) -> Result<ReviewInput, store::Error> {
    let accounts: Vec<AccountRow> = tx.query(
        "SELECT a.id, a.name, a.type, p.name AS parent
         FROM accounts a LEFT JOIN accounts p ON p.id = a.parent_id AND p.book_id = a.book_id
         WHERE a.book_id = ?1 ORDER BY a.id",
        &params![book_id],
    )?;

    let period = params![book_id, period_start, period_end];
    let in_period = format!("t.book_id = ?1 AND {EFFECTIVE_DATE} BETWEEN ?2 AND ?3");
    let mut transactions: Vec<TransactionRow> = tx.query(
        &format!(
            "SELECT t.id, {EFFECTIVE_DATE} AS day, p.name AS payee, t.description, t.notes,
                    t.is_floating, t.is_reconciled, t.recurring_rule_id
             FROM transactions t LEFT JOIN payees p ON p.id = t.payee_id
             WHERE {in_period}
             ORDER BY day, t.id LIMIT {}",
            MAX_TRANSACTIONS + 1
        ),
        &period,
    )?;
    let truncated = transactions.len() as i64 > MAX_TRANSACTIONS;
    transactions.truncate(MAX_TRANSACTIONS as usize);

    let splits: Vec<SplitRow> = tx.query(
        &format!(
            "SELECT s.transaction_id, s.account_id, s.amount
             FROM transaction_splits s
             JOIN transactions t ON t.id = s.transaction_id AND t.book_id = s.book_id
             WHERE {in_period} ORDER BY s.id"
        ),
        &period,
    )?;

    let investments: Vec<InvestmentRow> = tx.query(
        &format!(
            "SELECT i.transaction_id, i.action, sec.symbol, i.shares_micros
             FROM investment_splits i
             JOIN securities sec ON sec.id = i.security_id AND sec.book_id = i.book_id
             JOIN transactions t ON t.id = i.transaction_id AND t.book_id = i.book_id
             WHERE {in_period} ORDER BY i.id"
        ),
        &period,
    )?;

    let history = |group: &str, name: &str| {
        format!(
            "SELECT strftime('%Y-%m', {EFFECTIVE_DATE}) AS month, {name} AS name,
                    CAST(SUM(s.amount) AS INTEGER) AS total, COUNT(DISTINCT t.id) AS count
             FROM transactions t
             JOIN transaction_splits s ON s.transaction_id = t.id AND s.book_id = t.book_id
             JOIN accounts a ON a.id = s.account_id AND a.book_id = s.book_id
             {group}
             WHERE t.book_id = ?1 AND a.type IN ('income', 'expense')
               AND {EFFECTIVE_DATE} >= ?2 AND {EFFECTIVE_DATE} < ?3
             GROUP BY month, {name} ORDER BY month, {name}"
        )
    };
    let (history_start, history_end) = history_window(period_start);
    let window = params![book_id, &history_start, &history_end];
    let payee_history: Vec<HistoryRow> = tx.query(
        &history("JOIN payees p ON p.id = t.payee_id", "p.name"),
        &window,
    )?;
    let account_history: Vec<HistoryRow> = tx.query(&history("", "a.name"), &window)?;

    let rules: Vec<RuleRow> = tx.query(
        "SELECT r.id, r.name, p.name AS payee, r.frequency, r.\"interval\" AS interval, r.next_date,
                r.business_days_only
         FROM recurring_rules r LEFT JOIN payees p ON p.id = r.payee_id
         WHERE r.book_id = ?1 AND r.is_active = 1 ORDER BY r.id",
        &params![book_id],
    )?;
    let templates: Vec<TemplateRow> = tx.query(
        "SELECT s.recurring_rule_id, s.account_id, s.amount
         FROM recurring_template_splits s
         JOIN recurring_rules r ON r.id = s.recurring_rule_id AND r.book_id = s.book_id
         WHERE s.book_id = ?1 AND r.is_active = 1 ORDER BY s.id",
        &params![book_id],
    )?;

    // A note applies until its last day. It reaches this review when that day
    // is not before the first day of the period.
    let notes: Vec<NoteRow> = tx.query(
        "SELECT id, text, applies_until, source, updated_at
         FROM weekly_review_notes
         WHERE book_id = ?1 AND (applies_until IS NULL OR applies_until >= ?2)
         ORDER BY id",
        &params![book_id, period_start],
    )?;

    let (splits, investments) = kept_rows(&transactions, splits, investments);
    Ok(ReviewInput {
        period_start: period_start.to_owned(),
        period_end: period_end.to_owned(),
        truncated,
        accounts,
        splits,
        investments,
        transactions,
        payee_history,
        account_history,
        rules,
        templates,
        notes,
    })
}

/// The history bounds, `[start, end)`: the 13 whole calendar months before
/// the month of `period_start`. A part of a month would look low next to the
/// whole months, and the model would report a false drop.
fn history_window(period_start: &str) -> (String, String) {
    let first = chrono::NaiveDate::parse_from_str(period_start, "%Y-%m-%d")
        .ok()
        .and_then(|day| day.with_day(1));
    let start = first.and_then(|day| day.checked_sub_months(chrono::Months::new(13)));
    let text = |day: Option<chrono::NaiveDate>| day.map(|day| day.to_string()).unwrap_or_default();
    (text(start), text(first))
}

/// The splits and investment rows of the transactions that the document
/// sends. A cut week sends only the first `MAX_TRANSACTIONS` rows.
fn kept_rows(
    transactions: &[TransactionRow],
    splits: Vec<SplitRow>,
    investments: Vec<InvestmentRow>,
) -> (Vec<SplitRow>, Vec<InvestmentRow>) {
    let sent: HashSet<i64> = transactions.iter().map(|row| row.id).collect();
    (
        splits
            .into_iter()
            .filter(|row| sent.contains(&row.transaction_id))
            .collect(),
        investments
            .into_iter()
            .filter(|row| sent.contains(&row.transaction_id))
            .collect(),
    )
}

/// Text that goes to Claude: redacted, and `None` when empty.
fn text(value: Option<&str>) -> Option<String> {
    let redacted = redact_text(value?).ok()?;
    let trimmed = redacted.trim();
    (!trimmed.is_empty()).then(|| trimmed.to_owned())
}

/// A name that goes to Claude: redacted; empty when nothing is left.
fn name(value: &str) -> String {
    text(Some(value)).unwrap_or_default()
}

/// The IDs of the notes that `document` sends.
pub(crate) fn sent_note_ids(input: &ReviewInput) -> Vec<i64> {
    input.notes.iter().map(|note| note.id).collect()
}

/// The local date of a UTC timestamp.
fn local_day(at: NaiveDateTime, zone: ledger_db::clock::Tz) -> String {
    at.and_utc().with_timezone(&zone).date_naive().to_string()
}

/// The keys of the alert record that go to Claude. No other key does.
const ALERT_KEYS: [&str; 6] = [
    "kind",
    "category",
    "title",
    "payees",
    "recurringRuleId",
    "periodStart",
];

/// The alert of a note: only the keys in `ALERT_KEYS`; its title and payees
/// are redacted. `null` when the note has no alert or the record is not an
/// object.
fn from_alert(source: Option<&str>) -> Value {
    let Some(Value::Object(stored)) = source.and_then(|text| serde_json::from_str(text).ok())
    else {
        return Value::Null;
    };
    let mut alert: serde_json::Map<String, Value> = stored
        .into_iter()
        .filter(|(key, _)| ALERT_KEYS.contains(&key.as_str()))
        .collect();
    if let Some(Value::String(title)) = alert.get_mut("title") {
        *title = redact_unbounded(title);
    }
    if let Some(Value::Array(payees)) = alert.get_mut("payees") {
        for payee in payees {
            if let Value::String(payee) = payee {
                *payee = redact_unbounded(payee);
            }
        }
    }
    Value::Object(alert)
}

/// The user content of the request.
pub(crate) fn document(input: &ReviewInput) -> Value {
    let mut splits: BTreeMap<i64, Vec<Value>> = BTreeMap::new();
    for row in &input.splits {
        splits.entry(row.transaction_id).or_default().push(json!({
            "accountId": row.account_id,
            "amountCents": row.amount,
        }));
    }
    let mut investments: BTreeMap<i64, Vec<Value>> = BTreeMap::new();
    for row in &input.investments {
        investments
            .entry(row.transaction_id)
            .or_default()
            .push(json!({
                "action": row.action,
                "symbol": row.symbol,
                "shares": row.shares_micros as f64 / 1_000_000.0,
            }));
    }
    let mut amounts: BTreeMap<i64, Vec<Value>> = BTreeMap::new();
    for row in &input.templates {
        amounts
            .entry(row.recurring_rule_id)
            .or_default()
            .push(json!({
                "accountId": row.account_id,
                "amountCents": row.amount,
            }));
    }
    let transactions: Vec<Value> = input
        .transactions
        .iter()
        .map(|row| {
            let mut value = json!({
                "id": row.id,
                "date": row.day,
                "payee": row.payee.as_deref().map(name),
                "description": text(row.description.as_deref()),
                "memo": text(row.notes.as_deref()),
                "isFloating": row.is_floating,
                "isReconciled": row.is_reconciled,
                "recurringRuleId": row.recurring_rule_id,
                "splits": splits.remove(&row.id).unwrap_or_default(),
            });
            if let Some(investment) = investments.remove(&row.id) {
                value["investment"] = Value::Array(investment);
            }
            value
        })
        .collect();
    json!({
        "period": { "start": input.period_start, "end": input.period_end },
        "truncated": input.truncated,
        "accounts": input.accounts.iter().map(|row| json!({
            "id": row.id,
            "name": name(&row.name),
            "type": row.kind,
            "parent": row.parent.as_deref().map(name),
        })).collect::<Vec<_>>(),
        "transactions": transactions,
        "history": {
            "byPayee": input.payee_history.iter().map(|row| json!({
                "month": row.month, "payee": name(&row.name), "totalCents": row.total, "count": row.count,
            })).collect::<Vec<_>>(),
            "byAccount": input.account_history.iter().map(|row| json!({
                "month": row.month, "account": name(&row.name), "totalCents": row.total, "count": row.count,
            })).collect::<Vec<_>>(),
        },
        "recurringRules": input.rules.iter().map(|row| json!({
            "id": row.id,
            "name": name(&row.name),
            "payee": row.payee.as_deref().map(name),
            "frequency": row.frequency,
            "interval": row.interval,
            "nextDate": row.next_date,
            "businessDaysOnly": row.business_days_only,
            // A payment of a rule is due on this date, not on `nextDate`.
            "expectedDate": expected_date(row),
            "amounts": amounts.remove(&row.id).unwrap_or_default(),
        })).collect::<Vec<_>>(),
        "notes": input.notes.iter().map(|row| json!({
            "id": row.id,
            "text": redact_unbounded(&row.text),
            "appliesUntil": row.applies_until,
            // An edited note shows the date of its edit.
            "writtenOn": local_day(row.updated_at, ledger_db::clock::zone()),
            "fromAlert": from_alert(row.source.as_deref()),
        })).collect::<Vec<_>>(),
    })
}

/// The day a payment of the rule is due: the next date, moved to a business
/// day when the rule asks for that. A date that does not parse stays as it is.
fn expected_date(row: &RuleRow) -> String {
    ledger_core::recurring::occurrence_date(&row.next_date, row.business_days_only)
        .unwrap_or_else(|_| row.next_date.clone())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn sample() -> ReviewInput {
        ReviewInput {
            period_start: "2026-10-05".into(),
            period_end: "2026-10-11".into(),
            truncated: false,
            accounts: vec![
                AccountRow {
                    id: 1,
                    name: "Checking 12345678".into(),
                    kind: "asset".into(),
                    parent: None,
                },
                AccountRow {
                    id: 2,
                    name: "Groceries".into(),
                    kind: "expense".into(),
                    parent: Some("Food".into()),
                },
            ],
            transactions: vec![TransactionRow {
                id: 10,
                day: "2026-10-06".into(),
                payee: Some("Costco".into()),
                description: None,
                notes: Some("mail me at a@b.com".into()),
                is_floating: false,
                is_reconciled: true,
                recurring_rule_id: None,
            }],
            splits: vec![
                SplitRow {
                    transaction_id: 10,
                    account_id: 2,
                    amount: 14210,
                },
                SplitRow {
                    transaction_id: 10,
                    account_id: 1,
                    amount: -14210,
                },
            ],
            investments: vec![],
            payee_history: vec![HistoryRow {
                month: "2026-09".into(),
                name: "Costco".into(),
                total: 30000,
                count: 2,
            }],
            account_history: vec![HistoryRow {
                month: "2026-09".into(),
                name: "Groceries".into(),
                total: 52000,
                count: 9,
            }],
            rules: vec![RuleRow {
                id: 4,
                name: "Rent".into(),
                payee: None,
                frequency: "monthly".into(),
                interval: 1,
                next_date: "2026-11-01".into(),
                business_days_only: false,
            }],
            templates: vec![TemplateRow {
                recurring_rule_id: 4,
                account_id: 1,
                amount: -150000,
            }],
            notes: vec![],
        }
    }

    #[test]
    fn notes_are_sent_with_their_alert() {
        let mut input = sample();
        input.notes = vec![NoteRow {
            id: 7,
            text: "Flights for the trip, mail a@b.com".into(),
            applies_until: Some("2026-12-31".into()),
            source: Some(
                json!({
                    "kind": "check",
                    "title": "United Airlines $412 mail a@b.com",
                    "payees": ["United Airlines"],
                })
                .to_string(),
            ),
            updated_at: chrono::NaiveDate::from_ymd_opt(2026, 10, 6)
                .unwrap()
                .and_hms_opt(12, 0, 0)
                .unwrap(),
        }];
        assert_eq!(sent_note_ids(&input), vec![7]);
        let document = document(&input);
        let note = &document["notes"][0];
        assert_eq!(note["id"], json!(7));
        assert_eq!(note["text"], json!("Flights for the trip, mail [email]"));
        assert_eq!(note["appliesUntil"], json!("2026-12-31"));
        assert_eq!(note["writtenOn"], json!("2026-10-06"));
        assert_eq!(note["fromAlert"]["payees"], json!(["United Airlines"]));
        assert_eq!(
            note["fromAlert"]["title"],
            json!("United Airlines $412 mail [email]")
        );
    }

    #[test]
    fn from_alert_sends_only_the_known_keys() {
        let source = json!({
            "kind": "check", "category": "duplicate", "title": "t", "payees": ["P"],
            "recurringRuleId": 3, "periodStart": "2026-10-05",
            "memo": "secret@example.com", "transactionIds": [1]
        })
        .to_string();
        let alert = from_alert(Some(&source));
        let mut keys: Vec<&str> = alert
            .as_object()
            .unwrap()
            .keys()
            .map(String::as_str)
            .collect();
        keys.sort_unstable();
        assert_eq!(
            keys,
            vec![
                "category",
                "kind",
                "payees",
                "periodStart",
                "recurringRuleId",
                "title"
            ]
        );
    }

    #[test]
    fn a_note_without_an_alert_has_a_null_from_alert() {
        let mut input = sample();
        input.notes = vec![NoteRow {
            id: 1,
            text: "Rent is paid by check".into(),
            applies_until: None,
            source: None,
            updated_at: chrono::NaiveDate::from_ymd_opt(2026, 10, 6)
                .unwrap()
                .and_hms_opt(12, 0, 0)
                .unwrap(),
        }];
        let document = document(&input);
        assert_eq!(document["notes"][0]["fromAlert"], Value::Null);
        assert_eq!(document["notes"][0]["appliesUntil"], Value::Null);
    }

    #[test]
    fn the_written_on_date_is_local() {
        let zone: ledger_db::clock::Tz = "America/New_York".parse().unwrap();
        let late = chrono::NaiveDate::from_ymd_opt(2026, 10, 7)
            .unwrap()
            .and_hms_opt(2, 30, 0)
            .unwrap();
        assert_eq!(local_day(late, zone), "2026-10-06");
    }

    #[test]
    fn a_weekend_rule_sends_the_next_business_day() {
        let mut input = sample();
        input.rules[0].business_days_only = true;
        input.rules.push(RuleRow {
            business_days_only: false,
            id: 5,
            ..input.rules[0].clone()
        });
        let document = document(&input);
        let rules = &document["recurringRules"];
        assert_eq!(rules[0]["businessDaysOnly"], json!(true));
        assert_eq!(rules[0]["nextDate"], json!("2026-11-01"));
        assert_eq!(rules[0]["expectedDate"], json!("2026-11-02"));
        assert_eq!(rules[1]["businessDaysOnly"], json!(false));
        assert_eq!(rules[1]["expectedDate"], json!("2026-11-01"));
    }

    #[test]
    fn the_document_has_the_period_the_accounts_and_the_transactions_with_their_splits() {
        let document = document(&sample());
        assert_eq!(
            document["period"],
            json!({ "start": "2026-10-05", "end": "2026-10-11" })
        );
        assert_eq!(
            document["accounts"][1],
            json!({ "id": 2, "name": "Groceries", "type": "expense", "parent": "Food" })
        );
        assert_eq!(document["transactions"][0]["payee"], json!("Costco"));
        assert_eq!(
            document["transactions"][0]["splits"],
            json!([
                { "accountId": 2, "amountCents": 14210 },
                { "accountId": 1, "amountCents": -14210 },
            ])
        );
        assert_eq!(
            document["recurringRules"][0]["amounts"],
            json!([{ "accountId": 1, "amountCents": -150000 }])
        );
        assert_eq!(
            document["history"]["byPayee"][0],
            json!({ "month": "2026-09", "payee": "Costco", "totalCents": 30000, "count": 2 })
        );
        assert_eq!(
            document["history"]["byAccount"][0]["account"],
            json!("Groceries")
        );
    }

    #[test]
    fn the_document_redacts_emails_and_long_digit_runs() {
        let document = document(&sample());
        assert_eq!(
            document["transactions"][0]["memo"],
            json!("mail me at [email]")
        );
        assert_eq!(
            document["accounts"][0]["name"],
            json!("Checking [reference]")
        );
        assert!(!document.to_string().contains("12345678"));
    }

    #[test]
    fn the_document_sends_shares_as_a_number_of_shares() {
        let mut input = sample();
        input.investments = vec![InvestmentRow {
            transaction_id: 10,
            action: "buy".into(),
            symbol: "VTI".into(),
            shares_micros: 1_500_000,
        }];
        assert_eq!(
            document(&input)["transactions"][0]["investment"],
            json!([{ "action": "buy", "symbol": "VTI", "shares": 1.5 }])
        );
    }

    fn row(id: i64, day: &str) -> TransactionRow {
        TransactionRow {
            id,
            day: day.into(),
            payee: None,
            description: None,
            notes: None,
            is_floating: false,
            is_reconciled: false,
            recurring_rule_id: None,
        }
    }

    #[test]
    fn a_cut_week_keeps_the_splits_of_each_sent_transaction() {
        // Ordered by day, then ID: an early day can hold a high ID.
        let sent = vec![row(50, "2026-10-05"), row(7, "2026-10-06")];
        let split = |transaction_id| SplitRow {
            transaction_id,
            account_id: 1,
            amount: 1,
        };
        let (splits, _) = kept_rows(&sent, vec![split(50), split(7), split(8)], vec![]);
        let ids: Vec<i64> = splits.iter().map(|row| row.transaction_id).collect();
        assert_eq!(ids, vec![50, 7]);
    }

    #[test]
    fn the_history_is_the_13_whole_months_before_the_month_of_the_period() {
        assert_eq!(
            history_window("2026-10-05"),
            ("2025-09-01".to_owned(), "2026-10-01".to_owned())
        );
        assert_eq!(
            history_window("2026-03-30"),
            ("2025-02-01".to_owned(), "2026-03-01".to_owned())
        );
    }
}
