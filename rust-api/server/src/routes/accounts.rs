use crate::validation::path_row_id;
use crate::{
    body::{
        NonEmpty, Nullable, NullablePositiveInt, present, string_enum, string_or_null_schema,
        typed_body,
    },
    book_auth::{AccessLevel, authenticate_book},
    book_scope::{BookAccess, Write},
    db_scope::write_transaction,
    error::{ApiError, ApiResult, error, internal_error},
    platform,
    state::AppState,
    validation::{
        first_query_values, is_js_whitespace, local_today, parse_int_auto_radix, parse_json_body,
        require_account_parent,
    },
};
use axum::{
    Json,
    body::Bytes,
    extract::{Path, RawQuery, State},
    http::{HeaderMap, StatusCode},
};
use chrono::{NaiveDate, NaiveDateTime, SecondsFormat};
use ledger_db::store::{self, Builder, Sql, params};
use serde::{Deserialize, Deserializer, Serialize, Serializer, de::Error as _};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use unicode_segmentation::UnicodeSegmentation;
use utoipa::{
    PartialSchema, ToSchema,
    openapi::{RefOr, schema::Schema},
};

/// The filter of `accounts_with_balances()`.
#[derive(Default)]
pub(crate) struct AccountQuery {
    pub(crate) account_type: Option<String>,
    pub(crate) include_inactive: bool,
    pub(crate) as_of_date: Option<String>,
}

fn parse_account_query(raw: Option<&str>) -> Result<AccountQuery, ApiError> {
    let mut first = first_query_values(raw);
    let account_type = first.remove("type");
    if let Some(value) = &account_type
        && !["asset", "liability", "equity", "income", "expense"].contains(&value.as_str())
    {
        return Err(error(
            StatusCode::BAD_REQUEST,
            "Invalid option: expected one of \"asset\"|\"liability\"|\"equity\"|\"income\"|\"expense\"",
        ));
    }
    let include_inactive = first
        .get("includeInactive")
        .is_some_and(|value| value == "true");
    let as_of_date = first.remove("asOfDate");
    if let Some(value) = &as_of_date
        && (!matches!(value.as_bytes(), [y0, y1, y2, y3, b'-', m0, m1, b'-', d0, d1]
            if [y0, y1, y2, y3, m0, m1, d0, d1].iter().all(|digit| digit.is_ascii_digit()))
            || NaiveDate::parse_from_str(value, "%Y-%m-%d").is_err())
    {
        return Err(error(StatusCode::BAD_REQUEST, "Invalid ISO date"));
    }
    Ok(AccountQuery {
        account_type,
        include_inactive,
        as_of_date,
    })
}

const ACCOUNT_COLUMNS: &str = "id, book_id, name, type AS account_type, subtype, parent_id,
    is_active, is_favorite, is_investment_cash, icon, owner, created_at, updated_at";

#[derive(Clone, ledger_db::store::FromRow, Serialize)]
#[serde(rename_all = "camelCase")]
struct AccountRow {
    id: i32,
    book_id: i32,
    name: String,
    #[serde(rename = "type")]
    account_type: String,
    subtype: Option<String>,
    parent_id: Option<i32>,
    is_active: bool,
    is_favorite: bool,
    is_investment_cash: bool,
    icon: Option<String>,
    owner: Option<String>,
    #[serde(serialize_with = "serialize_timestamp")]
    created_at: NaiveDateTime,
    #[serde(serialize_with = "serialize_timestamp")]
    updated_at: NaiveDateTime,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AccountNode {
    #[serde(flatten)]
    account: AccountRow,
    balance: i64,
    has_transactions: bool,
    children: Vec<AccountNode>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AccountDetail {
    #[serde(flatten)]
    account: AccountRow,
    balance: i64,
    has_transactions: bool,
    children: Vec<AccountRow>,
}

fn iso_timestamp(value: NaiveDateTime) -> String {
    value.and_utc().to_rfc3339_opts(SecondsFormat::Millis, true)
}

fn serialize_timestamp<S: Serializer>(
    value: &NaiveDateTime,
    serializer: S,
) -> Result<S::Ok, S::Error> {
    serializer.serialize_str(&iso_timestamp(*value))
}

/// The account row and its raw child rows, as the Node relational query
/// `findFirst({ with: { children: true } })` returns them.
#[derive(Serialize)]
struct AccountWithChildren {
    #[serde(flatten)]
    account: AccountRow,
    children: Vec<AccountRow>,
}

fn account_with_children(
    sql: &impl Sql,
    book_id: i32,
    account_id: i32,
    failure_message: &'static str,
) -> Result<Option<AccountWithChildren>, ApiError> {
    let query = format!("SELECT {ACCOUNT_COLUMNS} FROM accounts WHERE book_id = ?1 AND id = ?2");
    let Some(account) = sql
        .query_optional::<AccountRow>(&query, &params![book_id, account_id])
        .map_err(|cause| internal_error(cause, failure_message))?
    else {
        return Ok(None);
    };
    let query = format!(
        "SELECT {ACCOUNT_COLUMNS} FROM accounts WHERE book_id = ?1 AND parent_id = ?2 ORDER BY id"
    );
    let children = sql
        .query::<AccountRow>(&query, &params![book_id, account_id])
        .map_err(|cause| internal_error(cause, failure_message))?;
    Ok(Some(AccountWithChildren { account, children }))
}

/// The account `[id]` handlers read the ID with `parseInt(id)` and no radix,
/// so `0x1F` is account 31. A value that is not a number is 400; one outside
/// the int4 range names no account, so it is 404.
fn account_path_id(raw: &str) -> Result<i32, ApiError> {
    path_row_id(
        parse_int_auto_radix(raw),
        "Invalid account id",
        "Account not found",
    )
}

string_enum! {
    /// The type of an account, as the body and the `type` column hold it.
    pub(crate) enum AccountType {
        Asset = "asset",
        Liability = "liability",
        Equity = "equity",
        Income = "income",
        Expense = "expense",
    }
}

string_enum! {
    /// The subtype of an account, as the body and the `subtype` column hold
    /// it.
    pub(crate) enum AccountSubtype {
        Bank = "bank",
        CreditCard = "credit_card",
        Loan = "loan",
        Investment = "investment",
        Cash = "cash",
        Other = "other",
    }
}

/// See `crate::body::NullablePositiveInt`.
pub(crate) type NullableAccountSubtype = Nullable<AccountSubtype>;

/// The rule of an account icon. Text that is blank after a trim of
/// JavaScript white space means "inherit the icon of the parent", so it is
/// `Ok(None)`. Other text must be one character: one grapheme cluster, so
/// that an emoji of more than one code point is one character.
pub(crate) fn account_icon(text: &str) -> Result<Option<String>, &'static str> {
    let text = text.trim_matches(is_js_whitespace);
    if text.is_empty() {
        Ok(None)
    } else if text.graphemes(true).count() == 1 {
        Ok(Some(text.to_owned()))
    } else {
        Err("must be a single character")
    }
}

/// The icon field of an account body. `null` and blank text are `None`:
/// the account then inherits the icon of its parent. In the schema: a
/// string or null.
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct AccountIcon(Option<String>);

impl AccountIcon {
    fn into_option(self) -> Option<String> {
        self.0
    }
}

impl<'de> Deserialize<'de> for AccountIcon {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        // Read any value, then apply the rule: see `number` in `crate::body`.
        match Value::deserialize(deserializer)? {
            Value::Null => Ok(Self(None)),
            Value::String(text) => account_icon(&text).map(Self).map_err(D::Error::custom),
            _ => Err(D::Error::custom("must be a string or null")),
        }
    }
}

impl PartialSchema for AccountIcon {
    fn schema() -> RefOr<Schema> {
        string_or_null_schema()
    }
}

impl ToSchema for AccountIcon {}

/// The longest owner label, in characters (grapheme clusters).
pub(crate) const ACCOUNT_OWNER_MAX: usize = 40;

/// The rule of an account owner label. Text that is blank after a trim of
/// JavaScript white space means "no owner", so it is `Ok(None)`. Other text
/// is kept as trimmed and must be at most `ACCOUNT_OWNER_MAX` characters.
pub(crate) fn account_owner(text: &str) -> Result<Option<String>, &'static str> {
    let text = text.trim_matches(is_js_whitespace);
    if text.is_empty() {
        Ok(None)
    } else if text.graphemes(true).count() <= ACCOUNT_OWNER_MAX {
        Ok(Some(text.to_owned()))
    } else {
        Err("must be at most 40 characters")
    }
}

/// The owner field of an account body. `null` and blank text are `None`:
/// no owner. In the schema: a string or null.
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct AccountOwner(Option<String>);

impl AccountOwner {
    fn into_option(self) -> Option<String> {
        self.0
    }
}

impl<'de> Deserialize<'de> for AccountOwner {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        match Value::deserialize(deserializer)? {
            Value::Null => Ok(Self(None)),
            Value::String(text) => account_owner(&text).map(Self).map_err(D::Error::custom),
            _ => Err(D::Error::custom("must be a string or null")),
        }
    }
}

impl PartialSchema for AccountOwner {
    fn schema() -> RefOr<Schema> {
        string_or_null_schema()
    }
}

impl ToSchema for AccountOwner {}

// The body of `POST /api/b/{bookId}/accounts`. This struct is the validator
// and the source of `CreateAccountBody` in the API contract: see
// `crate::body`.
#[derive(Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CreateAccountBody {
    /// Account name, as it will appear in the chart of accounts.
    #[schema(inline)]
    name: NonEmpty,
    /// Account type: asset, liability, equity, income, or expense. You cannot change this after creation.
    #[serde(rename = "type")]
    #[schema(inline)]
    account_type: AccountType,
    /// Account subtype: bank, credit_card, loan, investment, cash, or other. Set to 'investment' to also create a paired cash sub-account automatically.
    // No `present` on the fields of a create: `null` and a field that is not
    // there both mean no value.
    #[serde(default)]
    #[schema(inline, nullable = false)]
    subtype: Option<NullableAccountSubtype>,
    /// ID of the parent account, to nest this account under it. Omit for a top-level account. Use get_account_tree to find a parentId.
    #[serde(default)]
    #[schema(inline, nullable = false)]
    parent_id: Option<NullablePositiveInt>,
    /// A single emoji to show for this account. Only income and expense accounts show an icon. Send null to inherit the icon from the parent account instead of setting one directly.
    #[serde(default)]
    #[schema(inline, nullable = false)]
    icon: Option<AccountIcon>,
    /// Whose account this is, such as a person's name or Joint, up to 40 characters. It is a label only and changes no one's access. Send null or blank text for no owner; a sub-account with no owner shows its parent's owner.
    #[serde(default)]
    #[schema(inline, nullable = false)]
    owner: Option<AccountOwner>,
}

/// The values of a create. They are the only values that the insert binds.
#[derive(Debug, PartialEq)]
pub(crate) struct AccountCreate {
    pub(crate) name: String,
    pub(crate) account_type: AccountType,
    pub(crate) subtype: Option<AccountSubtype>,
    pub(crate) parent_id: Option<i64>,
    pub(crate) icon: Option<String>,
    pub(crate) owner: Option<String>,
}

impl CreateAccountBody {
    pub(crate) fn read(body: &Value) -> Result<AccountCreate, ApiError> {
        let body: Self = typed_body(body)?;
        Ok(AccountCreate {
            name: body.name.into_string(),
            account_type: body.account_type,
            subtype: body.subtype.and_then(Nullable::into_option),
            parent_id: body
                .parent_id
                .and_then(Nullable::into_option)
                .map(|id| id.get()),
            icon: body.icon.and_then(AccountIcon::into_option),
            owner: body.owner.and_then(AccountOwner::into_option),
        })
    }
}

// The body of `PUT /api/b/{bookId}/accounts/{id}`, and `UpdateAccountBody`
// in the API contract.
#[derive(Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub(crate) struct UpdateAccountBody {
    /// New account name.
    #[serde(default, deserialize_with = "present")]
    #[schema(nullable = false)]
    name: Option<String>,
    /// New account subtype: bank, credit_card, loan, investment, cash, or other.
    #[serde(default, deserialize_with = "present")]
    #[schema(inline, nullable = false)]
    subtype: Option<NullableAccountSubtype>,
    /// New parent account ID, to move this account under it. Send null to make it a top-level account.
    #[serde(default, deserialize_with = "present")]
    #[schema(inline, nullable = false)]
    parent_id: Option<NullablePositiveInt>,
    /// Set to false to deactivate the account, or true to reactivate it. For an investment account, this also updates its paired cash sub-account.
    #[serde(default, deserialize_with = "present")]
    #[schema(nullable = false)]
    is_active: Option<bool>,
    /// Set to true to mark the account as a favorite.
    #[serde(default, deserialize_with = "present")]
    #[schema(nullable = false)]
    is_favorite: Option<bool>,
    /// A single emoji to show for this account. Only income and expense accounts show an icon. Send null to inherit the icon from the parent account instead of setting one directly.
    #[serde(default, deserialize_with = "present")]
    #[schema(inline, nullable = false)]
    icon: Option<AccountIcon>,
    /// Whose account this is, such as a person's name or Joint, up to 40 characters. It is a label only and changes no one's access. Send null or blank text for no owner; a sub-account with no owner shows its parent's owner.
    #[serde(default, deserialize_with = "present")]
    #[schema(inline, nullable = false)]
    owner: Option<AccountOwner>,
}

/// The changes of an update. The outer `Option` is `None` when the field is
/// not there, which leaves the column as it is. For a nullable field,
/// `Some(None)` writes NULL.
#[derive(Debug, Default, PartialEq)]
pub(crate) struct AccountUpdate {
    name: Option<String>,
    subtype: Option<Option<AccountSubtype>>,
    parent_id: Option<Option<i64>>,
    is_active: Option<bool>,
    is_favorite: Option<bool>,
    icon: Option<Option<String>>,
    owner: Option<Option<String>>,
}

impl UpdateAccountBody {
    fn read(body: &Value) -> Result<AccountUpdate, ApiError> {
        let body: Self = typed_body(body)?;
        Ok(AccountUpdate {
            name: body.name,
            subtype: body.subtype.map(Nullable::into_option),
            parent_id: body.parent_id.map(|id| id.into_option().map(|id| id.get())),
            is_active: body.is_active,
            is_favorite: body.is_favorite,
            icon: body.icon.map(AccountIcon::into_option),
            owner: body.owner.map(AccountOwner::into_option),
        })
    }
}

fn is_investment_account(account_type: &str, subtype: Option<&str>) -> bool {
    account_type == "asset" && subtype == Some("investment")
}

/// Creates or renames the automatic cash sub-account of an investment
/// account. The caller's transaction also holds the investment account's own
/// write, so the pair changes together.
fn ensure_investment_cash_account(
    sql: &impl Sql,
    access: &BookAccess<'_, Write>,
    account_id: i32,
    account_name: &str,
) -> Result<(), store::Error> {
    let book_id = access.book_id();
    let desired_name = format!("{account_name} Cash");
    let existing: Option<(i32, String)> = sql.query_optional(
        "SELECT id, name FROM accounts
         WHERE book_id = ?1 AND parent_id = ?2 AND is_investment_cash = true
         LIMIT 1",
        &params![book_id, account_id],
    )?;
    let now = platform::timestamp();
    match existing {
        None => {
            sql.execute(
                "INSERT INTO accounts
                   (name, type, subtype, parent_id, is_active, is_investment_cash, book_id,
                    created_at, updated_at, name_fold)
                 VALUES (?1, 'asset', 'cash', ?2, true, true, ?3, ?4, ?4, ?5)",
                &params![
                    &desired_name,
                    account_id,
                    book_id,
                    now,
                    ledger_db::folds::fold(&desired_name)
                ],
            )?;
        }
        Some((cash_id, name)) if name != desired_name => {
            sql.execute(
                "UPDATE accounts SET name = ?1, updated_at = ?2, name_fold = ?5
                 WHERE id = ?3 AND book_id = ?4",
                &params![
                    &desired_name,
                    now,
                    cash_id,
                    book_id,
                    ledger_db::folds::fold(&desired_name)
                ],
            )?;
        }
        Some(_) => {}
    }
    Ok(())
}

pub(crate) async fn create_account(
    State(state): State<AppState>,
    Path(raw_book_id): Path<String>,
    headers: HeaderMap,
    body: Bytes,
) -> ApiResult {
    const FAILURE: &str = "Failed to create account";
    let book =
        authenticate_book(&state, &headers, &raw_book_id, AccessLevel::Write, FAILURE).await?;
    let access = book.write()?;
    let input = CreateAccountBody::read(&parse_json_body(&body)?)?;
    require_account_parent(&state.database, book.book_id(), input.parent_id, FAILURE)?;
    let parent_id = input.parent_id.map(|id| id as i32);

    let now = platform::timestamp();
    let query = format!(
        "INSERT INTO accounts
           (name, type, subtype, parent_id, icon, is_active, book_id, created_at, updated_at,
            name_fold, owner)
         VALUES (?1, ?2, ?3, ?4, ?5, true, ?6, ?7, ?7, ?8, ?9)
         RETURNING {ACCOUNT_COLUMNS}"
    );
    let account = write_transaction(&state.database, FAILURE, |tx| {
        let database = |cause| internal_error(cause, FAILURE);
        let account: AccountRow = tx
            .query_row(
                &query,
                &params![
                    &input.name,
                    input.account_type.as_str(),
                    input.subtype.map(AccountSubtype::as_str),
                    parent_id,
                    &input.icon,
                    book.book_id(),
                    now,
                    ledger_db::folds::fold(&input.name),
                    &input.owner
                ],
            )
            .map_err(database)?;
        if is_investment_account(&account.account_type, account.subtype.as_deref()) {
            ensure_investment_cash_account(tx, &access, account.id, &account.name)
                .map_err(database)?;
        }
        Ok(account)
    })?;

    Ok(Json(
        serde_json::to_value(AccountNode {
            account,
            balance: 0,
            has_transactions: false,
            children: Vec::new(),
        })
        .expect("account node serializes"),
    ))
}

pub(crate) async fn update_account(
    State(state): State<AppState>,
    Path((raw_book_id, raw_id)): Path<(String, String)>,
    headers: HeaderMap,
    body: Bytes,
) -> ApiResult {
    const FAILURE: &str = "Failed to update account";
    let book =
        authenticate_book(&state, &headers, &raw_book_id, AccessLevel::Write, FAILURE).await?;
    let access = book.write()?;
    let account_id = account_path_id(&raw_id)?;
    let input = UpdateAccountBody::read(&parse_json_body(&body)?)?;
    require_account_parent(
        &state.database,
        book.book_id(),
        input.parent_id.flatten(),
        FAILURE,
    )?;

    write_transaction(&state.database, FAILURE, |tx| {
        let database = |cause| internal_error(cause, FAILURE);
        let query =
            format!("SELECT {ACCOUNT_COLUMNS} FROM accounts WHERE id = ?1 AND book_id = ?2");
        let existing: AccountRow = tx
            .query_optional(&query, &params![account_id, book.book_id()])
            .map_err(database)?
            .ok_or_else(|| error(StatusCode::NOT_FOUND, "Account not found"))?;

        let now = platform::timestamp();
        let mut update = Builder::new("UPDATE accounts SET updated_at = ");
        update.push_bind(now);
        if let Some(name) = &input.name {
            update.push(", name = ").push_bind(name);
            update
                .push(", name_fold = ")
                .push_bind(ledger_db::folds::fold(name));
        }
        if let Some(subtype) = input.subtype {
            update
                .push(", subtype = ")
                .push_bind(subtype.map(AccountSubtype::as_str));
        }
        if let Some(parent_id) = input.parent_id {
            update
                .push(", parent_id = ")
                .push_bind(parent_id.map(|id| id as i32));
        }
        if let Some(is_active) = input.is_active {
            update.push(", is_active = ").push_bind(is_active);
        }
        if let Some(is_favorite) = input.is_favorite {
            update.push(", is_favorite = ").push_bind(is_favorite);
        }
        if let Some(icon) = &input.icon {
            update.push(", icon = ").push_bind(icon);
        }
        if let Some(owner) = &input.owner {
            update.push(", owner = ").push_bind(owner);
        }
        update
            .push(" WHERE id = ")
            .push_bind(account_id)
            .push(" AND book_id = ")
            .push_bind(book.book_id());
        update.execute(tx).map_err(database)?;

        // Node derives the pair rule with `??`, so a subtype sent as null falls
        // back to the stored subtype here, although the row now holds NULL.
        let name = input.name.as_deref().unwrap_or(&existing.name);
        let subtype = input
            .subtype
            .flatten()
            .map(AccountSubtype::as_str)
            .or(existing.subtype.as_deref());
        if is_investment_account(&existing.account_type, subtype) {
            ensure_investment_cash_account(tx, &access, account_id, name).map_err(database)?;
            if let Some(is_active) = input.is_active {
                tx.execute(
                    "UPDATE accounts SET is_active = ?1, updated_at = ?2
                 WHERE parent_id = ?3 AND is_investment_cash = true AND book_id = ?4",
                    &params![is_active, platform::timestamp(), account_id, book.book_id()],
                )
                .map_err(database)?;
            }
        }
        Ok(())
    })?;

    let updated = account_with_children(&state.database, book.book_id(), account_id, FAILURE)?
        .ok_or_else(|| error(StatusCode::NOT_FOUND, "Account not found"))?;
    Ok(Json(
        serde_json::to_value(updated).expect("account with children serializes"),
    ))
}

pub(crate) async fn delete_account(
    State(state): State<AppState>,
    Path((raw_book_id, raw_id)): Path<(String, String)>,
    headers: HeaderMap,
) -> ApiResult {
    const FAILURE: &str = "Failed to delete account";
    let book =
        authenticate_book(&state, &headers, &raw_book_id, AccessLevel::Write, FAILURE).await?;
    let account_id = account_path_id(&raw_id)?;
    // Node checks in this order: transactions, sub-accounts, then the delete.
    // The checks and the delete are one transaction, so no write comes
    // between them.
    let deleted = write_transaction(&state.database, FAILURE, |tx| {
        let split_count: i32 = tx
            .query_row(
                "SELECT CAST(COUNT(*) AS integer) FROM transaction_splits
             WHERE account_id = ?1 AND book_id = ?2",
                &params![account_id, book.book_id()],
            )
            .map_err(|cause| internal_error(cause, FAILURE))?;
        // An investment account can hold investment splits (a dividend) with
        // no ledger split on it. investment_splits cascades from accounts,
        // so a delete would erase them; migration 0022 refuses it too.
        let investment_count: i32 = tx
            .query_row(
                "SELECT CAST(COUNT(*) AS integer) FROM investment_splits
             WHERE account_id = ?1 AND book_id = ?2",
                &params![account_id, book.book_id()],
            )
            .map_err(|cause| internal_error(cause, FAILURE))?;
        if split_count > 0 || investment_count > 0 {
            return Err(error(
                StatusCode::BAD_REQUEST,
                "Cannot delete account with transactions",
            ));
        }
        let child_count: i32 = tx
            .query_row(
                "SELECT CAST(COUNT(*) AS integer) FROM accounts WHERE parent_id = ?1 AND book_id = ?2",
                &params![account_id, book.book_id()],
            )
            .map_err(|cause| internal_error(cause, FAILURE))?;
        if child_count > 0 {
            return Err(error(
                StatusCode::BAD_REQUEST,
                "Cannot delete account with sub-accounts",
            ));
        }
        tx.execute(
            "DELETE FROM accounts WHERE id = ?1 AND book_id = ?2",
            &params![account_id, book.book_id()],
        )
        .map_err(|cause| internal_error(cause, FAILURE))
    })?;
    if deleted == 0 {
        return Err(error(StatusCode::NOT_FOUND, "Account not found"));
    }
    Ok(Json(json!({ "success": true })))
}

pub(crate) async fn get_account(
    State(state): State<AppState>,
    Path((raw_book_id, raw_id)): Path<(String, String)>,
    headers: HeaderMap,
) -> ApiResult {
    let book = authenticate_book(
        &state,
        &headers,
        &raw_book_id,
        AccessLevel::Read,
        "Failed to fetch account",
    )
    .await?;
    let account_id = account_path_id(&raw_id)?;
    let AccountWithChildren { account, children } = account_with_children(
        &state.database,
        book.book_id(),
        account_id,
        "Failed to fetch account",
    )?
    .ok_or_else(|| error(StatusCode::NOT_FOUND, "Account not found"))?;
    let (balance, count): (i64, i32) = state
        .database
        .query_row(
            "SELECT COALESCE(CAST(SUM(amount) AS integer), 0), CAST(COUNT(*) AS integer)
         FROM transaction_splits WHERE account_id = ?1 AND book_id = ?2",
            &params![account_id, book.book_id()],
        )
        .map_err(|cause| internal_error(cause, "Failed to fetch account"))?;
    Ok(Json(
        serde_json::to_value(AccountDetail {
            account,
            balance,
            has_transactions: count > 0,
            children,
        })
        .expect("account detail serializes"),
    ))
}

fn account_tree(rows: Vec<AccountRow>, balances: Vec<Balance>) -> Vec<AccountNode> {
    let totals: HashMap<i32, (i64, i32)> = balances
        .into_iter()
        .map(|(id, sum, count)| (id, (sum, count)))
        .collect();
    let mut nodes: HashMap<i32, AccountNode> = rows
        .iter()
        .map(|row| {
            let (balance, count) = totals.get(&row.id).copied().unwrap_or((0, 0));
            (
                row.id,
                AccountNode {
                    account: row.clone(),
                    balance,
                    has_transactions: count > 0,
                    children: Vec::new(),
                },
            )
        })
        .collect();
    let mut children: HashMap<i32, Vec<i32>> = HashMap::new();
    for row in &rows {
        if let Some(parent_id) = row.parent_id {
            children.entry(parent_id).or_default().push(row.id);
        }
    }
    fn take_node(
        id: i32,
        nodes: &mut HashMap<i32, AccountNode>,
        children: &HashMap<i32, Vec<i32>>,
        seen: &mut HashSet<i32>,
    ) -> Option<AccountNode> {
        if !seen.insert(id) {
            return None;
        }
        let mut node = nodes.remove(&id)?;
        if let Some(ids) = children.get(&id) {
            node.children = ids
                .iter()
                .filter_map(|child| take_node(*child, nodes, children, seen))
                .collect();
        }
        Some(node)
    }
    let mut seen = HashSet::new();
    rows.iter()
        .filter(|row| row.parent_id.is_none())
        .filter_map(|row| take_node(row.id, &mut nodes, &children, &mut seen))
        .collect()
}

/// An account ID, its split total and its split count. The total of many
/// splits can be larger than one split can hold, so it is an `i64`.
type Balance = (i32, i64, i32);

/// The accounts that `query` selects, ordered by type and then name, and the
/// balance of each account that has splits.
fn account_rows(
    sql: &impl Sql,
    book_id: i32,
    query: &AccountQuery,
) -> Result<(Vec<AccountRow>, Vec<Balance>), store::Error> {
    let mut accounts = Builder::new(format!(
        "SELECT {ACCOUNT_COLUMNS} FROM accounts WHERE book_id = "
    ));
    accounts
        .push_bind(book_id)
        .push(" AND (")
        .push_bind(query.include_inactive)
        .push(" OR is_active)");
    if let Some(account_type) = &query.account_type {
        accounts.push(" AND type = ").push_bind(account_type);
    }
    accounts.push(" ORDER BY type, name");
    let rows = accounts.query(sql)?;

    let mut balances = Builder::default();
    push_balance_query(&mut balances, book_id, query.as_of_date.as_deref());
    Ok((rows, balances.query(sql)?))
}

/// Pushes the query for the split total and the split count of each account
/// of the book that has splits. With `as_of_date`, it counts only the splits
/// whose transaction has an effective date on or before that date.
///
/// Only the date filter reads the transaction. Without a date, the query
/// reads only the index idx_transaction_splits_book_account. On a large book,
/// the join alone made the query more than five times slower.
fn push_balance_query(builder: &mut Builder, book_id: i32, as_of_date: Option<&str>) {
    builder.push(
        "SELECT s.account_id, CAST(SUM(s.amount) AS integer), CAST(COUNT(*) AS integer)
         FROM transaction_splits s",
    );
    if as_of_date.is_some() {
        builder.push(" LEFT JOIN transactions t ON t.id = s.transaction_id");
    }
    builder.push(" WHERE s.book_id = ").push_bind(book_id);
    if let Some(as_of_date) = as_of_date {
        builder
            .push(" AND (CASE WHEN t.is_floating THEN ")
            .push_bind(local_today())
            .push(" ELSE t.date END) <= ")
            .push_bind(as_of_date);
    }
    builder.push(" GROUP BY s.account_id");
}

/// A flat list of account
/// rows, each with `balanceCents` and `hasTransactions`. An account whose
/// parent the filter leaves out stays in the list. The MCP tools
/// `list_accounts` and `get_account_tree` shape this list; `GET /accounts`
/// gives a tree that drops such an account, so the tools cannot use it.
pub(crate) fn accounts_with_balances(
    sql: &impl Sql,
    book_id: i32,
    query: &AccountQuery,
) -> Result<Vec<Value>, store::Error> {
    let (rows, balances) = account_rows(sql, book_id, query)?;
    let totals: HashMap<i32, (i64, i32)> = balances
        .into_iter()
        .map(|(id, sum, count)| (id, (sum, count)))
        .collect();
    Ok(rows
        .into_iter()
        .map(|row| {
            let (balance, count) = totals.get(&row.id).copied().unwrap_or((0, 0));
            let mut value = serde_json::to_value(row).expect("account row serializes");
            if let Some(object) = value.as_object_mut() {
                object.insert("balanceCents".to_owned(), json!(balance));
                object.insert("hasTransactions".to_owned(), json!(count > 0));
            }
            value
        })
        .collect())
}

pub(crate) async fn list_accounts(
    State(state): State<AppState>,
    Path(raw_book_id): Path<String>,
    RawQuery(raw_query): RawQuery,
    headers: HeaderMap,
) -> ApiResult {
    let authenticated = authenticate_book(
        &state,
        &headers,
        &raw_book_id,
        AccessLevel::Read,
        "Failed to fetch accounts",
    )
    .await?;
    let book_id = authenticated.book_id();

    let query = parse_account_query(raw_query.as_deref())?;
    let (rows, balances) = account_rows(&state.database, book_id, &query)
        .map_err(|cause| internal_error(cause, "Failed to fetch accounts"))?;
    Ok(Json(
        serde_json::to_value(account_tree(rows, balances)).expect("account tree serializes"),
    ))
}

#[cfg(test)]
pub(crate) mod tests {
    use super::{
        AccountCreate, AccountSubtype, AccountType, AccountUpdate, CreateAccountBody,
        UpdateAccountBody, parse_account_query,
    };
    use axum::{body::to_bytes, http::StatusCode, response::IntoResponse};
    use ledger_db::Database;
    use ledger_db::store::{Builder, Sql, params};
    use serde_json::{Value, json};

    #[test]
    fn a_create_reads_its_fields_and_ignores_the_others() {
        let read = |body: Value| CreateAccountBody::read(&body).unwrap();
        assert_eq!(
            read(json!({
                "name": " A ", "type": "asset", "subtype": "investment", "parentId": 1.0,
                "icon": " 👨‍👩‍👧‍👦 ", "owner": " Sarah ", "bookId": 999, "id": 888
            })),
            AccountCreate {
                // The name is not trimmed.
                name: " A ".to_owned(),
                account_type: AccountType::Asset,
                subtype: Some(AccountSubtype::Investment),
                parent_id: Some(1),
                icon: Some("👨‍👩‍👧‍👦".to_owned()),
                // The owner is trimmed.
                owner: Some("Sarah".to_owned()),
            }
        );
        // On a create, null is the same as a field that is not there, a
        // blank icon inherits, and a blank owner is no owner.
        for body in [
            json!({"name": "A", "type": "expense"}),
            json!({"name": "A", "type": "expense", "subtype": null, "parentId": null, "icon": null}),
            json!({"name": "A", "type": "expense", "icon": " ", "owner": " "}),
            json!({"name": "A", "type": "expense", "owner": null}),
        ] {
            let create = read(body);
            assert_eq!(
                (create.subtype, create.parent_id, create.icon, create.owner),
                (None, None, None, None)
            );
        }
    }

    #[test]
    fn a_create_refusal_names_the_field() {
        let refusal = |body: Value| {
            let error = CreateAccountBody::read(&body).unwrap_err();
            assert_eq!(error.status(), StatusCode::BAD_REQUEST, "{body}");
            error.message().to_owned()
        };
        for (body, message) in [
            (json!([]), "The request body must be a JSON object"),
            (json!({"type": "asset"}), "missing field `name`"),
            (json!({"name": "A"}), "missing field `type`"),
            (
                json!({"name": "", "type": "asset"}),
                "name: must not be empty",
            ),
            (
                json!({"name": "A", "type": "banana"}),
                "type: must be one of: asset, liability, equity, income, expense",
            ),
            (
                json!({"name": "A", "type": "asset", "subtype": "bad"}),
                "subtype: must be one of: bank, credit_card, loan, investment, cash, other",
            ),
            (
                json!({"name": "A", "type": "asset", "parentId": 0}),
                "parentId: must be a positive integer",
            ),
            (
                json!({"name": "A", "type": "asset", "parentId": "1"}),
                "parentId: must be a positive integer",
            ),
            (
                json!({"name": "A", "type": "asset", "icon": "🚗🚙"}),
                "icon: must be a single character",
            ),
            (
                json!({"name": "A", "type": "asset", "icon": 5}),
                "icon: must be a string or null",
            ),
            (
                json!({"name": "A", "type": "asset", "owner": "x".repeat(41)}),
                "owner: must be at most 40 characters",
            ),
            (
                json!({"name": "A", "type": "asset", "owner": false}),
                "owner: must be a string or null",
            ),
        ] {
            assert_eq!(refusal(body), message);
        }
    }

    #[test]
    fn an_update_keeps_absent_null_and_a_value_apart() {
        let read = |body: Value| UpdateAccountBody::read(&body);
        assert_eq!(
            read(json!({"type": "expense", "bookId": 2})).unwrap(),
            AccountUpdate::default()
        );
        assert_eq!(
            read(json!({
                "name": "", "subtype": null, "parentId": null, "icon": " ", "isActive": false
            }))
            .unwrap(),
            AccountUpdate {
                name: Some(String::new()),
                subtype: Some(None),
                parent_id: Some(None),
                is_active: Some(false),
                is_favorite: None,
                icon: Some(None),
                owner: None,
            }
        );
        assert_eq!(
            read(json!({"subtype": "loan", "parentId": 4, "icon": null, "isFavorite": true}))
                .unwrap(),
            AccountUpdate {
                subtype: Some(Some(AccountSubtype::Loan)),
                parent_id: Some(Some(4)),
                is_favorite: Some(true),
                icon: Some(None),
                ..AccountUpdate::default()
            }
        );
        // A null or blank owner clears it; 40 characters of an emoji of
        // several code points still fit.
        let forty = "👨‍👩‍👧‍👦".repeat(40);
        for (owner, expected) in [
            (json!(null), None),
            (json!("  "), None),
            (json!(" Joint "), Some("Joint".to_owned())),
            (json!(forty.clone()), Some(forty.clone())),
        ] {
            assert_eq!(
                read(json!({ "owner": owner })).unwrap(),
                AccountUpdate {
                    owner: Some(expected),
                    ..AccountUpdate::default()
                }
            );
        }
        for (body, message) in [
            (json!(null), "The request body must be a JSON object"),
            (
                json!({"name": 5}),
                "name: invalid type: number, expected a string",
            ),
            (
                json!({"name": null}),
                "name: invalid type: null, expected a string",
            ),
            (
                json!({"subtype": 5}),
                "subtype: must be one of: bank, credit_card, loan, investment, cash, other",
            ),
            (
                json!({"parentId": {}}),
                "parentId: must be a positive integer",
            ),
            (
                json!({"isActive": null}),
                "isActive: invalid type: null, expected a boolean",
            ),
            (
                json!({"isFavorite": 1}),
                "isFavorite: invalid type: number, expected a boolean",
            ),
            (json!({"icon": []}), "icon: must be a string or null"),
            (json!({"owner": 1}), "owner: must be a string or null"),
        ] {
            let error = read(body.clone()).unwrap_err();
            assert_eq!(error.status(), StatusCode::BAD_REQUEST, "{body}");
            assert_eq!(error.message(), message, "{body}");
        }
    }

    #[tokio::test]
    async fn query_first_value_and_error_bodies_match_node() {
        let query = parse_account_query(Some("type=asset&type=banana&includeInactive=1&ignored=x"))
            .unwrap();
        assert_eq!(query.account_type.as_deref(), Some("asset"));
        assert!(!query.include_inactive);
        for (raw, expected) in [
            ("asOfDate=2025-02-30", json!({"error":"Invalid ISO date"})),
            ("asOfDate=2025-01-%201", json!({"error":"Invalid ISO date"})),
            ("asOfDate=%202025-1-01", json!({"error":"Invalid ISO date"})),
            ("asOfDate=%2B202-01-01", json!({"error":"Invalid ISO date"})),
            (
                "type=banana",
                json!({"error":"Invalid option: expected one of \"asset\"|\"liability\"|\"equity\"|\"income\"|\"expense\""}),
            ),
        ] {
            let response = parse_account_query(Some(raw))
                .err()
                .unwrap()
                .into_response();
            assert_eq!(response.status(), StatusCode::BAD_REQUEST);
            let body: Value =
                serde_json::from_slice(&to_bytes(response.into_body(), 1024).await.unwrap())
                    .unwrap();
            assert_eq!(body, expected);
        }
    }

    /// Book 1: checking (1), salary (2, income), groceries (3, expense) and
    /// an inactive expense (4). One transaction floats: its effective date is
    /// today. Book 2 has an account (5) with splits that book 1 must not
    /// count.
    pub(crate) fn balance_fixture() -> Database {
        let database = Database::open_in_memory().unwrap();
        ledger_db::migrate(&database).unwrap();
        let now = crate::platform::timestamp();
        for sql in [
            "INSERT INTO users (id, username, password_hash, created_at) VALUES (1, 'u', 'h', ?1)",
            "INSERT INTO books (id, user_id, name, created_at, updated_at) VALUES (1, 1, 'A', ?1, ?1), (2, 1, 'B', ?1, ?1)",
            "INSERT INTO accounts (id, book_id, name, type, is_active, created_at, updated_at) VALUES
               (1, 1, 'Checking', 'asset', 1, ?1, ?1), (2, 1, 'Salary', 'income', 1, ?1, ?1),
               (3, 1, 'Groceries', 'expense', 1, ?1, ?1), (4, 1, 'Old', 'expense', 0, ?1, ?1),
               (5, 2, 'Other', 'expense', 1, ?1, ?1)",
            "INSERT INTO transactions (id, book_id, date, is_floating, created_at, updated_at) VALUES
               (1, 1, '2025-01-10', 0, ?1, ?1), (2, 1, '2025-02-01', 0, ?1, ?1),
               (3, 1, '2024-12-31', 1, ?1, ?1), (4, 1, '2025-03-01', 0, ?1, ?1),
               (5, 2, '2025-01-10', 0, ?1, ?1)",
            "INSERT INTO transaction_splits (book_id, transaction_id, account_id, amount) VALUES
               (1, 1, 1, 500000), (1, 1, 2, -500000), (1, 2, 3, 1234), (1, 2, 1, -1234),
               (1, 3, 3, 700), (1, 3, 1, -700), (1, 4, 4, 100), (1, 4, 1, -100),
               (2, 5, 5, 999), (2, 5, 5, -1)",
        ] {
            // The splits name no timestamp.
            let binds = params![now];
            let binds: &[_] = if sql.contains("?1") { &binds } else { &[] };
            database.execute(sql, binds).unwrap();
        }
        database
    }

    /// The `detail` column of each step of the query plan.
    pub(crate) fn plan(database: &Database, push: impl FnOnce(&mut Builder)) -> Vec<String> {
        let mut query = Builder::new("EXPLAIN QUERY PLAN ");
        push(&mut query);
        query
            .query::<(i64, i64, i64, String)>(database)
            .unwrap()
            .into_iter()
            .map(|(_, _, _, detail)| detail)
            .collect()
    }

    fn balances(database: &Database, as_of_date: Option<&str>) -> Vec<(i32, i32, i32)> {
        let mut query = Builder::default();
        super::push_balance_query(&mut query, 1, as_of_date);
        let mut rows: Vec<(i32, i32, i32)> = query.query(database).unwrap();
        rows.sort_unstable();
        rows
    }

    /// Without a date, the query does not read the transactions, and a date
    /// after every transaction (the floating one included) gives the same
    /// totals and counts.
    #[test]
    fn balances_with_and_without_a_date_agree() {
        let database = balance_fixture();
        let pool = &database;
        let all = vec![
            (1, 497_966, 4),
            (2, -500_000, 1),
            (3, 1_934, 2),
            (4, 100, 1),
        ];
        assert_eq!(balances(pool, None), all);
        assert_eq!(balances(pool, Some("9999-12-31")), all);
        // The floating transaction is dated today, after this date.
        assert_eq!(
            balances(pool, Some("2025-01-31")),
            vec![(1, 500_000, 1), (2, -500_000, 1)]
        );
    }

    /// Without a date, the query reads only the covering index of
    /// migration 0002: no split row and no transaction. The join to the
    /// transactions made the account list five times slower on a large book.
    #[test]
    fn balances_without_a_date_read_only_the_covering_index() {
        let database = balance_fixture();
        assert_eq!(
            plan(&database, |query| super::push_balance_query(query, 1, None)),
            ["SEARCH s USING COVERING INDEX idx_transaction_splits_book_account (book_id=?)"]
        );
    }
}
