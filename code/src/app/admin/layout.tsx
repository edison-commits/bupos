/**
 * /admin/layout.tsx
 *
 * Auth gate for ALL /admin/* routes.
 * Checks for an active admin session; if absent, redirects to login.
 *
 * NOTE: /admin/page.tsx retains its own session check as a belt-and-suspenders
 * measure for direct navigation to the root /admin route.
 */
import { getAdminSession } from "@/lib/auth/session";
import { redirect } from "next/navigation";
import type { Metadata } from "next";
import { AdminShell } from "@/components/layout/admin-shell";
// AUTH-1 2026-12-15: server-derived BP_AUTH_BYPASS flag for admin client surfaces
// (password-gate step-up prompts). Env read HERE, server-side only.
import { hasSiteAccess, skipsStaffSecrets } from "@/lib/auth/site-access-server";
import { AuthBypassProvider } from "@/components/auth/auth-bypass-context";
import { StoreTimeZoneProvider } from "@/components/system/store-time-zone";

export const metadata: Metadata = {
  title: {
    template: "%s | BasicUniformPOS Admin",
    default: "Admin | BasicUniformPOS",
  },
  description: "BasicUniformPOS admin console: manage products, inventory, employees, sales, and store settings.",
};

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const session = await getAdminSession();
  if (!session) {
    if (await hasSiteAccess()) redirect("/unlock");
    redirect("/?error=Please+sign+in+to+access+admin");
  }
  return (
    <AdminShell
      adminName={session.employee.displayName}
      adminRole={session.employee.roleKey}
    >
      {/* AUTH-1 2026-12-15: bypass flag threaded from the server (remove on restore). */}
      <AuthBypassProvider bypass={await skipsStaffSecrets()}>
        <StoreTimeZoneProvider timeZone={session.timeZone}>{children}</StoreTimeZoneProvider>
      </AuthBypassProvider>
    </AdminShell>
  );
}
