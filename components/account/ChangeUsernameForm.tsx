"use client";

import { useState } from "react";
import { Input, PasswordInput } from "@/components/ui/Input";
import { Button } from "@/components/ui/Button";
import { FormError, useFormError } from "@/components/ui/FormError";
import { apiPut, toMessage } from "@/lib/api-client";

type User = {
  id: number;
  username: string;
};

type Props = {
  currentUsername: string | null;
  onChanged: (user: User) => void;
};

/**
 * Changes the username of the signed-in user. The server needs the current
 * password. The session stays valid, so the user stays signed in.
 */
export function ChangeUsernameForm({ currentUsername, onChanged }: Props) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [isSaving, setIsSaving] = useState(false);
  const formError = useFormError<"username" | "password">();
  const [success, setSuccess] = useState("");

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    formError.clear();
    setSuccess("");

    if (!username || !password) {
      // The first empty field gets the focus.
      formError.show("New username and password are required", !username ? "username" : "password");
      return;
    }

    if (username.length < 3) {
      formError.show("Username must be at least 3 characters", "username");
      return;
    }

    if (username === currentUsername) {
      formError.show("New username must be different from current username", "username");
      return;
    }

    setIsSaving(true);
    try {
      const user = await apiPut<User>("/api/auth/username", {
        username,
        currentPassword: password,
      });
      setUsername("");
      setPassword("");
      setSuccess(`Username changed to ${user.username}`);
      onChanged(user);
    } catch (err) {
      formError.show(toMessage(err, "Failed to update username"));
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <FormError {...formError.props} />
      {success && (
        <div className="bg-success-subtle border border-border text-fg-success px-4 py-3 rounded-lg text-sm">
          {success}
        </div>
      )}

      <Input
        id="new-username"
        label="New username"
        type="text"
        value={username}
        {...formError.field("username")}
        onChange={(e) => {
          formError.changed("username");
          setUsername(e.target.value);
        }}
        autoComplete="username"
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        minLength={3}
        required
      />

      <PasswordInput
        id="username-password"
        label="Password"
        value={password}
        {...formError.field("password")}
        onChange={(e) => {
          formError.changed("password");
          setPassword(e.target.value);
        }}
        autoComplete="current-password"
        required
      />

      <Button type="submit" disabled={isSaving} className="w-full">
        {isSaving ? "Updating..." : "Change username"}
      </Button>
    </form>
  );
}
