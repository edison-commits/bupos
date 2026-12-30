import { lineDiscountAmount } from "@/lib/cart/cart";
import type { CartLineItem } from "@/lib/cart/types";

/** A line of a finished sale, as `cart_snapshot` keeps it. */
export type SoldLine = Pick<CartLineItem, "unitPrice" | "quantity"> &
  Partial<Pick<CartLineItem, "overridePrice" | "modifierTotal" | "lineDiscount" | "promoCodeId">>;

export interface SaleAmounts {
  subtotal: unknown;
  discountTotal: unknown;
  taxTotal: unknown;
}

const amount = (value: unknown) => {
  const n = Number(value ?? 0);
  return Number.isFinite(n) ? n : 0;
};

/**
 * What the customer paid for each line of a sale, before tax, and the tax rate
 * they paid on it. Every return path refunds from these figures.
 *
 * - A line's own discount belongs to that line. A code or a discount on the
 *   whole sale is shared over the lines by what was left to pay on each.
 * - Tax was charged after discounts, so the rate is the tax over the discounted
 *   amount. Dividing by the full price would refund too little tax.
 * - A free line refunds nothing. The factor stays between 0 and 1 and the rate
 *   at 50% or less, so a damaged row can never refund more than was paid.
 */
export function paidPerLine(lines: SoldLine[], sale: SaleAmounts): { paid: number[]; taxRate: number } {
  const quantity = (l: SoldLine) => Math.max(0, amount(l.quantity));
  const unit = (l: SoldLine) => amount(l.overridePrice ?? l.unitPrice);
  const modifiers = lines.reduce((sum, l) => sum + amount(l.modifierTotal) * quantity(l), 0);
  const full = amount(sale.subtotal) + modifiers;
  if (full <= 0) return { paid: lines.map(() => 0), taxRate: 0 };

  const discount = Math.min(full, Math.max(0, amount(sale.discountTotal)));
  const ownDiscounts = lines.map((l) => (l.lineDiscount ? amount(lineDiscountAmount(l as CartLineItem)) : 0));
  const ownTotal = ownDiscounts.reduce((sum, d) => sum + d, 0);
  // The sale's saved total wins if the lines claim more than was taken off.
  const ownShare = ownTotal > discount ? discount / ownTotal : 1;
  const afterOwn = full - ownTotal * ownShare;
  const factor = afterOwn > 0
    ? Math.min(1, Math.max(0, 1 - (discount - ownTotal * ownShare) / afterOwn))
    : 0;

  const taxed = full - discount;
  return {
    paid: lines.map((l, i) =>
      l.promoCodeId || unit(l) === 0
        ? 0
        : Math.max(0, ((unit(l) + amount(l.modifierTotal)) * quantity(l) - ownDiscounts[i] * ownShare) * factor)),
    taxRate: taxed > 0 ? Math.min(0.5, Math.max(0, amount(sale.taxTotal) / taxed)) : 0,
  };
}

/**
 * The sale half of an exchange names the original sale too, but its items were
 * sold, not brought back. Add this wherever earlier returns are counted.
 */
export const RETURNS_ONLY_SQL = "COALESCE(cart_snapshot->>'isExchange', '') <> 'true'";
