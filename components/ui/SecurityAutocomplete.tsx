"use client";

import { useMarkModalTouched } from "@/components/ui/Modal";
import { useCombobox } from "@/components/ui/useCombobox";
import { useState, useId } from "react";
import { cn } from "@/lib/utils";

interface Security {
  id: number;
  name: string;
  symbol: string;
  securityType: string;
}

interface SecurityAutocompleteProps {
  securities: Security[];
  value: number | null;
  onChange: (securityId: number | null) => void;
  label?: string;
  placeholder?: string;
  className?: string;
  allowClear?: boolean;
  dropUp?: boolean;
  size?: "default" | "compact";
  /**
   * Securities to list first, under their own heading: for example, the ones
   * that the selected account holds. Each shows once, not also in its type
   * group.
   */
  held?: { label: string; ids: ReadonlySet<number> };
}

const securityTypeLabels: Record<string, string> = {
  etf: "ETF",
  mutual_fund: "Mutual Fund",
  stock: "Stock",
};

export function SecurityAutocomplete({
  securities,
  value,
  onChange: onChangeProp,
  label,
  placeholder = "Search by name or symbol...",
  className,
  allowClear = true,
  dropUp = false,
  size = "default",
  held,
}: SecurityAutocompleteProps) {
  // A pick from the list or the calendar fires no DOM input event, so it
  // tells an open Modal that a field changed (`confirmDiscard`).
  const markTouched = useMarkModalTouched();
  const onChange = ((...args: Parameters<typeof onChangeProp>) => {
    markTouched();
    return onChangeProp(...args);
  }) as typeof onChangeProp;
  const isCompact = size === "compact";
  const [searchTerm, setSearchTerm] = useState("");
  const [isEditing, setIsEditing] = useState(false);
  const reactId = useId();
  const inputId = `security-autocomplete-${reactId}`;

  const selectedSecurity = securities.find((s) => s.id === value);

  // Filter securities based on search term (match against name and symbol)
  const filteredSecurities = securities.filter((security) => {
    const searchLower = searchTerm.toLowerCase();
    const matchesName = security.name.toLowerCase().includes(searchLower);
    const matchesSymbol = security.symbol.toLowerCase().includes(searchLower);
    return matchesName || matchesSymbol;
  });

  // Build security display string
  const buildSecurityDisplay = (security: Security): string => {
    return `${security.name} (${security.symbol})`;
  };

  // Group securities by type for display
  interface SecurityGroup {
    type: string;
    label: string;
    securities: Security[];
  }

  const groupedSecurities: SecurityGroup[] = [];
  const typeMap = new Map<string, Security[]>();
  const heldSecurities: Security[] = [];

  filteredSecurities.forEach((security) => {
    if (held?.ids.has(security.id)) {
      heldSecurities.push(security);
      return;
    }
    if (!typeMap.has(security.securityType)) {
      typeMap.set(security.securityType, []);
    }
    typeMap.get(security.securityType)!.push(security);
  });

  if (held && heldSecurities.length > 0) {
    groupedSecurities.push({
      // Not a security type, so it cannot collide with a type group's key.
      type: "__held",
      label: held.label,
      securities: heldSecurities.sort((a, b) => a.symbol.localeCompare(b.symbol)),
    });
  }

  typeMap.forEach((securities, type) => {
    groupedSecurities.push({
      type,
      label: securityTypeLabels[type] || type,
      securities: securities.sort((a, b) => a.symbol.localeCompare(b.symbol)),
    });
  });

  // Flatten for keyboard navigation
  const flatSecurities: Security[] = [];
  groupedSecurities.forEach((group) => {
    flatSecurities.push(...group.securities);
  });

  // The ref callback apart: a value given to `ref` counts as a ref, and
  // the rest of the result is read while the component renders.
  const { setInputElement, ...combobox } = useCombobox({
    items: flatSecurities,
    onSelect: (security) => onChange(security.id),
    // The search ends with the list; the field shows the security again.
    onClose: () => {
      setIsEditing(false);
      setSearchTerm("");
    },
  });
  const { isOpen, highlightedIndex } = combobox;

  return (
    <div className={cn("relative", className)}>
      {label && (
        <label htmlFor={inputId} className={cn(
          "block",
          isCompact
            ? "text-xs font-medium text-fg-tertiary mb-0 leading-tight"
            : "text-sm font-medium text-fg-secondary mb-1"
        )}>
          {label}
        </label>
      )}
      <div className="relative">
        <input
          ref={setInputElement}
          id={inputId}
          type="text"
          className={cn(
            "block w-full rounded-md border border-border bg-surface-inset text-fg placeholder:text-fg-tertiary focus:border-border-focus focus:outline-hidden focus:ring-1 focus:ring-border-focus text-sm",
            isCompact ? "px-2 py-1" : "px-3 py-2"
          )}
          placeholder={placeholder}
          autoCorrect="off"
          autoCapitalize="off"
          autoComplete="off"
          spellCheck={false}
          value={isEditing ? searchTerm : (selectedSecurity ? buildSecurityDisplay(selectedSecurity) : "")}
          {...combobox.inputProps}
          onChange={(e) => {
            setSearchTerm(e.target.value);
            setIsEditing(true);
            combobox.open();
            combobox.setHighlightedIndex(0);
          }}
          onFocus={() => {
            combobox.inputProps.onFocus();
            setIsEditing(true);
            setSearchTerm("");
          }}
          onClick={() => {
            combobox.inputProps.onClick();
            // As on focus: a search starts from the whole list.
            if (!isEditing) {
              setIsEditing(true);
              setSearchTerm("");
            }
          }}
          style={{ paddingRight: selectedSecurity && allowClear && !isEditing ? "2rem" : undefined }}
        />
        {selectedSecurity && allowClear && !isEditing && (
          <button
            type="button"
            aria-label={label ? `Clear ${label}` : "Clear security"}
            className="absolute inset-y-0 right-0 flex items-center pr-2 text-fg-tertiary hover:text-fg-secondary"
            onClick={(e) => {
              e.stopPropagation();
              onChange(null);
              setSearchTerm("");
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
          aria-label={`${label ?? "Security"} options`}
          className={cn(
            "absolute z-50 w-full bg-surface-elevated rounded-lg border border-border shadow-lg max-h-80 overflow-y-auto",
            dropUp ? "bottom-full mb-1" : "mt-1"
          )}
        >
          {groupedSecurities.length === 0 ? (
            <div className="px-3 py-2 text-sm text-fg-secondary">
              No securities found
            </div>
          ) : (
            groupedSecurities.map((group) => (
              <div key={group.type} role="group" aria-label={group.label}>
                <div
                  aria-hidden="true"
                  className="px-3 py-1.5 text-xs font-semibold text-fg-secondary uppercase bg-surface-secondary sticky top-0"
                >
                  {group.label}
                </div>
                {group.securities.map((security) => {
                  const globalIdx = flatSecurities.indexOf(security);
                  const isHighlighted = globalIdx === highlightedIndex;
                  const isSelected = security.id === value;

                  return (
                    <button
                      key={security.id}
                      {...combobox.optionProps(globalIdx)}
                      className={cn(
                        "w-full text-left px-3 py-2 text-sm transition-colors",
                        isHighlighted && "bg-accent-subtle",
                        isSelected && "bg-accent-subtle font-medium",
                        !isHighlighted && !isSelected && "hover:bg-surface-tertiary"
                      )}
                    >
                      <div className="flex items-center justify-between">
                        <div className="flex-1">
                          <span className="font-medium">{security.symbol}</span>
                          <span className="text-fg-secondary ml-2">{security.name}</span>
                        </div>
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
