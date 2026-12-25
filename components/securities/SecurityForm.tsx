"use client";

import { useState } from "react";
import { useSubmitGuard } from "@/hooks/useSubmitGuard";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Select } from "@/components/ui/Select";
import { evaluateExpression } from "@/lib/wasm-client";
import { formatPriceMicrosInput } from "@/lib/wasm-client";
import type { Security } from "@/types/db";

interface SecurityFormProps {
  /** The fields that the form edits. The list and the detail page each give their own row. */
  security?: Pick<Security, "name" | "symbol" | "securityType" | "fixedPriceMicros"> &
    Partial<Pick<Security, "promptPrices">>;
  onSubmit: (data: {
    name: string;
    symbol: string;
    securityType: Security["securityType"];
    fixedPriceMicros: number | null;
    promptPrices: boolean;
  }) => void | Promise<unknown>;
  onCancel: () => void;
}

const MICROS_PER_SHARE = 1_000_000;

const securityTypeOptions = [
  { value: "stock", label: "Stock" },
  { value: "etf", label: "ETF" },
  { value: "mutual_fund", label: "Mutual Fund" },
];

export function SecurityForm({ security, onSubmit, onCancel }: SecurityFormProps) {
  const [name, setName] = useState(security?.name ?? "");
  const [symbol, setSymbol] = useState(security?.symbol ?? "");
  const [securityType, setSecurityType] = useState<Security["securityType"]>(
    security?.securityType ?? "stock"
  );
  const [hasFixedPrice, setHasFixedPrice] = useState(
    security?.fixedPriceMicros != null
  );
  const [fixedPrice, setFixedPrice] = useState(
    security?.fixedPriceMicros != null
      ? formatPriceMicrosInput(security.fixedPriceMicros)
      : ""
  );

  const [promptPrices, setPromptPrices] = useState(security?.promptPrices ?? true);

  const [fixedPriceError, setFixedPriceError] = useState<string | null>(null);

  const parsedFixedPrice = evaluateExpression(fixedPrice);
  const fixedPriceMicros =
    hasFixedPrice && parsedFixedPrice !== null && parsedFixedPrice > 0
      ? Math.round(parsedFixedPrice * MICROS_PER_SHARE)
      : null;

  const submitGuard = useSubmitGuard();

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault();

    // A ticked box with no usable price must not submit as "not fixed": on an
    // edit that silently unsets the security's fixed price while the form still
    // shows the box ticked. Unticking the box is the way to clear it.
    if (hasFixedPrice && fixedPriceMicros === null) {
      setFixedPriceError("Enter a price above zero, or untick Fixed price.");
      return;
    }

    setFixedPriceError(null);
    // One save at a time: a second submit during the request is dropped.
    void submitGuard.run(() => onSubmit({ name, symbol, securityType, fixedPriceMicros, promptPrices }));
  };

  return (
    <form onSubmit={handleSubmit}>
      {/* The form takes no input during the save. A success closes it, and
          text typed during the save would be lost. */}
      <fieldset disabled={submitGuard.saving} className="space-y-4 min-w-0">
      <Input
        id="security-name"
        label="Security Name"
        value={name}
        onChange={(event) => setName(event.target.value)}
        placeholder="e.g., Vanguard Total Stock Market"
        required
      />
      <Input
        id="security-symbol"
        label="Symbol"
        value={symbol}
        onChange={(event) => setSymbol(event.target.value)}
        placeholder="e.g., VTI"
        required
      />
      <Select
        id="security-type"
        label="Security Type"
        value={securityType}
        onChange={(event) =>
          setSecurityType(event.target.value as Security["securityType"])
        }
        options={securityTypeOptions}
      />

      <div className="space-y-2">
        <label className="flex items-center gap-2 text-sm text-fg">
          <input
            type="checkbox"
            checked={hasFixedPrice}
            onChange={(event) => {
              setHasFixedPrice(event.target.checked);
              setFixedPriceError(null);
            }}
            className="h-4 w-4"
          />
          <span>Fixed price</span>
        </label>
        {hasFixedPrice && (
          <div className="pl-6 space-y-1">
            <Input
              id="security-fixed-price"
              label="Price"
              type="text"
              inputMode="decimal"
              value={fixedPrice}
              onChange={(event) => {
                setFixedPrice(event.target.value);
                setFixedPriceError(null);
              }}
              placeholder="e.g., 1.00"
              error={fixedPriceError ?? undefined}
            />
            <p className="text-xs text-fg-tertiary">
              This price is used for every valuation. The security is never
              fetched and never appears in the prices due list.
            </p>
          </div>
        )}
      </div>

      {/* A fixed-price security is never in the prices due list, so the
          choice has no effect there. The stored value stays as it is. */}
      {!hasFixedPrice && (
        <div className="space-y-1">
          <label className="flex items-center gap-2 text-sm text-fg">
            <input
              type="checkbox"
              checked={!promptPrices}
              onChange={(event) => setPromptPrices(!event.target.checked)}
              aria-describedby="security-no-prompt-hint"
              className="h-4 w-4"
            />
            <span>Don&apos;t prompt for prices</span>
          </label>
          <p id="security-no-prompt-hint" className="pl-6 text-xs text-fg-tertiary">
            For a fund priced only on statements. It stays out of the prices
            due list and keeps its last price until you enter a new one.
          </p>
        </div>
      )}

      <div className="flex justify-end gap-3 pt-4">
        <Button type="button" variant="secondary" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" disabled={submitGuard.saving}>
          {security ? "Save Changes" : "Add Security"}
        </Button>
      </div>
      </fieldset>
    </form>
  );
}
