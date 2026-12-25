"use client";

import { useId, useMemo, useState } from "react";
import { useSubmitGuard } from "@/hooks/useSubmitGuard";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Select } from "@/components/ui/Select";
import { AccountAutocomplete } from "@/components/ui/AccountAutocomplete";
import { IconPicker } from "@/components/accounts/IconPicker";
import { CategoryIcon } from "@/components/ui/CategoryIcon";
import { buildCategoryLabelMap, descendantAccountIds, resolveAccountIconSource } from "@/lib/wasm-client";
import { getAccountShortName } from "@/lib/wasm-client";
import { bookOwnerNames, resolveAccountOwner } from "@/lib/account-owners";
import type { Account } from "@/types/db";
import type { AccountWithBalance } from "@/types";

interface AccountFormProps {
  /** The fields that the form edits. A caller gives its own account row. */
  account?: Pick<Account, "id" | "name" | "type" | "subtype" | "parentId" | "isActive" | "icon"> & {
    owner?: string | null;
  };
  accounts?: AccountWithBalance[];
  onSubmit: (data: {
    name: string;
    type: Account["type"];
    subtype?: string | null;
    parentId?: number | null;
    isActive?: boolean;
    icon?: string | null;
    owner?: string | null;
  }) => void | Promise<unknown>;
  onCancel: () => void;
  /**
   * Given only for an account that can be deleted (no transactions, no
   * children). The form then has a Delete button; the caller confirms.
   */
  onDelete?: () => void;
}

const accountTypes = [
  { value: "asset", label: "Asset" },
  { value: "liability", label: "Liability" },
  { value: "equity", label: "Equity" },
  { value: "income", label: "Income" },
  { value: "expense", label: "Expense" },
];

const assetSubtypes = [
  { value: "", label: "No subtype" },
  { value: "bank", label: "Bank Account" },
  { value: "cash", label: "Cash" },
  { value: "investment", label: "Investment" },
  { value: "other", label: "Other" },
];

const liabilitySubtypes = [
  { value: "", label: "No subtype" },
  { value: "credit_card", label: "Credit Card" },
  { value: "loan", label: "Loan" },
  { value: "other", label: "Other" },
];

export function AccountForm({
  account,
  accounts = [],
  onSubmit,
  onCancel,
  onDelete,
}: AccountFormProps) {
  const [name, setName] = useState(account?.name || "");
  const [type, setType] = useState<Account["type"]>(
    account?.type || "asset"
  );
  const [subtype, setSubtype] = useState(account?.subtype || "");
  const [parentId, setParentId] = useState<number | null>(
    account?.parentId || null
  );
  const [isActive, setIsActive] = useState(account?.isActive ?? true);
  const [icon, setIcon] = useState<string | null>(account?.icon ?? null);
  const [owner, setOwner] = useState(account?.owner ?? "");

  const subtypeOptions =
    type === "asset"
      ? assetSubtypes
      : type === "liability"
        ? liabilitySubtypes
        : [];

  // For income/expense, allow any account of same type as parent (not just top-level)
  // For other types, only allow top-level accounts as parents
  const allowAnyParent = type === "income" || type === "expense";
  const excludedDescendants = useMemo(
    () => account ? descendantAccountIds(account.id, accounts) : new Set<number>(),
    [account, accounts]
  );

  const parentOptions = [
    { value: "", label: "No parent (top level)" },
    ...accounts
      .filter((a) => {
        if (a.type !== type) return false;
        if (a.id === account?.id) return false;
        if (!allowAnyParent && a.parentId) return false; // Only top-level for asset/liability/equity
        return true;
      })
      .map((a) => {
        // Show hierarchy for child accounts
        if (a.parentId) {
          const parent = accounts.find((p) => p.id === a.parentId);
          return {
            value: a.id,
            label: parent ? `${parent.name} : ${a.name}` : a.name,
          };
        }
        return { value: a.id, label: a.name };
      }),
  ];

  const isCategory = type === "income" || type === "expense";
  // Owner labels are for the balance sheet: whose account or card it is.
  const hasOwner = type === "asset" || type === "liability";
  const ownerNames = useMemo(() => bookOwnerNames(accounts), [accounts]);
  const ownerListId = useId();

  const parentAccount = parentId
    ? accounts.find((candidate) => candidate.id === parentId)
    : undefined;

  // What this account shows with no icon of its own, and who supplies it.
  // Resolved from the parent, not from the account, so an existing own icon
  // does not mask it. One call walks the tree once, so the icon and its
  // source name can never name different ancestors.
  const resolvedParentIcon = parentAccount
    ? resolveAccountIconSource(parentAccount, accounts)
    : null;
  const inheritedIcon = resolvedParentIcon?.icon ?? null;
  const inheritedFrom = resolvedParentIcon?.sourceName ?? null;

  // The owner the account shows with the field blank: its parent's.
  const inheritedOwner = parentAccount
    ? resolveAccountOwner(parentAccount, new Map(accounts.map((a) => [a.id, a])))
    : null;

  // The preview runs the real display rule, so on a book with nothing
  // assigned it shows the full-path fallback rather than a bare leaf.
  const previewLabel = (() => {
    if (!isCategory || !name) return null;
    const draft = {
      id: account?.id ?? -1,
      name: parentAccount ? `${parentAccount.name}:${getAccountShortName(name)}` : name,
      type,
      icon,
      parentId,
    };
    const others = accounts.filter((candidate) => candidate.id !== draft.id);
    return buildCategoryLabelMap([...others, draft]).get(draft.id) ?? null;
  })();

  const submitGuard = useSubmitGuard();

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    // One save at a time: a second submit during the request is dropped.
    void submitGuard.run(() => onSubmit({
      name,
      type,
      subtype: subtype || null,
      parentId,
      isActive,
      // `undefined`, not `null`, on a non-category: the PUT route only
      // touches the column when `icon !== undefined`, so an icon set on a
      // bank account through the API (or a future MCP tool) survives an
      // edit made here instead of being silently cleared. The column
      // accepts any account type by design: the form only offers an icon for
      // categories, but nothing in the schema restricts it to them.
      icon: isCategory ? icon : undefined,
      // `undefined` on a category, as for the icon above: an owner set
      // through the API survives an edit made here. Blank text is no owner.
      owner: hasOwner ? owner.trim() || null : undefined,
    }));
  };

  return (
    <form onSubmit={handleSubmit}>
      {/* The form takes no input during the save. A success closes it, and
          text typed during the save would be lost. */}
      <fieldset disabled={submitGuard.saving} className="space-y-4 min-w-0">
      <Input
        label="Account Name"
        id="name"
        value={name}
        onChange={(e) => setName(e.target.value)}
        placeholder="e.g., Chase Checking"
        required
      />

      {isCategory && (
        <IconPicker
          value={icon}
          onChange={setIcon}
          inheritedIcon={inheritedIcon}
          inheritedFrom={inheritedFrom}
        />
      )}

      {previewLabel && (
        <div className="rounded-md border border-dashed border-border px-3 py-2">
          <span className="block text-10 uppercase tracking-wide text-fg-tertiary mb-1">
            Preview in the ledger
          </span>
          <span className="text-sm text-fg-secondary">
            Chase Checking <span className="text-fg-tertiary">→</span>{" "}
            <CategoryIcon icon={previewLabel.icon} />
            {previewLabel.text}
          </span>
        </div>
      )}

      <Select
        label="Account Type"
        id="type"
        value={type}
        onChange={(e) => {
          setType(e.target.value as Account["type"]);
          setSubtype("");
          setParentId(null);
        }}
        options={accountTypes}
        disabled={!!account}
      />

      {subtypeOptions.length > 0 && (
        <Select
          label="Subtype"
          id="subtype"
          value={subtype}
          onChange={(e) => setSubtype(e.target.value)}
          options={subtypeOptions}
        />
      )}

      {parentOptions.length > 1 && (
        <>
          {allowAnyParent ? (
            <AccountAutocomplete
              label="Parent Account (optional)"
              accounts={accounts.filter(
                (a) =>
                  a.type === type &&
                  a.id !== account?.id &&
                  // Excluding only the account itself is not enough: picking
                  // one of its descendants makes the two point at each other,
                  // which the live preview below walks during render and the
                  // PUT route would happily persist.
                  !excludedDescendants.has(a.id)
              )}
              value={parentId}
              onChange={(id) => setParentId(id)}
              placeholder="No parent (top level)"
              showHierarchy={true}
              allowClear={true}
            />
          ) : (
            <Select
              label="Parent Account"
              id="parent"
              value={parentId || ""}
              onChange={(e) =>
                setParentId(e.target.value ? parseInt(e.target.value) : null)
              }
              options={parentOptions}
            />
          )}
        </>
      )}

      {hasOwner && (
        <div>
          <Input
            label="Owner"
            labelSuffix="optional"
            id="owner"
            value={owner}
            onChange={(e) => setOwner(e.target.value)}
            list={ownerNames.length > 0 ? ownerListId : undefined}
            maxLength={40}
            autoComplete="off"
            placeholder={inheritedOwner ? `Same as parent: ${inheritedOwner}` : "e.g., Joint"}
            aria-describedby={`${ownerListId}-hint`}
          />
          {ownerNames.length > 0 && (
            <datalist id={ownerListId}>
              {ownerNames.map((name) => (
                <option key={name} value={name} />
              ))}
            </datalist>
          )}
          <p id={`${ownerListId}-hint`} className="mt-1 text-xs text-fg-tertiary">
            Whose account this is. It shows under the name in the account list and
            changes no one&apos;s access.
          </p>
        </div>
      )}

      {account && (
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={isActive}
            onChange={(e) => setIsActive(e.target.checked)}
          />
          <span className="text-sm text-fg-secondary">Active</span>
        </label>
      )}

      <div className="flex justify-end gap-3 pt-4">
        {onDelete && (
          <Button type="button" variant="danger" onClick={onDelete} className="mr-auto">
            Delete
          </Button>
        )}
        <Button type="button" variant="secondary" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" disabled={submitGuard.saving}>
          {account ? "Save Changes" : "Create Account"}
        </Button>
      </div>
      </fieldset>
    </form>
  );
}
