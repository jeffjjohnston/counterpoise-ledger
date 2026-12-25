/**
 * Route-to-tool coverage. Data only, no logic — route-parity.test.ts enforces
 * it.
 *
 * Every route in rust-api/routes.json must appear in exactly one of
 * ROUTE_TOOLS or ROUTE_WAIVERS. That is the whole point: before this file,
 * "no tool for this route" and "deliberately no tool for this route" looked
 * identical, and five domains fell out of MCP coverage unnoticed.
 *
 * Every waiver here is now a decision, not a promise. An earlier
 * `pending-plan-N` mechanism tracked routes that were staged to get a tool
 * later; it is gone, and the routes it deferred all have tools. A future
 * deferral should get a dated comment naming what will cover the route, not a
 * revived scheme: the value was in every route being accounted for, which the
 * two tables below still deliver.
 */

export const ROUTE_TOOLS: Record<string, string[]> = {
  "GET /b/[bookId]/accounts": ["list_accounts", "get_account_tree"],
  "POST /b/[bookId]/accounts": ["create_account"],
  "PUT /b/[bookId]/accounts/[id]": ["update_account"],
  "DELETE /b/[bookId]/accounts/[id]": ["delete_account"],
  "GET /b/[bookId]/transactions": ["list_transactions"],
  "POST /b/[bookId]/transactions": ["create_transaction"],
  "PUT /b/[bookId]/transactions/[id]": ["update_transaction"],
  "DELETE /b/[bookId]/transactions/[id]": ["delete_transaction"],
  "GET /b/[bookId]/search": ["search"],
  "GET /b/[bookId]/reports/data": ["get_report_data"],
  "GET /b/[bookId]/reports/income-statement": ["get_income_statement"],
  "GET /b/[bookId]/reports/realized-gains": ["get_realized_gains"],
  "GET /b/[bookId]/investments/positions": ["get_investment_positions"],
  "GET /b/[bookId]/investments/account-values": ["get_investment_positions"],
  "GET /b/[bookId]/securities/[id]/detail": ["get_security_detail"],
  "GET /b/[bookId]/securities/[id]/lots": ["get_security_detail"],
  "GET /b/[bookId]/securities/[id]/splits": ["get_security_detail"],
  "GET /b/[bookId]/securities/[id]/prices": ["get_security_detail"],
  "POST /b/[bookId]/securities": ["create_security"],
  "GET /b/[bookId]/securities": ["list_securities"],
  "PUT /b/[bookId]/securities/[id]": ["update_security"],
  "DELETE /b/[bookId]/securities/[id]": ["delete_security"],
  "POST /b/[bookId]/security-prices/bulk": ["set_security_prices"],
  "PUT /b/[bookId]/securities/[id]/prices/[date]": ["update_security_price"],
  "DELETE /b/[bookId]/securities/[id]/prices/[date]": ["delete_security_price"],
  "GET /b/[bookId]/securities/prices-due": ["list_prices_due"],
  "POST /b/[bookId]/security-prices/tiingo": ["fetch_tiingo_prices"],
  "GET /books": ["list_books"],
  "POST /books": ["create_book"],
  "PUT /books/[bookId]": ["update_book"],
  "DELETE /books/[bookId]": ["delete_book"],
  "POST /books/demo": ["create_demo_book"],
  "GET /books/[bookId]/members": ["list_book_members"],
  "POST /books/[bookId]/members": ["add_book_member"],
  "PUT /books/[bookId]/members/[userId]": ["update_book_member"],
  "DELETE /books/[bookId]/members/[userId]": ["remove_book_member"],
  "GET /b/[bookId]/payees": ["list_payees"],
  "POST /b/[bookId]/payees": ["create_payee"],
  "GET /b/[bookId]/payees/[id]": ["get_payee"],
  "PATCH /b/[bookId]/payees/[id]": ["update_payee"],
  "DELETE /b/[bookId]/payees/[id]": ["delete_payee"],
  "GET /issue-reports": ["list_issue_reports"],
  "POST /issue-reports": ["create_issue_report"],
  "PUT /issue-reports/[id]": ["update_issue_report"],
  "DELETE /issue-reports/[id]": ["delete_issue_report"],
  "GET /system/status": ["get_system_status"],
  "GET /b/[bookId]/recurring": ["list_recurring_rules"],
  "POST /b/[bookId]/recurring": ["create_recurring_rule"],
  "PUT /b/[bookId]/recurring/[id]": ["update_recurring_rule"],
  "DELETE /b/[bookId]/recurring/[id]": ["delete_recurring_rule"],
  "GET /b/[bookId]/recurring/projected": ["get_projected_transactions"],
  "GET /b/[bookId]/recurring/transactions": ["list_recurring_transactions"],
  "POST /b/[bookId]/recurring/process": ["process_recurring_rules"],
  "GET /b/[bookId]/sync/tokens": ["get_plaid_status"],
  "GET /b/[bookId]/sync/pending-count": ["get_plaid_status"],
  "GET /b/[bookId]/sync/stale-unmatched": ["get_plaid_status"],
  "GET /b/[bookId]/sync/assigned-accounts": ["get_plaid_status"],
  "GET /b/[bookId]/sync/tokens/[id]/accounts": ["list_plaid_token_accounts"],
  "PUT /b/[bookId]/sync/tokens/[id]": ["update_plaid_token"],
  "DELETE /b/[bookId]/sync/tokens/[id]": ["delete_plaid_token"],
  "PUT /b/[bookId]/sync/tokens/[id]/accounts": ["set_plaid_token_accounts"],
  "POST /b/[bookId]/sync/tokens/[id]/sync": ["sync_plaid_token"],
  "DELETE /b/[bookId]/sync/tokens/[id]/sync": ["clear_plaid_sync_data"],
  "GET /b/[bookId]/sync/pending-transactions": ["list_pending_plaid_transactions"],
  "GET /b/[bookId]/transactions/[id]/plaid": ["get_transaction_plaid_link"],
  "POST /b/[bookId]/transactions/[id]/plaid/unlink": ["unlink_plaid_transaction"],
  "GET /b/[bookId]/sync/accounts/[id]/reconcile": ["get_reconcile_candidates"],
  "GET /b/[bookId]/sync/reconcile": ["get_reconcile_candidates"],
  "POST /b/[bookId]/sync/accounts/[id]/reconcile": ["reconcile_plaid_transaction"],
  "GET /b/[bookId]/weekly-review": ["get_weekly_review"],
  "GET /b/[bookId]/weekly-review/notes": ["get_weekly_review"],
};

export const ROUTE_WAIVERS: Record<string, string> = {
  "GET /books/demo/datasets": "The create_demo_book schema lists the same dataset IDs, and a Rust test keeps them equal. The names and descriptions are for the books page.",
  "GET /b/[bookId]/reports/net-worth-history": "Dashboard chart series. No tool yet, decided 2026-10-02 when the route was added for the dashboard chart.",
  "GET /b/[bookId]/accounts/[id]/balance-history": "Register chart series of month-end points; get_account_balance_history gives the entries. Decided 2026-10-07.",
  "GET /b/[bookId]/socket": "The live-update invalidation hints, for the web client and native clients. MCP writes already trigger the same hints; an MCP tool returns a finite result and does not subscribe to view invalidations.",
  "GET /b/[bookId]/payees/[id]/entry-patterns": "Form helper for the manual entry fill; MCP clients write whole transactions. Decided 2026-10-12.",
  "POST /b/[bookId]/entry-suggestion": "A TypeSafe call for the browser entry form; the MCP tools do not call TypeSafe. Decided 2026-10-12.",
  "POST /b/[bookId]/entry-suggestion/outcome": "The browser's record of the user's choice in the entry form; not an MCP capability. Decided 2026-10-12.",
  "GET /b/[bookId]/settings/typesafe": "Web experiment controls; MCP does not participate in this opt-in UI pilot.",
  "PATCH /b/[bookId]/settings/typesafe": "Explicit human opt-in to external transaction processing; not delegated to MCP.",
  "DELETE /b/[bookId]/settings/typesafe": "Web-only experiment-data clearing with an explicit Settings confirmation.",
  "POST /b/[bookId]/sync/accounts/[id]/reconcile/suggestion": "Opted-in web experiment; MCP queue reads must not trigger paid external evaluations.",
  "PATCH /b/[bookId]/sync/accounts/[id]/reconcile/suggestion": "Records actual UI display; a machine call cannot establish human exposure.",
  "PUT /b/[bookId]/sync/accounts/[id]/reconcile/suggestion": "Explicit human suggestion confirmation; MCP already has deterministic reconciliation.",
  "GET /cron/typesafe-cleanup": "CRON_SECRET machine endpoint for experiment retention, not a user capability.",
  "GET /b/[bookId]/settings/weekly-review": "Opt-in control of the weekly review; a person turns it on in book settings. Decided 2026-10-12.",
  "PATCH /b/[bookId]/settings/weekly-review": "Explicit human opt-in to sending the book's week to Anthropic; not delegated to MCP.",
  "DELETE /b/[bookId]/settings/weekly-review": "Web-only clearing of the reviews with an explicit Settings confirmation.",
  "POST /b/[bookId]/weekly-review/run": "A paid external AI call; an AI client must not start it. Decided 2026-10-12.",
  "POST /b/[bookId]/weekly-review/items/[id]/dismiss": "Dismissal is the user's judgment in the dashboard card.",
  "POST /b/[bookId]/weekly-review/items/[id]/restore": "Undo of a dismissal in the dashboard card.",
  "POST /b/[bookId]/weekly-review/notes": "A note is the user's judgment, as a dismissal is.",
  "PATCH /b/[bookId]/weekly-review/notes/[id]": "A note is the user's judgment, as a dismissal is.",
  "DELETE /b/[bookId]/weekly-review/notes/[id]": "A note is the user's judgment, as a dismissal is.",
  "POST /b/[bookId]/weekly-review/notes/[id]/keep": "A note is the user's judgment, as a dismissal is.",
  "GET /cron/weekly-review": "CRON_SECRET machine endpoint for the scheduled job, not a user capability.",
  // Permanent — excluded by the 2026-08-23 parity design.
  "POST /auth/login": "Session auth. MCP authenticates with an API key.",
  "POST /auth/logout": "Session auth. MCP authenticates with an API key.",
  "POST /auth/register": "Account creation is not an MCP capability.",
  "GET /auth/registration-open": "Public browser presentation gate; registration remains an HTTP-only human action.",
  "GET /auth/me": "Session identity. MCP identity comes from the API key.",
  "PUT /auth/password": "Credential change. Out of scope by decision.",
  "PUT /auth/username": "Credential change. Out of scope by decision.",
  "GET /auth/api-keys": "A tool that reads API keys is privilege escalation.",
  "POST /auth/api-keys": "A tool that mints API keys is privilege escalation.",
  "DELETE /auth/api-keys/current": "Credential management. A tool that revokes its own key ends its connection.",
  "DELETE /auth/api-keys/[id]": "Credential management. Out of scope by decision.",
  "POST /auth/passkeys/registration/options": "Passkey registration needs an authenticator on the device and a cookie session.",
  "POST /auth/passkeys/registration": "Passkey registration needs an authenticator on the device and a cookie session.",
  "GET /auth/passkeys": "Credential management. Out of scope by decision.",
  "DELETE /auth/passkeys/[id]": "Credential management. Out of scope by decision.",
  "POST /auth/passkeys/login/options": "Session auth. MCP authenticates with an API key.",
  "POST /auth/passkeys/login": "Session auth. MCP authenticates with an API key.",
  "GET /cron/plaid-sync": "CRON_SECRET machine endpoint, not a user capability.",
  "GET /cron/price-sync": "CRON_SECRET machine endpoint, not a user capability.",
  "GET /cron/recurring": "CRON_SECRET machine endpoint, not a user capability.",
  "GET /cron/backup": "CRON_SECRET machine endpoint, not a user capability.",
  "GET /health": "Infrastructure probe.",
  "GET /version": "Public contract probe for native clients. Not a user capability.",
  "POST /b/[bookId]/sync/tokens":
    "Creating a connection requires an access token that only the Plaid Link browser flow can " +
    "produce, so there is no legitimate way for an MCP caller to supply one — a tool that " +
    "accepted a caller-supplied credential here would be a way to write an arbitrary token into " +
    "the database.",
  "POST /b/[bookId]/sync/tokens/[id]/accounts/refresh":
    "Calls Plaid with the stored token and deletes the mappings of accounts that Plaid no " +
    "longer reports, with their staged transactions. The Sync page runs it when the owner " +
    "opens the mapping dialog. list_plaid_token_accounts reads only local data. Decided " +
    "2026-10-30, when the refresh moved from a GET flag to this route.",
  "POST /b/[bookId]/sync/link-sessions":
    "Plaid Hosted Link. The owner signs in at the bank in a browser tab, so a machine caller " +
    "cannot finish the session. Decided 2026-10-09 when the route was added.",
  "POST /b/[bookId]/sync/link-sessions/[id]/check":
    "Polls the Hosted Link session that the Sync page started. It makes sense only for the " +
    "browser that opened the session. Decided 2026-10-09.",
  "GET /b/[bookId]/accounts/[id]": "Covered by list_accounts.",
  "GET /b/[bookId]/transactions/[id]": "Covered by list_transactions.",
  "GET /b/[bookId]/transactions/changes": "Delta sync of a native client's local copy of the book. An MCP client reads with list_transactions and keeps no copy. Decided 2026-10-03 when the route was added.",
  "GET /b/[bookId]/records/changes": "Delta sync of a native client's local copy of the accounts, payees and securities. An MCP client reads with list_accounts, list_payees and list_securities and keeps no copy. Decided 2026-11-24 when the route was added.",
  "GET /b/[bookId]/securities/[id]": "Covered by get_security_detail.",
  "GET /b/[bookId]/payees/[id]/last-account": "Folded into get_payee.",
  "GET /b/[bookId]/recurring/[id]": "Covered by list_recurring_rules.",
};

/** Tools with no HTTP counterpart. Not drift. */
export const TOOLS_WITHOUT_ROUTES: string[] = [
  "get_account_balance_history",
];
