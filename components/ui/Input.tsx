"use client";

import { cn, selectInputContents } from "@/lib/utils";
import { InputHTMLAttributes, forwardRef, useEffect, useId, useRef, useState } from "react";
import { useFieldError } from "@/components/ui/FieldError";

interface InputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "size"> {
  label?: string;
  /**
   * A lighter phrase appended to the label, for a field whose name alone does
   * not say what it is for. Costs no vertical space, and unlike a placeholder
   * it survives the field being filled.
   */
  labelSuffix?: string;
  /**
   * Render the label as screen-reader-only text. For a field sitting under a
   * column header that already names it -- the register's quick-entry row --
   * where repeating the name on screen is noise but the accessible name is
   * still required.
   */
  labelHidden?: boolean;
  error?: string;
  size?: "default" | "compact";
  /** Select the full value on focus — for amount-style fields where the
   *  common gesture is replace-the-whole-value. */
  selectOnFocus?: boolean;
}

export const Input = forwardRef<HTMLInputElement, InputProps>(
  (
    {
      className,
      label,
      labelSuffix,
      labelHidden,
      error,
      id: idProp,
      size = "default",
      selectOnFocus,
      onFocus,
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
            {labelSuffix && (
              <span className="font-normal text-fg-tertiary">
                {" \u2014 "}
                {labelSuffix}
              </span>
            )}
          </label>
        )}
        <input
          ref={ref}
          id={id}
          onFocus={(e) => {
            if (selectOnFocus) selectInputContents(e.currentTarget);
            onFocus?.(e);
          }}
          className={cn(
            "block w-full border border-border bg-surface-inset text-fg placeholder:text-fg-tertiary focus:border-border-focus focus:outline-hidden focus:ring-1 focus:ring-border-focus text-sm",
            isCompact ? "rounded-md px-2 py-1" : "rounded-md px-3 py-2",
            fieldError.invalid && "border-border-danger focus:border-border-danger focus:ring-border-danger",
            className
          )}
          {...fieldError.controlProps}
          {...props}
        />
        {fieldError.message}
      </div>
    );
  }
);

Input.displayName = "Input";

/** Keep the password manager hints and the same input node while revealing. */
export function PasswordInput({ label, id, className, ...props }: InputProps & React.RefAttributes<HTMLInputElement> & { id: string; label: string }) {
  const [shown, setShown] = useState(false);
  const wrapper = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const form = wrapper.current?.closest("form");
    const hide = () => setShown(false);
    form?.addEventListener("submit", hide, true);
    return () => form?.removeEventListener("submit", hide, true);
  }, []);

  return (
    <div ref={wrapper} className="relative">
      <Input
        {...props}
        id={id}
        label={label}
        type={shown ? "text" : "password"}
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        className={cn("pr-16", className)}
      />
      <button
        type="button"
        aria-pressed={shown}
        aria-controls={id}
        aria-label={`Show ${label.toLowerCase()}`}
        disabled={props.disabled}
        onClick={() => setShown(value => !value)}
        className="absolute right-1 top-6 rounded-md px-2 py-2 text-sm font-medium text-fg-accent hover:underline"
      >
        {shown ? "Hide" : "Show"}
      </button>
    </div>
  );
}
