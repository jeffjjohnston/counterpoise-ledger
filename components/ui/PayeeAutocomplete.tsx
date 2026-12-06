"use client";

import { useMarkModalTouched } from "@/components/ui/Modal";
import { useCombobox } from "@/components/ui/useCombobox";
import { useState, useId, forwardRef } from "react";
import { cn } from "@/lib/utils";
import { comparePayeeMatches } from "@/lib/payee-match";

interface PayeeAutocompleteBaseProps {
  payees: Array<{ id: number; name: string }>;
  placeholder?: string;
  className?: string;
  dropUp?: boolean;
  size?: "default" | "compact";
  label?: string;
  /**
   * Render the label as screen-reader-only text. For a field sitting under a
   * column header that already names it -- the register's quick-entry row --
   * where repeating the name on screen is noise but the accessible name is
   * still required.
   */
  labelHidden?: boolean;
  allowClear?: boolean;
}

interface PayeeAutocompleteIdProps extends PayeeAutocompleteBaseProps {
  /** ID-based selection mode (for filters) */
  value: number | null;
  onChange: (payeeId: number | null) => void;
  textValue?: undefined;
  onTextChange?: undefined;
}

interface PayeeAutocompleteTextProps extends PayeeAutocompleteBaseProps {
  /** Text-based input mode (for forms — allows free text) */
  textValue: string;
  onTextChange: (value: string) => void;
  value?: undefined;
  onChange?: undefined;
}

type PayeeAutocompleteProps = PayeeAutocompleteIdProps | PayeeAutocompleteTextProps;

export const PayeeAutocomplete = forwardRef<HTMLInputElement, PayeeAutocompleteProps>(
  function PayeeAutocomplete(props, forwardedRef) {
    // A pick from the list fires no DOM input event, so it tells an open
    // Modal that a field changed (`confirmDiscard`).
    const markTouched = useMarkModalTouched();
    const {
      payees,
      placeholder = "Search for a payee...",
      className,
      dropUp = false,
      size = "default",
      label,
      labelHidden,
      allowClear = true,
    } = props;

    const isTextMode = props.textValue !== undefined;
    const isCompact = size === "compact";

    const [searchTerm, setSearchTerm] = useState("");
    const reactId = useId();
    const inputId = `payee-autocomplete-${reactId}`;

    // --- ID mode helpers ---
    const selectedPayee = !isTextMode ? payees.find((p) => p.id === props.value) : null;

    // --- Filtering ---
    const filterTerm = isTextMode ? props.textValue : searchTerm;
    // The server already ranks the rows it sends the text-mode forms. The
    // ID-mode filters get the whole payee list, so the ranking must also
    // happen here. `sort` is stable, so equal ranks keep the server order.
    const filteredPayees = payees
      .filter((payee) => payee.name.toLowerCase().includes(filterTerm.toLowerCase()))
      .sort((a, b) => comparePayeeMatches(a.name, b.name, filterTerm));

    // --- Input display value ---
    const inputValue = isTextMode
      ? props.textValue
      : searchTerm || (selectedPayee ? selectedPayee.name : "");

    const showClear = isTextMode
      ? allowClear && !!props.textValue
      : allowClear && !!selectedPayee && !searchTerm;

    const handleSelect = (payee: { id: number; name: string }) => {
      markTouched();
      if (isTextMode) {
        props.onTextChange(payee.name);
      } else {
        props.onChange(payee.id);
      }
    };

    // The ref callback apart: a value given to `ref` counts as a ref, and
    // the rest of the result is read while the component renders.
    const { setInputElement, ...combobox } = useCombobox({
      items: filteredPayees,
      onSelect: handleSelect,
      // A search in ID mode ends with the list; the field shows the payee.
      onClose: () => {
        if (!isTextMode) setSearchTerm("");
      },
    });
    const { isOpen } = combobox;

    // Merge the forwarded ref with the combobox's ref.
    const setInputRef = (el: HTMLInputElement | null) => {
      setInputElement(el);
      if (typeof forwardedRef === "function") {
        forwardedRef(el);
      } else if (forwardedRef) {
        forwardedRef.current = el;
      }
    };

    const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
      const val = e.target.value;
      if (isTextMode) {
        props.onTextChange(val);
      } else {
        setSearchTerm(val);
      }
      combobox.open();
      combobox.setHighlightedIndex(0);
    };

    const handleClear = () => {
      markTouched();
      if (isTextMode) {
        props.onTextChange("");
      } else {
        props.onChange(null);
        setSearchTerm("");
      }
    };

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
          <input
            ref={setInputRef}
            id={inputId}
            type="text"
            className={cn(
              "block w-full border border-border bg-surface-inset text-fg placeholder:text-fg-tertiary focus:border-border-focus focus:outline-hidden focus:ring-1 focus:ring-border-focus text-sm",
              isCompact ? "rounded-md px-2 py-1" : "rounded-md px-3 py-2"
            )}
            placeholder={placeholder}
            autoCorrect="off"
            autoCapitalize="off"
            autoComplete="off"
            spellCheck={false}
            value={inputValue}
            {...combobox.inputProps}
            onChange={handleInputChange}
            style={{ paddingRight: showClear ? "2rem" : undefined }}
          />
          {showClear && (
            <button
              type="button"
              aria-label={label ? `Clear ${label}` : "Clear payee"}
              className="absolute inset-y-0 right-0 flex items-center pr-2 text-fg-tertiary hover:text-fg-secondary"
              onClick={(e) => {
                e.stopPropagation();
                handleClear();
              }}
            >
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
          )}
        </div>

        {isOpen && filteredPayees.length > 0 && (
          <div
            {...combobox.listboxProps}
            aria-label={`${label ?? "Payee"} options`}
            className={cn(
              "absolute z-50 w-full min-w-[16rem] bg-surface-elevated rounded-lg border border-border shadow-lg max-h-80 overflow-y-auto",
              dropUp ? "bottom-full mb-1" : "mt-1"
            )}
          >
            {filteredPayees.map((payee, index) => {
              const isHighlighted = index === combobox.highlightedIndex;
              const isSelected = !isTextMode && payee.id === props.value;

              return (
                <button
                  key={payee.id}
                  {...combobox.optionProps(index)}
                  className={cn(
                    "w-full text-left px-3 py-2 text-sm transition-colors",
                    isHighlighted && "bg-accent-subtle",
                    isSelected && "bg-accent-subtle font-medium",
                    !isHighlighted && !isSelected && "hover:bg-surface-tertiary"
                  )}
                >
                  {payee.name}
                </button>
              );
            })}
          </div>
        )}
      </div>
    );
  }
);
