import { describe, expect, it } from "vitest";
import { computeTotals, createCart, manualDiscountTotal, addItem, setPriceOverride, updateQuantity } from "@/lib/cart/cart";
import type { Cart, CartLineItem } from "@/lib/cart/types";
import { applyScheduledDiscounts, isRunning, storeClock, type ScheduledDiscount } from "@/lib/register/scheduled-discounts";

const LA = "America/Los_Angeles";
const discount = (over: Partial<ScheduledDiscount> = {}): ScheduledDiscount => ({
  id: "d1", name: "Weekend sale", mode: "percent", value: 10, scope: "all", categoryId: null, productIds: [],
  schedule: { type: "weekly", days: [0, 1, 2, 3, 4, 5, 6], from: "00:00", to: "23:59" }, isActive: true, ...over,
});
const line = (over: Partial<CartLineItem> = {}): Omit<CartLineItem, "id"> => ({
  productVariantId: "v1", productName: "Polo", variantName: "M", sku: "P", unitPrice: 20, quantity: 1,
  modifierIds: [], modifierTotal: 0, ...over,
});
const cartWith = (...lines: Omit<CartLineItem, "id">[]) => lines.reduce<Cart>(addItem, createCart("r", "e", "l"));
const products: Record<string, { productId: string; categoryId: string }> = {
  v1: { productId: "p1", categoryId: "shirts" }, v2: { productId: "p2", categoryId: "pants" },
};
const at = Date.parse("2026-12-27T20:00:00Z");
const apply = (cart: Cart, discounts: ScheduledDiscount[], when = at) =>
  applyScheduledDiscounts(cart, discounts, (id) => products[id], when, LA);

describe("when a scheduled discount runs", () => {
  it("uses the store's clock, not the computer's", () => {
    // Monday 02:30 in London is still Sunday evening in Los Angeles.
    expect(storeClock(Date.parse("2026-12-28T02:30:00Z"), LA)).toEqual({ date: "2026-12-27", day: 0, time: "18:30" });
    expect(storeClock(Date.parse("2026-12-27T08:00:00Z"), LA).time).toBe("00:00");
  });

  it("includes the first and last minute", () => {
    const evening = discount({ schedule: { type: "weekly", days: [0], from: "17:00", to: "18:59" } });
    const on = (iso: string) => isRunning(evening, Date.parse(iso), LA);
    expect(on("2026-12-28T00:59:59Z")).toBe(false);
    expect(on("2026-12-28T01:00:00Z")).toBe(true);
    expect(on("2026-12-28T02:59:59Z")).toBe(true);
    expect(on("2026-12-28T03:00:00Z")).toBe(false);
    expect(on("2026-12-29T01:30:00Z")).toBe(false); // Monday
  });

  it("includes both dates, and stops when turned off", () => {
    const sale = discount({ schedule: { type: "dates", from: "2026-12-26", to: "2026-12-27" } });
    expect(isRunning(sale, Date.parse("2026-12-28T07:59:00Z"), LA)).toBe(true);
    expect(isRunning(sale, Date.parse("2026-12-28T08:00:00Z"), LA)).toBe(false);
    expect(isRunning({ ...sale, isActive: false }, at, LA)).toBe(false);
  });
});

describe("putting scheduled discounts on a sale", () => {
  it("discounts only what it covers", () => {
    const cart = cartWith(line(), line({ productVariantId: "v2", unitPrice: 50 }));
    expect(computeTotals(apply(cart, [discount({ scope: "category", categoryId: "pants" })])).discountTotal).toBe(5);
    expect(computeTotals(apply(cart, [discount({ scope: "products", productIds: ["p1"] })])).discountTotal).toBe(2);
    expect(computeTotals(apply(cart, [discount()])).discountTotal).toBe(7);
  });

  it("gives the bigger of two, never both", () => {
    const cart = apply(cartWith(line()), [discount(), discount({ id: "d2", name: "Three off", mode: "fixed", value: 3 })]);
    expect(cart.items[0].lineDiscount).toEqual({ mode: "fixed", value: 3, reason: "Three off", scheduledId: "d2" });
  });

  it("takes dollars off each unit, and follows the quantity", () => {
    const three = discount({ mode: "fixed", value: 3 });
    let cart = apply(cartWith(line({ quantity: 2 })), [three]);
    expect(computeTotals(cart).discountTotal).toBe(6);
    cart = apply(updateQuantity(cart, cart.items[0].id, 5), [three]);
    expect(computeTotals(cart).discountTotal).toBe(15);
    expect(computeTotals(apply(cart, [discount({ mode: "fixed", value: 99 })])).grandTotal).toBe(0);
  });

  it("settles: a second pass changes nothing", () => {
    const cart = apply(cartWith(line()), [discount()]);
    expect(apply(cart, [discount()])).toBe(cart);
    const plain = cartWith(line());
    expect(apply(plain, [])).toBe(plain);
  });

  it("comes off when it ends, and keeps the time it was last right", () => {
    const sale = discount({ schedule: { type: "dates", from: "2026-12-27", to: "2026-12-27" } });
    const on = apply(cartWith(line()), [sale]);
    expect(on.updatedAt).toBe(new Date(at).toISOString());
    const later = apply(on, [sale], at + 24 * 3600_000);
    expect(later.items[0].lineDiscount).toBeUndefined();
    expect(apply(on, []).items[0].lineDiscount).toBeUndefined();
  });

  it("leaves bundles, free items, changed prices and the cashier's own discounts alone", () => {
    const own = { mode: "fixed" as const, value: 1 };
    let cart = cartWith(
      line({ bundleId: "b" }), line({ promoCodeId: "c", overridePrice: 0 }),
      line({ productVariantId: "v2", lineDiscount: own }), line(),
    );
    cart = setPriceOverride(cart, cart.items[3].id, 15);
    expect(apply(cart, [discount({ value: 50 })])).toBe(cart);
  });

  it("needs no manager, unlike a discount given by hand", () => {
    const cart = apply(cartWith(line({ unitPrice: 500 })), [discount({ value: 50 })]);
    expect(manualDiscountTotal(cart)).toBe(0);
    expect(manualDiscountTotal({ ...cart, discountAmount: 20 })).toBe(20);
  });
});
