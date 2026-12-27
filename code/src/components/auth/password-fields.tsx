"use client";

import { useState } from "react";

/** These match the server rule in /api/auth/password-change and /password-reset-confirm. */
export const MIN_PASSWORD_LENGTH = 12;
export const MAX_PASSWORD_LENGTH = 200;

export const FIELD_CLASS =
  "rounded-xl border bg-[var(--color-background-card,#ffffff)] px-4 py-3 text-[color:var(--color-text-primary,#18181b)] placeholder:text-[color:var(--bp-fg-muted,#a1a1aa)] focus:border-[color:var(--bp-focus-onsurface,#0f766e)] focus:outline-none focus:ring-2 focus:ring-[color:var(--bp-focus-ring,rgba(20,184,166,0.2))]";
export const LABEL_CLASS = "grid gap-1.5 text-sm font-medium text-[color:var(--color-text-primary,#3f3f46)]";
export const SUBMIT_CLASS =
  "mt-1 rounded-xl bg-[var(--color-accent,#0d9488)] px-5 py-3 text-center text-sm font-semibold text-[color:var(--color-on-accent,#ffffff)] transition-colors hover:bg-[var(--bp-brandhover,#14b8a6)] disabled:opacity-50";
export const TEXT_LINK_CLASS =
  "font-medium text-[color:var(--color-text-accent,#0f766e)] underline-offset-2 hover:underline";

export function FormError({ children }: { children: React.ReactNode }) {
  return (
    <p role="alert" className="rounded-xl bg-[var(--bp-tone-error-bg,#fef2f2)] px-4 py-3 text-sm text-[color:var(--bp-tone-error-fg,#b91c1c)]">
      {children}
    </p>
  );
}

/** Returns a message to show, or null when the pair is fine to send. */
export function checkNewPassword(next: string, confirm: string): string | null {
  if (next.length < MIN_PASSWORD_LENGTH) return `Use at least ${MIN_PASSWORD_LENGTH} characters.`;
  // Checked here instead of with maxLength, which would silently cut a pasted
  // password short and leave the person's password manager holding the full one.
  if (next.length > MAX_PASSWORD_LENGTH) return `Use ${MAX_PASSWORD_LENGTH} characters or fewer.`;
  if (next !== confirm) return "The two passwords don't match.";
  return null;
}

/** "New password" + "Type it again", with one show/hide switch for both. */
export function NewPasswordFields() {
  const [show, setShow] = useState(false);
  const type = show ? "text" : "password";
  return (
    <>
      <label className={LABEL_CLASS}>
        <span>New password</span>
        <input name="newPassword" type={type} required minLength={MIN_PASSWORD_LENGTH} autoComplete="new-password" aria-describedby="new-password-hint" className={FIELD_CLASS} />
      </label>
      <p id="new-password-hint" className="-mt-2 text-sm" style={{ color: "var(--text-secondary)" }}>
        At least {MIN_PASSWORD_LENGTH} characters. A few unrelated words work well.
      </p>
      <label className={LABEL_CLASS}>
        <span>Type it again</span>
        <input name="confirmPassword" type={type} required autoComplete="new-password" className={FIELD_CLASS} />
      </label>
      <label className="flex items-center gap-2 text-sm" style={{ color: "var(--text-primary)" }}>
        <input type="checkbox" checked={show} onChange={(e) => setShow(e.target.checked)} className="h-4 w-4" />
        Show what I type
      </label>
    </>
  );
}

/** POST JSON and normalize the outcome to an error message, or null on success. */
export async function postAuth(path: string, body: Record<string, string>): Promise<string | null> {
  try {
    const res = await fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify(body),
    });
    if (res.ok) return null;
    const data = (await res.json().catch(() => null)) as { error?: string } | null;
    return data?.error ?? "Something went wrong. Please try again.";
  } catch {
    return "Network error. Please try again.";
  }
}
