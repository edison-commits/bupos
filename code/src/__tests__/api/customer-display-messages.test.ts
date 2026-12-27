import { describe, expect, it } from "vitest";
import {
  addBundle,
  addFreeItem,
  addItem,
  computeTotals,
  createCart,
  setDiscount,
  setDiscountMode,
  setLineDiscount,
  setPriceOverride,
} from "@/lib/cart/cart";
import type { Cart, DiscountMode } from "@/lib/cart/types";
import { displayMessageSchema } from "@/lib/validation/display-message";

const POLO = "11111111-1111-4111-8111-111111111111";

/** A cart carrying everything the register can put on one. */
function fullCart(mode: DiscountMode): Cart {
  let cart = createCart("session", "employee", "location");
  cart = addItem(cart, {
    productVariantId: POLO,
    productName: "Polo",
    variantName: "M",
    sku: "POLO-M",
    unitPrice: 34,
    quantity: 2,
    modifierIds: ["hem"],
    modifierTotal: 5,
  });
  cart = setLineDiscount(cart, cart.items[0].id, { mode, value: 10, reason: "Damaged" });
  cart = setPriceOverride(cart, cart.items[0].id, 30);
  cart = addBundle(cart, {
    id: "22222222-2222-4222-8222-222222222222",
    name: "Uniform set",
    bundlePrice: 80,
    items: [{ productVariantId: POLO, quantity: 1 }],
  });
  cart = addFreeItem(
    cart,
    { id: "33333333-3333-4333-8333-333333333333", name: "One size", sku: "TOTE", price: 18, productName: "Tote" },
    "44444444-4444-4444-8444-444444444444",
  );
  cart = setDiscount(setDiscountMode(cart, mode), 5);
  return { ...cart, customerId: "customer", customerName: "Maya Rivera", taxRate: 0.095 };
}

describe("customer display messages", () => {
  for (const mode of ["fixed", "percent"] as const) {
    for (const type of ["cart_update", "payment_started", "receipt"] as const) {
      it(`accepts a ${type} for a cart with ${mode} discounts, and totals it like the register`, () => {
        const cart = fullCart(mode);
        const parsed = displayMessageSchema.safeParse({ type, cart, appliedPromo: null, exchangeCredit: null });
        expect(parsed.error?.issues).toBeUndefined();
        if (!parsed.success || parsed.data.type === "cart_clear" || !parsed.data.cart) throw new Error("no cart");
        expect(computeTotals(parsed.data.cart)).toEqual(computeTotals(cart));
      });
    }
  }

  it("still refuses a cart it does not understand", () => {
    const cart = createCart("session", "employee", "location");
    expect(displayMessageSchema.safeParse({ type: "cart_update", cart: { ...cart, discountMode: "amount" } }).success).toBe(false);
    expect(displayMessageSchema.safeParse({ type: "cart_update", cart: { ...cart, note: "hi" } }).success).toBe(false);
  });
});
