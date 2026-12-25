"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "@/lib/navigation";
import { Button } from "@/components/ui/Button";
import { Modal } from "@/components/ui/Modal";
import { EmptyState } from "@/components/ui/EmptyState";
import { Input } from "@/components/ui/Input";
import { AccountForm } from "@/components/accounts/AccountForm";
import { CategoryIcon } from "@/components/ui/CategoryIcon";
import { formatCurrency, getAccountShortName } from "@/lib/wasm-client";
import { groupBySubtype, groupByType } from "@/lib/account-groups";
import {
  ACCOUNT_TYPE_LABELS,
  ACCOUNT_TYPE_ORDER,
  ACCOUNT_SUBTYPE_LABELS,
  buildAccountTree,
  buildCategoryLabelMap,
  flattenAccountTreeWithDepth,
  flattenAccounts,
  getDisplayBalance,
} from "@/lib/wasm-client";
import { cn } from "@/lib/utils";
import { useBookId } from "@/hooks/useBookId";
import { useBookRole } from "@/components/BookRoleProvider";
import { useBookChanges } from "@/components/BookChangesProvider";
import { apiGet, apiPost, apiPut, apiDelete, toMessage } from "@/lib/api-client";
import { useToast } from "@/components/ui/ToastProvider";
import type { AccountMarketValue } from "@/lib/investments";
import type { AccountWithBalance } from "@/types";
import { useConfirm } from "@/components/ui/ConfirmProvider";
import { usePageTitle } from "@/hooks/usePageTitle";
import { Skeleton } from "@/components/ui/Skeleton";
import { LoadingRegion } from "@/components/ui/LoadingRegion";

// The tables whose rows the page shows: the accounts, their balances (the
// splits) and the market values of investment accounts.
const ACCOUNT_TABLES = new Set(["accounts", "transactions", "transaction_splits"]);
const MARKET_VALUE_TABLES = new Set([
  ...ACCOUNT_TABLES, "investment_splits", "investment_lots", "securities", "security_prices",
]);

// Keep each account whose full name contains the search term, and all its
// sub-accounts, because the name of a sub-account does not always contain the
// name of its parent. Also keep the ancestors of each match, so that the match
// keeps its position in the tree, and the investment cash child of each kept
// investment account, because its row shows the cash balance.
function filterAccountsByName(
  accounts: AccountWithBalance[],
  searchTerm: string
): AccountWithBalance[] {
  const accountsById = new Map(accounts.map((account) => [account.id, account]));
  const childrenByParentId = new Map<number, AccountWithBalance[]>();
  for (const account of accounts) {
    if (!account.parentId) continue;
    const children = childrenByParentId.get(account.parentId) ?? [];
    children.push(account);
    childrenByParentId.set(account.parentId, children);
  }

  const keptIds = new Set<number>();
  const expandedIds = new Set<number>();
  for (const account of accounts) {
    if (!account.name.toLowerCase().includes(searchTerm)) continue;
    let ancestor: AccountWithBalance | undefined = account;
    while (ancestor && !keptIds.has(ancestor.id)) {
      keptIds.add(ancestor.id);
      ancestor = ancestor.parentId ? accountsById.get(ancestor.parentId) : undefined;
    }
    const pending = [account];
    while (pending.length > 0) {
      const current = pending.pop()!;
      if (expandedIds.has(current.id)) continue;
      expandedIds.add(current.id);
      keptIds.add(current.id);
      pending.push(...(childrenByParentId.get(current.id) ?? []));
    }
  }
  return accounts.filter(
    (account) =>
      keptIds.has(account.id) ||
      (account.isInvestmentCash &&
        account.parentId !== null &&
        keptIds.has(account.parentId))
  );
}

export default function AccountsPage() {
  usePageTitle("Chart of Accounts");
  const bookId = useBookId();
  const { canWrite } = useBookRole();
  const toast = useToast();
  const confirm = useConfirm();
  const [accounts, setAccounts] = useState<AccountWithBalance[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showModal, setShowModal] = useState(false);
  const [editingAccount, setEditingAccount] =
    useState<AccountWithBalance | null>(null);
  const [showInactive, setShowInactive] = useState(false);
  const [searchTerm, setSearchTerm] = useState("");
  const [marketValues, setMarketValues] = useState<AccountMarketValue[]>([]);
  const [expandedSubtypes, setExpandedSubtypes] = useState<Set<string>>(
    new Set(["bank", "investment", "credit_card", "loan", "cash", "other"])
  );

  // A live update can start a refresh while another is in flight, and the
  // answers can arrive in either order. Only the latest request may publish.
  const accountsRequest = useRef(0);
  const marketValuesRequest = useRef(0);
  // Whether this book's list has rendered. A live refresh can overtake the
  // first load, so the page's first answer, not the first request, decides
  // between the full-page error and a toast.
  const accountsShown = useRef(false);

  const fetchAccounts = useCallback(
    async () => {
      const request = ++accountsRequest.current;
      try {
        const data = await apiGet<AccountWithBalance[]>(
          `/api/b/${bookId}/accounts?includeInactive=true`
        );
        if (request !== accountsRequest.current) return;
        setAccounts(flattenAccounts(data));
        setError(null);
        accountsShown.current = true;
        setLoading(false);
      } catch {
        if (request !== accountsRequest.current) return;
        // No AbortController on this page, so every rejection here is a real
        // failure. Pages that DO abort (search, reports, TransactionForm,
        // ReconciliationModal) keep their `err.name === "AbortError"` early
        // return above this branch — a cancelled request is not an error.
        if (!accountsShown.current) {
          // Nothing has rendered yet — the full-page error state is correct.
          // Clearing loading here is what stops a failed initial request from
          // hanging the page on its skeleton.
          setError("Could not load accounts.");
          setLoading(false);
        } else {
          // A background refresh (after a create/update/delete/toggle, or a
          // change by another client) failed. The already-rendered account
          // list is still correct, so keep it on screen and surface the
          // failure without blanking the page.
          toast.error("Could not refresh accounts.");
        }
      }
    },
    [bookId, toast]
  );

  const fetchMarketValues = useCallback(async () => {
    const request = ++marketValuesRequest.current;
    try {
      const data = await apiGet<AccountMarketValue[]>(
        `/api/b/${bookId}/investments/account-values`
      );
      if (request !== marketValuesRequest.current) return;
      setMarketValues(Array.isArray(data) ? data : []);
    } catch {
      if (request !== marketValuesRequest.current) return;
      // Market values are supplementary; the page is useful without them.
      setMarketValues([]);
    }
  }, [bookId]);

  // Another client (an MCP tool, another tab, a scheduled job) changed the
  // book. A reset (a new socket, or the tab coming back) can hide any change.
  useBookChanges((change) => {
    const reset = change.type === "reset";
    if (reset || change.tables.some((table) => ACCOUNT_TABLES.has(table))) {
      void fetchAccounts();
    }
    if (reset || change.tables.some((table) => MARKET_VALUE_TABLES.has(table))) {
      void fetchMarketValues();
    }
  });

  useEffect(() => {
    accountsShown.current = false;
    void fetchAccounts();
    void fetchMarketValues();
  }, [fetchAccounts, fetchMarketValues]);

  const handleCreate = async (data: {
    name: string;
    type: string;
    subtype?: string | null;
    parentId?: number | null;
    icon?: string | null;
    owner?: string | null;
  }) => {
    try {
      await apiPost(`/api/b/${bookId}/accounts`, data);
      setShowModal(false);
      void fetchAccounts();
    } catch (e) {
      toast.error(toMessage(e, "Failed to create account"));
    }
  };

  const handleUpdate = async (data: {
    name: string;
    type: string;
    subtype?: string | null;
    parentId?: number | null;
    isActive?: boolean;
    icon?: string | null;
    owner?: string | null;
  }) => {
    if (!editingAccount) return;
    try {
      await apiPut(`/api/b/${bookId}/accounts/${editingAccount.id}`, data);
      setEditingAccount(null);
      void fetchAccounts();
    } catch (e) {
      toast.error(toMessage(e, "Failed to update account"));
    }
  };

  /** Asks first. True when the account was deleted. */
  const handleDelete = async (id: number): Promise<boolean> => {
    if (!(await confirm({ title: "Delete account?", body: "The account is deleted.", confirmLabel: "Delete" }))) return false;
    try {
      await apiDelete(`/api/b/${bookId}/accounts/${id}`);
      toast.success("Account deleted");
      void fetchAccounts();
      return true;
    } catch (e) {
      toast.error(toMessage(e, "Failed to delete account"));
      return false;
    }
  };

  // The row's Delete button shows from lg up. Below that, the Edit Account
  // form has it, under the same condition.
  const canDelete = (account: AccountWithBalance) =>
    !account.hasTransactions && (!account.children || account.children.length === 0);

  const handleToggleActive = async (account: AccountWithBalance) => {
    try {
      await apiPut(`/api/b/${bookId}/accounts/${account.id}`, {
        name: account.name,
        type: account.type,
        subtype: account.subtype,
        parentId: account.parentId,
        isActive: !account.isActive,
      });
      void fetchAccounts();
      void fetchMarketValues();
    } catch (e) {
      toast.error(toMessage(e, "Failed to update account"));
    }
  };

  const visibleAccounts = showInactive
    ? accounts
    : accounts.filter((a) => a.isActive);
  const normalizedSearchTerm = searchTerm.trim().toLowerCase();
  const filteredAccounts = normalizedSearchTerm
    ? filterAccountsByName(visibleAccounts, normalizedSearchTerm)
    : visibleAccounts;

  const groupedAccounts = groupByType(filteredAccounts);

  const sortedTypes = ACCOUNT_TYPE_ORDER.filter((t) => groupedAccounts[t]);

  // Create market value map for investment accounts
  const marketValueMap = new Map(
    marketValues.map((mv) => [mv.accountId, mv.marketValueCents])
  );

  const categoryLabels = buildCategoryLabelMap(accounts);

  const toggleSubtype = (subtype: string) => {
    const newExpanded = new Set(expandedSubtypes);
    if (newExpanded.has(subtype)) {
      newExpanded.delete(subtype);
    } else {
      newExpanded.add(subtype);
    }
    setExpandedSubtypes(newExpanded);
  };

  if (error) {
    return (
      <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        <p className="text-danger">{error}</p>
      </div>
    );
  }

  if (loading) {
    return (
      <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        <LoadingRegion label="Loading accounts" className="space-y-4">
          {[1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-24 rounded-lg" />
          ))}
        </LoadingRegion>
      </div>
    );
  }

  return (
    <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
      <div className="flex flex-wrap items-center justify-between mb-6 gap-3">
        <h1 className="text-xl lg:text-2xl font-bold text-fg">Chart of Accounts</h1>
        <div className="flex items-center gap-2 lg:gap-4">
          {/* At every width: on a phone it is the only way to reach an
              inactive account and make it active again. */}
          <label className="flex items-center gap-2 text-sm text-fg-secondary">
            <input
              type="checkbox"
              checked={showInactive}
              onChange={(e) => setShowInactive(e.target.checked)}
            />
            Show Inactive
          </label>
          {canWrite && <Button onClick={() => setShowModal(true)} size="sm">New Account</Button>}
        </div>
      </div>

      {accounts.length > 0 && (
        <div className="mb-4">
          <Input
            id="account-search"
            label="Search accounts"
            type="text"
            value={searchTerm}
            onChange={(event) => setSearchTerm(event.target.value)}
            placeholder="Filter by name..."
            autoCorrect="off"
            autoCapitalize="off"
            autoComplete="off"
            spellCheck={false}
          />
        </div>
      )}

      <div className="space-y-6">
        {sortedTypes.map((type) => {
          const typeAccounts: AccountWithBalance[] = groupedAccounts[type] ?? [];
          const treeAccounts = buildAccountTree(typeAccounts);
          const visibleRows = flattenAccountTreeWithDepth(treeAccounts).filter(
            ({ account }) => !account.isInvestmentCash
          );

          return (
            <div
              key={type}
              className="bg-surface rounded-lg border border-border shadow-soft overflow-hidden"
            >
              <div
                className={cn("px-4 lg:px-6 py-3 lg:py-4 border-b border-border border-l-4", {
                  "bg-success-subtle border-l-fg-success": type === "asset" || type === "income",
                  "bg-danger-subtle border-l-fg-danger": type === "liability",
                  "bg-accent-subtle border-l-fg-accent": type === "equity",
                  "bg-warning-subtle border-l-fg-warning": type === "expense",
                })}
              >
                <h2 className="text-lg font-semibold text-fg">
                  {ACCOUNT_TYPE_LABELS[type] || type}
                </h2>
              </div>
              <div>
                {(() => {
                  const shouldGroupBySubtype = visibleRows.some(({ account }) =>
                    Boolean(account.subtype)
                  );
                  const renderAccountRow = ({
                    account,
                    depth,
                  }: (typeof visibleRows)[number]) => {
                    const cashAccount =
                      account.subtype === "investment"
                        ? account.children?.find((child) => child.isInvestmentCash) ??
                          null
                        : null;
                    // For investment accounts, use market value if available
                    const isInvestment = account.subtype === "investment";
                    const marketValue = marketValueMap.get(account.id);
                    const totalBalance =
                      isInvestment
                        ? (marketValue ?? 0) + (cashAccount?.balance ?? 0)
                        : account.balance + (cashAccount?.balance ?? 0);
                    const displayBalance = getDisplayBalance(totalBalance, account.type);
                    const cashDisplayBalance = cashAccount
                      ? getDisplayBalance(cashAccount.balance, cashAccount.type)
                      : null;

                    return (
                      <div
                        key={account.id}
                        data-testid="account-row"
                        className={cn(
                          "group py-3 lg:py-4 flex items-center hover:bg-surface-tertiary transition-colors",
                          !account.isActive && "opacity-50"
                        )}
                      >
                        <div
                          className="flex-1 flex items-center gap-3 min-w-0"
                          style={{ paddingLeft: `${16 + depth * 12}px` }}
                        >
                          <div className="min-w-0 flex-1">
                            <Link
                              href={`/b/${bookId}/transactions?accountId=${account.id}`}
                              className={cn(
                                "hover:underline truncate block",
                                depth === 0 && account.children && account.children.some(c => !c.isInvestmentCash)
                                  ? "text-fg-secondary font-normal text-sm"
                                  : "text-fg font-medium text-sm lg:text-base"
                              )}
                            >
                              <CategoryIcon icon={categoryLabels.get(account.id)?.icon ?? null} />
                              {account.parentId ? getAccountShortName(account.name) : account.name}
                            </Link>
                          </div>
                        </div>
                        <div className="flex items-center gap-2 lg:gap-4 shrink-0 pr-3 lg:pr-6">
                          <label
                            className={cn(
                              "hidden lg:flex items-center gap-2 cursor-pointer shrink-0 transition-opacity",
                              // Hidden until the row is hovered or the checkbox
                              // has the focus. pointer-events follows the
                              // opacity, so an invisible checkbox cannot take a
                              // click or a tap.
                              "opacity-0 pointer-events-none",
                              "group-hover:opacity-100 group-hover:pointer-events-auto",
                              "focus-within:opacity-100 focus-within:pointer-events-auto",
                              // A touch screen has no hover, so there the
                              // checkbox is always shown.
                              "[@media(hover:none)]:opacity-100 [@media(hover:none)]:pointer-events-auto"
                            )}
                            title={account.isActive ? "Mark as inactive" : "Mark as active"}
                          >
                            <input
                              type="checkbox"
                              checked={!account.isActive}
                              onChange={() => handleToggleActive(account)}
                            />
                            <span className="text-xs text-fg-secondary">Inactive</span>
                          </label>
                          <div className="text-right">
                            <span
                              className={cn(
                                "font-medium tabular-nums text-sm",
                                displayBalance >= 0
                                  ? "text-fg"
                                  : "text-fg-danger"
                              )}
                            >
                              {formatCurrency(displayBalance)}
                            </span>
                            {cashDisplayBalance !== null && (
                              <span className="block text-xs text-fg-tertiary tabular-nums">
                                Cash {formatCurrency(cashDisplayBalance)}
                              </span>
                            )}
                          </div>
                          <div className="hidden lg:flex items-center gap-2 w-36">
                            {canWrite && (
                              <>
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  onClick={() => setEditingAccount(account)}
                                >
                                  Edit
                                </Button>
                                {canDelete(account) && (
                                    <Button
                                      variant="ghost"
                                      size="sm"
                                      onClick={() => handleDelete(account.id)}
                                      className="text-fg-danger hover:text-fg-danger"
                                    >
                                      Delete
                                    </Button>
                                  )}
                              </>
                            )}
                          </div>
                          {/* Mobile edit button */}
                          {canWrite && (
                            <button
                              onClick={() => setEditingAccount(account)}
                              className="lg:hidden p-1.5 text-fg-tertiary hover:text-fg-secondary rounded-md"
                              aria-label="Edit account"
                            >
                              <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
                              </svg>
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  };

                  if (!shouldGroupBySubtype) {
                    return (
                      <div className="divide-y divide-border-secondary">
                        {visibleRows.map(renderAccountRow)}
                      </div>
                    );
                  }

                  // Group accounts by subtype
                  const accountsBySubtype = groupBySubtype(visibleRows);

                  return accountsBySubtype.map(([subtype, rows]) => {
                    // A search shows all groups, so that no match stays hidden.
                    const isExpanded =
                      normalizedSearchTerm !== "" || expandedSubtypes.has(subtype);
                    return (
                      <div key={subtype} className="border-b border-border-secondary last:border-b-0">
                        <button
                          onClick={() => toggleSubtype(subtype)}
                          className="w-full px-4 lg:px-6 py-3 flex items-center justify-between text-sm font-medium text-fg-secondary hover:bg-surface-tertiary transition-colors"
                        >
                          <div className="flex items-center gap-2">
                            <svg
                              className={cn(
                                "w-4 h-4 transition-transform",
                                isExpanded && "rotate-90"
                              )}
                              fill="none"
                              stroke="currentColor"
                              viewBox="0 0 24 24"
                            >
                              <path
                                strokeLinecap="round"
                                strokeLinejoin="round"
                                strokeWidth={2}
                                d="M9 5l7 7-7 7"
                              />
                            </svg>
                            <span>{ACCOUNT_SUBTYPE_LABELS[subtype] || subtype}</span>
                          </div>
                          <span className="text-xs text-fg-tertiary">
                            {rows.length} {rows.length === 1 ? "account" : "accounts"}
                          </span>
                        </button>
                        {isExpanded && (
                          <div className="divide-y divide-border-secondary">
                            {rows.map(renderAccountRow)}
                          </div>
                        )}
                      </div>
                    );
                  });
                })()}
              </div>
            </div>
          );
        })}

        {sortedTypes.length === 0 && normalizedSearchTerm !== "" && (
          <div className="bg-surface rounded-lg border border-border p-6 text-fg-tertiary">
            No accounts match your search.
          </div>
        )}

        {sortedTypes.length === 0 && normalizedSearchTerm === "" && (
          <EmptyState
            title="No accounts yet"
            description="Create your chart of accounts to start tracking finances."
            action={
              canWrite
                ? { label: "Create your first account", onClick: () => setShowModal(true) }
                : undefined
            }
          />
        )}
      </div>

      <Modal
        isOpen={showModal}
        onClose={() => setShowModal(false)}
        title="New Account"
      >
        <AccountForm
          accounts={accounts}
          onSubmit={handleCreate}
          onCancel={() => setShowModal(false)}
        />
      </Modal>

      <Modal
        isOpen={!!editingAccount}
        onClose={() => setEditingAccount(null)}
        title="Edit Account"
      >
        {editingAccount && (
          <AccountForm
            account={editingAccount}
            accounts={accounts}
            onSubmit={handleUpdate}
            onCancel={() => setEditingAccount(null)}
            onDelete={
              canDelete(editingAccount)
                ? async () => {
                    if (await handleDelete(editingAccount.id)) setEditingAccount(null);
                  }
                : undefined
            }
          />
        )}
      </Modal>
    </div>
  );
}
