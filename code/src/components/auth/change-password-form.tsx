"use client";

import { useState } from "react";
import {
  FIELD_CLASS,
  FormError,
  LABEL_CLASS,
  NewPasswordFields,
  SUBMIT_CLASS,
  checkNewPassword,
  postAuth,
} from "@/components/auth/password-fields";

function signInAgain() {
  // A full page load on purpose: it drops admin pages the router still has cached
  // from the session that just ended.
  // eslint-disable-next-line @next/next/no-location-assign-relative-destination
  window.location.href = "/login";
}

/**
 * Change your own password while signed in. A success deletes every session for
 * this person, including this one, so the only way forward is to sign in again.
 */
export function ChangePasswordForm({ email }: { email: string }) {
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [done, setDone] = useState(false);

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (pending) return;
    const form = new FormData(e.currentTarget);
    const newPassword = String(form.get("newPassword") ?? "");
    const problem = checkNewPassword(newPassword, String(form.get("confirmPassword") ?? ""));
    if (problem) {
      setError(problem);
      return;
    }
    setError(null);
    setPending(true);
    const message = await postAuth("/api/auth/password-change", {
      currentPassword: String(form.get("currentPassword") ?? ""),
      newPassword,
    });
    setPending(false);
    if (message) setError(message);
    else setDone(true);
  }

  if (done) {
    return (
      <div role="status" className="grid max-w-md gap-4 text-sm" style={{ color: "var(--text-secondary)" }}>
        <p>Password changed. You&apos;ve been signed out everywhere, so sign in again with the new one.</p>
        <button type="button" autoFocus onClick={signInAgain} className={SUBMIT_CLASS}>Sign in</button>
      </div>
    );
  }

  return (
    <form method="post" onSubmit={submit} className="grid max-w-md gap-4">
      {/* Lets password managers update the right entry. */}
      <input type="text" name="username" value={email} readOnly hidden autoComplete="username" />
      <label className={LABEL_CLASS}>
        <span>Current password</span>
        <input name="currentPassword" type="password" required autoComplete="current-password" className={FIELD_CLASS} />
      </label>
      <NewPasswordFields />
      <button type="submit" disabled={pending} className={SUBMIT_CLASS}>{pending ? "Saving…" : "Change password"}</button>
      {error && <FormError>{error}</FormError>}
    </form>
  );
}
