import { AppNav } from "@/components/layout/app-nav";
import { AdminConsole } from "@/components/admin/admin-console";
import { PageShell } from "@/components/ui/page-shell";
import { getAdminSession } from "@/lib/auth/session";
import { readGiftCardLedger, readLayawayLedger, readStoreCreditLedger } from "@/lib/admin/customer-ledgers";
import { readWorkedTime } from "@/lib/admin/worked-time-ledger";
import { readScheduledDiscountList } from "@/lib/register/scheduled-discount-service";
import { readStoreOverview } from "@/lib/persistence/store";
import { redirect } from "next/navigation";
import type { Metadata } from "next";
import { sanitizeNotice } from "@/lib/utils/sanitize-notice";

export const metadata: Metadata = {
  title: "Admin Overview",
  description: "Overview of your BasicUniformPOS store: sales, inventory alerts, and key metrics.",
};

export default async function AdminPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const session = await getAdminSession();

  if (!session) {
    redirect("/?error=Please+sign+in+to+continue");
  }

  let store, giftCards, layaways, storeCredit, workedTime, scheduledDiscounts;
  try {
    const orgId = session.employee.organizationId;
    const overview = readStoreOverview(orgId);
    [store, giftCards, layaways, storeCredit, workedTime, scheduledDiscounts] = await Promise.all([
      overview, readGiftCardLedger(orgId), readLayawayLedger(orgId), readStoreCreditLedger(orgId),
      overview.then((o) => readWorkedTime(orgId, o.organization?.timezone || "UTC")),
      readScheduledDiscountList(orgId),
    ]);
  } catch (e: unknown) {
    // R45-M: never embed raw `err.message` in the redirect URL. pg
    // errors carry DETAIL fragments / bound-param values / SQL
    // identifiers that render verbatim in the target page's banner
    // (encodeURIComponent preserves content). Log via safeErr for
    // ops-side diagnosis; show a static string to the user.
    const { safeErr } = await import("@/lib/logging/safe-err");
    console.error("[admin/page] readStore failed:", safeErr(e));
    redirect(`/?error=Store+load+failed`);
  }
  // The previous implementation called a module-scope `setDefaultTimeZone`,
  // which corrupted TZ state across concurrent Cloudflare Worker requests
  // (R9-C-3). Timezone is now carried by a request-scoped AsyncLocalStorage;
  // we wrap the render in `runWithTimeZone` below so every formatter call
  // inside the tree sees the correct TZ without leaking to other tenants.
  // The <TimezoneBootstrap> client component covers the client-side
  // hydration path for the remaining interactive re-renders.
  const orgTz = store?.organization?.timezone || "UTC";
  // R44-FE2: sanitize URL-param content — see lib/utils/sanitize-notice.
  const notice = sanitizeNotice(params.notice) ?? undefined;
  const error = sanitizeNotice(params.error) ?? undefined;

  // Ensure all arrays exist — RPC may omit empty collections or connection drops
  // can produce partial store data. Guard every array field.
  const safeStore = Object.assign({
    locations: [], employees: [], categories: [], customers: [], modifierGroups: [], modifiers: [],
    authCredentials: [], sessions: [], shifts: [], registerSessions: [],
    payInOuts: [], promoCodes: [], roles: [],
    inventoryAdjustments: [], transactionEventPlaceholders: [],
    transactionTenderPlaceholders: [], transactionExceptionPlaceholders: [],
    storeCreditLedger: [],
    behaviorFlags: [],
    stock: [], stockAlerts: [],
    timeClockEntries: [], promoRedemptions: [], bundles: [],
    suppliers: [], purchaseOrders: [], registers: [], recountSchedules: [],
  }, store);

  const { runWithTimeZone } = await import("@/lib/format");
  // Defensive: if `safeStore.organization` is somehow undefined here
  // (theoretically `readStore` throws when org is missing — line 198
  // of postgres-read-store.ts — and we redirect on throw, so this
  // shouldn't happen), fall back to a static title rather than
  // letting `safeStore.organization.name` throw and trip the admin
  // error boundary. Three sections of admin-console.tsx (Settings
  // most clearly) deref `store.organization.X` without optional
  // chaining; same defensive pattern is applied there.
  const orgTitle = safeStore.organization?.name ?? "Admin";
  return runWithTimeZone(orgTz, () => (
    <PageShell
      eyebrow="Admin"
      title={orgTitle}
      description="Manage your store's catalog, inventory, employees, and settings."
    >
      <AppNav />
      <AdminConsole
        store={safeStore}
        giftCards={giftCards}
        layaways={layaways}
        storeCredit={storeCredit}
        workedTime={workedTime}
        scheduledDiscounts={scheduledDiscounts}
        adminName={session.employee.displayName}
        adminRole={session.employee.roleKey}
        notice={notice}
        error={error}
      />
    </PageShell>
  ));
}
