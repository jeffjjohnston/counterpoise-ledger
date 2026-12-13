"use client";

import { cn } from "@/lib/utils";
import { TextareaHTMLAttributes, forwardRef, useId } from "react";
import { useFieldError } from "@/components/ui/FieldError";

interface TextareaProps extends Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, "size"> {
  label?: string;
  error?: string;
  size?: "default" | "compact";
}

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaProps>(
  (
    {
      className,
      label,
      error,
      id: idProp,
      size = "default",
      rows = 2,
      style,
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
            className={cn(
              "block",
              isCompact
                ? "text-xs font-medium text-fg-tertiary mb-0 leading-tight"
                : "text-sm font-medium text-fg-secondary mb-1"
            )}
          >
            {label}
          </label>
        )}
        <textarea
          ref={ref}
          id={id}
          className={cn(
            "block w-full border border-border bg-surface-inset text-fg placeholder:text-fg-tertiary focus:border-border-focus focus:outline-hidden focus:ring-1 focus:ring-border-focus text-sm resize-y supports-[field-sizing:content]:field-sizing-content supports-[field-sizing:content]:max-h-[10lh]",
            isCompact ? "rounded-md px-2 py-1" : "rounded-md px-3 py-2",
            fieldError.invalid && "border-border-danger focus:border-border-danger focus:ring-border-danger",
            className
          )}
          rows={rows}
          style={{ minHeight: `calc(${rows}lh + ${isCompact ? "0.5rem" : "1rem"} + 2px)`, ...style }}
          {...fieldError.controlProps}
          {...props}
        />
        {fieldError.message}
      </div>
    );
  }
);

Textarea.displayName = "Textarea";
