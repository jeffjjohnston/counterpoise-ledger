"use client";

import { useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Modal } from "@/components/ui/Modal";
import { apiFetch, toMessage } from "@/lib/api-client";
import { normalizePayeeName } from "@/lib/wasm-client";
import type { ResponseOf } from "@/types/openapi";

type Payee = { id: number; name: string };

export function RenamePayeeDialog({ bookId, payee, onClose, onSaved }: {
  bookId: string;
  payee: Payee;
  onClose: () => void;
  onSaved: (saved: Payee) => void;
}) {
  const [name, setName] = useState(payee.name);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const normalized = normalizePayeeName(name);
  const canSave = !saving && normalized !== "" && normalized !== payee.name;

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!canSave) return;
    // The Save button becomes disabled. Keep focus in the dialog during the request.
    input.current?.focus();
    setSaving(true);
    setError("");
    try {
      const saved = await apiFetch<ResponseOf<"updatePayee">>(`/api/b/${bookId}/payees/${payee.id}`, {
        method: "PATCH", body: { name },
      });
      onSaved(saved);
    } catch (cause) {
      setError(toMessage(cause, "Could not rename payee."));
      setSaving(false);
    }
  }

  return (
    <Modal isOpen title="Rename payee" size="sm" confirmDiscard onClose={() => { if (!saving) onClose(); }}>
      <form onSubmit={save} className="space-y-4">
        <Input
          ref={input}
          id="payee-name"
          label="Payee name"
          value={name}
          onChange={(event) => {
            setName(event.target.value);
            setError("");
          }}
          readOnly={saving}
          selectOnFocus
          required
          aria-describedby={error ? "payee-name-error" : undefined}
        />
        {error && <p id="payee-name-error" role="alert" className="text-sm text-fg-danger">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button type="submit" disabled={!canSave}>{saving ? "Saving..." : "Save"}</Button>
        </div>
      </form>
    </Modal>
  );
}
