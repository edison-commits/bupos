import type { Cart, CartLineItem, DiscountMode, LineDiscount } from "@/lib/cart/types";
import { lineDiscountAmount } from "@/lib/cart/cart";

/**
 * Discounts that run by themselves on set days. The register puts them on the
 * lines they cover, and checkout runs the same rules on the saved terms.
 */

export type DiscountSchedule =
  /** Weekdays (0 is Sunday) with "HH:MM" times. The end minute is included. */
  | { type: "weekly"; days: number[]; from: string; to: string }
  /** "YYYY-MM-DD" dates, both included. */
  | { type: "dates"; from: string; to: string };

export interface ScheduledDiscount {
  id: string;
  name: string;
  mode: DiscountMode;
  /** A percentage, or dollars off each unit. */
  value: number;
  scope: "all" | "category" | "products";
  categoryId: string | null;
  productIds: string[];
  schedule: DiscountSchedule;
  isActive: boolean;
}

export interface ProductRef {
  productId: string;
  categoryId: string;
}

/** The date, weekday and time on the store's own clock. */
export function storeClock(at: number, timeZone: string): { date: string; day: number; time: string } {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
    }).formatToParts(at).map((p) => [p.type, p.value]),
  );
  const date = `${parts.year}-${parts.month}-${parts.day}`;
  return { date, day: new Date(`${date}T00:00:00Z`).getUTCDay(), time: `${parts.hour}:${parts.minute}` };
}

export function isRunning(discount: Pick<ScheduledDiscount, "isActive" | "schedule">, at: number, timeZone: string): boolean {
  if (!discount.isActive) return false;
  const { schedule } = discount;
  const now = storeClock(at, timeZone);
  if (schedule.type === "dates") return now.date >= schedule.from && now.date <= schedule.to;
  return schedule.days.includes(now.day) && now.time >= schedule.from && now.time <= schedule.to;
}

export function covers(discount: Pick<ScheduledDiscount, "scope" | "categoryId" | "productIds">, product: ProductRef): boolean {
  if (discount.scope === "all") return true;
  if (discount.scope === "category") return discount.categoryId === product.categoryId;
  return discount.productIds.includes(product.productId);
}

/** The discount as it goes on a line. Dollars off are for each unit. */
export function lineDiscountFrom(discount: ScheduledDiscount, quantity: number): LineDiscount {
  return {
    mode: discount.mode,
    value: discount.mode === "fixed" ? Number((discount.value * quantity).toFixed(2)) : discount.value,
    reason: discount.name,
    scheduledId: discount.id,
  };
}

/**
 * Bundles and free items have a price of their own, and a price or discount the
 * cashier gave by hand replaces the scheduled one.
 */
function takesScheduledDiscount(item: CartLineItem): boolean {
  return !item.bundleId && !item.promoCodeId && item.overridePrice === undefined
    && (!item.lineDiscount || item.lineDiscount.scheduledId !== undefined);
}

/**
 * Puts the best running discount on every line it covers, and takes off ones
 * that no longer run. Returns the same cart when nothing changes. Discounts
 * don't add up: a line gets the one that takes off the most.
 */
export function applyScheduledDiscounts(
  cart: Cart,
  discounts: ScheduledDiscount[],
  productOf: (variantId: string) => ProductRef | undefined,
  at: number,
  timeZone: string,
): Cart {
  if (cart.items.length === 0) return cart;
  if (discounts.length === 0 && !cart.items.some((i) => i.lineDiscount?.scheduledId)) return cart;
  const running = discounts.filter((d) => isRunning(d, at, timeZone));
  let changed = false;
  const items = cart.items.map((item) => {
    const wanted = takesScheduledDiscount(item) ? bestFor(item, running, productOf(item.productVariantId)) : undefined;
    const current = item.lineDiscount?.scheduledId ? item.lineDiscount : undefined;
    if (wanted?.scheduledId === current?.scheduledId && wanted?.mode === current?.mode
      && wanted?.value === current?.value && wanted?.reason === current?.reason) return item;
    changed = true;
    return { ...item, lineDiscount: wanted };
  });
  // The time is kept with the sale, so checkout judges the schedule by it.
  return changed ? { ...cart, items, updatedAt: new Date(at).toISOString() } : cart;
}

function bestFor(item: CartLineItem, running: ScheduledDiscount[], product: ProductRef | undefined): LineDiscount | undefined {
  if (!product) return undefined;
  let best: LineDiscount | undefined;
  let bestAmount = 0;
  for (const discount of running) {
    if (!covers(discount, product)) continue;
    const lineDiscount = lineDiscountFrom(discount, item.quantity);
    const amount = lineDiscountAmount({ ...item, lineDiscount });
    if (amount > bestAmount) [best, bestAmount] = [lineDiscount, amount];
  }
  return best;
}
