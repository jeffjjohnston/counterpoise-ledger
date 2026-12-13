"use client";

import { cn } from "@/lib/utils";
import { SelectHTMLAttributes, forwardRef, useId } from "react";
import { useFieldError } from "@/components/ui/FieldError";

interface SelectProps extends Omit<SelectHTMLAttributes<HTMLSelectElement>, "size"> {
  label?: string;
  /** Render the label as screen-reader-only text, for a control that a
   *  visible text next to it already names. */
  labelHidden?: boolean;
  error?: string;
  options: Array<{ value: string | number; label: string; disabled?: boolean }>;
  placeholder?: string;
  size?: "default" | "compact";
}

export const Select = forwardRef<HTMLSelectElement, SelectProps>(
  (
    {
      className,
      label,
      labelHidden,
      error,
      id: idProp,
      options,
      placeholder,
      size = "default",
      "aria-invalid": ariaInvalid,
      "aria-describedby": ariaDescribedBy,
      ...props
    },
    ref
  ) => {
    const isCompact = size === "compact";
    // A caller that gives no id still gets a label that names the control.
    const ownId = useId();
    const id = idProp ?? ownId;
    const fieldError = useFieldError(error, ariaInvalid, ariaDescribedBy);
    return (
      <div className="w-full">
        {label && (
          <label
            htmlFor={id}
            className={labelHidden ? "sr-only" : cn(
              "block",
              isCompact
                ? "text-xs font-medium text-fg-tertiary mb-0 leading-tight"
                : "text-sm font-medium text-fg-secondary mb-1"
            )}
          >
            {label}
          </label>
        )}
        <select
          ref={ref}
          id={id}
          className={cn(
            "block w-full rounded-md border border-border text-fg bg-surface-inset focus:border-border-focus focus:outline-hidden focus:ring-1 focus:ring-border-focus text-sm",
            isCompact ? "px-2 py-0 h-[30px]" : "px-3 py-2",
            fieldError.invalid && "border-border-danger focus:border-border-danger focus:ring-border-danger",
            className
          )}
          {...fieldError.controlProps}
          {...props}
        >
          {placeholder && (
            <option value="" disabled>
              {placeholder}
            </option>
          )}
          {options.map((option) => (
            <option
              key={`${option.value}-${option.label}`}
              value={option.value}
              disabled={option.disabled}
            >
              {option.label}
            </option>
          ))}
        </select>
        {fieldError.message}
      </div>
    );
  }
);

Select.displayName = "Select";
