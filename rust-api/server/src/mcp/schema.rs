//! The check of a tool's arguments against its input schema in
//! `mcp-tools.json`.
//!
//! The manifest uses a small part of JSON Schema draft-07, so this module
//! supports only that part, and no general JSON Schema library is necessary.
//! `Schema::compile` refuses a keyword, a type or a format that this module
//! does not check. Thus a manifest change that needs more stops the server at
//! startup (and the registry test in CI), and the check never accepts an
//! argument silently.
//!
//! The messages have the words of the `jsonschema` crate, which did this
//! check before, so the input errors that clients see did not change.

use std::cmp::Ordering;

use regex::Regex;
use serde_json::{Map, Number, Value};

/// The keywords that have no effect on the check.
const IGNORED: &[&str] = &["description", "default", "$schema"];

/// The `$schema` that each input schema must name.
const DRAFT_07: &str = "http://json-schema.org/draft-07/schema#";

/// One failure: the JSON Pointer of the value, and the message.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Problem {
    pub(crate) path: String,
    pub(crate) message: String,
}

/// The JSON Schema types, in the order that a message lists them.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum Kind {
    Array,
    Boolean,
    Integer,
    Null,
    Number,
    Object,
    String,
}

impl Kind {
    fn parse(name: &str) -> Result<Self, String> {
        Ok(match name {
            "array" => Self::Array,
            "boolean" => Self::Boolean,
            "integer" => Self::Integer,
            "null" => Self::Null,
            "number" => Self::Number,
            "object" => Self::Object,
            "string" => Self::String,
            other => return Err(format!("unsupported type {other:?}")),
        })
    }

    fn name(self) -> &'static str {
        match self {
            Self::Array => "array",
            Self::Boolean => "boolean",
            Self::Integer => "integer",
            Self::Null => "null",
            Self::Number => "number",
            Self::Object => "object",
            Self::String => "string",
        }
    }

    fn accepts(self, value: &Value) -> bool {
        match (self, value) {
            (Self::Array, Value::Array(_))
            | (Self::Boolean, Value::Bool(_))
            | (Self::Null, Value::Null)
            | (Self::Number, Value::Number(_))
            | (Self::Object, Value::Object(_))
            | (Self::String, Value::String(_)) => true,
            (Self::Integer, Value::Number(number)) => is_integer(number),
            _ => false,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Format {
    Date,
    DateTime,
}

impl Format {
    fn parse(name: &str) -> Result<Self, String> {
        match name {
            "date" => Ok(Self::Date),
            "date-time" => Ok(Self::DateTime),
            other => Err(format!("unsupported format {other:?}")),
        }
    }

    fn name(self) -> &'static str {
        match self {
            Self::Date => "date",
            Self::DateTime => "date-time",
        }
    }

    fn accepts(self, text: &str) -> bool {
        match self {
            Self::Date => is_date(text),
            Self::DateTime => is_date_time(text),
        }
    }
}

#[derive(Debug, Clone, Copy)]
enum Bound {
    Minimum,
    ExclusiveMinimum,
    Maximum,
}

/// A compiled input schema, or one part of it.
#[derive(Debug)]
pub(crate) struct Schema {
    types: Vec<Kind>,
    properties: Vec<(String, Schema)>,
    required: Vec<String>,
    items: Option<Box<Schema>>,
    min_items: Option<u64>,
    enumeration: Option<Vec<Value>>,
    bounds: Vec<(Bound, Number)>,
    min_length: Option<u64>,
    pattern: Option<(String, Regex)>,
    format: Option<Format>,
    any_of: Vec<Schema>,
}

impl Schema {
    /// Compiles a tool's input schema. An error names the first keyword or
    /// value that this module does not support.
    pub(crate) fn compile(schema: &Value) -> Result<Self, String> {
        let object = schema
            .as_object()
            .ok_or("an input schema must be an object")?;
        match object.get("$schema").and_then(Value::as_str) {
            Some(DRAFT_07) => {}
            other => return Err(format!("$schema must be {DRAFT_07:?}, not {other:?}")),
        }
        Self::compile_part(schema, "")
    }

    fn compile_part(schema: &Value, at: &str) -> Result<Self, String> {
        let object = schema
            .as_object()
            .ok_or_else(|| format!("{at}: a schema must be an object"))?;
        let mut compiled = Self {
            types: Vec::new(),
            properties: Vec::new(),
            required: Vec::new(),
            items: None,
            min_items: None,
            enumeration: None,
            bounds: Vec::new(),
            min_length: None,
            pattern: None,
            format: None,
            any_of: Vec::new(),
        };
        for (keyword, value) in object {
            let here = format!("{at}/{keyword}");
            let fail = |what: &str| format!("{here}: {what}");
            match keyword.as_str() {
                "type" => {
                    compiled.types = match value {
                        Value::String(name) => vec![Kind::parse(name).map_err(|e| fail(&e))?],
                        Value::Array(names) if !names.is_empty() => names
                            .iter()
                            .map(|name| {
                                name.as_str()
                                    .ok_or_else(|| fail("a type must be a string"))
                                    .and_then(|name| Kind::parse(name).map_err(|e| fail(&e)))
                            })
                            .collect::<Result<_, _>>()?,
                        _ => return Err(fail("must be a string or a list of strings")),
                    };
                }
                "properties" => {
                    let properties = value.as_object().ok_or_else(|| fail("must be an object"))?;
                    for (name, part) in properties {
                        let part = Self::compile_part(part, &format!("{here}/{name}"))?;
                        compiled.properties.push((name.clone(), part));
                    }
                }
                "required" => {
                    compiled.required = value
                        .as_array()
                        .and_then(|names| {
                            names
                                .iter()
                                .map(|name| name.as_str().map(str::to_owned))
                                .collect::<Option<Vec<_>>>()
                        })
                        .ok_or_else(|| fail("must be a list of strings"))?;
                }
                "items" => {
                    if !value.is_object() {
                        return Err(fail("only one schema for all items is supported"));
                    }
                    compiled.items = Some(Box::new(Self::compile_part(value, &here)?));
                }
                "minItems" => {
                    compiled.min_items = Some(count(value).ok_or_else(|| fail("must be a count"))?)
                }
                "minLength" => {
                    compiled.min_length = Some(count(value).ok_or_else(|| fail("must be a count"))?)
                }
                "enum" => {
                    let options = value
                        .as_array()
                        .filter(|options| {
                            !options.is_empty() && options.iter().all(Value::is_string)
                        })
                        .ok_or_else(|| fail("only a list of strings is supported"))?;
                    compiled.enumeration = Some(options.clone());
                }
                "minimum" | "exclusiveMinimum" | "maximum" => {
                    let limit = value
                        .as_number()
                        .filter(|limit| limit.as_f64().is_some())
                        .ok_or_else(|| fail("must be a number"))?;
                    let bound = match keyword.as_str() {
                        "minimum" => Bound::Minimum,
                        "exclusiveMinimum" => Bound::ExclusiveMinimum,
                        _ => Bound::Maximum,
                    };
                    compiled.bounds.push((bound, limit.clone()));
                }
                "pattern" => {
                    let source = value.as_str().ok_or_else(|| fail("must be a string"))?;
                    // Without Unicode, `\d` is only 0 to 9, as in the
                    // ECMA-262 patterns that JSON Schema uses.
                    let regex = regex::RegexBuilder::new(source)
                        .unicode(false)
                        .build()
                        .map_err(|cause| fail(&cause.to_string()))?;
                    compiled.pattern = Some((source.to_owned(), regex));
                }
                "format" => {
                    let name = value.as_str().ok_or_else(|| fail("must be a string"))?;
                    compiled.format = Some(Format::parse(name).map_err(|e| fail(&e))?);
                }
                "anyOf" => {
                    let parts = value
                        .as_array()
                        .filter(|parts| !parts.is_empty())
                        .ok_or_else(|| fail("must be a list of schemas"))?;
                    for (index, part) in parts.iter().enumerate() {
                        compiled
                            .any_of
                            .push(Self::compile_part(part, &format!("{here}/{index}"))?);
                    }
                }
                keyword if IGNORED.contains(&keyword) => {}
                _ => return Err(fail("unsupported keyword")),
            }
        }
        Ok(compiled)
    }

    /// Checks `value` and gives each failure.
    pub(crate) fn check(&self, value: &Value) -> Vec<Problem> {
        let mut problems = Vec::new();
        self.check_at(value, "", &mut problems);
        problems
    }

    /// True when `value` passes.
    pub(crate) fn is_valid(&self, value: &Value) -> bool {
        let mut problems = Vec::new();
        self.check_at(value, "", &mut problems);
        problems.is_empty()
    }

    fn check_at(&self, value: &Value, path: &str, problems: &mut Vec<Problem>) {
        let mut fail = |message: String| {
            problems.push(Problem {
                path: path.to_owned(),
                message,
            });
        };
        if !self.types.is_empty() && !self.types.iter().any(|kind| kind.accepts(value)) {
            fail(type_message(value, &self.types));
        }
        if let Some(options) = &self.enumeration
            && !options.contains(value)
        {
            fail(enum_message(value, options));
        }
        if !self.any_of.is_empty() && !self.any_of.iter().any(|part| part.is_valid(value)) {
            fail(format!(
                "{value} is not valid under any of the schemas listed in the 'anyOf' keyword"
            ));
        }
        match value {
            Value::Number(number) => {
                for (bound, limit) in &self.bounds {
                    let order = compare(number, limit);
                    let (passes, words) = match bound {
                        Bound::Minimum => (order.is_some_and(Ordering::is_ge), "less than"),
                        Bound::ExclusiveMinimum => {
                            (order.is_some_and(Ordering::is_gt), "less than or equal to")
                        }
                        Bound::Maximum => (order.is_some_and(Ordering::is_le), "greater than"),
                    };
                    if !passes {
                        let end = if matches!(bound, Bound::Maximum) {
                            "maximum"
                        } else {
                            "minimum"
                        };
                        fail(format!("{value} is {words} the {end} of {limit}"));
                    }
                }
            }
            Value::String(text) => {
                if let Some(limit) = self.min_length
                    && (text.chars().count() as u64) < limit
                {
                    fail(format!(
                        "{value} is shorter than {limit} {}",
                        plural(limit, "character")
                    ));
                }
                if let Some((source, regex)) = &self.pattern
                    && !regex.is_match(text)
                {
                    fail(format!("{value} does not match \"{source}\""));
                }
                if let Some(format) = self.format
                    && !format.accepts(text)
                {
                    fail(format!("{value} is not a \"{}\"", format.name()));
                }
            }
            Value::Array(items) => {
                if let Some(limit) = self.min_items
                    && (items.len() as u64) < limit
                {
                    fail(format!(
                        "{value} has less than {limit} {}",
                        plural(limit, "item")
                    ));
                }
                if let Some(schema) = &self.items {
                    for (index, item) in items.iter().enumerate() {
                        schema.check_at(item, &format!("{path}/{index}"), problems);
                    }
                }
            }
            Value::Object(fields) => self.check_object(fields, path, problems),
            Value::Bool(_) | Value::Null => {}
        }
    }

    fn check_object(&self, fields: &Map<String, Value>, path: &str, problems: &mut Vec<Problem>) {
        for name in &self.required {
            if !fields.contains_key(name) {
                // The path is the missing property's own path, as zod
                // reports it.
                problems.push(Problem {
                    path: format!("{path}/{}", escape(name)),
                    message: format!("{} is a required property", Value::String(name.clone())),
                });
            }
        }
        for (name, schema) in &self.properties {
            if let Some(field) = fields.get(name) {
                schema.check_at(field, &format!("{path}/{}", escape(name)), problems);
            }
        }
    }
}

fn count(value: &Value) -> Option<u64> {
    value.as_u64()
}

fn plural(count: u64, word: &str) -> String {
    if count == 1 {
        word.to_owned()
    } else {
        format!("{word}s")
    }
}

/// Escapes one JSON Pointer token (RFC 6901).
fn escape(token: &str) -> String {
    token.replace('~', "~0").replace('/', "~1")
}

fn type_message(value: &Value, types: &[Kind]) -> String {
    if let [kind] = types {
        format!("{value} is not of type \"{}\"", kind.name())
    } else {
        let mut types = types.to_vec();
        types.sort();
        let names: Vec<String> = types
            .iter()
            .map(|kind| format!("\"{}\"", kind.name()))
            .collect();
        format!("{value} is not of types {}", names.join(", "))
    }
}

/// The `jsonschema` words for an enum failure: up to three options, then a
/// count of the others.
fn enum_message(value: &Value, options: &[Value]) -> String {
    let shown: Vec<String> = options.iter().map(Value::to_string).collect();
    let list = if shown.len() <= 3 {
        match shown.split_last() {
            Some((last, [])) => last.clone(),
            Some((last, first)) => format!("{} or {last}", first.join(", ")),
            None => String::new(),
        }
    } else {
        format!(
            "{} or {} other candidates",
            shown[..2].join(", "),
            shown.len() - 2
        )
    };
    format!("{value} is not one of {list}")
}

/// True when the number has no fraction: `1.0` is an integer, as JSON
/// Schema since draft 6 says.
fn is_integer(number: &Number) -> bool {
    number.is_i64() || number.is_u64() || number.as_f64().is_some_and(|float| float.fract() == 0.0)
}

/// Orders two numbers. Two integers compare exactly; otherwise as `f64`.
fn compare(number: &Number, limit: &Number) -> Option<Ordering> {
    let exact = |n: &Number| {
        n.as_i64()
            .map(i128::from)
            .or_else(|| n.as_u64().map(i128::from))
    };
    match (exact(number), exact(limit)) {
        (Some(a), Some(b)) => Some(a.cmp(&b)),
        _ => float(number).partial_cmp(&float(limit)),
    }
}

/// The number as an `f64`. With `arbitrary_precision`, `as_f64` gives
/// `None` for a number outside the `f64` range, such as `1e400`; it is then
/// an infinity, as in the `jsonschema` crate.
fn float(number: &Number) -> f64 {
    number
        .as_f64()
        .unwrap_or_else(|| number.to_string().parse().unwrap_or(f64::NAN))
}

/// The number that `bytes` writes, if each byte is an ASCII digit.
fn digits(bytes: &[u8]) -> Option<u32> {
    bytes.iter().try_fold(0, |total, byte| {
        byte.is_ascii_digit()
            .then(|| total * 10 + u32::from(byte - b'0'))
    })
}

/// An RFC 3339 full-date: `YYYY-MM-DD`, a real calendar day.
fn is_date(text: &str) -> bool {
    let bytes = text.as_bytes();
    if bytes.len() != 10 || bytes[4] != b'-' || bytes[7] != b'-' {
        return false;
    }
    let (Some(year), Some(month), Some(day)) = (
        digits(&bytes[0..4]),
        digits(&bytes[5..7]),
        digits(&bytes[8..10]),
    ) else {
        return false;
    };
    let leap = (year % 4 == 0 && year % 100 != 0) || year % 400 == 0;
    let last = match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 if leap => 29,
        2 => 28,
        _ => return false,
    };
    (1..=last).contains(&day)
}

/// An RFC 3339 date-time: a full-date, `T` (either case), and a full-time.
fn is_date_time(text: &str) -> bool {
    let Some(split) = text.bytes().position(|byte| byte == b'T' || byte == b't') else {
        return false;
    };
    is_date(&text[..split]) && is_time(&text.as_bytes()[split + 1..])
}

/// An RFC 3339 full-time: `HH:MM:SS`, an optional fraction, and `Z` or an
/// offset. A leap second (`:60`) is valid only at 23:59 UTC.
fn is_time(bytes: &[u8]) -> bool {
    if bytes.len() < 9 || bytes[2] != b':' || bytes[5] != b':' {
        return false;
    }
    let (Some(hour), Some(minute), Some(second)) = (
        digits(&bytes[0..2]),
        digits(&bytes[3..5]),
        digits(&bytes[6..8]),
    ) else {
        return false;
    };
    if hour > 23 || minute > 59 || second > 60 {
        return false;
    }
    let mut at = 8;
    if bytes.get(at) == Some(&b'.') {
        let start = at + 1;
        at = start;
        while bytes.get(at).is_some_and(u8::is_ascii_digit) {
            at += 1;
        }
        if at == start {
            return false;
        }
    }
    let rest = &bytes[at..];
    let (utc_hour, utc_minute) = match rest {
        [b'Z' | b'z'] => (i64::from(hour), i64::from(minute)),
        [sign @ (b'+' | b'-'), offset @ ..] => {
            if offset.len() != 5 || offset[2] != b':' {
                return false;
            }
            let (Some(offset_hour), Some(offset_minute)) =
                (digits(&offset[0..2]), digits(&offset[3..5]))
            else {
                return false;
            };
            if offset_hour > 23 || offset_minute > 59 {
                return false;
            }
            let shift = i64::from(offset_hour * 60 + offset_minute);
            let local = i64::from(hour * 60 + minute);
            let utc = (if *sign == b'+' {
                local - shift
            } else {
                local + shift
            })
            .rem_euclid(24 * 60);
            (utc / 60, utc % 60)
        }
        _ => return false,
    };
    second != 60 || (utc_hour == 23 && utc_minute == 59)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn schema(properties: Value, required: &[&str]) -> Schema {
        Schema::compile(&json!({
            "$schema": DRAFT_07,
            "type": "object",
            "properties": properties,
            "required": required,
        }))
        .unwrap()
    }

    /// The problems as `path: message`.
    fn problems(schema: &Schema, value: Value) -> Vec<String> {
        schema
            .check(&value)
            .into_iter()
            .map(|problem| format!("{}: {}", problem.path, problem.message))
            .collect()
    }

    #[test]
    fn every_manifest_schema_compiles() {
        let manifest: Vec<Value> =
            serde_json::from_str(include_str!("../../mcp-tools.json")).unwrap();
        for tool in &manifest {
            if let Err(cause) = Schema::compile(&tool["inputSchema"]) {
                panic!("{}: {cause}", tool["name"]);
            }
        }
    }

    #[test]
    fn compile_refuses_what_the_check_does_not_support() {
        let refused = |part: Value| {
            Schema::compile(&json!({
                "$schema": DRAFT_07,
                "type": "object",
                "properties": {"field": part},
            }))
            .unwrap_err()
        };
        assert_eq!(
            refused(json!({"maxLength": 3})),
            "/properties/field/maxLength: unsupported keyword"
        );
        assert_eq!(
            refused(json!({"type": "string", "additionalProperties": false})),
            "/properties/field/additionalProperties: unsupported keyword"
        );
        assert!(refused(json!({"$ref": "#/x"})).contains("unsupported keyword"));
        assert!(refused(json!({"oneOf": [{"type": "null"}]})).contains("unsupported keyword"));
        assert!(refused(json!({"type": "decimal"})).contains("unsupported type"));
        assert!(
            refused(json!({"type": "string", "format": "email"})).contains("unsupported format")
        );
        assert!(refused(json!({"enum": ["a", 1]})).contains("only a list of strings"));
        assert!(
            refused(json!({"items": [{"type": "string"}]})).contains("one schema for all items")
        );
        assert!(refused(json!({"minimum": "0"})).contains("must be a number"));
        assert!(refused(json!({"pattern": "(?=a)"})).starts_with("/properties/field/pattern: "));
        assert!(
            Schema::compile(&json!({"type": "object"}))
                .unwrap_err()
                .starts_with("$schema must be")
        );
    }

    #[test]
    fn types() {
        let schema = schema(
            json!({
                "id": {"type": "integer"},
                "icon": {"type": ["string", "null"]},
                "flag": {"type": "boolean"},
                "amount": {"type": "number"},
            }),
            &[],
        );
        assert!(schema.is_valid(&json!({"id": 1, "icon": null, "flag": false, "amount": 1.5})));
        // A number with no fraction is an integer, as since draft 6.
        assert!(schema.is_valid(&json!({"id": 1.0})));
        assert!(schema.is_valid(&serde_json::from_str("{\"id\": 1e2}").unwrap()));
        assert_eq!(
            problems(
                &schema,
                json!({"id": 1.5, "icon": 3, "flag": "yes", "amount": "1"})
            ),
            [
                "/id: 1.5 is not of type \"integer\"",
                // The types are in the fixed order, not the schema's.
                "/icon: 3 is not of types \"null\", \"string\"",
                "/flag: \"yes\" is not of type \"boolean\"",
                "/amount: \"1\" is not of type \"number\"",
            ]
        );
    }

    #[test]
    fn required_reports_the_missing_property_path() {
        let schema = schema(
            json!({
                "rows": {"type": "array", "items": {
                    "type": "object",
                    "properties": {"id": {"type": "integer"}},
                    "required": ["id"],
                }},
            }),
            &["name", "rows"],
        );
        assert_eq!(
            problems(&schema, json!({"rows": [{"id": 1}, {}]})),
            [
                "/name: \"name\" is a required property",
                "/rows/1/id: \"id\" is a required property",
            ]
        );
    }

    #[test]
    fn bounds_compare_large_numbers_exactly() {
        let schema = schema(
            json!({
                "id": {"type": "integer", "exclusiveMinimum": 0, "maximum": 9_007_199_254_740_991_u64},
                "days": {"type": "integer", "minimum": 1},
            }),
            &[],
        );
        let value = |text: &str| -> Value { serde_json::from_str(text).unwrap() };
        assert!(schema.is_valid(&value("{\"id\": 9007199254740991, \"days\": 1}")));
        assert_eq!(
            problems(&schema, value("{\"id\": 9007199254740992, \"days\": 0}")),
            [
                "/id: 9007199254740992 is greater than the maximum of 9007199254740991",
                "/days: 0 is less than the minimum of 1",
            ]
        );
        assert_eq!(
            problems(&schema, value("{\"id\": 0}")),
            ["/id: 0 is less than or equal to the minimum of 0"]
        );
        assert_eq!(
            problems(&schema, value("{\"id\": 18446744073709551616}")),
            ["/id: 18446744073709551616 is greater than the maximum of 9007199254740991"]
        );
        // Outside the f64 range: not an integer, and compared as infinity.
        // serde_json writes the number again as `1e+400`.
        assert_eq!(
            problems(&schema, value("{\"id\": 1E400}")),
            [
                "/id: 1e+400 is not of type \"integer\"",
                "/id: 1e+400 is greater than the maximum of 9007199254740991",
            ]
        );
        assert_eq!(
            problems(&schema, value("{\"id\": -1e400}")),
            [
                "/id: -1e+400 is not of type \"integer\"",
                "/id: -1e+400 is less than or equal to the minimum of 0",
            ]
        );
    }

    #[test]
    fn strings() {
        let schema = schema(
            json!({
                "name": {"type": "string", "minLength": 1},
                "day": {"type": "string", "pattern": "^\\d{4}-\\d{2}-\\d{2}$"},
                "kind": {"type": "string", "enum": ["a", "b"]},
                "subtype": {"type": "string", "enum": ["a", "b", "c", "d"]},
            }),
            &[],
        );
        // minLength counts characters, not bytes or UTF-16 units.
        assert!(schema.is_valid(&json!({"name": "😀"})));
        assert_eq!(
            problems(
                &schema,
                json!({"name": "", "day": "2024-1-01", "kind": "c", "subtype": "e"})
            ),
            [
                "/name: \"\" is shorter than 1 character",
                "/day: \"2024-1-01\" does not match \"^\\d{4}-\\d{2}-\\d{2}$\"",
                "/kind: \"c\" is not one of \"a\" or \"b\"",
                "/subtype: \"e\" is not one of \"a\", \"b\" or 2 other candidates",
            ]
        );
        // `\d` is only the ASCII digits, as in ECMA-262.
        assert_eq!(problems(&schema, json!({"day": "٢٠٢٤-٠١-٠١"})).len(), 1);
    }

    #[test]
    fn arrays_and_any_of() {
        let schema = schema(
            json!({
                "ids": {"type": "array", "minItems": 2, "items": {"type": "integer"}},
                "parentId": {"anyOf": [{"type": "integer", "exclusiveMinimum": 0}, {"type": "null"}]},
            }),
            &[],
        );
        assert!(schema.is_valid(&json!({"ids": [1, 2], "parentId": null})));
        assert_eq!(
            problems(&schema, json!({"ids": ["x"], "parentId": 0})),
            [
                "/ids: [\"x\"] has less than 2 items",
                "/ids/0: \"x\" is not of type \"integer\"",
                "/parentId: 0 is not valid under any of the schemas listed in the 'anyOf' keyword",
            ]
        );
    }

    #[test]
    fn formats() {
        let schema = schema(
            json!({
                "day": {"type": "string", "format": "date"},
                "at": {"type": "string", "format": "date-time"},
            }),
            &[],
        );
        assert_eq!(
            problems(
                &schema,
                json!({"day": "2023-02-29", "at": "2024-01-01T12:00:00"})
            ),
            [
                "/day: \"2023-02-29\" is not a \"date\"",
                "/at: \"2024-01-01T12:00:00\" is not a \"date-time\"",
            ]
        );
        for day in ["2024-02-29", "2000-02-29", "2023-12-31"] {
            assert!(is_date(day), "{day}");
        }
        for day in [
            "1900-02-29",
            "2024-04-31",
            "2024-13-01",
            "2024-00-10",
            "2024-01-00",
            "2024-1-01",
            "٢٠٢٤-٠١-٠١",
        ] {
            assert!(!is_date(day), "{day}");
        }
        for at in [
            "2024-02-29T12:00:00Z",
            "2024-02-29t12:00:00z",
            "2024-02-29T12:00:00.123Z",
            "2024-02-29T12:00:00+02:00",
            "2024-02-29T23:59:60Z",
            "2024-02-29T00:59:60+01:00",
        ] {
            assert!(is_date_time(at), "{at}");
        }
        for at in [
            "2024-02-29T12:00:00",
            "2024-02-29T12:00:00.Z",
            "2024-02-29T12:00:60Z",
            "2024-02-29T24:00:00Z",
            "2024-02-30T12:00:00Z",
            "2024-02-29T12:00:00+2:00",
            "2024-02-29 12:00:00Z",
        ] {
            assert!(!is_date_time(at), "{at}");
        }
    }
}
