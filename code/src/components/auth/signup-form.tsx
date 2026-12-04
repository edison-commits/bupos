"use client";

import { useActionState } from "react";
import { signupAction } from "@/app/actions/auth";

export function SignupForm() {
  const [state, formAction, isPending] = useActionState(signupAction, null);

  return (
    <form
      action={formAction}
      className="grid gap-4"
      onSubmit={(e) => {
        // R45-M: synchronous double-submit guard. `isPending` is a
        // React state update that commits on the next render (~16ms
        // window), so a fast double-tap can fire two concurrent
        // signupAction invocations — each paying rate-limit ticks and
        // attempting a second verification-email send. Mirror the
        // login-form pattern: mutate the submit button's disabled
        // attribute synchronously in the event handler.
        const btn = e.currentTarget.querySelector<HTMLButtonElement>('button[type="submit"]');
        if (btn) {
          if (btn.disabled) { e.preventDefault(); return; }
          btn.disabled = true;
        }
      }}
    >
      <label className="grid gap-1.5 text-sm font-medium text-[color:var(--color-text-primary,#3f3f46)]">
        <span>Store name</span>
        <input
          name="storeName"
          type="text"
          required
          placeholder="Basic Uniform"
          className="rounded-xl border bg-[var(--color-background-card,#ffffff)] px-4 py-3 text-[color:var(--color-text-primary,#18181b)] placeholder:text-[color:var(--bp-fg-muted,#a1a1aa)] focus:border-[color:var(--bp-focus-onsurface,#0f766e)] focus:outline-none focus:ring-2 focus:ring-[color:var(--bp-focus-ring,rgba(20,184,166,0.2))]"
        />
      </label>

      <div className="grid grid-cols-2 gap-3">
        <label className="grid gap-1.5 text-sm font-medium text-[color:var(--color-text-primary,#3f3f46)]">
          <span>First name</span>
          <input
            name="firstName"
            type="text"
            required
            placeholder="John"
            className="rounded-xl border bg-[var(--color-background-card,#ffffff)] px-4 py-3 text-[color:var(--color-text-primary,#18181b)] placeholder:text-[color:var(--bp-fg-muted,#a1a1aa)] focus:border-[color:var(--bp-focus-onsurface,#0f766e)] focus:outline-none focus:ring-2 focus:ring-[color:var(--bp-focus-ring,rgba(20,184,166,0.2))]"
          />
        </label>
        <label className="grid gap-1.5 text-sm font-medium text-[color:var(--color-text-primary,#3f3f46)]">
          <span>Last name</span>
          <input
            name="lastName"
            type="text"
            required
            placeholder="Doe"
            className="rounded-xl border bg-[var(--color-background-card,#ffffff)] px-4 py-3 text-[color:var(--color-text-primary,#18181b)] placeholder:text-[color:var(--bp-fg-muted,#a1a1aa)] focus:border-[color:var(--bp-focus-onsurface,#0f766e)] focus:outline-none focus:ring-2 focus:ring-[color:var(--bp-focus-ring,rgba(20,184,166,0.2))]"
          />
        </label>
      </div>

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
          required
          minLength={12}
          autoComplete="new-password"
          placeholder="At least 12 characters"
          className="rounded-xl border bg-[var(--color-background-card,#ffffff)] px-4 py-3 text-[color:var(--color-text-primary,#18181b)] placeholder:text-[color:var(--bp-fg-muted,#a1a1aa)] focus:border-[color:var(--bp-focus-onsurface,#0f766e)] focus:outline-none focus:ring-2 focus:ring-[color:var(--bp-focus-ring,rgba(20,184,166,0.2))]"
        />
      </label>

      <button
        type="submit"
        disabled={isPending}
        className="mt-1 rounded-xl bg-[var(--color-accent,#0d9488)] px-5 py-3 text-sm font-semibold text-[color:var(--color-on-accent,#ffffff)] transition-colors hover:bg-[var(--bp-brandhover,#14b8a6)] disabled:opacity-50"
      >
        {isPending ? "Creating store…" : "Create store"}
      </button>

      {state?.error && (
        <p className="rounded-xl bg-[var(--bp-tone-error-bg,#fef2f2)] px-4 py-3 text-sm text-[color:var(--bp-tone-error-fg,#b91c1c)]">{state.error}</p>
      )}
    </form>
  );
}
