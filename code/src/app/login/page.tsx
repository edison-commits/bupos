import { LoginForm } from "@/components/auth/login-form";
// AUTH-1 2026-12-15: server-derived BP_AUTH_BYPASS flag for the client form
// (env is read HERE, server-side only — never in the client bundle).
import { isAuthBypass } from "@/lib/auth/bypass";
import { AuthBypassProvider } from "@/components/auth/auth-bypass-context";
import Link from "next/link";
import { getAdminSession } from "@/lib/auth/session";
import { hasSiteAccess } from "@/lib/auth/site-access-server";
import { redirect } from "next/navigation";
import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Sign In",
  description: "Sign in to your BasicUniformPOS account to manage your store.",
  alternates: { canonical: "/login" },
};

export default async function LoginPage() {
  // If already logged in, go straight to admin
  const session = await getAdminSession();
  if (session) {
    redirect("/admin");
  }
  // This device already entered the shared access code, so there is no form to fill in.
  if (await hasSiteAccess()) redirect("/unlock");

  return (
    <div className="flex min-h-screen flex-col items-center justify-center px-4" style={{ background: "var(--color-background-body, var(--surface-app))" }}>
      <div className="w-full max-w-md">
        {/* Logo / brand */}
        <div className="mb-8 text-center">
          <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-[var(--color-accent,#0d9488)] text-[color:var(--color-on-accent,#ffffff)]">
            <svg className="h-7 w-7" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <rect x="2" y="3" width="20" height="14" rx="2" ry="2" />
              <line x1="8" y1="21" x2="16" y2="21" />
              <line x1="12" y1="17" x2="12" y2="21" />
            </svg>
          </div>
          <h1 className="text-2xl font-bold tracking-tight" style={{ color: "var(--text-primary)" }}>BasicUniformPOS</h1>
          <p className="mt-1 text-sm" style={{ color: "var(--text-secondary)" }}>Web-first retail POS for your store</p>
        </div>

        {/* Login card */}
        <div className="rounded-2xl border p-6 shadow-sm" style={{ background: "var(--surface-panel)", borderColor: "var(--border-subtle)" }}>
          <h2 className="text-lg font-semibold" style={{ color: "var(--text-primary)" }}>Sign in</h2>
          <p className="mt-1 text-sm" style={{ color: "var(--text-secondary)" }}>Enter your admin credentials to continue.</p>

          {/* AUTH-1 2026-12-15: bypass flag threaded from the server (remove on restore). */}
          <AuthBypassProvider bypass={isAuthBypass()}>
            <LoginForm />
          </AuthBypassProvider>
        </div>

        {/* Signup CTA */}
        <p className="mt-6 text-center text-sm" style={{ color: "var(--text-secondary)" }}>
          Don&apos;t have an account?{" "}
          <Link href="/signup" className="font-medium text-[color:var(--color-text-accent,#0f766e)] hover:text-[color:var(--bp-brandhover,#14b8a6)]">
            Create your store
          </Link>
        </p>
      </div>
    </div>
  );
}
