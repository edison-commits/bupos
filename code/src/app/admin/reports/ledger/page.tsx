import { requireAdminPermission } from "@/lib/authz";
import { ledgerLocations, ledgerOrgToday } from "@/lib/reports/ledger";
import type { Metadata } from "next";
import LedgerReportsClient from "./ledger-client";

export const metadata: Metadata = {
  title: "Ledger reports",
};

/**
 * WEB-10 (t_9606e4b5) — the back-office ledger: WPF-parity range reports
 * (DAY / HOUR / ITEM / TENDER / ADJUSTMENTS) + the drawer reconciliation Z,
 * role-gated owner/manager per the phase plan (`reports.export` — the ADR-0001
 * §4 permission that is exactly owner+manager; cashier has neither it nor
 * audit-class report access). The guard redirects, so the page never renders
 * for a cashier or an anonymous session.
 */
export default async function LedgerReportsPage() {
  const { session } = await requireAdminPermission("reports.export");
  const orgId = session.organizationId;
    const [locations, today] = await Promise.all([ledgerLocations(orgId), ledgerOrgToday(orgId)]);
  return <LedgerReportsClient locations={locations} today={today} />;
}
