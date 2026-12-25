"use client";

import { useEffect, useState } from "react";
import { PasswordInput } from "@/components/ui/Input";
import { Button } from "@/components/ui/Button";
import { FormError, useFormError } from "@/components/ui/FormError";
import { ApiKeyManager } from "@/components/account/ApiKeyManager";
import { PasskeyManager, type Passkeys } from "@/components/account/PasskeyManager";
import { ConnectedApps } from "@/components/account/ConnectedApps";
import { ChangeUsernameForm } from "@/components/account/ChangeUsernameForm";
import { apiGet, apiPut, toMessage } from "@/lib/api-client";
import type { ResponseOf } from "@/types/openapi";

type User = {
  id: number;
  username: string;
};

/** The Account group of the settings page. It applies to all the user's books. */
export function AccountSettings({ passkeys }: { passkeys: Passkeys }) {
  const [user, setUser] = useState<User | null>(null);
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [isLoadingUser, setIsLoadingUser] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const formError = useFormError<"current" | "new" | "confirm">();
  const { show: showError } = formError;
  const [success, setSuccess] = useState("");

  useEffect(() => {
    const loadUser = async () => {
      try {
        const data = await apiGet<ResponseOf<"getMe">>("/api/auth/me");
        setUser(data);
      } catch (err) {
        showError(toMessage(err, "Failed to load account"));
      } finally {
        setIsLoadingUser(false);
      }
    };

    // loadUser handles its own errors internally.
    void loadUser();
  }, [showError]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    formError.clear();
    setSuccess("");

    if (!currentPassword || !newPassword || !confirmPassword) {
      // The first empty field gets the focus.
      formError.show(
        "All password fields are required",
        !currentPassword ? "current" : !newPassword ? "new" : "confirm"
      );
      return;
    }

    if (newPassword.length < 8) {
      formError.show("New password must be at least 8 characters", "new");
      return;
    }

    if (newPassword !== confirmPassword) {
      formError.show("New password and confirmation do not match", "confirm");
      return;
    }

    setIsSaving(true);
    try {
      await apiPut("/api/auth/password", { currentPassword, newPassword });

      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      setSuccess("Password updated successfully");
    } catch (err) {
      formError.show(toMessage(err, "Failed to update password"));
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <>
      <section id="account" className="scroll-mt-24 space-y-3">
        <h3 className="text-base font-semibold text-fg">Profile</h3>
        <p className="text-sm text-fg-tertiary">
          {isLoadingUser ? "Loading..." : `Signed in as ${user?.username ?? "Unknown user"}`}
        </p>
        <p className="text-sm text-fg-tertiary">
          Change the name that you sign in with. You stay signed in, and your API keys and
          connected apps continue to work.
        </p>
        <ChangeUsernameForm currentUsername={user?.username ?? null} onChanged={setUser} />
      </section>

      <section id="security" className="scroll-mt-24 pt-6 border-t border-border">
        <h3 className="text-base font-semibold text-fg">Password</h3>
        <form onSubmit={handleSubmit} className="space-y-4 mt-4">
            <FormError {...formError.props} />
            {success && (
              <div className="bg-success-subtle border border-border text-fg-success px-4 py-3 rounded-lg text-sm">
                {success}
              </div>
            )}

            <PasswordInput
              id="current-password"
              label="Current password"
              value={currentPassword}
              {...formError.field("current")}
              onChange={(e) => {
                formError.changed("current");
                setCurrentPassword(e.target.value);
              }}
              autoComplete="current-password"
              required
            />

            <PasswordInput
              id="new-password"
              label="New password"
              value={newPassword}
              {...formError.field("new")}
              onChange={(e) => {
                formError.changed("new");
                setNewPassword(e.target.value);
              }}
              autoComplete="new-password"
              minLength={8}
              required
            />

            <PasswordInput
              id="confirm-password"
              label="Confirm new password"
              value={confirmPassword}
              {...formError.field("confirm")}
              onChange={(e) => {
                formError.changed("confirm");
                setConfirmPassword(e.target.value);
              }}
              autoComplete="new-password"
              minLength={8}
              required
            />

            <Button type="submit" disabled={isSaving} className="w-full sm:w-auto">
              {isSaving ? "Updating..." : "Change password"}
            </Button>
          </form>
      </section>

      {passkeys.status === "on" && (
        <section id="passkeys" className="scroll-mt-24 pt-6 border-t border-border">
          <h3 className="text-base font-semibold text-fg">Passkeys</h3>
          <p className="text-sm text-fg-tertiary mt-1">
            Passkeys that sign in to the iOS app. Delete the passkey of a device that you lost.
          </p>
          <div className="mt-4">
            <PasskeyManager {...passkeys} />
          </div>
        </section>
      )}

      <section id="api-keys" className="scroll-mt-24 pt-6 border-t border-border">
        <h3 className="text-base font-semibold text-fg">API keys</h3>
        <p className="text-sm text-fg-tertiary mt-1">
          Create API keys to allow MCP clients (like Claude Desktop) to read and write data in your books.
        </p>
        <div className="mt-4">
          <ApiKeyManager />
        </div>
      </section>

      <section id="connected-apps" className="scroll-mt-24 pt-6 border-t border-border">
        <h3 className="text-base font-semibold text-fg">Connected apps</h3>
        <p className="text-sm text-fg-tertiary mt-1">
          Apps that you connected with a sign-in, such as a Claude custom connector. Disconnect an
          app to stop its access at once.
        </p>
        <div className="mt-4">
          <ConnectedApps />
        </div>
      </section>
    </>
  );
}
