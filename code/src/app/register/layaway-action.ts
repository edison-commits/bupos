"use server";

import { revalidatePath } from "next/cache";
import { requireRegisterPermission } from "@/lib/authz";
import type { Cart } from "@/lib/cart/types";
import { invalidateInventoryCache } from "@/lib/cache/inventory-cache";
import { readRegisterConfigWith, type RegisterConfig } from "@/lib/config/register-config";
import { logActionError, mintActionReqId } from "@/lib/logging/action-log";
import { invalidateStoreCache } from "@/lib/persistence/postgres-read-store";
import {
  collectLayaway,
  listOpenLayaways,
  payLayaway,
  startLayaway,
  type LayawayActor,
  type LayawayResult,
  type LayawaySummary,
} from "@/lib/register/layaway-service";
import { RegisterPaymentError, type DbClient, type RegisterPaymentTender } from "@/lib/register/register-payments";
import { orgTx } from "@/lib/supabase-rest";

/**
 * Layaways at the register. The rules live in lib/register/layaway-service;
 * these wrap one of them in a transaction and turn a refusal into a message.
 */

export type LayawayActionResult<T> = ({ ok: true } & T) | { ok: false; error: string };

type Context = Awaited<ReturnType<typeof requireRegisterPermission>>;

async function run<T>(
  action: string,
  work: (client: DbClient, actor: LayawayActor, context: Context, config: RegisterConfig) => Promise<T>,
): Promise<LayawayActionResult<T>> {
  const context = await requireRegisterPermission("register.open");
  if (!process.env.USE_POSTGRES) return { ok: false, error: "Layaways need the store database." };
  if (!context.activeShift) return { ok: false, error: "Open the cash drawer first." };
  const organizationId = context.employee.organizationId;
  const client = await orgTx(organizationId);
  let result: T;
  try {
    const actor: LayawayActor = {
      organizationId,
      locationId: context.location.id,
      employeeId: context.employee.id,
      shiftId: context.activeShift.id,
      registerSessionId: context.registerSession.id,
    };
    result = await work(client, actor, context, await readRegisterConfigWith(client, organizationId));
    await client.query("COMMIT");
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    if (e instanceof RegisterPaymentError) return { ok: false, error: e.message };
    logActionError({ action, reqId: mintActionReqId(), orgId: organizationId, employeeId: context.employee.id }, e);
    // Every write carries a key, so trying again can't take the money twice.
    return { ok: false, error: "Something went wrong and nothing was saved. Try again." };
  } finally {
    client.release();
  }
  invalidateInventoryCache(organizationId);
  invalidateStoreCache(organizationId);
  revalidatePath("/register");
  return { ok: true, ...result };
}

export async function startLayawayAction(input: {
  cart: Cart;
  deposit: number;
  tenderType: RegisterPaymentTender;
  cardReference?: string;
  dueDate?: string;
  notes?: string;
  itemsInHand?: boolean;
}): Promise<LayawayActionResult<LayawayResult>> {
  return run("layaway_start", (client, actor, context, config) =>
    startLayaway(client, actor, {
      ...input,
      taxRate: context.location.taxRate ?? 0,
      thresholds: config.approvalThresholds,
      // One cart becomes one layaway, however many times the button is pressed.
      idempotencyKey: `cart:${input.cart.id}`,
    }),
  );
}

export async function payLayawayAction(input: {
  layawayId: string;
  amount: number;
  tenderType: RegisterPaymentTender;
  cardReference?: string;
  idempotencyKey: string;
}): Promise<LayawayActionResult<LayawayResult>> {
  return run("layaway_payment", (client, actor) => payLayaway(client, actor, input));
}

export async function collectLayawayAction(
  layawayId: string,
): Promise<LayawayActionResult<{ transactionId: string; duplicate: boolean }>> {
  return run("layaway_collect", (client, actor, _context, config) =>
    collectLayaway(client, actor, layawayId, config.loyalty),
  );
}

export async function listLayawaysAction(): Promise<LayawayActionResult<{ layaways: LayawaySummary[] }>> {
  const context = await requireRegisterPermission("register.open");
  if (!process.env.USE_POSTGRES) return { ok: true, layaways: [] };
  const organizationId = context.employee.organizationId;
  const client = await orgTx(organizationId);
  try {
    const layaways = await listOpenLayaways(client, organizationId, context.location.id);
    await client.query("COMMIT");
    return { ok: true, layaways };
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    logActionError({ action: "layaway_list", reqId: mintActionReqId(), orgId: organizationId }, e);
    return { ok: false, error: "Could not load the layaways. Try again." };
  } finally {
    client.release();
  }
}
