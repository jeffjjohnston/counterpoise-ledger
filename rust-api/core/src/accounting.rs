//! Cent and micro arithmetic and shared account rules. No database access.

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::formatters::parse_date;

const INT4_MIN: i64 = i32::MIN as i64;
const INT4_MAX: i64 = i32::MAX as i64;
const MICROS_PRODUCT_PER_CENT: i128 = 10_000_000_000;

pub fn is_valid_date_string(value: &str) -> bool {
    parse_date(value).is_some_and(|date| chrono::Datelike::year(&date) >= 100)
}

pub fn validate_splits(amounts: &[i64]) -> bool {
    amounts
        .iter()
        .all(|amount| (INT4_MIN..=INT4_MAX).contains(amount))
        && amounts
            .iter()
            .map(|amount| i128::from(*amount))
            .sum::<i128>()
            == 0
}

pub fn validate_splits_payload(amounts: &[Value]) -> bool {
    let Some(amounts) = amounts
        .iter()
        .map(|amount| {
            let number = amount.as_f64()?;
            (number.is_finite()
                && number.fract() == 0.0
                && number >= INT4_MIN as f64
                && number <= INT4_MAX as f64)
                .then_some(number as i64)
        })
        .collect::<Option<Vec<_>>>()
    else {
        return false;
    };
    validate_splits(&amounts)
}

/// JavaScript's `Math.round`, whose half ties go toward positive infinity.
pub fn round_js(value: f64) -> i64 {
    let floor = value.floor();
    (if value - floor >= 0.5 {
        floor + 1.0
    } else {
        floor
    }) as i64
}

/// `round_js(a * b / c)` in exact integer arithmetic, for a positive `c`.
/// A product of cents and micros passes 2^53 (a lot of $100,000 and 1,000
/// shares), where `f64` loses the low digits; `i128` does not.
/// `Math.round(x)` is `floor(x + 1/2)`, so the result is
/// `floor((2ab + c) / 2c)`. A result outside `i64` saturates.
pub fn mul_div_round(a: i64, b: i64, c: i64) -> i64 {
    debug_assert!(c > 0, "mul_div_round needs a positive divisor");
    let c = i128::from(c.max(1));
    let value = (2 * i128::from(a) * i128::from(b) + c).div_euclid(2 * c);
    i64::try_from(value).unwrap_or(if value < 0 { i64::MIN } else { i64::MAX })
}

pub fn try_gross_amount_cents(shares_micros: i64, price_micros: i64) -> Option<i64> {
    let product = i128::from(shares_micros) * i128::from(price_micros);
    let floor = product.div_euclid(MICROS_PRODUCT_PER_CENT);
    let remainder = product.rem_euclid(MICROS_PRODUCT_PER_CENT);
    i64::try_from(floor + i128::from(remainder * 2 >= MICROS_PRODUCT_PER_CENT)).ok()
}

pub fn gross_amount_cents(shares_micros: i64, price_micros: i64) -> i64 {
    try_gross_amount_cents(shares_micros, price_micros).unwrap_or({
        if (shares_micros < 0) ^ (price_micros < 0) {
            i64::MIN
        } else {
            i64::MAX
        }
    })
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum InvestmentAction {
    Buy,
    Sell,
    Dividend,
    CapGain,
    Fee,
    Split,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InvestmentActionInput {
    pub action: InvestmentAction,
    pub shares_micros: i64,
    pub price_micros: i64,
    #[serde(default)]
    pub fees_cents: i64,
    pub split_numerator: Option<i64>,
    pub split_denominator: Option<i64>,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct InvestmentActionSplit {
    pub amount: i64,
    pub role: String,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct InvestmentSplit {
    pub account_id: i64,
    pub amount: i64,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IncomeBuilderInput {
    pub cash_account_id: i64,
    pub income_account_id: i64,
    pub amount_cents: i64,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BuyBuilderInput {
    pub security_account_id: i64,
    pub cash_account_id: i64,
    pub fee_account_id: Option<i64>,
    pub shares_micros: i64,
    pub price_micros: i64,
    #[serde(default)]
    pub fees_cents: i64,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SellBuilderInput {
    pub security_account_id: i64,
    pub cash_account_id: i64,
    pub fee_account_id: Option<i64>,
    pub gain_loss_account_id: Option<i64>,
    pub shares_micros: i64,
    pub price_micros: i64,
    #[serde(default)]
    pub fees_cents: i64,
    pub cost_basis_cents: Option<i64>,
}

pub fn build_dividend_splits(input: &IncomeBuilderInput) -> Vec<InvestmentSplit> {
    vec![
        InvestmentSplit {
            account_id: input.cash_account_id,
            amount: input.amount_cents,
        },
        InvestmentSplit {
            account_id: input.income_account_id,
            amount: input.amount_cents.saturating_neg(),
        },
    ]
}

pub fn build_cap_gain_splits(input: &IncomeBuilderInput) -> Vec<InvestmentSplit> {
    build_dividend_splits(input)
}

pub fn build_buy_splits(input: &BuyBuilderInput) -> Result<Vec<InvestmentSplit>, &'static str> {
    let gross = try_gross_amount_cents(input.shares_micros, input.price_micros)
        .ok_or("Amount exceeds i64 cents.")?;
    if input.fees_cents > 0 && input.fee_account_id.is_none() {
        return Err("feeAccountId is required when feesCents is provided.");
    }
    let mut splits = vec![InvestmentSplit {
        account_id: input.security_account_id,
        amount: gross,
    }];
    if input.fees_cents > 0 {
        splits.push(InvestmentSplit {
            account_id: input.fee_account_id.unwrap(),
            amount: input.fees_cents,
        });
    }
    let cash = gross
        .checked_add(input.fees_cents)
        .and_then(i64::checked_neg)
        .ok_or("Amount exceeds i64 cents.")?;
    splits.push(InvestmentSplit {
        account_id: input.cash_account_id,
        amount: cash,
    });
    Ok(splits)
}

pub fn build_sell_splits(input: &SellBuilderInput) -> Result<Vec<InvestmentSplit>, &'static str> {
    let gross = try_gross_amount_cents(input.shares_micros, input.price_micros)
        .ok_or("Amount exceeds i64 cents.")?;
    let security_amount = input.cost_basis_cents.unwrap_or(gross);
    let gain_loss = input
        .cost_basis_cents
        .map_or(Some(0), |basis| gross.checked_sub(basis))
        .ok_or("Amount exceeds i64 cents.")?;
    if input.fees_cents > 0 && input.fee_account_id.is_none() {
        return Err("feeAccountId is required when feesCents is provided.");
    }
    if gain_loss != 0 && input.gain_loss_account_id.is_none() {
        return Err("gainLossAccountId is required when costBasisCents produces a gain or loss.");
    }
    let net_cash = gross
        .checked_sub(input.fees_cents)
        .ok_or("Amount exceeds i64 cents.")?;
    let security_offset = security_amount
        .checked_neg()
        .ok_or("Amount exceeds i64 cents.")?;
    let gain_loss_offset = gain_loss.checked_neg().ok_or("Amount exceeds i64 cents.")?;
    let mut splits = vec![InvestmentSplit {
        account_id: input.cash_account_id,
        amount: net_cash,
    }];
    if input.fees_cents > 0 {
        splits.push(InvestmentSplit {
            account_id: input.fee_account_id.unwrap(),
            amount: input.fees_cents,
        });
    }
    if gain_loss != 0 {
        splits.push(InvestmentSplit {
            account_id: input.gain_loss_account_id.unwrap(),
            amount: gain_loss_offset,
        });
    }
    splits.push(InvestmentSplit {
        account_id: input.security_account_id,
        amount: security_offset,
    });
    Ok(splits)
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReinvestBuilderInput {
    pub security_account_id: i64,
    pub cash_account_id: i64,
    pub income_account_id: i64,
    pub fee_account_id: Option<i64>,
    pub dividend_cents: i64,
    pub shares_micros: i64,
    pub price_micros: i64,
    #[serde(default)]
    pub fees_cents: i64,
}

/// One investment split of a reinvested dividend, without its account and
/// security, which the caller adds.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ReinvestActionSplit {
    pub action: InvestmentAction,
    pub shares_micros: i64,
    pub price_micros: i64,
    pub fees_cents: i64,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ReinvestSplits {
    pub splits: Vec<InvestmentSplit>,
    pub investment_splits: Vec<ReinvestActionSplit>,
}

/// A reinvested dividend (DRIP) as one transaction: a dividend `D` buys
/// shares for `G = shares x price` and pays the fee `F`. The rest
/// `R = D - G - F` goes to the cash account.
///
/// Ledger legs: investment account `+G`, fee account `+F` (only when `F > 0`),
/// income account `-D`, cash account `+R` (only when `R != 0`). The
/// investment splits are a `dividend` split with no shares and a `buy` split
/// with the shares, the price and the fee. The lot of the buy has the basis
/// `G + F`.
///
/// A negative `R` is refused: the shares would cost more than the dividend.
/// Record the extra cash as a second buy.
pub fn build_reinvest_splits(input: &ReinvestBuilderInput) -> Result<ReinvestSplits, &'static str> {
    if input.dividend_cents <= 0 {
        return Err("dividendCents must be greater than zero.");
    }
    if input.shares_micros <= 0 || input.price_micros <= 0 {
        return Err("sharesMicros and priceMicros must be greater than zero.");
    }
    if input.fees_cents < 0 {
        return Err("feesCents must not be negative.");
    }
    if input.fees_cents > 0 && input.fee_account_id.is_none() {
        return Err("feeAccountId is required when feesCents is provided.");
    }
    let gross = try_gross_amount_cents(input.shares_micros, input.price_micros)
        .ok_or("Amount exceeds i64 cents.")?;
    let remainder = input
        .dividend_cents
        .checked_sub(gross)
        .and_then(|rest| rest.checked_sub(input.fees_cents))
        .ok_or("Amount exceeds i64 cents.")?;
    if remainder < 0 {
        return Err("The shares and the fee cost more than the dividend.");
    }
    let mut splits = vec![InvestmentSplit {
        account_id: input.security_account_id,
        amount: gross,
    }];
    if let (true, Some(fee_account_id)) = (input.fees_cents > 0, input.fee_account_id) {
        splits.push(InvestmentSplit {
            account_id: fee_account_id,
            amount: input.fees_cents,
        });
    }
    splits.push(InvestmentSplit {
        account_id: input.income_account_id,
        amount: -input.dividend_cents,
    });
    if remainder != 0 {
        splits.push(InvestmentSplit {
            account_id: input.cash_account_id,
            amount: remainder,
        });
    }
    Ok(ReinvestSplits {
        splits,
        investment_splits: vec![
            ReinvestActionSplit {
                action: InvestmentAction::Dividend,
                shares_micros: 0,
                price_micros: 0,
                fees_cents: 0,
            },
            ReinvestActionSplit {
                action: InvestmentAction::Buy,
                shares_micros: input.shares_micros,
                price_micros: input.price_micros,
                fees_cents: input.fees_cents,
            },
        ],
    })
}

/// The price that spends the dividend less the fee on the shares:
/// `(D - F) / shares`, rounded down to micros. Rounded down, the gross amount
/// of the buy is never more than `D - F`, so the cash rest is not negative.
/// `None` when there are no shares, nothing to spend, or the price rounds
/// down to zero.
pub fn reinvest_price_micros(
    dividend_cents: i64,
    fees_cents: i64,
    shares_micros: i64,
) -> Option<i64> {
    let spend = i128::from(dividend_cents) - i128::from(fees_cents);
    if shares_micros <= 0 || spend <= 0 {
        return None;
    }
    i64::try_from(spend * MICROS_PRODUCT_PER_CENT / i128::from(shares_micros))
        .ok()
        .filter(|price| *price > 0)
}

pub fn map_investment_action_to_splits(
    input: &InvestmentActionInput,
) -> Vec<InvestmentActionSplit> {
    let gross = gross_amount_cents(input.shares_micros, input.price_micros);
    let fees = input.fees_cents;
    let pair = |first: (&str, i64), second: (&str, i64)| {
        vec![
            InvestmentActionSplit {
                role: first.0.to_owned(),
                amount: first.1,
            },
            InvestmentActionSplit {
                role: second.0.to_owned(),
                amount: second.1,
            },
        ]
    };
    match input.action {
        InvestmentAction::Buy => {
            let mut splits = vec![InvestmentActionSplit {
                role: "security".into(),
                amount: gross,
            }];
            if fees > 0 {
                splits.push(InvestmentActionSplit {
                    role: "expense".into(),
                    amount: fees,
                });
            }
            splits.push(InvestmentActionSplit {
                role: "cash".into(),
                amount: gross.saturating_add(fees).saturating_neg(),
            });
            splits
        }
        InvestmentAction::Sell => {
            let mut splits = vec![InvestmentActionSplit {
                role: "cash".into(),
                amount: gross.saturating_sub(fees),
            }];
            if fees > 0 {
                splits.push(InvestmentActionSplit {
                    role: "expense".into(),
                    amount: fees,
                });
            }
            splits.push(InvestmentActionSplit {
                role: "security".into(),
                amount: gross.saturating_neg(),
            });
            splits
        }
        InvestmentAction::Dividend | InvestmentAction::CapGain => {
            pair(("cash", gross), ("income", gross.saturating_neg()))
        }
        InvestmentAction::Fee => {
            let amount = if fees > 0 { fees } else { gross };
            pair(("expense", amount), ("cash", amount.saturating_neg()))
        }
        InvestmentAction::Split => vec![],
    }
}

pub fn validate_investment_action(input: &InvestmentActionInput) -> bool {
    if input.shares_micros < 0 || input.price_micros < 0 || input.fees_cents < 0 {
        return false;
    }
    if input.action == InvestmentAction::Split {
        return input.split_numerator.is_some_and(|n| n > 0)
            && input.split_denominator.is_some_and(|d| d > 0);
    }
    let Some(gross) = try_gross_amount_cents(input.shares_micros, input.price_micros) else {
        return false;
    };
    match input.action {
        InvestmentAction::Fee if input.fees_cents <= 0 && gross <= 0 => return false,
        InvestmentAction::Buy | InvestmentAction::Sell if gross <= 0 => return false,
        _ => {}
    }
    let splits = map_investment_action_to_splits(input);
    validate_splits(&splits.iter().map(|split| split.amount).collect::<Vec<_>>())
}

pub fn validate_investment_actions(inputs: &[InvestmentActionInput]) -> bool {
    inputs.iter().all(validate_investment_action)
}

/// Validate the untrusted JSON boundary before converting amounts to integer micros.
pub fn validate_investment_split_payload(input: &Value) -> bool {
    let finite = |key: &str| {
        input
            .get(key)
            .and_then(Value::as_f64)
            .is_some_and(f64::is_finite)
    };
    let optional_finite = |key: &str| {
        input
            .get(key)
            .is_none_or(|value| value.as_f64().is_some_and(f64::is_finite))
    };
    let optional_integer = |key: &str| {
        input.get(key).is_none_or(|value| {
            value
                .as_f64()
                .is_some_and(|number| number.is_finite() && number.fract() == 0.0)
        })
    };
    if !finite("securityId")
        || !finite("sharesMicros")
        || !finite("priceMicros")
        || !optional_finite("feesCents")
        || !optional_integer("splitNumerator")
        || !optional_integer("splitDenominator")
    {
        return false;
    }
    if input["action"] == "split" {
        return input["splitNumerator"].as_f64().is_some_and(|n| n > 0.0)
            && input["splitDenominator"].as_f64().is_some_and(|d| d > 0.0);
    }
    true
}

pub const ACCOUNT_TYPE_LABELS: [(&str, &str); 5] = [
    ("asset", "Assets"),
    ("liability", "Liabilities"),
    ("equity", "Equity"),
    ("income", "Income"),
    ("expense", "Expenses"),
];

pub const ACCOUNT_SUBTYPE_LABELS: [(&str, &str); 6] = [
    ("bank", "Bank Account"),
    ("credit_card", "Credit Card"),
    ("loan", "Loan"),
    ("investment", "Investment"),
    ("cash", "Cash"),
    ("other", "Other"),
];

pub fn account_type_label(account_type: &str) -> Option<&'static str> {
    ACCOUNT_TYPE_LABELS
        .iter()
        .find(|(key, _)| *key == account_type)
        .map(|(_, label)| *label)
}

pub fn account_subtype_label(subtype: &str) -> Option<&'static str> {
    ACCOUNT_SUBTYPE_LABELS
        .iter()
        .find(|(key, _)| *key == subtype)
        .map(|(_, label)| *label)
}

pub fn normal_balance_sign(account_type: &str) -> i64 {
    match account_type {
        "liability" | "equity" | "income" => -1,
        _ => 1,
    }
}

pub fn display_balance(balance: i64, account_type: &str) -> i64 {
    balance.saturating_mul(normal_balance_sign(account_type))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mul_div_round_is_exact_where_f64_is_not() {
        // Half ties go up, as Math.round.
        assert_eq!(mul_div_round(1, 1, 2), 1);
        assert_eq!(mul_div_round(-1, 1, 2), 0);
        assert_eq!(mul_div_round(5, 3, 4), 4);
        // $100,000.03 of basis on 1,999.999998 shares, half of them sold.
        // The exact answer is the tie 5,000,001.5, which rounds up. The
        // product is odd and past 2^53, so f64 rounds it down first and
        // gives 5,000,001.
        let (basis, taken, shares) = (10_000_003, 999_999_999, 1_999_999_998);
        assert_eq!(mul_div_round(basis, taken, shares), 5_000_002);
        assert_eq!(
            round_js(basis as f64 * taken as f64 / shares as f64),
            5_000_001
        );
        // A large product with an exact third.
        assert_eq!(
            mul_div_round(9_007_199_254_740_993, 3, 9),
            3_002_399_751_580_331
        );
    }

    #[test]
    fn oversized_investment_amounts_are_rejected_without_panicking() {
        let action = InvestmentActionInput {
            action: InvestmentAction::Buy,
            shares_micros: 1_000_000_000_000_000,
            price_micros: 100_000_000_000_000,
            fees_cents: 0,
            split_numerator: None,
            split_denominator: None,
        };
        assert!(!validate_investment_action(&action));
        assert!(!map_investment_action_to_splits(&action).is_empty());
        assert!(
            build_buy_splits(&BuyBuilderInput {
                security_account_id: 1,
                cash_account_id: 2,
                fee_account_id: None,
                shares_micros: action.shares_micros,
                price_micros: action.price_micros,
                fees_cents: 0,
            })
            .is_err()
        );
        assert!(
            build_sell_splits(&SellBuilderInput {
                security_account_id: 1,
                cash_account_id: 2,
                fee_account_id: None,
                gain_loss_account_id: None,
                shares_micros: action.shares_micros,
                price_micros: action.price_micros,
                fees_cents: 0,
                cost_basis_cents: None,
            })
            .is_err()
        );
    }

    #[test]
    fn fees_that_overflow_cash_offset_are_rejected() {
        let input = BuyBuilderInput {
            security_account_id: 1,
            cash_account_id: 2,
            fee_account_id: Some(3),
            shares_micros: 1_000_000,
            price_micros: 1_000_000,
            fees_cents: i64::MAX,
        };
        assert!(build_buy_splits(&input).is_err());
    }

    fn reinvest(dividend: i64, shares: i64, price: i64, fees: i64) -> ReinvestBuilderInput {
        ReinvestBuilderInput {
            security_account_id: 1,
            cash_account_id: 2,
            income_account_id: 3,
            fee_account_id: (fees != 0).then_some(4),
            dividend_cents: dividend,
            shares_micros: shares,
            price_micros: price,
            fees_cents: fees,
        }
    }

    fn sum(splits: &ReinvestSplits) -> i64 {
        splits.splits.iter().map(|split| split.amount).sum()
    }

    #[test]
    fn reinvest_with_no_remainder_has_no_cash_leg() {
        // $100.00 buys 2 shares at $50.00.
        let built = build_reinvest_splits(&reinvest(10_000, 2_000_000, 50_000_000, 0)).unwrap();
        assert_eq!(
            built.splits,
            vec![
                InvestmentSplit {
                    account_id: 1,
                    amount: 10_000
                },
                InvestmentSplit {
                    account_id: 3,
                    amount: -10_000
                },
            ]
        );
        assert_eq!(sum(&built), 0);
        assert_eq!(
            built.investment_splits,
            vec![
                ReinvestActionSplit {
                    action: InvestmentAction::Dividend,
                    shares_micros: 0,
                    price_micros: 0,
                    fees_cents: 0,
                },
                ReinvestActionSplit {
                    action: InvestmentAction::Buy,
                    shares_micros: 2_000_000,
                    price_micros: 50_000_000,
                    fees_cents: 0,
                },
            ]
        );
    }

    #[test]
    fn reinvest_puts_the_remainder_and_the_fee_on_their_accounts() {
        // $100.00 less a $1.00 fee buys 1.5 shares at $65.00 ($97.50); $1.50 stays as cash.
        let built = build_reinvest_splits(&reinvest(10_000, 1_500_000, 65_000_000, 100)).unwrap();
        assert_eq!(
            built.splits,
            vec![
                InvestmentSplit {
                    account_id: 1,
                    amount: 9_750
                },
                InvestmentSplit {
                    account_id: 4,
                    amount: 100
                },
                InvestmentSplit {
                    account_id: 3,
                    amount: -10_000
                },
                InvestmentSplit {
                    account_id: 2,
                    amount: 150
                },
            ]
        );
        assert_eq!(sum(&built), 0);
        assert_eq!(built.investment_splits[1].fees_cents, 100);
    }

    #[test]
    fn reinvest_refuses_bad_input() {
        let refused = |input: ReinvestBuilderInput| build_reinvest_splits(&input).is_err();
        assert!(refused(reinvest(0, 1_000_000, 1_000_000, 0)));
        assert!(refused(reinvest(-5, 1_000_000, 1_000_000, 0)));
        assert!(refused(reinvest(10_000, 0, 1_000_000, 0)));
        assert!(refused(reinvest(10_000, 1_000_000, 0, 0)));
        assert!(refused(reinvest(10_000, 1_000_000, 1_000_000, -1)));
        assert!(refused(ReinvestBuilderInput {
            fee_account_id: None,
            ..reinvest(10_000, 1_000_000, 1_000_000, 100)
        }));
        // A negative remainder: 2 shares at $50.00 plus a $0.01 fee is more than $100.00.
        assert!(refused(reinvest(10_000, 2_000_000, 50_000_000, 1)));
        // Overflow of the gross amount and of the remainder.
        assert!(refused(reinvest(
            10_000,
            1_000_000_000_000_000,
            100_000_000_000_000,
            0
        )));
        assert!(refused(reinvest(i64::MAX, 1_000_000, 1_000_000, i64::MAX)));
    }

    #[test]
    fn reinvest_price_spends_no_more_than_the_dividend() {
        // ($100.00 - $1.00) / 3 shares = $33.00 exactly.
        assert_eq!(
            reinvest_price_micros(10_000, 100, 3_000_000),
            Some(33_000_000)
        );
        // $100.00 / 3 shares = $33.333333 (rounded down). The gross amount
        // rounds back to $100.00, so there is no cash rest.
        let price = reinvest_price_micros(10_000, 0, 3_000_000).unwrap();
        assert_eq!(price, 33_333_333);
        let built = build_reinvest_splits(&reinvest(10_000, 3_000_000, price, 0)).unwrap();
        assert_eq!(built.splits.len(), 2);
        assert_eq!(sum(&built), 0);
        // $0.07 / 3 shares = $0.023333; 3 x $0.023333 = $0.069999 rounds to $0.07.
        // $0.05 / 7 shares = $0.007142; 7 x $0.007142 = $0.049994 rounds to $0.05.
        for (dividend, shares) in [(7, 3_000_000), (5, 7_000_000), (99_999, 7_000_000)] {
            let price = reinvest_price_micros(dividend, 0, shares).unwrap();
            let built = build_reinvest_splits(&reinvest(dividend, shares, price, 0)).unwrap();
            assert_eq!(sum(&built), 0);
        }
        assert_eq!(reinvest_price_micros(100, 100, 1_000_000), None);
        assert_eq!(reinvest_price_micros(100, 0, 0), None);
        assert_eq!(reinvest_price_micros(1, 0, i64::MAX), None);
    }
}
