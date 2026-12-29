import type { CartPromo } from "@/lib/cart/types";
import type { PromoCode } from "@/lib/domain/types";
import { formatCurrency } from "@/lib/format";

/**
 * When a promo code can be used. The register runs these rules to answer the
 * cashier straight away, and checkout runs the same ones on the saved code.
 */

/** A `promo_codes` row, as checkout reads it. */
export interface PromoRow {
  id: string;
  code: string;
  type: string;
  status: string;
  value: string | number;
  minimum_purchase: string | number;
  /** 0 means unlimited. Admin saves 10,000,000 for the same thing. */
  max_redemptions: number;
  max_redemptions_per_customer: number | null;
  current_redemptions: number;
  starts_at: string | Date;
  expires_at: string | Date | null;
  free_variant_id: string | null;
}

const UNLIMITED = 10_000_000;
export const isLimitedPromo = (max: number) => max > 0 && max < UNLIMITED;

export function promoRowFrom(p: PromoCode): PromoRow {
  return {
    id: p.id, code: p.code, type: p.type, status: p.status, value: p.value,
    minimum_purchase: p.minimumPurchase, max_redemptions: p.maxRedemptions,
    max_redemptions_per_customer: p.maxRedemptionsPerCustomer ?? null,
    current_redemptions: p.currentRedemptions, starts_at: p.startsAt,
    expires_at: p.expiresAt ?? null, free_variant_id: p.freeVariantId ?? null,
  };
}

/** The whole-sale terms of a code, or null for a free-item code, which is a cart line. */
export function cartPromoFromRow(row: PromoRow): CartPromo | null {
  if (row.type !== "fixed" && row.type !== "percent" && row.type !== "bogo") return null;
  return {
    id: row.id, code: row.code, type: row.type,
    value: Number(row.value), minimumPurchase: Number(row.minimum_purchase),
  };
}

export interface PromoUse {
  /** Items and add-ons before discounts. */
  itemsTotal: number;
  /** When the sale was rung up. */
  at: number;
  hasCustomer: boolean;
}

/** Why the code can't be used on this sale, or null when it can. */
export function promoRefusal(row: PromoRow, use: PromoUse): string | null {
  if (row.status === "depleted") return "This code has been used up.";
  if (row.status === "expired") return "This code has expired.";
  if (row.status !== "active") return "This code is switched off.";
  if (row.starts_at && new Date(row.starts_at).getTime() > use.at) return "This code hasn't started yet.";
  if (row.expires_at && new Date(row.expires_at).getTime() < use.at) return "This code has expired.";
  if (row.max_redemptions > 0 && row.current_redemptions >= row.max_redemptions) return "This code has been used up.";
  if (row.max_redemptions_per_customer && !use.hasCustomer) {
    return "This code is limited per customer. Attach the customer first.";
  }
  const minimum = Number(row.minimum_purchase);
  if (use.itemsTotal < minimum) {
    return `This code needs a sale of at least ${formatCurrency(minimum)} before tax.`;
  }
  return null;
}

/** How long a sale rung up offline may take to reach the server and keep its code. */
const OFFLINE_GRACE_MS = 72 * 60 * 60 * 1000;

/**
 * The moment to judge a code's dates by. A sale rung up offline is sent later,
 * after the customer has left with the discount, so its own time counts, up to
 * three days back and never in the future.
 */
export function promoSaleTime(rungUpAt: string | undefined, now: number): number {
  const at = Date.parse(rungUpAt ?? "");
  if (!Number.isFinite(at)) return now;
  return Math.min(now, Math.max(at, now - OFFLINE_GRACE_MS));
}
