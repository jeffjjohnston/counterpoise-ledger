"use client";

import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/Button";
import { useConfirm } from "@/components/ui/ConfirmProvider";
import { FormError } from "@/components/ui/FormError";
import { ApiError, apiDelete, apiGet, toMessage } from "@/lib/api-client";
import type { Passkey, ResponseOf } from "@/types/openapi";

export type Passkeys = {
  /** "off" while the server has passkeys off: it answers 404. */
  status: "loading" | "off" | "on";
  passkeys: Passkey[];
  error: string;
  remove: (id: number) => Promise<void>;
};

/**
 * The passkeys of the user. The settings page holds them, and not the list,
 * because the side menu has a link to the section only when it is there.
 */
export function usePasskeys(): Passkeys {
  const [status, setStatus] = useState<Passkeys["status"]>("loading");
  const [passkeys, setPasskeys] = useState<Passkey[]>([]);
  const [error, setError] = useState("");

  useEffect(() => {
    const load = async () => {
      try {
        setPasskeys(await apiGet<ResponseOf<"listPasskeys">>("/api/auth/passkeys"));
        setStatus("on");
      } catch (err) {
        if (err instanceof ApiError && err.status === 404) {
          setStatus("off");
          return;
        }
        // Not known to be off: show the section with the error.
        setError(toMessage(err, "Failed to load passkeys"));
        setStatus("on");
      }
    };
    // load catches its own errors; it cannot reject.
    void load();
  }, []);

  const remove = useCallback(async (id: number) => {
    setError("");
    try {
      await apiDelete(`/api/auth/passkeys/${id}`);
      setPasskeys((current) => current.filter((passkey) => passkey.id !== id));
    } catch (err) {
      setError(toMessage(err, "Failed to delete the passkey"));
    }
  }, []);

  return { status, passkeys, error, remove };
}

/** The passkeys of the user, each with a delete button. The iOS app makes
 * them; the web client has no passkey sign-in and no registration. */
export function PasskeyManager({ passkeys, error, remove }: Passkeys) {
  const confirm = useConfirm();

  // The sessions of the device and its API key both stay. A password change
  // ends the sessions; it comes first, because a session can make a new key.
  const handleDelete = async (passkey: Passkey) => {
    const confirmed = await confirm({
      title: "Delete passkey?",
      body: `"${passkey.name}" can no longer be used to sign in. A device that is signed in stays signed in. If you lost the device, also change your password, then revoke its API key.`,
      confirmLabel: "Delete",
    });
    if (confirmed) await remove(passkey.id);
  };

  return (
    <div className="space-y-4">
      <FormError message={error} />

      {passkeys.length > 0 && (
        <ul className="divide-y divide-border border border-border rounded-lg">
          {passkeys.map((passkey) => (
            <li key={passkey.id} className="flex items-center justify-between gap-4 px-4 py-3">
              <div className="min-w-0">
                <p className="text-sm font-medium text-fg break-words">{passkey.name}</p>
                <p className="text-xs text-fg-tertiary">
                  Created {new Date(passkey.createdAt).toLocaleDateString()}
                  {" · "}
                  {passkey.lastUsedAt
                    ? `Last used ${new Date(passkey.lastUsedAt).toLocaleDateString()}`
                    : "Never used"}
                </p>
              </div>
              <Button
                type="button"
                variant="danger"
                size="sm"
                aria-label={`Delete passkey ${passkey.name}`}
                onClick={() => void handleDelete(passkey)}
              >
                Delete
              </Button>
            </li>
          ))}
        </ul>
      )}

      {passkeys.length === 0 && !error && <p className="text-sm text-fg-tertiary">No passkeys.</p>}
    </div>
  );
}
