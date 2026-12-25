"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Select } from "@/components/ui/Select";
import { FormError, useFormError } from "@/components/ui/FormError";
import { apiGet, apiPost, apiDelete, toMessage } from "@/lib/api-client";
import {
  CredentialLimitsFields,
  NO_LIMITS,
  describeLimits,
  limitsError,
  type CredentialLimits,
  type LimitBook,
} from "@/components/account/CredentialLimitsFields";
import type { ResponseOf } from "@/types/openapi";

type ApiKey = {
  id: number;
  name: string;
  keyPrefix: string;
  lastUsedAt: string | null;
  createdAt: string;
  bookIds: number[] | null;
  readOnly: boolean;
  expiresAt: string | null;
};

/** The expiry choices of a new key, in days; "" for a key that does not expire. */
const EXPIRY_OPTIONS = [
  { value: "", label: "Never" },
  { value: "30", label: "In 30 days" },
  { value: "90", label: "In 90 days" },
  { value: "365", label: "In 1 year" },
];

export function ApiKeyManager() {
  const [keys, setKeys] = useState<ApiKey[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [newKeyName, setNewKeyName] = useState("");
  const [newKeyValue, setNewKeyValue] = useState<string | null>(null);
  const [isCreating, setIsCreating] = useState(false);
  const formError = useFormError<"name">();
  const { show: showError } = formError;

  const [books, setBooks] = useState<LimitBook[]>([]);
  const [limits, setLimits] = useState<CredentialLimits>(NO_LIMITS);
  const [expiresInDays, setExpiresInDays] = useState("");

  const fetchKeys = useCallback(async () => {
    try {
      const data = await apiGet<ResponseOf<"listApiKeys">>("/api/auth/api-keys");
      setKeys(data);
    } catch (err) {
      showError(toMessage(err, "Failed to load API keys"));
    } finally {
      setIsLoading(false);
    }
  }, [showError]);

  useEffect(() => {
    // fetchKeys already catches its own errors into the form error in a
    // try/finally; it cannot reject.
    void fetchKeys();
    // The books to limit a key to. Without them the form offers all books.
    apiGet<ResponseOf<"listBooks">>("/api/books")
      .then((data) => setBooks(data.map(({ id, name }) => ({ id, name }))))
      .catch(() => setBooks([]));
  }, [fetchKeys]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    formError.clear();
    setNewKeyValue(null);
    if (!newKeyName.trim()) {
      formError.show("Key name is required", "name");
      return;
    }
    const invalid = limitsError(limits);
    if (invalid) {
      formError.show(invalid);
      return;
    }

    setIsCreating(true);
    try {
      const data = await apiPost<ResponseOf<"createApiKey">>("/api/auth/api-keys", {
        name: newKeyName.trim(),
        bookIds: limits.bookIds,
        readOnly: limits.readOnly,
        expiresInDays: expiresInDays ? Number(expiresInDays) : null,
      });
      setNewKeyValue(data.key);
      setNewKeyName("");
      setLimits(NO_LIMITS);
      setExpiresInDays("");
      // fetchKeys already catches its own errors into the form error in a
      // try/finally; it cannot reject.
      void fetchKeys();
    } catch (err) {
      formError.show(toMessage(err, "Failed to create API key"));
    } finally {
      setIsCreating(false);
    }
  };

  const handleDelete = async (id: number) => {
    // A new alert for each failure, also with the same text.
    formError.clear();
    try {
      await apiDelete(`/api/auth/api-keys/${id}`);
      setKeys(keys.filter((k) => k.id !== id));
    } catch (err) {
      formError.show(toMessage(err, "Failed to delete API key"));
    }
  };

  if (isLoading) return <p className="text-sm text-fg-tertiary">Loading API keys...</p>;

  return (
    <div className="space-y-4">
      <FormError {...formError.props} />

      {newKeyValue && (
        <div className="bg-warning-subtle border border-border px-4 py-3 rounded-lg text-sm space-y-2">
          <p className="font-medium text-fg">
            Copy your API key now. It will not be shown again.
          </p>
          <div className="flex items-center gap-2">
            <code className="flex-1 bg-surface-inset px-3 py-2 rounded text-xs font-mono break-all">
              {newKeyValue}
            </code>
            <CopyKey value={newKeyValue} />
          </div>
        </div>
      )}

      <form onSubmit={handleCreate} className="space-y-3">
        <Input
          id="api-key-name"
          label="New API key"
          placeholder="e.g., Claude Desktop"
          value={newKeyName}
          {...formError.field("name")}
          onChange={(e) => {
            formError.changed("name");
            setNewKeyName(e.target.value);
          }}
        />
        <CredentialLimitsFields books={books} value={limits} onChange={setLimits} idPrefix="api-key" />
        <Select
          id="api-key-expiry"
          label="Expires"
          options={EXPIRY_OPTIONS}
          value={expiresInDays}
          onChange={(e) => setExpiresInDays(e.target.value)}
        />
        <Button type="submit" disabled={isCreating} size="sm">
          {isCreating ? "Creating..." : "Create key"}
        </Button>
      </form>

      {keys.length > 0 && (
        <div className="divide-y divide-border border border-border rounded-lg">
          {keys.map((key) => (
            <div key={key.id} className="flex items-center justify-between px-4 py-3">
              <div>
                <p className="text-sm font-medium text-fg">{key.name}</p>
                <p className="text-xs text-fg-tertiary">
                  <code>{key.keyPrefix}...</code>
                  {" \u00B7 "}
                  Created {new Date(key.createdAt).toLocaleDateString()}
                  {key.lastUsedAt && (
                    <>
                      {" \u00B7 "}
                      Last used{" "}
                      {new Date(key.lastUsedAt).toLocaleDateString()}
                    </>
                  )}
                  {key.expiresAt && (
                    <>
                      {" \u00B7 "}
                      {new Date(key.expiresAt) <= new Date() ? "Expired" : "Expires"}{" "}
                      {new Date(key.expiresAt).toLocaleDateString()}
                    </>
                  )}
                </p>
                <p className="text-xs text-fg-tertiary">
                  {describeLimits(key.bookIds, key.readOnly, books)}
                </p>
              </div>
              <Button
                type="button"
                variant="danger"
                size="sm"
                onClick={() => handleDelete(key.id)}
              >
                Revoke
              </Button>
            </div>
          ))}
        </div>
      )}

      {keys.length === 0 && !newKeyValue && (
        <p className="text-sm text-fg-tertiary">
          No API keys yet. Create one to use with the MCP server.
        </p>
      )}
    </div>
  );
}

function CopyKey({ value }: { value: string }) {
  const [message, setMessage] = useState("");
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const attempt = useRef(0);
  useEffect(() => () => {
    attempt.current++;
    clearTimeout(timer.current);
  }, []);

  async function copy() {
    const current = ++attempt.current;
    clearTimeout(timer.current);
    setMessage("");
    let result = "Copied";
    try {
      await navigator.clipboard.writeText(value);
    } catch {
      result = "Copy failed. Select the key and copy it manually.";
    }
    if (current !== attempt.current) return;
    setMessage(result);
    timer.current = setTimeout(() => setMessage(""), 4000);
  }

  return (
    <div className="max-w-40">
      <Button type="button" variant="secondary" size="sm" onClick={() => void copy()}>Copy</Button>
      <p role="status" className="text-xs text-fg-secondary">{message}</p>
    </div>
  );
}
