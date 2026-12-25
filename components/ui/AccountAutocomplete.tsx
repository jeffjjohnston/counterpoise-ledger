"use client";

import { useMarkModalTouched } from "@/components/ui/Modal";
import { useCombobox } from "@/components/ui/useCombobox";
import { useState, useRef, useEffect, useId, useMemo, type Ref } from "react";
import { cn } from "@/lib/utils";
import { ACCOUNT_TYPE_LABELS, buildCategoryLabelMap } from "@/lib/wasm-client";
import { CategoryIcon } from "@/components/ui/CategoryIcon";
import { AccountTypeIcon, accountTypeIconPath } from "@/components/ui/AccountTypeIcon";
import type { AccountWithBalance } from "@/types";

/**
 * The mark before an account's name: its emoji (faded in the list when it
 * comes from a parent), a line drawing of its kind for an asset or liability account, or
 * nothing. In the list (`gutter`) an account with neither still keeps the
 * box's width, so every name in the list starts in one column.
 */
function AccountMark({
  account,
  icon,
  gutter = false,
}: {
  account: AccountWithBalance;
  /** The resolved category icon from `buildCategoryLabelMap`. */
  icon: string | null;
  gutter?: boolean;
}) {
  if (icon) {
    return (
      <CategoryIcon
        icon={icon}
        className={gutter && account.icon === null ? "opacity-50" : undefined}
      />
    );
  }
  if (accountTypeIconPath(account)) return <AccountTypeIcon account={account} />;
  return gutter ? (
    <span aria-hidden="true" className="inline-block w-[1.35em] mr-1 shrink-0" />
  ) : null;
}

interface AccountAutocompleteProps {
  accounts: AccountWithBalance[];
  value: number | null;
  onChange: (accountId: number | null) => void;
  label?: string;
  /**
   * Render the label as screen-reader-only text. For a field sitting under a
   * column header that already names it -- the register's quick-entry row --
   * where repeating the name on screen is noise but the accessible name is
   * still required.
   */
  labelHidden?: boolean;
  placeholder?: string;
  className?: string;
  showHierarchy?: boolean;
  filterType?: string | null;
  excludeId?: number;
  allowClear?: boolean;
  size?: "default" | "compact";
  warning?: boolean;
  /** The value failed a check of the form: aria-invalid and the error border. */
  invalid?: boolean;
  /** The text input, for a form that moves the focus to it. */
  ref?: Ref<HTMLInputElement>;
}

export function AccountAutocomplete({
  accounts,
  value,
  onChange: onChangeProp,
  label,
  labelHidden,
  placeholder = "Search for an account...",
  className,
  showHierarchy = true,
  filterType = null,
  excludeId,
  allowClear = true,
  size = "default",
  warning = false,
  invalid = false,
  ref,
}: AccountAutocompleteProps) {
  // A pick from the list or the calendar fires no DOM input event, so it
  // tells an open Modal that a field changed (`confirmDiscard`).
  const markTouched = useMarkModalTouched();
  const onChange = ((...args: Parameters<typeof onChangeProp>) => {
    markTouched();
    return onChangeProp(...args);
  }) as typeof onChangeProp;
  const isCompact = size === "compact";
  const [searchTerm, setSearchTerm] = useState<string | null>(null);
  const reactId = useId();
  const inputId = `account-autocomplete-${reactId}`;

  const selectedAccount = accounts.find((a) => a.id === value);

  // Filter accounts based on search term and type
  // Always include the selected account even if inactive, but filter inactive from dropdown
  // Returns both the filtered list and the set of IDs that directly matched the search
  const { filtered: filteredAccounts, matchedIds } = (() => {
    const searchLower = (searchTerm ?? "").toLowerCase();
    const matched = accounts.filter((account) => {
      if (excludeId && account.id === excludeId) return false;
      if (filterType && account.type !== filterType) return false;

      const matchesSearch =
        account.name.toLowerCase().includes(searchLower) ||
        account.type.toLowerCase().includes(searchLower) ||
        (account.subtype && account.subtype.toLowerCase().includes(searchLower));

      // Include if matches search and either active OR is the currently selected account
      return matchesSearch && (account.isActive || account.id === value);
    });

    const directMatchIds = new Set(matched.map((a) => a.id));

    // When searching, also include parent accounts of matched children so hierarchy is visible
    if (searchLower) {
      const allIds = new Set(directMatchIds);
      const parentsToAdd = matched
        .filter((a) => a.parentId && !allIds.has(a.parentId))
        .map((a) => accounts.find((p) => p.id === a.parentId))
        .filter((p): p is AccountWithBalance => !!p && (!filterType || p.type === filterType));
      parentsToAdd.forEach((p) => {
        if (!allIds.has(p.id)) {
          matched.push(p);
          allIds.add(p.id);
        }
      });
    }

    return { filtered: matched, matchedIds: directMatchIds };
  })();

  const categoryLabels = useMemo(
    () => buildCategoryLabelMap(accounts),
    [accounts]
  );

  // The picked account's mark sits in the field while it shows that account,
  // and goes away while the person types a search.
  const selectedIcon = selectedAccount ? categoryLabels.get(selectedAccount.id)?.icon ?? null : null;
  const showFieldMark =
    !!selectedAccount &&
    searchTerm === null &&
    (selectedIcon !== null || accountTypeIconPath(selectedAccount) !== null);

  // Build account hierarchy display
  const buildAccountDisplay = (account: AccountWithBalance, context: "input" | "dropdown" = "dropdown"): string => {
    let display = "";
    if (!showHierarchy || !account.parentId) {
      display = account.name;
    } else if (context === "dropdown") {
      // In dropdown, children are already indented under their parent, so just show short name
      const lastColonIndex = account.name.lastIndexOf(":");
      display = lastColonIndex === -1 ? account.name : account.name.substring(lastColonIndex + 1).trim();
    } else {
      // In input field, show full context: "Parent : Child"
      const parent = accounts.find((a) => a.id === account.parentId);
      if (parent) {
        const lastColonIndex = account.name.lastIndexOf(":");
        const shortName = lastColonIndex === -1 ? account.name : account.name.substring(lastColonIndex + 1).trim();
        display = `${parent.name} : ${shortName}`;
      } else {
        display = account.name;
      }
    }

    if (context === "input" && !account.isActive) {
      display += " (inactive)";
    }

    return display;
  };

  // Group accounts by type for display
  interface AccountGroup {
    type: string;
    label: string;
    accounts: AccountWithBalance[];
  }

  const groupedAccounts: AccountGroup[] = useMemo(() => {
    const groups: AccountGroup[] = [];
    const typeMap = new Map<string, AccountWithBalance[]>();

    filteredAccounts.forEach((account) => {
      if (!typeMap.has(account.type)) {
        typeMap.set(account.type, []);
      }
      typeMap.get(account.type)!.push(account);
    });

    typeMap.forEach((accts, type) => {
      // Build tree: parents alphabetical, children alphabetical under their parent
      const parents = accts
        .filter((a) => !a.parentId)
        .sort((a, b) => a.name.localeCompare(b.name));
      const childrenByParent = new Map<number, AccountWithBalance[]>();
      accts
        .filter((a) => a.parentId)
        .forEach((a) => {
          const list = childrenByParent.get(a.parentId!) ?? [];
          list.push(a);
          childrenByParent.set(a.parentId!, list);
        });
      childrenByParent.forEach((list) =>
        list.sort((a, b) => a.name.localeCompare(b.name))
      );

      const ordered: AccountWithBalance[] = [];
      parents.forEach((parent) => {
        ordered.push(parent);
        const children = childrenByParent.get(parent.id);
        if (children) ordered.push(...children);
      });
      // Also include orphan children whose parent was filtered out
      accts
        .filter((a) => a.parentId && !parents.some((p) => p.id === a.parentId))
        .sort((a, b) => a.name.localeCompare(b.name))
        .forEach((a) => {
          if (!ordered.includes(a)) ordered.push(a);
        });

      groups.push({
        type,
        label: ACCOUNT_TYPE_LABELS[type] || type,
        accounts: ordered,
      });
    });

    return groups;
  }, [filteredAccounts]);

  // Flatten for keyboard navigation
  const flatAccounts: AccountWithBalance[] = useMemo(
    () => groupedAccounts.flatMap((group) => group.accounts),
    [groupedAccounts]
  );

  // The ref callback apart: a value given to `ref` counts as a ref, and
  // the rest of the result is read while the component renders.
  const { setInputElement, ...combobox } = useCombobox({
    items: flatAccounts,
    onSelect: (account) => onChange(account.id),
    // The search ends with the list; the field shows the account again.
    onClose: () => setSearchTerm(null),
  });
  const { isOpen, highlightedIndex, setHighlightedIndex } = combobox;
  // The caller's ref and the combobox's ref on one input.
  const setInputRef = (element: HTMLInputElement | null) => {
    setInputElement(element);
    if (typeof ref === "function") ref(element);
    else if (ref) ref.current = element;
  };

  // When search term changes, highlight the first account that directly matched
  // (skip context-only parents that were added for hierarchy visibility)
  const prevSearchRef = useRef(searchTerm);
  useEffect(() => {
    if (prevSearchRef.current === searchTerm) return;

    prevSearchRef.current = searchTerm;
    const firstMatch = searchTerm
      ? flatAccounts.findIndex((a) => matchedIds.has(a.id))
      : 0;

    if (firstMatch >= 0 && firstMatch !== highlightedIndex) {
      setHighlightedIndex(firstMatch);
    }
  }, [flatAccounts, highlightedIndex, matchedIds, searchTerm, setHighlightedIndex]);

  return (
    <div className={cn("relative", className)}>
      {label && (
        <label
          htmlFor={inputId}
          className={
            labelHidden
              ? "sr-only"
              : cn(
                  "block",
                  isCompact
                    ? "text-xs font-medium text-fg-tertiary mb-0 leading-tight"
                    : "text-sm font-medium text-fg-secondary mb-1"
                )
          }
        >
          {label}
        </label>
      )}
      <div className="relative">
        {showFieldMark && selectedAccount && (
          <span
            data-testid="account-field-mark"
            className={cn(
              "pointer-events-none absolute inset-y-0 left-0 flex items-center text-sm",
              isCompact ? "pl-2" : "pl-3"
            )}
          >
            <AccountMark account={selectedAccount} icon={selectedIcon} />
          </span>
        )}
        <input
          ref={setInputRef}
          id={inputId}
          type="text"
          aria-invalid={invalid || undefined}
          className={cn(
            "block w-full border border-border bg-surface-inset text-fg placeholder:text-fg-tertiary focus:border-border-focus focus:outline-hidden focus:ring-1 focus:ring-border-focus text-sm",
            isCompact ? "rounded-md px-2 py-1" : "rounded-md px-3 py-2",
            warning && "border-fg-warning ring-1 ring-fg-warning",
            invalid && "border-border-danger focus:border-border-danger focus:ring-border-danger"
          )}
          placeholder={placeholder}
          autoCorrect="off"
          autoCapitalize="off"
          autoComplete="off"
          spellCheck={false}
          value={searchTerm ?? (selectedAccount ? buildAccountDisplay(selectedAccount, "input") : "")}
          {...combobox.inputProps}
          onChange={(e) => {
            setSearchTerm(e.target.value);
            combobox.open();
          }}
          style={{
            paddingRight: selectedAccount && allowClear && searchTerm === null ? "2rem" : undefined,
            // The field's own left padding, plus the mark's box and margin.
            paddingLeft: showFieldMark ? `calc(${isCompact ? "0.5rem" : "0.75rem"} + 1.75em)` : undefined,
          }}
        />
        {selectedAccount && allowClear && searchTerm === null && (
          <button
            type="button"
            aria-label={label ? `Clear ${label}` : "Clear account"}
            className="absolute inset-y-0 right-0 flex items-center pr-2 text-fg-tertiary hover:text-fg-secondary"
            onClick={(e) => {
              e.stopPropagation();
              onChange(null);
              setSearchTerm(null);
            }}
          >
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        )}
      </div>

      {isOpen && (
        <div
          {...combobox.listboxProps}
          aria-label={`${label ?? "Account"} options`}
          className={cn(
            "absolute z-50 w-full min-w-[16rem] bg-surface-elevated rounded-lg border border-border shadow-lg max-h-80 overflow-y-auto",
            combobox.placement === "top" ? "bottom-full mb-1" : "mt-1"
          )}
        >
          {groupedAccounts.length === 0 ? (
            <div className="px-3 py-2 text-sm text-fg-secondary">
              No accounts found
            </div>
          ) : (
            groupedAccounts.map((group) => (
              <div key={group.type} role="group" aria-label={group.label}>
                <div
                  aria-hidden="true"
                  className="px-3 py-1.5 text-xs font-semibold text-fg-secondary uppercase bg-surface-secondary sticky top-0"
                >
                  {group.label}
                </div>
                {group.accounts.map((account) => {
                  const globalIdx = flatAccounts.indexOf(account);
                  const isHighlighted = globalIdx === highlightedIndex;
                  const isSelected = account.id === value;

                  return (
                    <button
                      key={account.id}
                      {...combobox.optionProps(globalIdx)}
                      className={cn(
                        "w-full text-left px-3 py-2 text-sm transition-colors",
                        isHighlighted && "bg-accent-subtle",
                        isSelected && "bg-accent-subtle font-medium",
                        !isHighlighted && !isSelected && "hover:bg-surface-tertiary",
                        account.parentId && "pl-6"
                      )}
                    >
                      <div className="flex items-center justify-between">
                        <div className="flex-1">
                          {account.parentId && (
                            <span className="text-fg-tertiary mr-1">&darr;</span>
                          )}
                          <AccountMark
                            account={account}
                            icon={categoryLabels.get(account.id)?.icon ?? null}
                            gutter
                          />
                          {buildAccountDisplay(account)}
                          {!account.isActive && (
                            <span className="text-xs text-fg-tertiary ml-1">(inactive)</span>
                          )}
                        </div>
                        {account.subtype && (
                          <span className="text-xs text-fg-tertiary ml-2">
                            {account.subtype}
                          </span>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
}
