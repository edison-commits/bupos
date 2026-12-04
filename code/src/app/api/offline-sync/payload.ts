export interface CartPayload {
  employeeId?: string;
  registerSessionId?: string;
  customerId?: string;
  loyaltyPointsEarned?: number;
  discountMode?: "percent" | "fixed";
  discountAmount?: number;
  items?: CartLineItem[];
  [key: string]: unknown;
}

export interface CartLineItem {
  productVariantId: string;
  quantity: number;
  overridePrice?: number;
  unitPrice?: number;
  modifierTotal?: number;
  lineDiscount?: {
    mode: "percent" | "fixed";
    value: number;
  };
  /** Present iff this line is a bundle. See src/lib/cart/types.ts. */
  bundleId?: string;
  bundleComponents?: { productVariantId: string; quantity: number }[];
  /** Present iff this line is a free-with-purchase promo redemption. */
  promoCodeId?: string;
  [key: string]: unknown;
}

export interface OfflineTender {
  type: "cash" | "card" | "store_credit" | "loyalty" | "gift_card";
  amount: number;
  metadata?: {
    gift_card_id?: string;
    [key: string]: unknown;
  };
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ALLOWED_TENDER_TYPES = ["cash", "card", "store_credit", "loyalty", "gift_card"] as const;

export type OfflinePayloadValidation =
  | { ok: true }
  | { ok: false; error: string };

export function validateOfflineSyncPayload(cart: CartPayload, tenders: OfflineTender[]): OfflinePayloadValidation {
  // cart is an object { items, employeeId, registerSessionId, discountMode, discountAmount, ... }
  // tenders is an array [{ tenderType, amount }, ...]
  if (!cart || typeof cart !== "object" || Array.isArray(cart)) {
    return { ok: false, error: "Invalid sync payload: cart must be an object" };
  }
  if (!Array.isArray(tenders)) {
    return { ok: false, error: "Invalid sync payload: tenders must be an array" };
  }
  if (tenders.length === 0) {
    return { ok: false, error: "Invalid payload" };
  }

  // Structural validation — offlineSyncSchema uses z.unknown() for tenders,
  // so we validate shape + sign + finiteness here before any arithmetic.
  for (const t of tenders) {
    if (!t || typeof t !== "object" || Array.isArray(t)) {
      return { ok: false, error: "Invalid tender entry" };
    }
    const tt = t as { type?: unknown; amount?: unknown; metadata?: unknown };
    if (typeof tt.type !== "string" || !ALLOWED_TENDER_TYPES.includes(tt.type as OfflineTender["type"])) {
      return { ok: false, error: "Invalid tender type" };
    }
    if (typeof tt.amount !== "number" || !Number.isFinite(tt.amount) || tt.amount <= 0 || tt.amount > 10_000_000) {
      return { ok: false, error: "Invalid tender amount" };
    }
    if (tt.metadata !== undefined && (tt.metadata === null || typeof tt.metadata !== "object" || Array.isArray(tt.metadata))) {
      return { ok: false, error: "Invalid tender metadata" };
    }
    // CRIT-AUDIT11: value-backed tenders must carry the server-verified
    // backing identifier/customer before the payload can satisfy tender
    // sufficiency. Prior shape accepted loyalty/store_credit without a
    // customer and gift_card without gift_card_id; the sale was recorded as
    // paid while no balance/points were deducted.
    if ((tt.type === "loyalty" || tt.type === "store_credit") && typeof cart.customerId !== "string") {
      return { ok: false, error: `${tt.type} tender requires a customer` };
    }
    if (tt.type === "gift_card") {
      const metadata = tt.metadata as { gift_card_id?: unknown } | undefined;
      if (typeof metadata?.gift_card_id !== "string" || !UUID_RE.test(metadata.gift_card_id)) {
        return { ok: false, error: "Gift card tender requires gift_card_id metadata" };
      }
    }
  }

  return { ok: true };
}

// ── OFF-2 (t_c83bcb8d): typed-op replay payloads (ADR-0003 §Returns, §Offline approvals) ──

export interface OfflineReturnOpItem {
  variantId: string;
  quantity: number;
}

export interface OfflineReturnOpBody {
  opType: "return";
  id: string;
  timestamp?: string;
  originSaleId: string;
  /** Verbatim receipt total claimed at entry — the server caps it at its own computation (SIM-AUDIT8 parity). */
  returnTotal: number;
  items: OfflineReturnOpItem[];
  refundMethod: "cash" | "original_tender";
  reason?: string;
  notes?: string;
  /** Required when the register session's role is below the return threshold (manager PIN, verified at replay). */
  managerPin?: string;
  preconditions?: Record<string, unknown>;
}

export interface OfflineApprovalConsumeOpBody {
  opType: "approval_consume";
  id: string;
  timestamp?: string;
  approvalMatrixVersion: string;
  approval: {
    exceptionCode: string;
    triggerAmount: number;
    /** Manager PIN — verified at replay against the live credential table (never cached on-device). */
    pin: string;
    reasonCode?: string;
  };
  preconditions?: Record<string, unknown>;
}

const OP_ID_RE = /^[0-9a-fA-F-]{8,64}$/;

export function validateOfflineReturnOp(raw: unknown): { ok: true; body: OfflineReturnOpBody } | { ok: false; error: string } {
  if (!raw || typeof raw !== "object") return { ok: false, error: "Invalid return op payload" };
  const b = raw as Record<string, unknown>;
  if (typeof b.id !== "string" || !OP_ID_RE.test(b.id)) return { ok: false, error: "Invalid return op id" };
  if (typeof b.originSaleId !== "string" || !OP_ID_RE.test(b.originSaleId)) return { ok: false, error: "Invalid return origin sale" };
  if (typeof b.returnTotal !== "number" || !Number.isFinite(b.returnTotal) || b.returnTotal < 0 || b.returnTotal > 10_000_000) {
    return { ok: false, error: "Invalid return total" };
  }
  if (!Array.isArray(b.items) || b.items.length === 0 || b.items.length > 500) return { ok: false, error: "Invalid return items" };
  for (const it of b.items as unknown[]) {
    if (!it || typeof it !== "object") return { ok: false, error: "Invalid return item" };
    const item = it as Record<string, unknown>;
    if (typeof item.variantId !== "string" || !OP_ID_RE.test(item.variantId)) return { ok: false, error: "Invalid return item variant" };
    if (typeof item.quantity !== "number" || !Number.isInteger(item.quantity) || item.quantity <= 0 || item.quantity > 10_000) {
      return { ok: false, error: "Invalid return item quantity" };
    }
  }
  if (b.refundMethod !== "cash" && b.refundMethod !== "original_tender") {
    return { ok: false, error: "Unsupported offline refund method" };
  }
  if (b.managerPin !== undefined && (typeof b.managerPin !== "string" || b.managerPin.length < 4 || b.managerPin.length > 6)) {
    return { ok: false, error: "Invalid manager PIN" };
  }
  return { ok: true, body: b as unknown as OfflineReturnOpBody };
}

export function validateOfflineApprovalConsumeOp(raw: unknown): { ok: true; body: OfflineApprovalConsumeOpBody } | { ok: false; error: string } {
  if (!raw || typeof raw !== "object") return { ok: false, error: "Invalid approval op payload" };
  const b = raw as Record<string, unknown>;
  if (typeof b.id !== "string" || !OP_ID_RE.test(b.id)) return { ok: false, error: "Invalid approval op id" };
  if (typeof b.approvalMatrixVersion !== "string" || b.approvalMatrixVersion.length === 0 || b.approvalMatrixVersion.length > 64) {
    return { ok: false, error: "Invalid approval matrix version" };
  }
  const a = b.approval as Record<string, unknown> | undefined;
  if (!a || typeof a !== "object") return { ok: false, error: "Invalid approval payload" };
  if (typeof a.exceptionCode !== "string" || a.exceptionCode.length === 0 || a.exceptionCode.length > 64) {
    return { ok: false, error: "Invalid approval exception code" };
  }
  if (typeof a.triggerAmount !== "number" || !Number.isFinite(a.triggerAmount) || a.triggerAmount < 0 || a.triggerAmount > 10_000_000) {
    return { ok: false, error: "Invalid approval trigger amount" };
  }
  if (typeof a.pin !== "string" || a.pin.length < 4 || a.pin.length > 6) return { ok: false, error: "Invalid manager PIN" };
  return { ok: true, body: b as unknown as OfflineApprovalConsumeOpBody };
}
