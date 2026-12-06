//! Recurrence math shared by the browser and server. Callers supply today's local date.

use chrono::{Datelike, Duration, NaiveDate, Weekday};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::formatters::{parse_date, to_date_string};
use crate::js::parse_int;

pub const MAX_AUTO_CREATE_DAYS_BEFORE: i64 = 30;
pub const MAX_DAILY_INTERVAL_DAYS: i64 = 1461;
pub const MAX_WEEKLY_INTERVAL_WEEKS: i64 = 260;
pub const MAX_MONTHLY_INTERVAL_MONTHS: i64 = 120;
pub const MAX_YEARLY_INTERVAL_YEARS: i64 = 20;

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecurrenceConfig {
    pub frequency: String,
    pub interval: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub days_of_week: Option<Vec<i64>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub week_of_month: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub days_of_month: Option<Vec<i64>>,
    /// The day of the month of the rule's start date. A monthly rule with no
    /// day list and a yearly rule use it to come back to day 29, 30 or 31
    /// after a short month. Without it, the day of the current date is the
    /// only day that the schedule knows.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub anchor_day: Option<i64>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredRule {
    pub frequency: String,
    pub interval: Option<i64>,
    pub days_of_week: Option<String>,
    pub week_of_month: Option<String>,
    pub days_of_month: Option<String>,
    #[serde(default)]
    pub start_date: Option<String>,
}

pub fn build_rule_recurrence_config(rule: &StoredRule) -> RecurrenceConfig {
    let parse_days = |value: &Option<String>| {
        value.as_deref().and_then(|text| {
            let parsed: serde_json::Value = serde_json::from_str(text).ok()?;
            serde_json::from_value(parsed).ok()
        })
    };
    RecurrenceConfig {
        frequency: rule.frequency.clone(),
        interval: rule.interval.unwrap_or(1).max(1),
        days_of_week: parse_days(&rule.days_of_week),
        week_of_month: rule.week_of_month.clone().filter(|value| !value.is_empty()),
        days_of_month: parse_days(&rule.days_of_month),
        anchor_day: rule.start_date.as_deref().and_then(anchor_day_of),
    }
}

/// The day of the month of a start date, for [`RecurrenceConfig::anchor_day`].
/// A value that is not a date gives no anchor.
pub fn anchor_day_of(start_date: &str) -> Option<i64> {
    parse_date(start_date).map(|start| i64::from(start.day()))
}

/// The day that a monthly rule with no day list, or a yearly rule, wants
/// after `current`. It is the day of `current`, except when `current` is the
/// last day of a month that is shorter than the anchor day: then the schedule
/// had to clamp, and the anchor day is the day that it wants.
fn wanted_day(current: NaiveDate, anchor_day: Option<i64>) -> i64 {
    let day = i64::from(current.day());
    match anchor_day {
        Some(anchor)
            if anchor > day
                && last_day(current.year(), i64::from(current.month0())) == Some(day) =>
        {
            anchor.min(31)
        }
        _ => day,
    }
}

pub fn max_interval_for(frequency: &str) -> Option<i64> {
    match frequency {
        "daily" => Some(MAX_DAILY_INTERVAL_DAYS),
        "weekly" => Some(MAX_WEEKLY_INTERVAL_WEEKS),
        "monthly" => Some(MAX_MONTHLY_INTERVAL_MONTHS),
        "yearly" => Some(MAX_YEARLY_INTERVAL_YEARS),
        _ => None,
    }
}

pub fn is_valid_auto_create_days_before(value: i64) -> bool {
    (0..=MAX_AUTO_CREATE_DAYS_BEFORE).contains(&value)
}

pub fn parse_auto_create_days_before(value: Option<i64>, fallback: i64) -> Option<i64> {
    match value {
        None => Some(fallback),
        Some(days) if is_valid_auto_create_days_before(days) => Some(days),
        _ => None,
    }
}

pub fn is_valid_auto_create_days_before_value(value: &Value) -> bool {
    value.as_f64().is_some_and(|number| {
        number.is_finite()
            && number.fract() == 0.0
            && (0.0..=MAX_AUTO_CREATE_DAYS_BEFORE as f64).contains(&number)
    })
}

pub fn parse_auto_create_days_before_value(value: Option<&Value>, fallback: i64) -> Option<i64> {
    match value {
        None => Some(fallback),
        Some(value) if is_valid_auto_create_days_before_value(value) => {
            parse_auto_create_days_before(value.as_f64().map(|number| number as i64), fallback)
        }
        Some(_) => None,
    }
}

fn date(value: &str) -> Result<NaiveDate, String> {
    parse_date(value).ok_or_else(|| format!("Invalid date: {value}"))
}

fn business_date(value: &str) -> Result<NaiveDate, String> {
    if !crate::accounting::is_valid_date_string(value) {
        return Err(format!("Invalid date: {value}"));
    }
    date(value)
}

fn shifted(base: NaiveDate, days: i64) -> Result<NaiveDate, String> {
    base.checked_add_signed(Duration::days(days))
        .ok_or_else(|| "Date out of range".into())
}

fn weekday(date: NaiveDate) -> i64 {
    date.weekday().num_days_from_sunday().into()
}

fn normalized_date(year: i32, month0: i64, day: i64) -> Option<NaiveDate> {
    let total = i64::from(year) * 12 + month0;
    let year = i32::try_from(total.div_euclid(12)).ok()?;
    let month = u32::try_from(total.rem_euclid(12) + 1).ok()?;
    NaiveDate::from_ymd_opt(year, month, 1)?.checked_add_signed(Duration::try_days(day - 1)?)
}

fn last_day(year: i32, month0: i64) -> Option<i64> {
    let first_next = normalized_date(year, month0 + 1, 1)?;
    Some(i64::from((first_next - Duration::days(1)).day()))
}

fn nth_weekday(year: i32, month0: i64, wanted: i64, nth: i64) -> Option<NaiveDate> {
    let first = normalized_date(year, month0, 1)?;
    // Saturating: `nth` comes from `parseInt` of stored text.
    let day = (wanted - weekday(first))
        .rem_euclid(7)
        .saturating_add(nth.saturating_sub(1).saturating_mul(7))
        .saturating_add(1);
    (day <= last_day(year, month0)?)
        .then(|| normalized_date(year, month0, day))
        .flatten()
}

fn last_weekday(year: i32, month0: i64, wanted: i64) -> Option<NaiveDate> {
    let last = last_day(year, month0)?;
    let last_date = normalized_date(year, month0, last)?;
    normalized_date(
        year,
        month0,
        last - (weekday(last_date) - wanted).rem_euclid(7),
    )
}

pub fn add_days_to_date_string(value: &str, days: i64) -> Result<String, String> {
    Ok(to_date_string(shifted(date(value)?, days)?))
}

pub fn is_business_day(value: &str) -> Result<bool, String> {
    Ok(!matches!(
        business_date(value)?.weekday(),
        Weekday::Sat | Weekday::Sun
    ))
}

pub fn get_next_business_day(value: &str) -> Result<String, String> {
    let mut next = shifted(business_date(value)?, 1)?;
    while matches!(next.weekday(), Weekday::Sat | Weekday::Sun) {
        next = shifted(next, 1)?;
    }
    Ok(to_date_string(next))
}

pub fn advance_to_business_day(value: &str) -> Result<String, String> {
    if is_business_day(value)? {
        Ok(value.to_owned())
    } else {
        get_next_business_day(value)
    }
}

pub fn occurrence_date(scheduled: &str, business_days_only: bool) -> Result<String, String> {
    if business_days_only {
        advance_to_business_day(scheduled)
    } else {
        Ok(scheduled.to_owned())
    }
}

pub fn is_recurring_rule_due(
    next_date: &str,
    today: &str,
    lead_days: i64,
    business_days_only: bool,
) -> Result<bool, String> {
    Ok(occurrence_date(next_date, business_days_only)?
        <= add_days_to_date_string(today, lead_days)?)
}

fn normalized_initial(start: NaiveDate, config: &RecurrenceConfig) -> RecurrenceConfig {
    let mut result = config.clone();
    result.interval = result.interval.max(1);
    if result.frequency == "weekly" {
        if result.days_of_week.as_ref().is_none_or(Vec::is_empty) {
            result.days_of_week = Some(vec![weekday(start)]);
        }
        if result.week_of_month.as_ref().is_none_or(String::is_empty) {
            result.week_of_month = Some("every".into());
        }
    }
    if result.frequency == "monthly" && result.days_of_month.as_ref().is_none_or(Vec::is_empty) {
        result.days_of_month = Some(vec![i64::from(start.day())]);
    }
    if result.anchor_day.is_none() {
        result.anchor_day = Some(i64::from(start.day()));
    }
    result
}

fn resolve_monthly_day(day: i64, year: i32, month0: i64) -> Option<i64> {
    let last = last_day(year, month0)?;
    Some(if day == -1 { last } else { day.min(last) })
}

fn matches_recurrence_date(
    candidate: NaiveDate,
    start: NaiveDate,
    config: &RecurrenceConfig,
) -> bool {
    if candidate < start {
        return false;
    }
    let interval = config.interval.max(1);
    match config.frequency.as_str() {
        "daily" => (candidate - start).num_days() % interval == 0,
        "weekly" => {
            let days = config
                .days_of_week
                .as_deref()
                .filter(|days| !days.is_empty());
            if !days
                .unwrap_or(&[weekday(start)])
                .contains(&weekday(candidate))
            {
                return false;
            }
            let wom = config
                .week_of_month
                .as_deref()
                .filter(|w| !w.is_empty())
                .unwrap_or("every");
            if wom == "last" {
                return i64::from(candidate.day()) + 7
                    > last_day(candidate.year(), i64::from(candidate.month0())).unwrap_or(31);
            }
            if wom != "every" {
                // `Number.parseInt(weekOfMonth, 10)`.
                let Some(index) = parse_int(wom, false) else {
                    return false;
                };
                return index >= 1 && (i64::from(candidate.day()) - 1) / 7 + 1 == index;
            }
            let start_week = start - Duration::days(weekday(start));
            let candidate_week = candidate - Duration::days(weekday(candidate));
            (candidate_week - start_week).num_days() / 7 % interval == 0
        }
        "monthly" => {
            let month_diff = i64::from(candidate.year() - start.year()) * 12
                + i64::from(candidate.month())
                - i64::from(start.month());
            if month_diff < 0 || month_diff % interval != 0 {
                return false;
            }
            let fallback = [i64::from(start.day())];
            let days = config
                .days_of_month
                .as_deref()
                .filter(|days| !days.is_empty())
                .unwrap_or(&fallback);
            days.iter().any(|day| {
                resolve_monthly_day(*day, candidate.year(), i64::from(candidate.month0()))
                    == Some(i64::from(candidate.day()))
            })
        }
        "yearly" => {
            (candidate.year() - start.year()) as i64 % interval == 0
                && candidate.month() == start.month()
                && candidate.day() == start.day()
        }
        _ => false,
    }
}

pub fn initial_next_date(start_date: &str, config: &RecurrenceConfig) -> Result<String, String> {
    let start = date(start_date)?;
    let normalized = normalized_initial(start, config);
    if matches_recurrence_date(start, start, &normalized) {
        Ok(start_date.into())
    } else {
        next_date(start_date, &normalized)
    }
}

pub fn next_date(current_date: &str, config: &RecurrenceConfig) -> Result<String, String> {
    let current = date(current_date)?;
    let (year, month0, day) = (
        current.year(),
        i64::from(current.month0()),
        i64::from(current.day()),
    );
    let interval = config.interval;
    let next = match config.frequency.as_str() {
        "daily" => normalized_date(year, month0, day + interval),
        "weekly" => {
            let mut days = config
                .days_of_week
                .clone()
                .filter(|days| !days.is_empty())
                .unwrap_or_else(|| vec![weekday(current)]);
            days.sort_unstable();
            let wom = config
                .week_of_month
                .as_deref()
                .filter(|w| !w.is_empty())
                .unwrap_or("every");
            if wom == "every" {
                let mut found = None;
                for step in 1..=7 * interval.max(0) {
                    let candidate =
                        normalized_date(year, month0, day + step).ok_or("Date out of range")?;
                    if !days.contains(&weekday(candidate)) {
                        continue;
                    }
                    if interval == 1 {
                        found = Some(candidate);
                        break;
                    }
                    let week_num = (step + 6) / 7;
                    if week_num <= 1 && days.iter().any(|d| *d > weekday(current)) {
                        if weekday(candidate) > weekday(current) {
                            found = Some(candidate);
                            break;
                        }
                    } else if week_num == interval {
                        found = Some(candidate);
                        break;
                    }
                }
                found.or_else(|| normalized_date(year, month0, day + 7 * interval))
            } else {
                let find_in_month = |y: i32, m: i64, after: Option<NaiveDate>| {
                    let mut candidates: Vec<NaiveDate> = days
                        .iter()
                        .filter_map(|wanted| {
                            let date = if wom == "last" {
                                last_weekday(y, m, *wanted)
                            } else {
                                // `parseInt(wom)`, with no radix.
                                nth_weekday(y, m, *wanted, parse_int(wom, true)?)
                            };
                            date.filter(|date| after.is_none_or(|after| *date > after))
                        })
                        .collect();
                    candidates.sort_unstable();
                    candidates.into_iter().next()
                };
                let mut found = find_in_month(year, month0, Some(current));
                if found.is_none() {
                    for offset in 1..=13 {
                        let target =
                            normalized_date(year, month0 + offset, 1).ok_or("Date out of range")?;
                        found = find_in_month(target.year(), i64::from(target.month0()), None);
                        if found.is_some() {
                            break;
                        }
                    }
                }
                found.or_else(|| normalized_date(year, month0 + 1, day))
            }
        }
        "monthly" => {
            let mut days = config
                .days_of_month
                .clone()
                .filter(|days| !days.is_empty())
                .unwrap_or_else(|| vec![wanted_day(current, config.anchor_day)]);
            days.sort_by_key(|day| if *day == -1 { i64::MAX } else { *day });
            let in_month = days
                .iter()
                .filter_map(|wanted| resolve_monthly_day(*wanted, year, month0))
                .find(|candidate| *candidate > day);
            if let Some(next_day) = in_month {
                normalized_date(year, month0, next_day)
            } else {
                let target =
                    normalized_date(year, month0 + interval, 1).ok_or("Date out of range")?;
                let next_day =
                    resolve_monthly_day(days[0], target.year(), i64::from(target.month0()))
                        .ok_or("Date out of range")?;
                normalized_date(target.year(), i64::from(target.month0()), next_day)
            }
        }
        "yearly" => {
            // The month of the current date is kept, and the day is clamped
            // to the last day of that month: February 29 gives February 28 in
            // a year that is not a leap year, not March 1.
            let target_year = year + i32::try_from(interval).map_err(|_| "Date out of range")?;
            let last = last_day(target_year, month0).ok_or("Date out of range")?;
            normalized_date(
                target_year,
                month0,
                wanted_day(current, config.anchor_day).min(last),
            )
        }
        _ => return Err(format!("Invalid frequency: {}", config.frequency)),
    }
    .ok_or("Date out of range")?;
    Ok(to_date_string(next))
}

/// The first scheduled date from `next_date_value` whose observed date is not
/// before `today`.
///
/// The loop has no step limit. Each step moves the date forward by one day or
/// more, so the number of steps is at most the number of days from
/// `next_date_value` to `today`. A step limit returned a date that was still
/// before `today` for an old daily rule, and the next run then posted each of
/// those old occurrences. A schedule that does not move forward (an interval
/// below 1) stops the loop and keeps its date: processing reports such a rule
/// and posts nothing for it.
pub fn advance_next_date_to_future(
    next_date_value: &str,
    config: &RecurrenceConfig,
    today: &str,
    business_days_only: bool,
) -> Result<String, String> {
    let mut current = skip_daily_occurrences(next_date_value, config, today)?;
    while occurrence_date(&current, business_days_only)?.as_str() < today {
        let next = next_date(&current, config)?;
        if next <= current {
            break;
        }
        current = next;
    }
    Ok(current)
}

/// For a daily schedule, the last occurrence that is a week or more before
/// `today`, or `current` when there is none. A daily occurrence is
/// `current` plus a multiple of the interval, so the skip gives the same date
/// as the steps that it replaces. The business-day shift moves a date by at
/// most two days, so each skipped occurrence is observed before `today`.
fn skip_daily_occurrences(
    current: &str,
    config: &RecurrenceConfig,
    today: &str,
) -> Result<String, String> {
    if config.frequency != "daily" || config.interval < 1 {
        return Ok(current.to_owned());
    }
    let (Some(start), Some(end)) = (parse_date(current), parse_date(today)) else {
        return Ok(current.to_owned());
    };
    let days = (end - start).num_days() - 7;
    if days < config.interval {
        return Ok(current.to_owned());
    }
    let skipped = days / config.interval * config.interval;
    Ok(to_date_string(start + Duration::days(skipped)))
}

pub fn schedule_key(config: &RecurrenceConfig) -> String {
    let days = |value: &Option<Vec<i64>>| {
        let mut items = value.clone().unwrap_or_default();
        items.sort_unstable();
        items
            .iter()
            .map(ToString::to_string)
            .collect::<Vec<_>>()
            .join(",")
    };
    let weekly = config.frequency == "weekly";
    let wom = if weekly {
        config
            .week_of_month
            .as_deref()
            .filter(|w| !w.is_empty())
            .unwrap_or("every")
    } else {
        "every"
    };
    format!(
        "{{\"frequency\":{},\"interval\":{},\"daysOfWeek\":{},\"weekOfMonth\":{},\"daysOfMonth\":{}}}",
        serde_json::to_string(&config.frequency).unwrap(),
        if (weekly && wom != "every") || config.interval == 0 {
            1
        } else {
            config.interval
        },
        serde_json::to_string(&if weekly {
            days(&config.days_of_week)
        } else {
            String::new()
        })
        .unwrap(),
        serde_json::to_string(wom).unwrap(),
        serde_json::to_string(&if config.frequency == "monthly" {
            days(&config.days_of_month)
        } else {
            String::new()
        })
        .unwrap()
    )
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewInput {
    pub config: RecurrenceConfig,
    pub start_date: String,
    #[serde(default)]
    pub business_days_only: bool,
    pub seed: Option<String>,
    pub count: Option<usize>,
    pub today: String,
}

pub fn preview_occurrences(input: &PreviewInput) -> Result<Vec<String>, String> {
    // The form sends no anchor day. The saved rule gets the day of its start
    // date, so the preview uses it too, or it would show a date that the
    // rule does not make.
    let mut config = input.config.clone();
    if config.anchor_day.is_none() {
        config.anchor_day = anchor_day_of(&input.start_date);
    }
    let mut current = if let Some(seed) = &input.seed {
        seed.clone()
    } else {
        advance_next_date_to_future(
            &initial_next_date(&input.start_date, &config)?,
            &config,
            &input.today,
            input.business_days_only,
        )?
    };
    let mut dates = Vec::new();
    for _ in 0..input.count.unwrap_or(3).min(200) {
        dates.push(occurrence_date(&current, input.business_days_only)?);
        let next = next_date(&current, &config)?;
        if next <= current {
            break;
        }
        current = next;
    }
    Ok(dates)
}

fn ordinal(value: i64) -> String {
    let suffix = if (11..=13).contains(&(value % 100)) {
        "th"
    } else {
        match value % 10 {
            1 => "st",
            2 => "nd",
            3 => "rd",
            _ => "th",
        }
    };
    format!("{value}{suffix}")
}

pub fn describe_recurrence(config: &RecurrenceConfig) -> String {
    let interval = if config.interval == 0 {
        1
    } else {
        config.interval
    };
    match config.frequency.as_str() {
        "daily" => {
            if interval == 1 {
                "Daily".into()
            } else {
                format!("Every {interval} days")
            }
        }
        "weekly" => {
            let days = config.days_of_week.as_deref().unwrap_or(&[]);
            let names = [
                "Sunday",
                "Monday",
                "Tuesday",
                "Wednesday",
                "Thursday",
                "Friday",
                "Saturday",
            ];
            let day_list = days
                .iter()
                .map(|day| {
                    usize::try_from(*day)
                        .ok()
                        .and_then(|index| names.get(index))
                        .copied()
                        .unwrap_or("")
                })
                .collect::<Vec<_>>()
                .join(" and ");
            let wom = config
                .week_of_month
                .as_deref()
                .filter(|value| !value.is_empty())
                .unwrap_or("every");
            let prefix = if wom == "every" {
                if interval == 1 {
                    "Every".into()
                } else {
                    format!("Every {}", ordinal(interval))
                }
            } else if wom == "last" {
                "Last".into()
            } else {
                // `ordinal(parseInt(wom))`: NaN is written "NaNth".
                parse_int(wom, true).map_or_else(|| "NaNth".into(), ordinal)
            };
            if days.is_empty() {
                if wom == "every" {
                    if interval == 1 {
                        "Weekly".into()
                    } else {
                        format!("Every {interval} weeks")
                    }
                } else {
                    format!("{prefix} week of each month")
                }
            } else if wom == "every" && interval == 1 {
                format!("Every {day_list}")
            } else if wom == "every" {
                format!("Every {} week on {day_list}", ordinal(interval))
            } else {
                format!("{prefix} {day_list} of each month")
            }
        }
        "monthly" => {
            let prefix = if interval == 1 {
                "Monthly".into()
            } else if interval == 2 {
                "Every other month".into()
            } else {
                format!("Every {} month", ordinal(interval))
            };
            let days = config.days_of_month.as_deref().unwrap_or(&[]);
            if days.is_empty() {
                prefix
            } else {
                format!(
                    "{prefix} on the {}",
                    days.iter()
                        .map(|day| if *day == -1 {
                            "last day".into()
                        } else {
                            ordinal(*day)
                        })
                        .collect::<Vec<_>>()
                        .join(" and ")
                )
            }
        }
        "yearly" => "Yearly".into(),
        other => other.into(),
    }
}

pub fn effective_date(stored: &str, is_floating: bool, today: &str) -> String {
    if is_floating {
        today.to_owned()
    } else {
        stored.to_owned()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn config(frequency: &str, start_date: Option<&str>) -> RecurrenceConfig {
        RecurrenceConfig {
            frequency: frequency.into(),
            interval: 1,
            days_of_week: None,
            week_of_month: None,
            days_of_month: None,
            anchor_day: start_date.and_then(anchor_day_of),
        }
    }

    fn walk(start: &str, config: &RecurrenceConfig, count: usize) -> Vec<String> {
        let mut dates = vec![start.to_owned()];
        while dates.len() < count {
            let next = next_date(dates.last().unwrap(), config).unwrap();
            dates.push(next);
        }
        dates
    }

    #[test]
    fn monthly_rule_with_no_day_list_comes_back_to_the_start_day() {
        let rule = config("monthly", Some("2026-01-31"));
        assert_eq!(
            walk("2026-01-31", &rule, 5),
            [
                "2026-01-31",
                "2026-02-28",
                "2026-03-31",
                "2026-04-30",
                "2026-05-31"
            ]
        );
        let rule = config("monthly", Some("2026-01-30"));
        assert_eq!(
            walk("2026-01-30", &rule, 3),
            ["2026-01-30", "2026-02-28", "2026-03-30"]
        );
    }

    #[test]
    fn monthly_rule_with_no_anchor_keeps_the_day_of_the_current_date() {
        let rule = config("monthly", None);
        assert_eq!(
            walk("2026-01-31", &rule, 3),
            ["2026-01-31", "2026-02-28", "2026-03-28"]
        );
    }

    #[test]
    fn a_next_date_moved_by_hand_keeps_its_day() {
        // Not a clamped month end, so the anchor does not apply.
        let rule = config("monthly", Some("2026-01-31"));
        assert_eq!(next_date("2026-03-20", &rule).unwrap(), "2026-04-20");
        let rule = config("yearly", Some("2012-10-19"));
        assert_eq!(next_date("2027-10-18", &rule).unwrap(), "2028-10-18");
    }

    #[test]
    fn yearly_rule_on_february_29_stays_in_february() {
        let rule = config("yearly", Some("2024-02-29"));
        assert_eq!(
            walk("2024-02-29", &rule, 6),
            [
                "2024-02-29",
                "2025-02-28",
                "2026-02-28",
                "2027-02-28",
                "2028-02-29",
                "2029-02-28"
            ]
        );
    }

    #[test]
    fn yearly_rule_with_no_anchor_clamps_instead_of_rolling_into_march() {
        let rule = config("yearly", None);
        assert_eq!(next_date("2024-02-29", &rule).unwrap(), "2025-02-28");
    }

    #[test]
    fn the_initial_date_gets_the_anchor_of_the_start_date() {
        let rule = config("monthly", None);
        let start = "2026-01-31";
        let first = initial_next_date(start, &rule).unwrap();
        assert_eq!(first, start);
        let normalized = normalized_initial(date(start).unwrap(), &rule);
        assert_eq!(normalized.anchor_day, Some(31));
    }

    #[test]
    fn the_preview_uses_the_anchor_of_the_start_date() {
        let preview = |frequency: &str, start: &str| {
            preview_occurrences(&PreviewInput {
                config: config(frequency, None),
                start_date: start.into(),
                business_days_only: false,
                seed: None,
                count: Some(4),
                today: start.into(),
            })
            .unwrap()
        };
        assert_eq!(
            preview("monthly", "2027-01-31"),
            ["2027-01-31", "2027-02-28", "2027-03-31", "2027-04-30"]
        );
        assert_eq!(
            preview("yearly", "2028-02-29"),
            ["2028-02-29", "2029-02-28", "2030-02-28", "2031-02-28"]
        );
    }

    /// `today` minus `days`, calculated with chrono and not with the
    /// recurrence code.
    fn days_before(today: &str, days: i64) -> String {
        to_date_string(date(today).unwrap() - Duration::days(days))
    }

    #[test]
    fn an_old_daily_rule_advances_to_today_past_ten_thousand_occurrences() {
        let today = "2026-12-06";
        let daily = config("daily", None);
        for days in [1, 9_998, 9_999, 10_000, 10_001, 10_002, 20_000] {
            let start = days_before(today, days);
            assert_eq!(
                advance_next_date_to_future(&start, &daily, today, false).unwrap(),
                today,
                "{days} days before today"
            );
        }
        // Every second day: the occurrences are on the start date plus an
        // even number of days. 20,001 days back, the first one that is not
        // before today is 20,002 days after the start date.
        let every_other = RecurrenceConfig {
            interval: 2,
            ..config("daily", None)
        };
        assert_eq!(
            advance_next_date_to_future(&days_before(today, 20_001), &every_other, today, false)
                .unwrap(),
            "2026-12-07"
        );
    }

    #[test]
    fn an_old_daily_rule_advances_to_today_from_the_first_valid_year() {
        let today = "2026-12-06";
        assert_eq!(
            advance_next_date_to_future("1000-01-01", &config("daily", None), today, false)
                .unwrap(),
            today
        );
        // 2026-12-05 is a Saturday. Its business-day occurrence is Monday
        // 2026-12-07, which is not before today, so the scheduled Saturday is
        // the date to store.
        assert_eq!(
            advance_next_date_to_future(
                &days_before(today, 10_002),
                &config("daily", None),
                today,
                true
            )
            .unwrap(),
            "2026-12-05"
        );
    }

    #[test]
    fn the_daily_skip_gives_the_date_that_single_steps_give() {
        let today = "2026-12-06";
        for interval in [1, 2, 3, 7, 30, 1461] {
            let daily = RecurrenceConfig {
                interval,
                ..config("daily", None)
            };
            for days in [0, 1, 6, 7, 8, 13, 14, 15, 100, 1_000, 3_000] {
                let start = days_before(today, days);
                for business_days_only in [false, true] {
                    let mut stepped = start.clone();
                    while occurrence_date(&stepped, business_days_only)
                        .unwrap()
                        .as_str()
                        < today
                    {
                        stepped = next_date(&stepped, &daily).unwrap();
                    }
                    assert_eq!(
                        advance_next_date_to_future(&start, &daily, today, business_days_only)
                            .unwrap(),
                        stepped,
                        "interval {interval}, {days} days, {business_days_only}"
                    );
                }
            }
        }
    }

    #[test]
    fn a_schedule_that_does_not_advance_keeps_its_date() {
        let stuck = RecurrenceConfig {
            interval: 0,
            ..config("daily", None)
        };
        assert_eq!(
            advance_next_date_to_future("2025-01-01", &stuck, "2026-12-06", false).unwrap(),
            "2025-01-01"
        );
    }

    #[test]
    fn the_preview_of_an_old_daily_rule_starts_today() {
        let today = "2026-12-06";
        let preview = preview_occurrences(&PreviewInput {
            config: config("daily", None),
            start_date: days_before(today, 10_002),
            business_days_only: false,
            seed: None,
            count: Some(2),
            today: today.into(),
        })
        .unwrap();
        assert_eq!(preview, [today, "2026-12-07"]);
    }

    #[test]
    fn a_stored_rule_gets_the_anchor_of_its_start_date() {
        let stored = StoredRule {
            frequency: "monthly".into(),
            interval: Some(1),
            days_of_week: None,
            week_of_month: None,
            days_of_month: None,
            start_date: Some("2026-01-31".into()),
        };
        let rule = build_rule_recurrence_config(&stored);
        assert_eq!(rule.anchor_day, Some(31));
        assert_eq!(next_date("2026-02-28", &rule).unwrap(), "2026-03-31");
    }
}
