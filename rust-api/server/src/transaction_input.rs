//! The request bodies and the list query of the transaction routes.
//!
//! `CreateTransactionBody` and `UpdateTransactionBody` are typed bodies: each
//! struct is the validator and the source of its schema in the API contract
//! (see `crate::body`). The list query keeps the rules and messages of the
//! zod schema that the TypeScript route used. `integer` and `Sign` serve the
//! recurring-rule bodies, which are not in the contract.

use crate::{
    body::{
        IsoDate, IsoTimestamp, MinItems, Nested, NonNegativeInt, PositiveInt, SafeInt, TextOrNull,
        present, string_enum, typed_body,
    },
    error::{ApiError, error, error_owned},
    validation::{
        is_js_whitespace, js_number, parse_int_prefix_number, parse_js_number, valid_iso_date,
        zod_type_name,
    },
};
use axum::http::StatusCode;
use chrono::{NaiveDate, NaiveTime};
use ledger_core::accounting::InvestmentAction;
use serde::Deserialize;
use serde_json::Value;
use std::collections::HashMap;
use utoipa::ToSchema;

const EXPECTED_UPDATED_AT: &str = "expectedUpdatedAt must be an ISO timestamp";
const MAX_SAFE_INTEGER: f64 = 9_007_199_254_740_991.0;
pub(crate) const UPDATE_SPLITS: &str = "At least 2 splits are required, even for stock splits";
const INVALID_RECURRING_RULE: &str = "Invalid recurringRuleId";

fn bad_request(message: &'static str) -> ApiError {
    error(StatusCode::BAD_REQUEST, message)
}

/// Zod's "expected X, received Y" issue. An absent key is `undefined`.
fn expected(kind: &str, value: Option<&Value>) -> ApiError {
    let received = value.map_or("undefined", zod_type_name);
    error_owned(
        StatusCode::BAD_REQUEST,
        format!("Invalid input: expected {kind}, received {received}"),
    )
}

#[derive(Clone, Copy)]
pub(crate) enum Sign {
    Any,
    Positive,
    NonNegative,
}

/// `z.number().int()`, then `.positive()` or `.nonnegative()`. The `int`
/// check accepts safe integers only, and it runs before the sign check.
/// The recurring-rule bodies use it.
pub(crate) fn integer(value: Option<&Value>, sign: Sign) -> Result<i64, ApiError> {
    let Some(Value::Number(number)) = value else {
        return Err(expected("number", value));
    };
    // JSON 1.0 is an integer to zod, even when serde_json keeps it as an f64.
    let number = js_number(number);
    if number.is_infinite() {
        return Err(expected("number", value));
    }
    if number.fract() != 0.0 {
        return Err(bad_request("Invalid input: expected int, received number"));
    }
    if number > MAX_SAFE_INTEGER {
        return Err(bad_request(
            "Too big: expected int to be <=9007199254740991",
        ));
    }
    if number < -MAX_SAFE_INTEGER {
        return Err(bad_request(
            "Too small: expected int to be >=-9007199254740991",
        ));
    }
    match sign {
        Sign::Positive if number <= 0.0 => Err(bad_request("Too small: expected number to be >0")),
        Sign::NonNegative if number < 0.0 => {
            Err(bad_request("Too small: expected number to be >=0"))
        }
        _ => Ok(number as i64),
    }
}

/// A ledger split of a body.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct SplitInput {
    pub(crate) account_id: i64,
    pub(crate) amount: i64,
}

// An item of `splits`. No doc comment here: see `crate::body`.
#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SplitBody {
    /// The account ID for this split
    #[schema(inline)]
    account_id: PositiveInt,
    /// Amount in cents. Positive = debit, negative = credit. All splits must sum to zero.
    #[schema(inline)]
    amount: SafeInt,
}

impl SplitBody {
    fn input(&self) -> SplitInput {
        SplitInput {
            account_id: self.account_id.get(),
            amount: self.amount.get(),
        }
    }
}

/// The ledger splits of a body: two or more.
pub(crate) type Splits = MinItems<Nested<SplitBody>, 2>;

fn split_inputs(splits: Splits) -> Vec<SplitInput> {
    splits
        .into_vec()
        .iter()
        .map(|split| split.get().input())
        .collect()
}

string_enum! {
    /// The action of an investment split, as the body holds it.
    pub(crate) enum ActionText {
        Buy = "buy",
        Sell = "sell",
        Dividend = "dividend",
        CapGain = "capGain",
        Fee = "fee",
        Split = "split",
    }
}

impl ActionText {
    fn action(self) -> InvestmentAction {
        match self {
            Self::Buy => InvestmentAction::Buy,
            Self::Sell => InvestmentAction::Sell,
            Self::Dividend => InvestmentAction::Dividend,
            Self::CapGain => InvestmentAction::CapGain,
            Self::Fee => InvestmentAction::Fee,
            Self::Split => InvestmentAction::Split,
        }
    }
}

/// An investment split of a body.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct InvestmentSplitInput {
    pub(crate) security_id: i64,
    pub(crate) action: InvestmentAction,
    pub(crate) shares_micros: i64,
    pub(crate) price_micros: i64,
    pub(crate) fees_cents: Option<i64>,
    pub(crate) split_numerator: Option<i64>,
    pub(crate) split_denominator: Option<i64>,
}

impl InvestmentSplitInput {
    /// A stock split has its ratio. The field types already refuse a ratio
    /// part of zero or less.
    pub(crate) fn has_its_values(&self) -> bool {
        self.action != InvestmentAction::Split
            || (self.split_numerator.is_some() && self.split_denominator.is_some())
    }
}

// An item of `investmentSplits`.
#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub(crate) struct InvestmentSplitBody {
    /// The security ID
    #[schema(inline)]
    security_id: PositiveInt,
    /// Investment action type
    #[schema(inline)]
    action: ActionText,
    /// Number of shares in micros (1,000,000 = 1 share). Always positive.
    #[schema(inline)]
    shares_micros: NonNegativeInt,
    /// Price per share in micros (1,000,000 = $1.00)
    #[schema(inline)]
    price_micros: NonNegativeInt,
    /// Fees in cents
    #[serde(default, deserialize_with = "present")]
    #[schema(inline, nullable = false)]
    fees_cents: Option<NonNegativeInt>,
    /// For stock split: new share ratio numerator
    #[serde(default, deserialize_with = "present")]
    #[schema(inline, nullable = false)]
    split_numerator: Option<PositiveInt>,
    /// For stock split: old share ratio denominator
    #[serde(default, deserialize_with = "present")]
    #[schema(inline, nullable = false)]
    split_denominator: Option<PositiveInt>,
}

impl InvestmentSplitBody {
    fn input(&self) -> InvestmentSplitInput {
        InvestmentSplitInput {
            security_id: self.security_id.get(),
            action: self.action.action(),
            shares_micros: self.shares_micros.get(),
            price_micros: self.price_micros.get(),
            fees_cents: self.fees_cents.as_ref().map(NonNegativeInt::get),
            split_numerator: self.split_numerator.as_ref().map(PositiveInt::get),
            split_denominator: self.split_denominator.as_ref().map(PositiveInt::get),
        }
    }
}

/// The investment splits of a body. The list can be empty.
pub(crate) type InvestmentSplits = MinItems<Nested<InvestmentSplitBody>, 0>;

fn investment_inputs(splits: Option<InvestmentSplits>) -> Option<Vec<InvestmentSplitInput>> {
    splits.map(|splits| {
        splits
            .into_vec()
            .iter()
            .map(|split| split.get().input())
            .collect()
    })
}

// The body of `POST /api/b/{bookId}/transactions`, and
// `CreateTransactionBody` in the API contract.
#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CreateTransactionBody {
    /// Transaction date in YYYY-MM-DD format
    #[schema(inline)]
    date: IsoDate,
    /// Transaction description
    #[serde(default, deserialize_with = "present")]
    #[schema(nullable = false)]
    description: Option<String>,
    /// Additional notes
    #[serde(default, deserialize_with = "present")]
    #[schema(nullable = false)]
    notes: Option<String>,
    /// Payee name. Matched case-insensitively to an existing payee in this book; created if none matches.
    #[serde(default, deserialize_with = "present")]
    #[schema(nullable = false)]
    payee_name: Option<String>,
    /// Check number (only for bank account transactions)
    #[serde(default, deserialize_with = "present")]
    #[schema(nullable = false)]
    check_number: Option<String>,
    /// If true, the transaction's effective date auto-advances to today until reconciled. Useful for checks or expected deposits where the clearing date is unknown.
    #[serde(default, deserialize_with = "present")]
    #[schema(nullable = false)]
    is_floating: Option<bool>,
    /// The recurring rule that the transaction belongs to, which must be a rule of this book. The app sends it to restore a deleted transaction of a rule.
    // No `present`: `null` and a field that is not there both mean no rule.
    #[serde(default)]
    #[schema(inline, nullable = false)]
    recurring_rule_id: Option<PositiveInt>,
    /// If true, the transaction is recorded as already reconciled. If the transaction is floating (isFloating is true), also set isFloating to false and give the cleared date in the same call. If you set only isReconciled, the transaction stays floating, and its effective date keeps moving to today even though it is marked reconciled.
    #[serde(default, deserialize_with = "present")]
    #[schema(nullable = false)]
    is_reconciled: Option<bool>,
    /// Transaction splits (must sum to zero)
    #[schema(inline)]
    splits: Splits,
    /// Investment splits (required if transaction involves investment accounts). A reinvested dividend (DRIP) is one transaction with two investment splits of the same security: a dividend split with sharesMicros 0 and priceMicros 0, and a buy split with the shares, the price and the fee. Its ledger splits are the investment account +G (G = shares x price, in cents), the fee expense account +F when there is a fee, the income account -D (the dividend), and the investment cash account +R (R = D - G - F) only when R is not 0. R must not be negative. Do not add a cash leg in and a cash leg out for the same money.
    #[serde(default, deserialize_with = "present")]
    #[schema(inline, nullable = false)]
    investment_splits: Option<InvestmentSplits>,
}

/// The values of a create.
#[derive(Debug, PartialEq)]
pub(crate) struct CreateTransaction {
    pub(crate) date: String,
    pub(crate) description: Option<String>,
    pub(crate) notes: Option<String>,
    pub(crate) payee_name: Option<String>,
    pub(crate) check_number: Option<String>,
    pub(crate) is_floating: Option<bool>,
    pub(crate) is_reconciled: Option<bool>,
    pub(crate) splits: Vec<SplitInput>,
    pub(crate) investment_splits: Option<Vec<InvestmentSplitInput>>,
    /// The recurring rule that the transaction belongs to: the Undo of a
    /// delete gives it back. The route proves that the rule is in the book.
    pub(crate) recurring_rule_id: Option<i32>,
}

impl CreateTransactionBody {
    pub(crate) fn read(body: &Value) -> Result<CreateTransaction, ApiError> {
        let body: Self = typed_body(body)?;
        // An ID above the int4 range is no rule of this book: the route
        // gives the same message for a rule of another book.
        let recurring_rule_id = body
            .recurring_rule_id
            .map(|id| i32::try_from(id.get()).map_err(|_| bad_request(INVALID_RECURRING_RULE)))
            .transpose()?;
        Ok(CreateTransaction {
            date: body.date.into_string(),
            description: body.description,
            notes: body.notes,
            payee_name: body.payee_name,
            check_number: body.check_number,
            is_floating: body.is_floating,
            is_reconciled: body.is_reconciled,
            splits: split_inputs(body.splits),
            investment_splits: investment_inputs(body.investment_splits),
            recurring_rule_id,
        })
    }
}

// The body of `PUT /api/b/{bookId}/transactions/{id}`, and
// `UpdateTransactionBody` in the API contract.
#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub(crate) struct UpdateTransactionBody {
    /// New date in YYYY-MM-DD format
    #[serde(default, deserialize_with = "present")]
    #[schema(inline, nullable = false)]
    date: Option<IsoDate>,
    /// New description
    #[serde(default, deserialize_with = "present")]
    #[schema(nullable = false)]
    description: Option<String>,
    /// New notes
    #[serde(default, deserialize_with = "present")]
    #[schema(inline, nullable = false)]
    notes: Option<TextOrNull>,
    /// New payee name
    #[serde(default, deserialize_with = "present")]
    #[schema(inline, nullable = false)]
    payee_name: Option<TextOrNull>,
    /// New check number
    #[serde(default, deserialize_with = "present")]
    #[schema(nullable = false)]
    check_number: Option<String>,
    /// Set to true to make the transaction float (effective date = today). Set to false to stop floating.
    #[serde(default, deserialize_with = "present")]
    #[schema(nullable = false)]
    is_floating: Option<bool>,
    /// Set to true to mark the transaction reconciled. If the transaction is floating (isFloating is true), also set isFloating to false and set date to the cleared date in the same call. If you set only isReconciled, the transaction stays floating, and its effective date keeps moving to today even though it is marked reconciled.
    #[serde(default, deserialize_with = "present")]
    #[schema(nullable = false)]
    is_reconciled: Option<bool>,
    /// New splits (replaces all existing, must sum to zero)
    #[serde(default, deserialize_with = "present")]
    #[schema(inline, nullable = false)]
    splits: Option<Splits>,
    /// New investment splits (replaces all existing). A reinvested dividend (DRIP) is one transaction with two investment splits of the same security: a dividend split with sharesMicros 0 and priceMicros 0, and a buy split with the shares, the price and the fee. Its ledger splits are the investment account +G (G = shares x price, in cents), the fee expense account +F when there is a fee, the income account -D (the dividend), and the investment cash account +R (R = D - G - F) only when R is not 0. R must not be negative. Do not add a cash leg in and a cash leg out for the same money.
    #[serde(default, deserialize_with = "present")]
    #[schema(inline, nullable = false)]
    investment_splits: Option<InvestmentSplits>,
    /// The updatedAt value you loaded. When you send it and the transaction changed since, the update is refused (HTTP 409) and nothing changes. Omit it to skip the check.
    #[serde(default, deserialize_with = "present")]
    #[schema(inline, nullable = false)]
    expected_updated_at: Option<IsoTimestamp>,
}

/// The values of an update. Every field is optional. For `notes` and
/// `payeeName`, `Some(None)` is JSON null, which clears the field.
#[derive(Debug, Default, PartialEq)]
pub(crate) struct UpdateTransaction {
    pub(crate) date: Option<String>,
    pub(crate) description: Option<String>,
    pub(crate) notes: Option<Option<String>>,
    pub(crate) payee_name: Option<Option<String>>,
    pub(crate) check_number: Option<String>,
    pub(crate) is_floating: Option<bool>,
    pub(crate) is_reconciled: Option<bool>,
    pub(crate) splits: Option<Vec<SplitInput>>,
    pub(crate) investment_splits: Option<Vec<InvestmentSplitInput>>,
    /// Epoch milliseconds, as JavaScript `new Date(value).getTime()`.
    pub(crate) expected_updated_at: Option<i64>,
}

impl UpdateTransactionBody {
    pub(crate) fn read(body: &Value) -> Result<UpdateTransaction, ApiError> {
        let body: Self = typed_body(body)?;
        Ok(UpdateTransaction {
            date: body.date.map(IsoDate::into_string),
            description: body.description,
            notes: body.notes.map(TextOrNull::into_option),
            payee_name: body.payee_name.map(TextOrNull::into_option),
            check_number: body.check_number,
            is_floating: body.is_floating,
            is_reconciled: body.is_reconciled,
            splits: body.splits.map(split_inputs),
            investment_splits: investment_inputs(body.investment_splits),
            expected_updated_at: body.expected_updated_at.as_ref().map(IsoTimestamp::millis),
        })
    }
}

/// `z.iso.datetime()` with its defaults: a calendar date, `T`, hours,
/// minutes, and seconds, an optional fraction of any length, and `Z`. No
/// offset and no lowercase letters. Returns epoch milliseconds, with the
/// fraction truncated as JavaScript `Date` parsing does.
pub(crate) fn iso_datetime_millis(value: &str) -> Option<i64> {
    let date = value.get(..10).filter(|date| valid_iso_date(date))?;
    let rest = &value.as_bytes()[10..];
    let [b'T', h0, h1, b':', m0, m1, b':', s0, s1, tail @ ..] = rest else {
        return None;
    };
    let digits = [h0, h1, m0, m1, s0, s1];
    if !digits.iter().all(|digit| digit.is_ascii_digit()) {
        return None;
    }
    let pair = |high: &u8, low: &u8| u32::from(high - b'0') * 10 + u32::from(low - b'0');
    let (hour, minute, second) = (pair(h0, h1), pair(m0, m1), pair(s0, s1));
    if hour > 23 || minute > 59 || second > 59 {
        return None;
    }
    let millis = match tail {
        [b'Z'] => 0,
        [b'.', fraction @ .., b'Z']
            if !fraction.is_empty() && fraction.iter().all(u8::is_ascii_digit) =>
        {
            fraction
                .iter()
                .chain(std::iter::repeat(&b'0'))
                .take(3)
                .fold(0, |total, digit| total * 10 + u32::from(digit - b'0'))
        }
        _ => return None,
    };
    let date = NaiveDate::parse_from_str(date, "%Y-%m-%d").ok()?;
    let time = NaiveTime::from_hms_milli_opt(hour, minute, second, millis)?;
    Some(date.and_time(time).and_utc().timestamp_millis())
}

/// `expectedUpdatedAtQuerySchema`, shared by the update body and the delete
/// query string.
pub(crate) fn expected_updated_at(value: Option<&str>) -> Result<i64, ApiError> {
    value
        .and_then(iso_datetime_millis)
        .ok_or_else(|| bad_request(EXPECTED_UPDATED_AT))
}

/// `listTransactionsQuery`, after the route maps each search parameter. The
/// IDs are JavaScript numbers. The handler converts them for an integer
/// column where Node would send them to PostgreSQL.
#[derive(Debug, Default, PartialEq)]
pub(crate) struct ListQuery {
    pub(crate) account_id: Option<i64>,
    pub(crate) account_ids: Option<Vec<i64>>,
    pub(crate) balance_account_id: Option<i64>,
    /// The register of one account. The handler adds the investment-cash
    /// child of an investment account, so the client does not need the
    /// account list first.
    pub(crate) register_account_id: Option<i64>,
    pub(crate) payee_id: Option<i64>,
    pub(crate) recurring_rule_id: Option<i64>,
    pub(crate) start_date: Option<String>,
    pub(crate) end_date: Option<String>,
    pub(crate) include_meta: bool,
    pub(crate) limit: Option<i64>,
    pub(crate) offset: Option<i64>,
    pub(crate) ensure_id: Option<i64>,
    /// The raw `limit`. `"0"`, and only that spelling, means every row.
    pub(crate) limit_param: Option<String>,
}

/// `z.string().min(1).pipe(z.coerce.number().int())` with a sign check, and
/// one message for every failure.
fn number_param(
    value: Option<&String>,
    sign: Sign,
    message: &'static str,
) -> Result<Option<i64>, ApiError> {
    let Some(value) = value else { return Ok(None) };
    let number = (!value.is_empty())
        .then(|| parse_js_number(value))
        .flatten()
        .filter(|number| {
            number.is_finite()
                && number.fract() == 0.0
                && number.abs() <= MAX_SAFE_INTEGER
                && match sign {
                    Sign::Positive => *number > 0.0,
                    Sign::NonNegative => *number >= 0.0,
                    Sign::Any => true,
                }
        })
        .ok_or_else(|| bad_request(message))?;
    Ok(Some(number as i64))
}

pub(crate) fn validate_list_query(params: &HashMap<String, String>) -> Result<ListQuery, ApiError> {
    // `?? undefined` keeps an empty value, which then fails. `|| undefined`
    // drops it, as if the parameter were absent.
    let kept = |key: &str| params.get(key);
    let dropped = |key: &str| params.get(key).filter(|value| !value.is_empty());
    let date = |key: &str| match dropped(key) {
        Some(value) if !valid_iso_date(value) => Err(bad_request("Invalid ISO date")),
        value => Ok(value.cloned()),
    };
    Ok(ListQuery {
        account_id: number_param(kept("accountId"), Sign::Positive, "Invalid accountId")?,
        account_ids: kept("accountIds")
            .map(|value| {
                // `parseInt(id.trim(), 10)`, keeping the finite results.
                let ids: Vec<i64> = value
                    .split(',')
                    .filter_map(|id| parse_int_prefix_number(id.trim_matches(is_js_whitespace)))
                    .filter(|id| id.is_finite())
                    .map(|id| id as i64)
                    .collect();
                if ids.is_empty() {
                    Err(bad_request("Invalid accountIds"))
                } else {
                    Ok(ids)
                }
            })
            .transpose()?,
        balance_account_id: number_param(
            kept("balanceAccountId"),
            Sign::Positive,
            "Invalid balanceAccountId",
        )?,
        register_account_id: number_param(
            kept("registerAccountId"),
            Sign::Positive,
            "Invalid registerAccountId",
        )?,
        payee_id: number_param(kept("payeeId"), Sign::Positive, "Invalid payeeId")?,
        recurring_rule_id: number_param(
            kept("recurringRuleId"),
            Sign::Positive,
            "Invalid recurringRuleId",
        )?,
        start_date: date("startDate")?,
        end_date: date("endDate")?,
        include_meta: kept("includeMeta").is_some_and(|value| value == "true"),
        limit: number_param(dropped("limit"), Sign::NonNegative, "Invalid limit")?,
        offset: number_param(dropped("offset"), Sign::NonNegative, "Invalid offset")?,
        ensure_id: number_param(dropped("ensureId"), Sign::Positive, "Invalid ensureId")?,
        limit_param: dropped("limit").cloned(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{body::to_bytes, response::IntoResponse};
    use serde_json::json;

    async fn message(result: Result<impl std::fmt::Debug, ApiError>) -> String {
        let response = result.unwrap_err().into_response();
        assert_eq!(response.status(), StatusCode::BAD_REQUEST);
        let body: Value =
            serde_json::from_slice(&to_bytes(response.into_body(), 1024).await.unwrap()).unwrap();
        body["error"].as_str().unwrap().to_owned()
    }

    fn two_splits() -> Value {
        json!([{"accountId": 1, "amount": -5}, {"accountId": 2, "amount": 5}])
    }

    fn with_splits(fields: Value) -> Value {
        let mut body = json!({"date": "2025-01-01", "splits": two_splits()});
        body.as_object_mut()
            .unwrap()
            .extend(fields.as_object().unwrap().clone());
        body
    }

    fn buy(fields: Value) -> Value {
        let mut split =
            json!({"securityId": 1, "action": "buy", "sharesMicros": 1, "priceMicros": 0});
        split
            .as_object_mut()
            .unwrap()
            .extend(fields.as_object().unwrap().clone());
        with_splits(json!({ "investmentSplits": [split] }))
    }

    #[tokio::test]
    async fn a_create_refusal_names_the_field() {
        let actions = "must be one of: buy, sell, dividend, capGain, fee, split";
        for (body, expected) in [
            (
                json!(null),
                "The request body must be a JSON object".to_owned(),
            ),
            (
                json!([]),
                "The request body must be a JSON object".to_owned(),
            ),
            (json!({}), "missing field `date`".to_owned()),
            (
                json!({"date": "2025-01-01"}),
                "missing field `splits`".to_owned(),
            ),
            (
                json!({"date": "2023-02-29", "splits": two_splits()}),
                "date: must be a date as YYYY-MM-DD".to_owned(),
            ),
            (
                json!({"date": 5, "splits": two_splits()}),
                "date: must be a date as YYYY-MM-DD".to_owned(),
            ),
            (
                json!({"date": "2025-01-01", "splits": [{"accountId": "x", "amount": 1}]}),
                "splits: accountId: must be a positive integer".to_owned(),
            ),
            (
                json!({"date": "2025-01-01", "splits": [{"accountId": 0, "amount": 1}]}),
                "splits: accountId: must be a positive integer".to_owned(),
            ),
            (
                json!({"date": "2025-01-01", "splits": [{"accountId": 1e17, "amount": 1}, {"accountId": 1, "amount": 1}]}),
                "splits: accountId: must be a positive integer".to_owned(),
            ),
            (
                json!({"date": "2025-01-01", "splits": [{"accountId": 1, "amount": -1e17}, {"accountId": 1, "amount": 1}]}),
                "splits: amount: must be an integer".to_owned(),
            ),
            (
                json!({"date": "2025-01-01", "splits": [{"accountId": 1, "amount": 1.5}, {"accountId": 1, "amount": 1}]}),
                "splits: amount: must be an integer".to_owned(),
            ),
            (
                json!({"date": "2025-01-01", "splits": [{"accountId": 1}]}),
                "splits: missing field `amount`".to_owned(),
            ),
            (
                json!({"date": "2025-01-01", "splits": [null, null]}),
                "splits: must be an object".to_owned(),
            ),
            (
                json!({"date": "2025-01-01", "splits": [{"accountId": 1, "amount": 1}]}),
                "splits: must have at least 2 items".to_owned(),
            ),
            (
                json!({"date": "2025-01-01", "splits": "x"}),
                "splits: invalid type: string \"x\", expected a sequence".to_owned(),
            ),
            (
                with_splits(json!({"checkNumber": null})),
                "checkNumber: invalid type: null, expected a string".to_owned(),
            ),
            (
                with_splits(json!({"notes": null})),
                "notes: invalid type: null, expected a string".to_owned(),
            ),
            (
                with_splits(json!({"isFloating": "true"})),
                "isFloating: invalid type: string \"true\", expected a boolean".to_owned(),
            ),
            (
                with_splits(json!({"investmentSplits": {}})),
                "investmentSplits: invalid type: map, expected a sequence".to_owned(),
            ),
            (
                with_splits(json!({"investmentSplits": null})),
                "investmentSplits: invalid type: null, expected a sequence".to_owned(),
            ),
            (
                with_splits(json!({"investmentSplits": [{}]})),
                "investmentSplits: missing field `securityId`".to_owned(),
            ),
            (
                buy(json!({"action": 5})),
                format!("investmentSplits: action: {actions}"),
            ),
            (
                buy(json!({"sharesMicros": -1})),
                "investmentSplits: sharesMicros: must be an integer of 0 or more".to_owned(),
            ),
            (
                buy(json!({"feesCents": null})),
                "investmentSplits: feesCents: must be an integer of 0 or more".to_owned(),
            ),
            (
                buy(json!({"splitNumerator": 0})),
                "investmentSplits: splitNumerator: must be a positive integer".to_owned(),
            ),
            (
                with_splits(json!({"recurringRuleId": 0})),
                "recurringRuleId: must be a positive integer".to_owned(),
            ),
            (
                with_splits(json!({"recurringRuleId": 3_000_000_000_i64})),
                INVALID_RECURRING_RULE.to_owned(),
            ),
        ] {
            assert_eq!(
                message(CreateTransactionBody::read(&body)).await,
                expected,
                "{body}"
            );
        }
    }

    #[test]
    fn a_create_reads_its_fields_and_ignores_the_others() {
        let valid = CreateTransactionBody::read(&json!({
            "date": "0000-01-01", "splits": two_splits(), "bookId": 9, "recurringRuleId": null,
            "investmentSplits": [{"securityId": 1, "action": "split", "sharesMicros": 0, "priceMicros": 0, "splitNumerator": 2.0, "splitDenominator": 1}],
        }))
        .unwrap();
        assert_eq!(valid.date, "0000-01-01");
        assert_eq!(
            valid.splits,
            [
                SplitInput {
                    account_id: 1,
                    amount: -5
                },
                SplitInput {
                    account_id: 2,
                    amount: 5
                }
            ]
        );
        assert_eq!(valid.recurring_rule_id, None);
        let split = &valid.investment_splits.unwrap()[0];
        assert_eq!(split.action, InvestmentAction::Split);
        assert_eq!(split.split_numerator, Some(2));
        assert!(split.has_its_values());
        let ruled =
            CreateTransactionBody::read(&with_splits(json!({"recurringRuleId": 7}))).unwrap();
        assert_eq!(ruled.recurring_rule_id, Some(7));
    }

    #[test]
    fn a_stock_split_needs_its_ratio() {
        let split = |numerator: Option<i64>, denominator: Option<i64>| InvestmentSplitInput {
            security_id: 1,
            action: InvestmentAction::Split,
            shares_micros: 0,
            price_micros: 0,
            fees_cents: None,
            split_numerator: numerator,
            split_denominator: denominator,
        };
        assert!(split(Some(2), Some(1)).has_its_values());
        assert!(!split(Some(2), None).has_its_values());
        assert!(!split(None, Some(1)).has_its_values());
        let buy = InvestmentSplitInput {
            action: InvestmentAction::Buy,
            ..split(None, None)
        };
        assert!(buy.has_its_values());
    }

    #[tokio::test]
    async fn an_update_accepts_partial_bodies_and_nullable_fields() {
        assert_eq!(
            UpdateTransactionBody::read(&json!({})).unwrap(),
            UpdateTransaction::default()
        );
        let cleared =
            UpdateTransactionBody::read(&json!({"notes": null, "payeeName": null})).unwrap();
        assert_eq!(cleared.notes, Some(None));
        assert_eq!(cleared.payee_name, Some(None));
        let stamped = UpdateTransactionBody::read(&json!({
            "expectedUpdatedAt": "2025-01-01T00:00:00.123Z", "notes": "n", "splits": two_splits()
        }))
        .unwrap();
        assert_eq!(stamped.expected_updated_at, Some(1_735_689_600_123));
        assert_eq!(stamped.notes, Some(Some("n".to_owned())));
        assert_eq!(stamped.splits.map(|splits| splits.len()), Some(2));
        for (body, expected) in [
            (json!(null), "The request body must be a JSON object"),
            (json!([]), "The request body must be a JSON object"),
            (json!({"splits": []}), "splits: must have at least 2 items"),
            (
                json!({"splits": null}),
                "splits: invalid type: null, expected a sequence",
            ),
            (json!({"date": null}), "date: must be a date as YYYY-MM-DD"),
            (
                json!({"description": null}),
                "description: invalid type: null, expected a string",
            ),
            (
                json!({"checkNumber": null}),
                "checkNumber: invalid type: null, expected a string",
            ),
            (json!({"notes": 5}), "notes: must be a string or null"),
            (
                json!({"investmentSplits": null}),
                "investmentSplits: invalid type: null, expected a sequence",
            ),
            (
                json!({"expectedUpdatedAt": 5}),
                "expectedUpdatedAt: must be an ISO timestamp",
            ),
            (
                json!({"expectedUpdatedAt": null}),
                "expectedUpdatedAt: must be an ISO timestamp",
            ),
        ] {
            assert_eq!(
                message(UpdateTransactionBody::read(&body)).await,
                expected,
                "{body}"
            );
        }
    }

    #[test]
    fn iso_datetime_matches_zod_and_javascript_date() {
        for (value, millis) in [
            ("2025-01-01T00:00:00Z", Some(1_735_689_600_000)),
            ("2025-01-01T00:00:00.1239Z", Some(1_735_689_600_123)),
            ("2025-01-01T00:00:00.9999999Z", Some(1_735_689_600_999)),
            ("2025-01-01T00:00:00.12Z", Some(1_735_689_600_120)),
            ("0000-01-01T00:00:00Z", Some(-62_167_219_200_000)),
            ("2025-01-01", None),
            ("2025-01-01T00:00:00+01:00", None),
            ("2025-01-01T00:00Z", None),
            ("2025-01-01T00:00:00", None),
            ("2025-01-01T00:00:00.Z", None),
            ("2025-01-01T00:00:60Z", None),
            ("2025-01-01T24:00:00Z", None),
            ("2025-02-30T00:00:00Z", None),
            ("2025-01-01t00:00:00z", None),
            ("2025-01-01 00:00:00Z", None),
            ("2025-01-01T00:00:00,1Z", None),
            ("", None),
            ("2025-01-0é", None),
        ] {
            assert_eq!(iso_datetime_millis(value), millis, "{value}");
        }
    }

    #[tokio::test]
    async fn list_query_matches_the_route_mapping() {
        let params = |pairs: &[(&str, &str)]| {
            pairs
                .iter()
                .map(|(key, value)| ((*key).to_owned(), (*value).to_owned()))
                .collect::<HashMap<_, _>>()
        };
        for (pairs, expected) in [
            (vec![("accountId", "")], "Invalid accountId"),
            (vec![("accountId", "1.5")], "Invalid accountId"),
            (vec![("accountId", "0")], "Invalid accountId"),
            (vec![("accountId", "1e400")], "Invalid accountId"),
            (vec![("accountId", "Infinity")], "Invalid accountId"),
            (vec![("accountIds", "")], "Invalid accountIds"),
            (vec![("accountIds", ",")], "Invalid accountIds"),
            (
                vec![("registerAccountId", "0")],
                "Invalid registerAccountId",
            ),
            (vec![("limit", "-1")], "Invalid limit"),
            (vec![("offset", "1.5")], "Invalid offset"),
            (vec![("startDate", "2025-13-01")], "Invalid ISO date"),
            (
                vec![("endDate", "x"), ("accountId", "x")],
                "Invalid accountId",
            ),
            (vec![("ensureId", "-2")], "Invalid ensureId"),
            (
                vec![("includeMeta", "true"), ("payeeId", "")],
                "Invalid payeeId",
            ),
        ] {
            assert_eq!(
                message(validate_list_query(&params(&pairs))).await,
                expected,
                "{pairs:?}"
            );
        }
        let query = validate_list_query(&params(&[
            ("accountId", " 5 "),
            ("accountIds", "a,,3x, 4"),
            ("balanceAccountId", "0x10"),
            ("registerAccountId", "7"),
            ("payeeId", "1e3"),
            ("recurringRuleId", "99999999999"),
            ("startDate", ""),
            ("limit", ""),
            ("offset", "0"),
            ("includeMeta", "TRUE"),
        ]))
        .unwrap();
        assert_eq!(
            query,
            ListQuery {
                account_id: Some(5),
                account_ids: Some(vec![3, 4]),
                balance_account_id: Some(16),
                register_account_id: Some(7),
                payee_id: Some(1000),
                recurring_rule_id: Some(99_999_999_999),
                offset: Some(0),
                ..ListQuery::default()
            }
        );
        let everything = validate_list_query(&params(&[("limit", "0")])).unwrap();
        assert_eq!(
            (everything.limit, everything.limit_param.as_deref()),
            (Some(0), Some("0"))
        );
    }
}
