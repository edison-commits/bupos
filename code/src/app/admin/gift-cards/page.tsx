import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { PageShell } from "@/components/ui/page-shell";
import { TimezoneBootstrap } from "@/components/system/timezone-bootstrap";
import { getAdminSession } from "@/lib/auth/session";
import { readGiftCardLedger } from "@/lib/admin/customer-ledgers";
import { readStoreOverview } from "@/lib/persistence/store";
import { GiftCardManager } from "@/components/admin/gift-card-manager";

export const metadata: Metadata = {
  title: "Gift Cards",
  description: "Activate, reload, and manage gift card balances.",
};

export default async function GiftCardsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await getAdminSession();
  if (!session) redirect("/?error=Please+sign+in+to+continue");

  const { q } = await searchParams;
  const search = typeof q === "string" ? q : "";

  let store, ledger;
  try {
    [store, ledger] = await Promise.all([
      readStoreOverview(session.employee.organizationId),
      readGiftCardLedger(session.employee.organizationId, search),
    ]);
  } catch (e: unknown) {
    const { safeErr } = await import("@/lib/logging/safe-err");
    console.error("[admin/gift-cards] readStore failed:", safeErr(e));
    redirect("/?error=Store+load+failed");
  }

  const { runWithTimeZone } = await import("@/lib/format");
  const timeZone = store.organization?.timezone || "UTC";
  return runWithTimeZone(timeZone, () => (
    <PageShell
      eyebrow="Customers"
      title="Gift cards"
      description="Activate, reload, and manage gift card balances."
    >
      <TimezoneBootstrap timezone={store.organization?.timezone} />
      <GiftCardManager ledger={ledger} customers={store.customers} timeZone={timeZone} />
    </PageShell>
  ));
}
