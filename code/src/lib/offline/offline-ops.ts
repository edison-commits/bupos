"use client";

/**
 * OFF-2 (t_c83bcb8d) — enqueue helpers for the typed ops this card adds
 * (ADR-0003 §Returns, §Offline approvals). Everything here is INTENT CAPTURE:
 * the entry records what the operator did offline + the preconditions they
 * assumed; the replay rederives truth from the server. No money math here —
 * amounts ride verbatim from the receipt / cached matrix and the server
 * recomputes at replay (verbatim-total rule; record-retry ≠ charge-retry).
 *
 * Lane note: typed ops carry a WEB-9-style idempotency key so the outbox
 * reconciler owns them end-to-end — one queue, one engine, FIFO by capture
 * time. That ordering is load-bearing: an approval_consume MUST replay
 * before the sale that consumes it, and both entries sort by timestamp.
 */

import { enqueueTypedOp } from "./idb-store";
import { approvalMatrixVersionOf, type ApprovalMatrixShape } from "@/lib/config/approval-matrix-version";
import { RETURN_POLICY_VERSION } from "@/lib/returns/return-policy";

export interface OfflineReturnItem {
  variantId: string;
  quantity: number;
}

export interface EnqueueReturnOpInput {
  originSaleId: string;
  /** Verbatim receipt total claimed at entry (server caps at replay). */
  returnTotal: number;
  items: OfflineReturnItem[];
  refundMethod: "cash" | "original_tender";
  reason?: string;
  notes?: string;
  managerPin?: string;
  employeeName?: string;
}

/** Deterministic per-op idempotency keys — minted once, reused verbatim on every replay. */
export const returnIdempotencyKey = (opId: string): string => `off2ret:${opId}`;
export const approvalIdempotencyKey = (opId: string): string => `off2appr:${opId}`;

export async function enqueueReturnOp(input: EnqueueReturnOpInput): Promise<string> {
  const id = crypto.randomUUID();
  await enqueueTypedOp({
    id,
    opType: "return",
    cart: null,
    tenders: [],
    approvedExceptions: [],
    totals: null,
    timestamp: new Date().toISOString(),
    employeeName: input.employeeName ?? "",
    attempts: 0,
    idempotencyKey: returnIdempotencyKey(id),
    opPayload: {
      originSaleId: input.originSaleId,
      returnTotal: input.returnTotal,
      items: input.items,
      refundMethod: input.refundMethod,
      ...(input.reason ? { reason: input.reason } : {}),
      ...(input.notes ? { notes: input.notes } : {}),
      ...(input.managerPin ? { managerPin: input.managerPin } : {}),
    },
    preconditionStamps: {
      originSaleId: input.originSaleId,
      returnWindowPolicyVersion: RETURN_POLICY_VERSION,
    },
  });
  return id;
}

export interface EnqueueApprovalConsumeInput {
  exceptionCode: string;
  triggerAmount: number;
  pin: string;
  reasonCode?: string;
  employeeName?: string;
  /** The CACHED matrix the approval was taken against; its version rides as the precondition. */
  cachedThresholds: Record<string, number>;
}

export async function enqueueApprovalConsumeOp(input: EnqueueApprovalConsumeInput): Promise<string> {
  const id = crypto.randomUUID();
  const version = approvalMatrixVersionOf(input.cachedThresholds as unknown as ApprovalMatrixShape);
  await enqueueTypedOp({
    id,
    opType: "approval_consume",
    cart: null,
    tenders: [],
    approvedExceptions: [],
    totals: null,
    timestamp: new Date().toISOString(),
    employeeName: input.employeeName ?? "",
    attempts: 0,
    idempotencyKey: approvalIdempotencyKey(id),
    opPayload: {
      approvalMatrixVersion: version,
      approval: {
        exceptionCode: input.exceptionCode,
        triggerAmount: input.triggerAmount,
        pin: input.pin,
        ...(input.reasonCode ? { reasonCode: input.reasonCode } : {}),
      },
    },
    preconditionStamps: {
      approvalMatrixVersion: version,
    },
  });
  return id;
}
