import { cookies } from "next/headers";
import { locationLabel } from "@/lib/locations/location-label";
import { redirect } from "next/navigation";
import type { Metadata } from "next";
import RegisterShell from "@/components/register/register-shell";
import { RoleLanding } from "@/components/register/role-landing";
import { RegisterSellScreen } from "@/components/register/register-sell-screen";
import { ManagerMenu } from "@/components/register/manager-menu";
import { PracticeClockInNote, PracticeEntry } from "@/components/register/practice-entry";
import { CashDrawerDesk, type AutoClosedDrawer } from "@/components/register/cash-drawer-desk";
import { StoreClockIn } from "@/components/register/store-clock-in";
import { TimezoneBootstrap } from "@/components/system/timezone-bootstrap";
import { getRegisterSession } from "@/lib/auth/session";
import { listAvailableDrawers, type OpenDrawer } from "@/lib/register/shared-drawer";
import { REGISTER_STORE_COOKIE } from "@/lib/register/store-cookie";
import { readRegisterPageData, type RegisterPageData } from "@/lib/register/register-page-data";
import { hasPermission } from "@/lib/domain/permissions";
import type { RoleKey } from "@/lib/domain/types";
import type { RegisterCompany } from "@/lib/practice/practice-company";

import { safeErr } from "@/lib/logging/safe-err";
import { sanitizeNotice } from "@/lib/utils/sanitize-notice";
import { StoreTimeZoneProvider } from "@/components/system/store-time-zone";
export const metadata: Metadata = {
  title: "Register",
  alternates: { canonical: "/register" },
};

// The register session cookies, newest + legacy name (session.ts). Presence
// with no resolvable session = the session was lost or expired — the login
// screen says so instead of rendering a bare PIN pad (WEB-4).
const REGISTER_COOKIE_NAMES = ["bupos_r", "basicuniformpos_register_session"] as const;

interface RosterStore {
  id: string;
  name: string;
  employees: { id: string; name: string; role: string }[];
}

/**
 * Fetch every active store + its register-capable roster for the no-PIN
 * "tap your name" clock-in screen (the operator chose this over PIN
 * login). The server component runs inside the Worker with direct
 * `postgres`-role DB access; there is no anon-callable surface here.
 *
 * Disclosure note: a tap-to-clock-in UX inherently shows employee display
 * names + roles per store to anyone who can reach /register (there's no
 * secret to hide behind). Names are already the abbreviated `display_name`
 * (e.g. "Chris C."). Only employees whose role carries register
 * permissions are listed, and only stores with at least one such employee.
 */
async function getStoresWithRoster(orgId: string): Promise<RosterStore[]> {
  try {
    const { getPool } = await import("@/lib/supabase-rest");
    const pool = await getPool();
    // SEC-AUDIT7-CRIT1: scoped to the ONE org the terminal was provisioned
    // for (resolved from the verified per-store token). This query used to
    // have NO org filter, so the pre-auth /register roster exposed every
    // tenant's stores + employees and enabled anonymous cross-tenant no-PIN
    // cashier clock-in. The explicit `l.organization_id = $1` filter now
    // satisfies the pool-org-filter guardrail without an escape comment.
    const { rows } = await pool.query(
      `SELECT l.id::text AS location_id,
              l.name AS location_name, l.city, l.code,
              e.id::text AS employee_id,
              COALESCE(e.display_name, e.first_name || ' ' || e.last_name) AS employee_name,
              e.role_key
         FROM locations l
         JOIN employees e
           ON e.organization_id = l.organization_id
          AND l.id = ANY(e.location_ids)
          AND e.is_active = true
        WHERE l.is_active = true
          AND l.organization_id = $1::uuid
        ORDER BY l.created_at ASC, employee_name ASC`,
      [orgId],
    );
    const { hasPermission } = await import("@/lib/domain/permissions");
    const byLoc = new Map<string, RosterStore>();
    for (const r of rows as Array<{
      location_id: string; location_name: string | null; city: string | null; code: string | null;
      employee_id: string; employee_name: string; role_key: string;
    }>) {
      const role = r.role_key as RoleKey;
      // Only list employees who can actually open a register.
      if (!hasPermission(role, "register.open") || !hasPermission(role, "register.pin_login")) continue;
      let loc = byLoc.get(r.location_id);
      if (!loc) {
        loc = { id: r.location_id, name: locationLabel({ name: r.location_name, city: r.city, code: r.code }), employees: [] };
        byLoc.set(r.location_id, loc);
      }
      loc.employees.push({ id: r.employee_id, name: r.employee_name, role: r.role_key });
    }
    // Only surface stores that have at least one register-capable employee.
    return Array.from(byLoc.values()).filter((s) => s.employees.length > 0);
  } catch (e) {
    console.error("[register/page] getStoresWithRoster failed:", safeErr(e));
    return [];
  }
}

export default async function RegisterPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  let session = null;
  try {
    session = await getRegisterSession();
  } catch (e: unknown) {
    // Session lookup failed (pool issue on edge) — treat as unauthenticated
    console.error("[register/page] getRegisterSession failed:", safeErr(e));
  }

  // WEB-4: a register cookie that no longer resolves is a lost/expired
  // session — the PIN screen must say so, never render silently (and the
  // route's error.tsx stays for genuinely broken renders, not this path).
  let sessionEnded = false;
  if (!session) {
    try {
      const jar = await cookies();
      sessionEnded = REGISTER_COOKIE_NAMES.some((name) => Boolean(jar.get(name)));
    } catch {
      // Cookie jar unavailable (static render?) — default to no notice.
    }
  }

  // Only when signed in. Signed out, the page needs just the roster below.
  let store: RegisterPageData | null = null;
  if (session) {
    try {
      store = await readRegisterPageData(session.employee.organizationId, session.location.id);
    } catch (e: unknown) {
      console.error("[register/page] readRegisterPageData failed:", safeErr(e));
      // Redirect to login instead of looping back to /register
      redirect("/register?error=Failed+to+load+store+data");
    }
    // TZ is applied via `runWithTimeZone` around the render below so it
    // stays request-scoped on Cloudflare Workers. Setting module-scope
    // state here leaked TZ across concurrent requests (R9-C-3).
  }
  // SEC-AUDIT7-CRIT1: unauthenticated visitors only get a roster if the
  // terminal presents its signed per-store token (`/register?store=<token>`),
  // and only for THAT org. No/invalid token → no roster (StoreClockIn shows
  // a "terminal not set up" notice). This is what closes the cross-tenant
  // exposure on the shared /register domain.
  // The link's token wins; otherwise use the one this browser last clocked in
  // with, so the names come back after a cashier signs out.
  let storeToken = typeof params.store === "string" ? params.store : "";
  if (!session && !storeToken) {
    storeToken = (await cookies()).get(REGISTER_STORE_COOKIE)?.value ?? "";
  }
  let tokenOrgId: string | null = null;
  if (!session && storeToken) {
    try {
      const { verifyRegisterStoreToken } = await import("@/lib/auth/device-cookie");
      tokenOrgId = await verifyRegisterStoreToken(storeToken);
    } catch (e: unknown) {
      console.error("[register/page] store-token verify failed:", safeErr(e));
    }
  }
  // On a device that was never set up, someone signed in to the back office who
  // could copy that link anyway gets their own company's, instead of a dead end.
  if (!session && !tokenOrgId) {
    try {
      const { getAdminSession } = await import("@/lib/auth/session");
      const admin = await getAdminSession();
      if (admin && hasPermission(admin.employee.roleKey, "employee.manage")) {
        const { signRegisterStoreToken } = await import("@/lib/auth/device-cookie");
        storeToken = await signRegisterStoreToken(admin.employee.organizationId);
        tokenOrgId = admin.employee.organizationId;
      }
    } catch (e: unknown) {
      console.error("[register/page] back office session lookup failed:", safeErr(e));
    }
  }
  const stores: RosterStore[] = session || !tokenOrgId ? [] : await getStoresWithRoster(tokenOrgId);
  const validStoreToken = tokenOrgId ? storeToken : "";

  // Practice mode is a separate company (migration 097). Logged out, the store
  // link says which company this is; a real one may offer a way into practice.
  let linkCompany: RegisterCompany | null = null;
  let practiceToken = "";
  if (tokenOrgId) {
    try {
      const { getRegisterCompany } = await import("@/lib/practice/practice-company");
      linkCompany = await getRegisterCompany(tokenOrgId);
      if (linkCompany?.practiceOrgId) {
        const { signRegisterStoreToken } = await import("@/lib/auth/device-cookie");
        practiceToken = await signRegisterStoreToken(linkCompany.practiceOrgId);
      }
    } catch (e: unknown) {
      // Clocking in to the real store must still work without practice.
      console.error("[register/page] practice lookup failed:", safeErr(e));
    }
  }
  const practice = session ? store?.organization.isPractice === true : linkCompany?.isPractice === true;

  const usesDrawer = session !== null && hasPermission(session.employee.roleKey, "register.open");
  let availableDrawers: OpenDrawer[] = [];
  if (session && usesDrawer && !session.activeShift && process.env.USE_POSTGRES) {
    try {
      const { orgQuery } = await import("@/lib/supabase-rest");
      const orgId = session.employee.organizationId;
      availableDrawers = await listAvailableDrawers(
        { query: (sql, args) => orgQuery(orgId, sql, args) },
        {
          organizationId: orgId,
          locationId: session.location.id,
          registerSessionId: session.registerSession.id,
          deviceId: session.registerSession.deviceId,
        },
      );
    } catch (e: unknown) {
      // The starting-cash form still works, and the server checks again.
      console.error("[register/page] listAvailableDrawers failed:", safeErr(e));
    }
  }

  // Signing in just closed the drawer this person left behind. The link only
  // names it; what the message says comes from the drawer itself.
  let autoClosed: AutoClosedDrawer | null = null;
  if (session && usesDrawer && process.env.USE_POSTGRES && typeof params.closed === "string" && /^[0-9a-f-]{36}$/i.test(params.closed)) {
    try {
      const { orgQuery } = await import("@/lib/supabase-rest");
      const { rows } = await orgQuery(
        session.employee.organizationId,
        `SELECT s.opened_at, s.closing_expected_cash, l.name AS location_name
           FROM shifts s
           LEFT JOIN locations l ON l.id = s.location_id AND l.organization_id = $2
          WHERE s.id::text = $1 AND s.organization_id = $2 AND s.employee_id = $3
            AND s.status = 'closed' AND s.closing_declared_cash IS NULL`,
        [params.closed, session.employee.organizationId, session.employee.id],
      );
      if (rows[0]) {
        autoClosed = {
          openedAt: new Date(rows[0].opened_at as string).toISOString(),
          expectedCash: Number(rows[0].closing_expected_cash) || 0,
          locationName: (rows[0].location_name as string | null) ?? null,
        };
      }
    } catch (e: unknown) {
      console.error("[register/page] loading the closed drawer failed:", safeErr(e));
    }
  }

  // R44-FE2: sanitize URL-param content — see lib/utils/sanitize-notice.
  const notice = sanitizeNotice(params.notice) ?? undefined;
  const error = sanitizeNotice(params.error) ?? undefined;

  const orgTz = store?.organization?.timezone || "UTC";
  const { runWithTimeZone } = await import("@/lib/format");

  return runWithTimeZone(orgTz, () => (
    <StoreTimeZoneProvider timeZone={orgTz}>
    <RegisterShell
      sessionKey={session?.session.id}
      probeForce={params.probe_force === "1"}
      managerSlot={session ? <ManagerMenu roleKey={session.employee.roleKey} /> : undefined}
      storeName={store?.organization.name}
      practice={practice}
      cashier={
        session
          ? {
              name: `${session.employee.firstName} ${session.employee.lastName}`.trim(),
              roleKey: session.employee.roleKey,
              locationName: session.location.name,
              drawer: usesDrawer,
              shift: session.activeShift
                ? { openedAt: session.activeShift.openedAt, openingFloat: session.activeShift.openingFloat }
                : null,
            }
          : undefined
      }
    >
      {/*
        Sets the CLIENT default timezone to the org's value DURING render so
        the very first client render (hydration) formats dates the same way
        the server did inside runWithTimeZone(orgTz). Must sit above the
        clock/landing — without this the client fell back to the hardcoded
        LA default (format.ts `_clientTz`), causing a React #418 hydration
        mismatch when the org TZ ≠ America/Los_Angeles.
      */}
      <TimezoneBootstrap timezone={orgTz} />
      {session && usesDrawer ? (
        <CashDrawerDesk
          key={session.session.id}
          employeeId={session.employee.id}
          employeeName={session.employee.displayName}
          organizationId={session.employee.organizationId}
          locationId={session.location.id}
          canCloseWithoutCount={hasPermission(session.employee.roleKey, "approval.cash_payout")}
          activeShift={
            session.activeShift
              ? {
                  id: session.activeShift.id,
                  openedAt: session.activeShift.openedAt,
                  openingFloat: session.activeShift.openingFloat,
                }
              : null
          }
          availableDrawers={availableDrawers}
          autoClosed={autoClosed}
          timeZone={orgTz}
          error={error}
        />
      ) : null}
      {session ? (
        <RoleLanding
          context={session}
          tz={orgTz}
          sell={
            session && store && hasPermission(session.employee.roleKey, "register.open") ? (
              // The items are not here: the browser loads them itself, because
              // a full product list is too large to render with the page.
              <RegisterSellScreen
                key={session.location.id}
                renderedAt={new Date().toISOString()}
                categories={store.categories}
                customers={store.customers}
                bundles={store.bundles ?? []}
                transactionEvents={[]}
                transactionTenders={[]}
                employee={session.employee}
                location={session.location}
                registerSession={session.registerSession}
                activeShift={session.activeShift}
                registerConfig={store.registerConfiguration}
                giftCards={[]}
                promoCodes={store.promoCodes}
                scheduledDiscounts={store.scheduledDiscounts}
                timeZone={store.organization.timezone}
                storeName={store.organization.name}
                receiptHeader={store.organization.receiptHeader}
                receiptFooter={store.organization.receiptFooter}
                customerDisplay={{
                  displayName: store.organization.customerDisplayDisplayName,
                  welcomeText: store.organization.customerDisplayWelcomeText,
                  idleMessage: store.organization.customerDisplayIdleMessage,
                }}
                commitNotice={error}
                practice={practice}
              />
            ) : undefined
          }
        />
      ) : (
        <div className="register-login-slot">
          <section className="register-login-card">
            {practice ? <PracticeClockInNote retired={linkCompany?.isActive === false} /> : null}
            {practice && linkCompany?.isActive === false ? null : (
              <StoreClockIn stores={stores} storeToken={validStoreToken} />
            )}
            {practiceToken ? <PracticeEntry practiceToken={practiceToken} storeToken={validStoreToken} /> : null}
            {sessionEnded ? (
              <p className="register-login-note" role="status" data-testid="session-ended-notice">
                Your register session ended. Enter your name to sign in again.
              </p>
            ) : null}
            {notice ? <p className="register-login-note register-login-note--ok" data-testid="param-notice">{notice}</p> : null}
            {error ? <p className="register-login-note register-login-note--err" data-testid="param-error">{error}</p> : null}
          </section>
        </div>
      )}
    </RegisterShell>
    </StoreTimeZoneProvider>
  ));
}
