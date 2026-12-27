"use client";

import { useState } from "react";
import Link from "next/link";
// AUTH-1 2026-12-15: server-derived BP_AUTH_BYPASS flag via context (remove on restore).
import { useAuthBypass } from "@/components/auth/auth-bypass-context";

export function LoginForm() {
  // AUTH-1 2026-12-15: temporary BP_AUTH_BYPASS relaxes the client-side required
  // password field (email-only sign-in); the server route still validates existence.
  const authBypass = useAuthBypass();
  const [error, setError] = useState<string | null>(null);
  const [isPending, setIsPending] = useState(false);

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    // R44-LOW: synchronously disable the submit button to block
    // double-submit. `setIsPending(true)` goes through React's
    // scheduler and doesn't commit the `disabled` attribute until
    // the next render (~16ms window), so a fast double-click can
    // fire two concurrent POSTs, each burning a rate-limit attempt.
    // Mutating the DOM attribute directly closes that window.
    const form = e.currentTarget;
    const submitBtn = form.querySelector<HTMLButtonElement>('button[type="submit"]');
    if (submitBtn) {
      if (submitBtn.disabled) return;
      submitBtn.disabled = true;
    }
    setError(null);
    setIsPending(true);

    const formData = new FormData(form);

    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        body: formData,
        credentials: "same-origin",
      });

      const data = await res.json().catch(() => null) as { success?: boolean; redirect?: string; sessionId?: string; error?: string } | null;

      if (res.ok && data?.success) {
        // API route sets HttpOnly cookie via Set-Cookie header
        // Full page reload to send cookie with the request
        window.location.href = data.redirect || "/admin";
        return;
      }

      setError(data?.error ?? "Login failed. Please try again.");
    } catch {
      setError("Network error. Please try again.");
    } finally {
      setIsPending(false);
      // Re-enable the button for retry after error.
      if (submitBtn) submitBtn.disabled = false;
    }
  }

  return (
    <form method="post" onSubmit={handleSubmit} className="mt-5 grid gap-4">
      <label className="grid gap-1.5 text-sm font-medium text-[color:var(--color-text-primary,#3f3f46)]">
        <span>Email</span>
        <input
          name="email"
          type="email"
          required
          autoComplete="email"
          placeholder="you@yourstore.com"
          className="rounded-xl border bg-[var(--color-background-card,#ffffff)] px-4 py-3 text-[color:var(--color-text-primary,#18181b)] placeholder:text-[color:var(--bp-fg-muted,#a1a1aa)] focus:border-[color:var(--bp-focus-onsurface,#0f766e)] focus:outline-none focus:ring-2 focus:ring-[color:var(--bp-focus-ring,rgba(20,184,166,0.2))]"
        />
      </label>
      <label className="grid gap-1.5 text-sm font-medium text-[color:var(--color-text-primary,#3f3f46)]">
        <span>Password</span>
        <input
          name="password"
          type="password"
          required={!authBypass}
          autoComplete="current-password"
          placeholder="••••••••"
          className="rounded-xl border bg-[var(--color-background-card,#ffffff)] px-4 py-3 text-[color:var(--color-text-primary,#18181b)] placeholder:text-[color:var(--bp-fg-muted,#a1a1aa)] focus:border-[color:var(--bp-focus-onsurface,#0f766e)] focus:outline-none focus:ring-2 focus:ring-[color:var(--bp-focus-ring,rgba(20,184,166,0.2))]"
        />
      </label>
      <button
        type="submit"
        disabled={isPending}
        className="mt-1 rounded-xl bg-[var(--color-accent,#0d9488)] px-5 py-3 text-sm font-semibold text-[color:var(--color-on-accent,#ffffff)] transition-colors hover:bg-[var(--bp-brandhover,#14b8a6)] disabled:opacity-50"
      >
        {isPending ? "Signing in…" : "Sign in"}
      </button>
      <Link href="/reset-password" className="justify-self-center text-sm font-medium text-[color:var(--color-text-accent,#0f766e)] hover:text-[color:var(--bp-brandhover,#14b8a6)]">
        Forgot your password?
      </Link>
      {error && (
        <p className="rounded-xl bg-[var(--bp-tone-error-bg,#fef2f2)] px-4 py-3 text-sm text-[color:var(--bp-tone-error-fg,#b91c1c)]">{error}</p>
      )}
    </form>
  );
}
