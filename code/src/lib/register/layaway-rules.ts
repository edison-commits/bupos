import type { Cart } from "@/lib/cart/types";

/** Layaway rules the register shows and the server enforces. */

export const LAYAWAY_MIN_DEPOSIT_RATE = 0.1;

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

export function layawayMinimumDeposit(total: number): number {
  return Math.min(total, Math.max(1, round2(total * LAYAWAY_MIN_DEPOSIT_RATE)));
}

/** Why this cart can't go on layaway, or null when it can. */
export function layawayBlockReason(cart: Pick<Cart, "items" | "customerId" | "promo">): string | null {
  if (cart.items.length === 0) return "Add an item first.";
  if (cart.items.some((i) => i.bundleId)) return "Bundles can't go on layaway. Remove the bundle first.";
  if (cart.promo || cart.items.some((i) => i.promoCodeId)) {
    return "Promo codes can't be used on a layaway. Remove the code first.";
  }
  if (!cart.customerId) return "Attach a customer first, so the layaway can be found later.";
  return null;
}

/** Ends the refusal when the count is short. The panel then asks the cashier to confirm. */
export const LAYAWAY_CHECK_ITEMS = "If you have the items here, tick the box and try again.";
