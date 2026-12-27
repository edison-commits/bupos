import { describe, expect, it } from "vitest";
import { computeTotals, manualDiscountTotal, priceOverrideImpact, setPriceOverride } from "@/lib/cart/cart";
import type { Cart, CartLineItem } from "@/lib/cart/types";
import type { Product, ProductBundle, ProductVariant, PromoCode } from "@/lib/domain/types";
import type { CartDraft } from "@/lib/offline/idb-store";
import { displayMessageSchema } from "@/lib/validation/display-message";
import { newGiftCardCode } from "@/lib/register/gift-card-code";
import { layawayMinimumDeposit } from "@/lib/register/layaway-rules";
import { PARKED_SALE_TTL_MS, parkedSaleKey, refreshParkedCart, sortParkedSales } from "@/lib/register/parked-sales";
import { promoSaleTime } from "@/lib/register/promo-rules";
import { formatPaymentReceipt } from "@/lib/receipt/escpos-receipt";
import { settledTenderType } from "@/lib/register/deposit-tender";

const NOW = Date.parse("2026-12-27T12:00:00Z");

function line(over: Partial<CartLineItem> = {}): CartLineItem {
  return {
    id: "l1", productVariantId: "v1", productName: "Polo", variantName: "Navy M", sku: "P-NM",
    unitPrice: 20, quantity: 1, modifierIds: [], modifierTotal: 0, ...over,
  };
}
function cart(over: Partial<Cart> = {}): Cart {
  return {
    id: "c1", registerSessionId: "old-session", employeeId: "ana", locationId: "loc", items: [line()],
    discountAmount: 0, discountMode: "fixed", taxRate: 0, status: "open",
    createdAt: "2026-12-20T12:00:00Z", updatedAt: "2026-12-20T12:00:00Z", ...over,
  };
}
const promo = { id: "p1", code: "SAVE", type: "fixed" as const, value: 15, minimumPurchase: 0 };

describe("sale math", () => {
  it("never lets a code take off more than the sale, or anything under its minimum", () => {
    expect(computeTotals(cart({ promo: { ...promo, value: 500 } }))).toMatchObject({ promoDiscount: 20, grandTotal: 0 });
    expect(computeTotals(cart({ promo: { ...promo, minimumPurchase: 20.01 } }))).toMatchObject({ promoDiscount: 0, grandTotal: 20 });
  });
  it("counts hand-given discounts without the code", () => {
    const c = cart({ promo, items: [line({ quantity: 2, lineDiscount: { mode: "fixed", value: 5 } })], discountMode: "percent", discountAmount: 10 });
    expect(computeTotals(c).grandTotal).toBe(18); // 40 - 5 - 15 = 20, then 10%
    expect(manualDiscountTotal(c)).toBe(7);
  });
  it("measures a price change over every unit, up or down, and forgets the reason with it", () => {
    const changed = setPriceOverride(cart({ items: [line({ quantity: 3 })] }), "l1", 22, "Other");
    expect(priceOverrideImpact(changed)).toBe(6);
    expect(setPriceOverride(changed, "l1", undefined).items[0]).toMatchObject({ overridePrice: undefined, overrideReason: undefined });
  });
});

describe("parked sales", () => {
  const variant = { id: "v1", productId: "pr1", isActive: true, price: 20 } as ProductVariant;
  const product = { id: "pr1", isActive: true } as Product;
  const code = {
    id: "p1", code: "SAVE", type: "fixed", status: "active", value: 15, minimumPurchase: 0,
    maxRedemptions: 0, currentRedemptions: 0, startsAt: "2026-01-01T00:00:00Z",
  } as PromoCode;
  const context = {
    variants: [variant], products: [product], bundles: [] as ProductBundle[], promoCodes: [code],
    registerSessionId: "new-session", employeeId: "ben", taxRate: 0.11, now: NOW,
  };

  it("hands an unchanged sale to the new cashier and says nothing", () => {
    const { cart: opened, changes } = refreshParkedCart(cart({ promo }), context);
    expect(changes).toEqual([]);
    expect(opened).toMatchObject({ id: "c1", employeeId: "ben", registerSessionId: "new-session", taxRate: 0.11, promo });
  });
  it("updates prices, drops what is gone, and names each change", () => {
    const parked = cart({ promo, items: [line(), line({ id: "l2", productVariantId: "gone", productName: "Belt" })] });
    const { cart: opened, changes } = refreshParkedCart(parked, {
      ...context, variants: [{ ...variant, price: 24 }], promoCodes: [{ ...code, status: "disabled" }],
    });
    expect(opened.items.map((i) => i.unitPrice)).toEqual([24]);
    expect(opened.promo).toBeUndefined();
    expect(changes).toEqual([
      "Polo went from $20.00 to $24.00.",
      "Belt is no longer sold, so it was removed.",
      "The code SAVE can't be used any more, so it was removed.",
    ]);
  });
  it("keeps a tax-exempt customer exempt", () => {
    expect(refreshParkedCart(cart({ customerId: "x" }), context).cart.taxRate).toBe(0);
  });
  it("lists this store's sales newest first and finds the old ones", () => {
    const draft = (id: string, age: number, org = "org") =>
      ({ key: parkedSaleKey(org, "loc", id), cart: cart({ id }), savedAt: new Date(NOW - age).toISOString() }) as CartDraft;
    const { parked, expiredKeys } = sortParkedSales(
      [draft("a", 5000), draft("b", 1000), draft("c", PARKED_SALE_TTL_MS + 1), draft("d", 0, "other"), { ...draft("e", 0), key: "cart-draft:x" }],
      "org", "loc", NOW,
    );
    expect(parked.map((p) => p.cart.id)).toEqual(["b", "a"]);
    expect(expiredKeys).toEqual([parkedSaleKey("org", "loc", "c")]);
  });
});

it("judges an offline sale's code by when it was rung up, within three days", () => {
  const hour = 3_600_000;
  expect(promoSaleTime(new Date(NOW - 2 * hour).toISOString(), NOW)).toBe(NOW - 2 * hour);
  expect(promoSaleTime(new Date(NOW - 900 * hour).toISOString(), NOW)).toBe(NOW - 72 * hour);
  expect(promoSaleTime(new Date(NOW + hour).toISOString(), NOW)).toBe(NOW);
  expect(promoSaleTime(undefined, NOW)).toBe(NOW);
});

it("asks for a tenth of a layaway up front, at least $1 and never more than the total", () => {
  expect([100, 5, 0.5].map(layawayMinimumDeposit)).toEqual([10, 1, 0.5]);
});

it("makes gift card codes that are easy to read back", () => {
  const codes = new Set(Array.from({ length: 200 }, newGiftCardCode));
  expect(codes.size).toBe(200);
  for (const c of codes) expect(c).toMatch(/^([A-HJKMNP-Z2-9]{4}-){3}[A-HJKMNP-Z2-9]{4}$/);
});

it("sends money taken earlier back the way it came", () => {
  expect(settledTenderType("deposit", { paid_by: "card" })).toBe("card");
  expect(settledTenderType("gift_card", {})).toBe("gift_card");
});

it("shows a live sale with a code, a changed price and discounts on the customer screen", () => {
  const live = cart({
    promo, discountReason: "Other",
    items: [line({ overridePrice: 18, overrideReason: "Price match", lineDiscount: { mode: "percent", value: 10, reason: "Damaged" } })],
  });
  expect(displayMessageSchema.safeParse({ type: "cart_update", cart: live, appliedPromo: "SAVE", exchangeCredit: null }).success).toBe(true);
});

it("prints what a layaway customer paid and still owes", () => {
  const text = new TextDecoder("latin1").decode(formatPaymentReceipt({
    title: "LAYAWAY PAYMENT", storeName: "Park Supply", locationName: "Torrance", header: "PRACTICE - NOT A REAL SALE",
    cashierName: "Ana", customerName: "Maria", timestamp: new Date(NOW).toISOString(), details: ["1 x Work Jacket"],
    rows: [{ label: "Paid today, cash", amount: 20 }, { label: "Still owed", amount: 60, strong: true }],
  }, 58));
  expect(text).toContain("PRACTICE - NOT A REAL SALE");
  expect(text).toMatch(/LAYAWAY PAYMENT[\s\S]*1 x Work Jacket[\s\S]*Paid today, cash +\$20\.00[\s\S]*Still owed +\$60\.00/);
});
