import Link from "next/link";
import type { Metadata } from "next";
import { ResetPasswordForm } from "@/components/auth/reset-password-form";

// Public on purpose: this is where the emailed reset link lands, so it must not
// sit under /admin, whose layout sends signed-out visitors away.
export const metadata: Metadata = {
  title: "Reset Your Password",
  description: "Choose a new password for your BasicUniformPOS account.",
  robots: { index: false, follow: false },
};

export default function ResetPasswordPage() {
  return (
    <div className="flex min-h-screen flex-col items-center justify-center px-4 py-8" style={{ background: "var(--color-background-body, var(--surface-app))" }}>
      <div className="w-full max-w-md">
        <h1 className="mb-6 text-center text-2xl font-bold tracking-tight" style={{ color: "var(--text-primary)" }}>BasicUniformPOS</h1>
        <div className="rounded-2xl border p-6 shadow-sm" style={{ background: "var(--surface-panel)", borderColor: "var(--border-subtle)" }}>
          <ResetPasswordForm />
        </div>
        <p className="mt-6 text-center text-sm">
          <Link href="/login" className="font-medium text-[color:var(--color-text-accent,#0f766e)] hover:text-[color:var(--bp-brandhover,#14b8a6)]">
            Back to sign in
          </Link>
        </p>
      </div>
    </div>
  );
}
