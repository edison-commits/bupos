"use server";

/**
 * WEB-8 (t_ab10a320) G2 — committed-sale void, server action.
 *
 * The only app entry point that may void a completed sale. Approval per
 * ADR-0001 §5.1: the actor needs `approval.void_transaction` (manager/owner)
 * to act directly; otherwise a `transaction_void` approval exception must be
 * presented and is burned inside the void transaction (approval-action mints
 * it; checkout's pad pattern). The store does the rest — once-guard, status
 * matrix, audit — see src/lib/register/void-service.ts.
 *
 * Idempotency per WEB-6/7: the caller supplies an intent id (deterministic
 * per void intent); a replay resolves to the winning void instead of a
 * refusal. No client-trusted money values anywhere: the books win.
 */

import { randomUUID } from "@/lib/uuid";
import { revalidatePath } from "next/cache";
import { requireRegisterPermission } from "@/lib/authz";
import { hasPermission } from "@/lib/domain/permissions";
import { orgTx } from "@/lib/supabase-rest";
import { getRegisterConfig } from "@/lib/config/register-config";
import { invalidateInventoryCache } from "@/lib/cache/inventory-cache";
import { mintActionReqId, logActionError } from "@/lib/logging/action-log";
import { voidTransactionCore } from "@/lib/register/void-service";

export interface VoidSaleInput {
  transactionId: string;
  reason: string;
  /** Deterministic per intent (double-tap / retry replays reuse it). */
  intentId?: string;
  /** Pending `transaction_void` approval to burn (cashier pad path). */
  approvalExceptionId?: string | null;
}

export type VoidSaleResult =
  | { ok: true; voidId: string; transactionId: string; duplicate: boolean; cardRefundPending: boolean }
  | { ok: false; error: string };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function voidCommittedSaleAction(input: VoidSaleInput): Promise<VoidSaleResult> {
  const ctx = await requireRegisterPermission("register.open");
  const orgId = ctx.employee.organizationId;
  const reqId = mintActionReqId();

  if (!process.env.USE_POSTGRES) {
    return { ok: false, error: "Void requires the PostgreSQL store." };
  }
  if (!input || typeof input.transactionId !== "string" || !UUID_RE.test(input.transactionId)) {
    return { ok: false, error: "A valid transaction id is required." };
  }
  const reason = typeof input.reason === "string" ? input.reason.trim().slice(0, 500) : "";
  if (!reason) {
    return { ok: false, error: "A void reason is required." };
  }
  const registerSessionId = ctx.registerSession?.id as string | undefined;
  if (!registerSessionId) {
    return { ok: false, error: "Void requires an active register session." };
  }

  const canApprove = hasPermission(ctx.employee.roleKey, "approval.void_transaction");
  const approvalExceptionId = typeof input.approvalExceptionId === "string" ? input.approvalExceptionId : null;
  // §5.1 matrix: a void below the configured `transactionVoidOver` threshold
  // is cashier self-service; at or above it a manager/owner (or a burned
  // approval) is required. The core re-checks against the BOOKS' grand_total,
  // so a client cannot dodge the gate by misreporting the amount.
  const { approvalThresholds } = await getRegisterConfig(orgId);
  const voidThreshold = approvalThresholds.transactionVoidOver;

  const intent = typeof input.intentId === "string" && input.intentId.trim()
    ? input.intentId.trim().slice(0, 200)
    : randomUUID();
  const idempotencyKey = `web8void:${orgId}:${input.transactionId}:${intent}`;

  try {
    const client = await orgTx(orgId);
    let result: VoidSaleResult;
    try {
      const core = await voidTransactionCore(client, {
        organizationId: orgId,
        actorEmployeeId: ctx.employee.id,
        // Direct approver path: the manager is the actor. Pad path: the core
        // overrides with the exception's approved_by (the PINning manager).
        approverEmployeeId: canApprove ? ctx.employee.id : null,
        registerSessionId,
        transactionId: input.transactionId,
        reason,
        idempotencyKey,
        loyaltyRedemptionValuePerPoint: 1,
        selfVoidMaxExclusive: canApprove ? null : voidThreshold,
        approvalExceptionId: canApprove ? null : approvalExceptionId,
      });
      if (core.ok) {
        await client.query("COMMIT");
      } else {
        await client.query("ROLLBACK").catch(() => {});
      }
      result = core.ok
        ? { ok: true, voidId: core.voidId, transactionId: core.transactionId, duplicate: core.duplicate, cardRefundPending: core.cardRefundPending }
        : { ok: false, error: core.error };
    } catch (e) {
      await client.query("ROLLBACK").catch(() => {});
      throw e;
    } finally {
      client.release();
    }

    if (result.ok) {
      revalidatePath("/register");
      invalidateInventoryCache(orgId);
      const { invalidateStoreCache } = await import("@/lib/persistence/postgres-read-store");
      invalidateStoreCache(orgId);
    }
    return result;
  } catch (err) {
    logActionError({ action: "void-committed-sale", reqId, orgId, employeeId: ctx.employee.id }, err);
    return { ok: false, error: "Void failed; nothing changed. Retry or check the sale state." };
  }
}
