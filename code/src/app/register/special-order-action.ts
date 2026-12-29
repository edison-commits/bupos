"use server";

import { revalidatePath } from "next/cache";
import { requireRegisterPermission } from "@/lib/authz";
import { invalidateInventoryCache } from "@/lib/cache/inventory-cache";
import { readRegisterConfigWith, type RegisterConfig } from "@/lib/config/register-config";
import { hasPermission } from "@/lib/domain/permissions";
import { logActionError, mintActionReqId } from "@/lib/logging/action-log";
import { invalidateStoreCache } from "@/lib/persistence/postgres-read-store";
import { RegisterPaymentError, type DbClient } from "@/lib/register/register-payments";
import {
  advanceSpecialOrder,
  cancelSpecialOrder,
  listOpenSpecialOrders,
  pickUpSpecialOrder,
  startSpecialOrder,
  type SpecialOrderActor,
  type SpecialOrderSummary,
  type StartSpecialOrderInput,
} from "@/lib/register/special-order-service";
import { orgTx } from "@/lib/supabase-rest";
import { RETURN_UUID_RE } from "./return-shared";

/**
 * Special orders at the register. The rules live in
 * lib/register/special-order-service; these wrap one of them in a transaction
 * and turn a refusal into a message.
 */

export type SpecialOrderActionResult<T> = ({ ok: true } & T) | { ok: false; error: string };

type Context = Awaited<ReturnType<typeof requireRegisterPermission>>;

async function run<T>(
  action: string,
  ids: string[],
  work: (client: DbClient, actor: SpecialOrderActor, context: Context, config: RegisterConfig) => Promise<T>,
): Promise<SpecialOrderActionResult<T>> {
  const context = await requireRegisterPermission("register.open");
  if (!process.env.USE_POSTGRES) return { ok: false, error: "Special orders need the store database." };
  if (!context.activeShift) return { ok: false, error: "Open the cash drawer first." };
  if (ids.some((id) => !RETURN_UUID_RE.test(String(id)))) {
    return { ok: false, error: "The order could not be identified. Reload the register and try again." };
  }
  const organizationId = context.employee.organizationId;
  const client = await orgTx(organizationId);
  let result: T;
  try {
    const actor: SpecialOrderActor = {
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

export async function startSpecialOrderAction(input: Omit<StartSpecialOrderInput, "taxRate">) {
  const lines = Array.isArray(input.lines) ? input.lines : [];
  return run(
    "special_order_start",
    [input.intentId, input.customerId, ...lines.map((l) => l.productVariantId)],
    (client, actor, context) => startSpecialOrder(client, actor, { ...input, lines, taxRate: context.location.taxRate ?? 0 }),
  );
}

export async function advanceSpecialOrderAction(orderId: string, to: "received" | "ready"): Promise<SpecialOrderActionResult<object>> {
  if (to !== "received" && to !== "ready") return { ok: false, error: "That step does not exist." };
  return run("special_order_advance", [orderId], async (client, actor) => {
    await advanceSpecialOrder(client, actor, orderId, to);
    return {};
  });
}

export async function pickUpSpecialOrderAction(input: Parameters<typeof pickUpSpecialOrder>[2]) {
  if (input.tenderType !== "cash" && input.tenderType !== "card") return { ok: false as const, error: "Choose cash or card." };
  return run("special_order_pickup", [input.orderId], (client, actor, _context, config) =>
    pickUpSpecialOrder(client, actor, input, config.loyalty),
  );
}

export async function cancelSpecialOrderAction(input: { orderId: string; approvalId?: string }) {
  return run("special_order_cancel", [input.orderId], (client, actor, context, config) =>
    cancelSpecialOrder(client, actor, input, {
      cashLimit: config.approvalThresholds.transactionVoidOver,
      isManager: hasPermission(context.employee.roleKey, "approval.cash_payout"),
    }),
  );
}

export async function listSpecialOrdersAction(): Promise<SpecialOrderActionResult<{ orders: SpecialOrderSummary[] }>> {
  const context = await requireRegisterPermission("register.open");
  if (!process.env.USE_POSTGRES) return { ok: true, orders: [] };
  const organizationId = context.employee.organizationId;
  const client = await orgTx(organizationId);
  try {
    const orders = await listOpenSpecialOrders(client, organizationId, context.location.id);
    await client.query("COMMIT");
    return { ok: true, orders };
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    logActionError({ action: "special_order_list", reqId: mintActionReqId(), orgId: organizationId }, e);
    return { ok: false, error: "Could not load the special orders. Try again." };
  } finally {
    client.release();
  }
}
