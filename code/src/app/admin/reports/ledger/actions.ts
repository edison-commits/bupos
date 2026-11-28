"use server";

import { requireAdminPermission } from "@/lib/authz";
import { safeErr } from "@/lib/logging/safe-err";
import { ledgerReport, type LedgerReport } from "@/lib/reports/ledger";

export interface LedgerActionResult {
  ok: boolean;
  report?: LedgerReport;
  error?: string;
}

/**
 * WEB-10: load one ledger report window. The guard re-derives role + org
 * server-side on every call (ADR-0001 — the browser is never trusted with
 * role or tenancy): `reports.export` is exactly owner+manager, the plan's
 * "role-gated owner/manager" surface; a cashier's call redirects.
 */
export async function loadLedgerAction(input: {
  locationId: string;
  fromDay: string;
  toDay: string;
}): Promise<LedgerActionResult> {
  const { session } = await requireAdminPermission("reports.export");
  try {
    const report = await ledgerReport({
      orgId: session.organizationId,
      locationId: input.locationId,
      fromDay: input.fromDay,
      toDay: input.toDay,
    });
    return { ok: true, report };
  } catch (e) {
    const safe = safeErr(e);
    const message = typeof safe.message === "string" ? safe.message : "The report could not be loaded.";
    return { ok: false, error: message };
  }
}
