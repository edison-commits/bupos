"use server";

import { requireRegisterPermission } from "@/lib/authz";
import { checkRateLimit } from "@/lib/auth/rate-limit";
import { logActionError, mintActionReqId } from "@/lib/logging/action-log";
import { invalidateStoreCache } from "@/lib/persistence/postgres-read-store";
import { sellGiftCard } from "@/lib/register/gift-card-service";
import { RegisterPaymentError, type RegisterPaymentTender } from "@/lib/register/register-payments";
import { orgTx } from "@/lib/supabase-rest";

export type SellGiftCardResult =
  | { ok: true; giftCardId: string; code: string; amount: number; duplicate: boolean }
  | { ok: false; error: string };

export async function sellGiftCardAction(input: {
  code: string;
  amount: number;
  tenderType: RegisterPaymentTender;
  cardReference?: string;
  customerId?: string;
  idempotencyKey: string;
}): Promise<SellGiftCardResult> {
  const context = await requireRegisterPermission("register.open");
  if (!process.env.USE_POSTGRES) return { ok: false, error: "Gift cards need the store database." };
  if (!context.activeShift) return { ok: false, error: "Open the cash drawer first." };
  const limit = checkRateLimit(`gift-card-sale:${context.employee.id}`, { windowMs: 600_000, maxAttempts: 30 });
  if (!limit.allowed) return { ok: false, error: "Too many gift cards in a row. Wait a few minutes, then try again." };

  const organizationId = context.employee.organizationId;
  const client = await orgTx(organizationId);
  try {
    const result = await sellGiftCard(client, {
      ...input,
      organizationId,
      locationId: context.location.id,
      shiftId: context.activeShift.id,
      employeeId: context.employee.id,
    });
    await client.query("COMMIT");
    invalidateStoreCache(organizationId);
    return { ok: true, ...result };
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    if (e instanceof RegisterPaymentError) return { ok: false, error: e.message };
    logActionError({ action: "gift_card_sale", reqId: mintActionReqId(), orgId: organizationId, employeeId: context.employee.id }, e);
    return { ok: false, error: "Something went wrong and nothing was saved. Try again." };
  } finally {
    client.release();
  }
}
