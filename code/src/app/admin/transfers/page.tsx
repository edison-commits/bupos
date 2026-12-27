import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { PageShell } from "@/components/ui/page-shell";
import { TimezoneBootstrap } from "@/components/system/timezone-bootstrap";
import { getAdminSession } from "@/lib/auth/session";
import { locationsVisibleTo, readTransferList } from "@/lib/inventory/back-office-lists";
import { readStoreOverview } from "@/lib/persistence/store";
import { TransferManager } from "@/components/admin/transfer-manager";

export const metadata: Metadata = {
  title: "Transfers",
  description: "Move inventory between store locations.",
};

export default async function TransfersPage() {
  const session = await getAdminSession();
  if (!session) redirect("/?error=Please+sign+in+to+continue");

  let store, transfers;
  try {
    [store, transfers] = await Promise.all([
      readStoreOverview(session.employee.organizationId),
      readTransferList(session.employee.organizationId, locationsVisibleTo(session.employee)),
    ]);
  } catch (e: unknown) {
    const { safeErr } = await import("@/lib/logging/safe-err");
    console.error("[admin/transfers] load failed:", safeErr(e));
    redirect("/?error=Store+load+failed");
  }

  const { runWithTimeZone } = await import("@/lib/format");
  return runWithTimeZone(store.organization?.timezone || "UTC", () => (
    <PageShell
      eyebrow="Catalog"
      title="Inter-store transfers"
      description="Move inventory between locations with in-transit tracking."
    >
      <TimezoneBootstrap timezone={store.organization?.timezone} />
      <TransferManager
        transfers={transfers}
        locations={store.locations}
        employees={store.employees}
      />
    </PageShell>
  ));
}
