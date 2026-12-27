/**
 * OFF-1 (t_876665e6) — typed op-log contract (ADR-0003 §Op-log).
 *
 * The outbox entry generalizes from "a queued sale" to a typed op: every
 * mutation the register can offer offline becomes a queued op carrying
 * intent + the exact inputs captured at entry + replay-preconditions.
 * ADR-0002's invariants carry over unchanged and remain normative:
 *   - one atomic IDB put per op, ack-only-after-durable;
 *   - op_id minted once per attempt, reused verbatim on replay;
 *   - record-retry ≠ charge-retry (money movement never auto-retries);
 *   - the server stays the single writer; replay re-validates every
 *     precondition from server state — conflicts are precondition
 *     failures, never merges.
 *
 * This module is the pure contract: types, guards, the precondition
 * capture helper, and the replay serializer. It holds no IO so the
 * round-trip (put → read back → serialize for the route) is testable
 * without a browser.
 */

/** Op types at full-offline GA. `sale`/`no_sale` predate OFF-1 (legacy entries carry no tag and are sales). */
export const OP_TYPES = ["sale", "no_sale", "return", "approval_consume", "z_close_draft"] as const;
export type OpType = (typeof OP_TYPES)[number];

/** Structured dead-letter reasons (exact strings — fixture-pinned in tests; ADR-0003 acceptance 3 shape). */
export const OP_DEAD_LETTER_REASONS = {
  unknownOpType: (t: unknown) => `unknown_op_type:${String(t)}`,
  replayPending: (t: OpType) => `op_replay_pending:${t}`,
} as const;

/**
 * OFF-2 (t_c83bcb8d): structured non-retryable dead-letter reasons emitted by
 * the route's typed replay branches (ADR-0003 acceptance 3). EXACT STRINGS —
 * fixture-pinned in the route tests; the client holds the entry with the
 * reason verbatim and the resolution UI keys off these constants. Never
 * reword one side without the other.
 */
export const DEAD_LETTER_REASONS = {
  approvalMatrixChanged: "approval_matrix_changed",
  /** No longer emitted. Kept so sales held by an earlier version still show what to do. */
  stockExhausted: "stock_exhausted",
  returnWindow: "return_window",
} as const;

/**
 * Operator-language resolution hints for the dead-letter row UI (ADR-0003
 * acceptance 3: operator resolution reachable from the dead-letter row).
 * Keyed by the exact reason strings above; the row's Discard is the
 * slip-and-paper drill's queue half (the operator has the paper).
 */
export const DEAD_LETTER_RESOLUTIONS: Record<string, { title: string; detail: string }> = {
  [DEAD_LETTER_REASONS.approvalMatrixChanged]: {
    title: "Approval rules changed",
    detail:
      "Manager rules were updated while this approval waited offline. Discard it and take the approval again now that the link is up — the register never applies stale rules.",
  },
  [DEAD_LETTER_REASONS.stockExhausted]: {
    title: "Held because the stock count was zero",
    detail:
      "BUPOS no longer refuses a sale when the count says none are left. Tap Sync now to record this sale, then count the item.",
  },
  [DEAD_LETTER_REASONS.returnWindow]: {
    title: "Return window passed",
    detail:
      "This return is outside the store's return window counted from the original sale. Discard here and process the return online with a manager if the paper says otherwise.",
  },
};

/** A structural op-type read: legacy rows (no tag) are sales; garbage tags are `null` (unknown → dead-letter at dispatch). */
export function opTypeOf(entry: { opType?: unknown } | null | undefined): OpType | null {
  if (!entry || entry.opType === undefined || entry.opType === null) return "sale";
  return (OP_TYPES as readonly unknown[]).includes(entry.opType) ? (entry.opType as OpType) : null;
}

/**
 * Precondition stamps captured AT ENTRY (ADR-0003: "the state assumptions
 * made offline"). The server re-derives truth from these at replay and
 * either commits or dead-letters with a structured mismatch reason; the
 * register never merges. Known stamps are typed for the replay branches
 * added in OFF-2/OFF-3; `stamps` carries anything else the entry captured.
 */
export interface OpPreconditions {
  /** ISO timestamp of capture — the enqueue instant, not the replay attempt. */
    capturedAt: string;
  /** Catalog snapshot version the entry priced against (sale/return). */
  catalogVersion?: string;
  /** Approval matrix + threshold version the approval consumed against. */
  approvalMatrixVersion?: string;
  /** Return-window policy version captured at entry. */
  returnWindowPolicyVersion?: string;
  /** Server id of the original sale a return references + the totals the server issued (verbatim-receipt discipline). */
  originSaleId?: string;
  /** Free-form entity stamps (entity name → version/id seen at entry). */
  stamps?: Record<string, string | number>;
}

/**
 * Capture precondition stamps at enqueue. Frozen: preconditions are the
 * entry-time assumptions and must not mutate during retry/replay — a
 * replay re-reads server state, it never edits the entry's claims.
 */
export function captureOpPreconditions(stamps: Omit<OpPreconditions, "capturedAt"> & { capturedAt?: string }): OpPreconditions {
  return Object.freeze({
    capturedAt: stamps.capturedAt ?? new Date().toISOString(),
    ...(stamps.catalogVersion !== undefined ? { catalogVersion: stamps.catalogVersion } : {}),
    ...(stamps.approvalMatrixVersion !== undefined ? { approvalMatrixVersion: stamps.approvalMatrixVersion } : {}),
    ...(stamps.returnWindowPolicyVersion !== undefined ? { returnWindowPolicyVersion: stamps.returnWindowPolicyVersion } : {}),
    ...(stamps.originSaleId !== undefined ? { originSaleId: stamps.originSaleId } : {}),
    ...(stamps.stamps !== undefined ? { stamps: { ...stamps.stamps } } : {}),
  });
}

/** Shape of the route-bound replay payload per op type (the `/api/offline-sync` contract, OFF-1 stub level). */
export type OpReplayPayload =
  | { opType: "sale" | "no_sale"; id: string; timestamp?: string; cart: unknown; tenders: unknown; approvedExceptions?: string[] }
  | {
      opType: "return";
      id: string;
      timestamp?: string;
      originSaleId: string;
      returnTotal: number;
      /** OFF-2: lines claimed at entry — the server rederives every money figure from the sale record. */
      items?: Array<{ variantId: string; quantity: number }>;
      refundMethod?: "cash" | "original_tender";
      reason?: string;
      notes?: string;
      managerPin?: string;
      preconditions: OpPreconditions;
    }
  | { opType: "approval_consume"; id: string; timestamp?: string; approvalMatrixVersion: string; approval: unknown; preconditions: OpPreconditions }
  | { opType: "z_close_draft"; id: string; timestamp?: string; draftTotals: unknown; drawerCounted: unknown; preconditions: OpPreconditions };

/**
 * Replay-serialize a stored entry into the route-contract payload for its
 * type. Sale-shaped ops serialize exactly as the legacy path does (byte
 * parity with the pre-OFF-1 body); typed ops serialize their captured
 * inputs + preconditions. Unknown types are a dispatch concern — the
 * caller dead-letters them, this function refuses to invent a shape.
 */
export function serializeOpForReplay(entry: {
  id: string;
  opType?: unknown;
  timestamp?: string;
  cart?: unknown;
  tenders?: unknown;
  approvedExceptions?: string[];
  opPayload?: Record<string, unknown> | null;
  preconditions?: OpPreconditions | null;
}): { ok: true; payload: OpReplayPayload } | { ok: false; reason: string } {
  const t = opTypeOf(entry);
  if (t === null) return { ok: false, reason: OP_DEAD_LETTER_REASONS.unknownOpType(entry.opType) };
  if (t === "sale" || t === "no_sale") {
    return {
      ok: true,
      payload: {
        opType: t,
        id: entry.id,
        timestamp: entry.timestamp,
        cart: entry.cart,
        tenders: entry.tenders,
        approvedExceptions: entry.approvedExceptions,
      },
    };
  }
  const p = (entry.opPayload ?? {}) as Record<string, unknown>;
  const pre = entry.preconditions ?? null;
  if (t === "return") {
    const originSaleId = typeof p.originSaleId === "string" ? p.originSaleId : entry.preconditions?.originSaleId;
    const returnTotal = typeof p.returnTotal === "number" ? p.returnTotal : NaN;
    if (!originSaleId || !Number.isFinite(returnTotal)) {
      return { ok: false, reason: `op_payload_incomplete:return` };
    }
    return {
      ok: true,
      payload: {
        opType: t,
        id: entry.id,
        timestamp: entry.timestamp,
        originSaleId,
        returnTotal,
        // OFF-2 passthrough: entry-captured return lines / refund method /
        // manager PIN ride verbatim; the route revalidates all of it.
        ...(Array.isArray(p.items) ? { items: p.items } : {}),
        ...((p.refundMethod === "cash" || p.refundMethod === "original_tender") ? { refundMethod: p.refundMethod } : {}),
        ...(typeof p.reason === "string" ? { reason: p.reason } : {}),
        ...(typeof p.notes === "string" ? { notes: p.notes } : {}),
        ...(typeof p.managerPin === "string" ? { managerPin: p.managerPin } : {}),
        preconditions: pre!,
      },
    };
  }
  if (t === "approval_consume") {
    const matrixVersion = typeof p.approvalMatrixVersion === "string" ? p.approvalMatrixVersion : entry.preconditions?.approvalMatrixVersion;
    if (!matrixVersion || !("approval" in p)) return { ok: false, reason: `op_payload_incomplete:approval_consume` };
    return { ok: true, payload: { opType: t, id: entry.id, timestamp: entry.timestamp, approvalMatrixVersion: matrixVersion, approval: p.approval, preconditions: pre! } };
  }
  // z_close_draft
  if (!("draftTotals" in p) || !("drawerCounted" in p)) return { ok: false, reason: `op_payload_incomplete:z_close_draft` };
  return { ok: true, payload: { opType: t, id: entry.id, timestamp: entry.timestamp, draftTotals: p.draftTotals, drawerCounted: p.drawerCounted, preconditions: pre! } };
}

/**
 * Amount-if-any for the operator queue UI (ADR-0003: the queue shows ALL
 * pending ops with type, amount-if-any, and age). Sale-shaped ops show the
 * cart grand total; returns the return total; approvals carry no money —
 * `null` renders as "—", never a fabricated 0.
 */
export function opAmount(entry: {
  opType?: unknown;
  totals?: unknown;
  opPayload?: Record<string, unknown> | null;
}): number | null {
  const t = opTypeOf(entry);
  if (t === "sale" || t === "no_sale") {
    const n = (entry.totals as { grandTotal?: number } | null | undefined)?.grandTotal;
    return typeof n === "number" && Number.isFinite(n) ? n : null;
  }
  if (t === "return") {
    const n = entry.opPayload?.returnTotal;
    return typeof n === "number" && Number.isFinite(n) ? n : null;
  }
  return null;
}

/** Human label for the queue row; unknown tags still render (never silently coerced to "Sale"). */
export const OP_LABELS: Record<OpType | "unknown", string> = {
  sale: "Sale",
  no_sale: "No-sale",
  return: "Return",
  approval_consume: "Approval",
  z_close_draft: "Z draft",
  unknown: "Op?",
};
