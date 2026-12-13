"use client";

import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { FormError, useFormError } from "@/components/ui/FormError";
import { evaluateExpression } from "@/lib/wasm-client";
import { resolveAmountOnBlur } from "@/lib/wasm-client";
import { toMessage } from "@/lib/api-client";
import { useConfirm } from "@/components/ui/ConfirmProvider";

type PriceHistoryEditFormProps = {
  priceEntry: {
    priceDate: string;
    priceMicros: number;
    source: string | null;
  };
  onSubmit: (data: {
    priceDate: string;
    priceMicros: number;
    source: string | null;
  }) => Promise<void>;
  onDelete: () => Promise<void>;
  onCancel: () => void;
};

const MICROS_PER_DOLLAR = 1_000_000;

const formatPriceForInput = (priceMicros: number) => {
  return (priceMicros / MICROS_PER_DOLLAR).toFixed(2);
};

const parsePriceInput = (input: string): number | null => {
  const evaluated = evaluateExpression(input);
  if (evaluated === null || !Number.isFinite(evaluated) || evaluated <= 0) {
    return null;
  }
  return Math.round(evaluated * MICROS_PER_DOLLAR);
};

export function PriceHistoryEditForm({
  priceEntry,
  onSubmit,
  onDelete,
  onCancel,
}: PriceHistoryEditFormProps) {
  const confirm = useConfirm();
  const [priceDate, setPriceDate] = useState(priceEntry.priceDate);
  const [priceInput, setPriceInput] = useState(formatPriceForInput(priceEntry.priceMicros));
  const [source, setSource] = useState(priceEntry.source ?? "");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const formError = useFormError<"date" | "price">();

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    formError.clear();

    if (!priceDate) {
      formError.show("Date is required", "date");
      return;
    }

    const priceMicros = parsePriceInput(priceInput);
    if (priceMicros === null) {
      formError.show("Please enter a valid price greater than zero", "price");
      return;
    }

    setIsSubmitting(true);
    try {
      await onSubmit({
        priceDate,
        priceMicros,
        source: source.trim() || null,
      });
    } catch (err) {
      formError.show(toMessage(err, "Failed to update price"));
      setIsSubmitting(false);
    }
  };

  const handleDelete = async () => {
    if (!(await confirm({ title: "Delete price?", body: "The price entry is deleted.", confirmLabel: "Delete" }))) {
      return;
    }

    // A new alert for each failure, also with the same text.
    formError.clear();
    setIsDeleting(true);
    try {
      await onDelete();
    } catch (err) {
      formError.show(toMessage(err, "Failed to delete price"));
      setIsDeleting(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <FormError {...formError.props} />

      <div>
        <label htmlFor="priceDate" className="block text-sm font-medium text-fg-secondary mb-1">
          Date
        </label>
        <Input
          id="priceDate"
          type="date"
          value={priceDate}
          {...formError.field("date")}
          onChange={(e) => {
            formError.changed("date");
            setPriceDate(e.target.value);
          }}
          required
        />
      </div>

      <div>
        <label htmlFor="price" className="block text-sm font-medium text-fg-secondary mb-1">
          Price
        </label>
        <Input
          id="price"
          type="text"
          value={priceInput}
          {...formError.field("price")}
          onChange={(e) => {
            formError.changed("price");
            setPriceInput(e.target.value);
          }}
          onBlur={() => setPriceInput(resolveAmountOnBlur(priceInput))}
          placeholder="0.00"
          required
          selectOnFocus
        />
      </div>

      <div>
        <label htmlFor="source" className="block text-sm font-medium text-fg-secondary mb-1">
          Source
        </label>
        <Input
          id="source"
          type="text"
          value={source}
          onChange={(e) => setSource(e.target.value)}
          placeholder="e.g., Yahoo Finance, manual entry"
        />
      </div>

      <div className="flex gap-2 pt-4 border-t">
        <Button type="submit" disabled={isSubmitting || isDeleting}>
          {isSubmitting ? "Saving..." : "Save"}
        </Button>
        <Button type="button" variant="secondary" onClick={onCancel} disabled={isSubmitting || isDeleting}>
          Cancel
        </Button>
        <div className="flex-1" />
        <Button
          type="button"
          variant="danger"
          onClick={handleDelete}
          disabled={isSubmitting || isDeleting}
        >
          {isDeleting ? "Deleting..." : "Delete"}
        </Button>
      </div>
    </form>
  );
}
