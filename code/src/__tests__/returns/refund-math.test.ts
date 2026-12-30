import { describe, expect, it } from "vitest";
import { computeTotals } from "@/lib/cart/cart";
import type { Cart, CartLineItem } from "@/lib/cart/types";
import { settledTenderType, withoutSettlementMarks } from "@/lib/register/deposit-tender";
import { paidPerLine, type SoldLine } from "@/lib/returns/refund-math";

const line = (over: Partial<SoldLine>): SoldLine => ({ unitPrice: 10, quantity: 1, ...over });

/** Sell the lines the way the register does, then ask what was paid for each. */
function sold(lines: SoldLine[], cart: Partial<Cart> = {}) {
  const items = lines.map((l) => ({ modifierTotal: 0, modifierIds: [], ...l })) as unknown as CartLineItem[];
  const totals = computeTotals({ items, discountAmount: 0, discountMode: "fixed", taxRate: 0.1, ...cart } as Cart);
  const terms = paidPerLine(items, totals);
  const net = Number(terms.paid.reduce((s, p) => s + p, 0).toFixed(2));
  return { ...terms, totals, everything: Number((net + Number((net * terms.taxRate).toFixed(2))).toFixed(2)) };
}

describe("what the customer paid for each line", () => {
  it("keeps a line's own discount on that line", () => {
    const { paid } = sold([
      line({ unitPrice: 40, lineDiscount: { mode: "percent", value: 25 } }),
      line({ unitPrice: 100 }),
    ]);
    expect(paid).toEqual([30, 100]);
  });

  it("shares a discount on the whole sale by what was left to pay", () => {
    const { paid } = sold(
      [line({ unitPrice: 40, lineDiscount: { mode: "fixed", value: 20 } }), line({ unitPrice: 80 })],
      { discountAmount: 10, discountMode: "percent" },
    );
    expect(paid.map((p) => Number(p.toFixed(2)))).toEqual([18, 72]);
  });

  it("gives back the tax that was charged, not tax on tax-free discount", () => {
    const { taxRate } = sold([line({ unitPrice: 100 })], { discountAmount: 25, discountMode: "percent" });
    expect(taxRate).toBeCloseTo(0.1, 6);
  });

  it.each([
    ["plain", [line({ unitPrice: 19.99, quantity: 3 })], {}],
    ["whole-sale discount", [line({ unitPrice: 45.99 }), line({ unitPrice: 12.49, quantity: 2 })], { discountAmount: 25, discountMode: "percent" }],
    ["line discount and modifiers", [line({ unitPrice: 30, modifierTotal: 5, quantity: 2, lineDiscount: { mode: "fixed", value: 7.77 } }), line({ unitPrice: 3.33 })], { discountAmount: 4 }],
    ["changed price", [line({ unitPrice: 30, overridePrice: 21.5 }), line({ unitPrice: 8 })], {}],
    ["odd tax rate", [line({ unitPrice: 54.95, lineDiscount: { mode: "percent", value: 15 } })], { taxRate: 0.1025 }],
  ] as [string, SoldLine[], Partial<Cart>][])("returning everything gives back exactly the total: %s", (_name, lines, cart) => {
    const { everything, totals } = sold(lines, cart);
    expect(everything).toBe(totals.grandTotal);
  });

  it("refunds nothing for a free line", () => {
    const { paid } = sold([line({ unitPrice: 22, overridePrice: 0 }), line({ promoCodeId: "p", overridePrice: 0 }), line({ unitPrice: 10 })]);
    expect(paid).toEqual([0, 0, 10]);
  });

  it("never refunds more than was paid from a damaged row", () => {
    const items = [line({ unitPrice: 10 })];
    expect(paidPerLine(items, { subtotal: 10, discountTotal: -50, taxTotal: 900 })).toEqual({ paid: [10], taxRate: 0.5 });
    expect(paidPerLine(items, { subtotal: 10, discountTotal: 99, taxTotal: 1 })).toEqual({ paid: [0], taxRate: 0 });
    expect(paidPerLine(items, { subtotal: 0, discountTotal: 0, taxTotal: 1 })).toEqual({ paid: [0], taxRate: 0 });
    expect(paidPerLine([line({ lineDiscount: { mode: "fixed", value: 9 } })], { subtotal: 10, discountTotal: 2, taxTotal: 0 }).paid[0]).toBeCloseTo(8, 6);
  });
});

describe("how an exchange credit was first paid", () => {
  it("follows the original payment, and older rows stay store credit", () => {
    expect(settledTenderType("store_credit", { exchange_credit: "true", paid_by: "card" })).toBe("card");
    expect(settledTenderType("store_credit", { exchange_credit: "true" })).toBe("store_credit");
    expect(settledTenderType("store_credit", { paid_by: "cash" })).toBe("store_credit");
  });

  it("can't be claimed by the register", () => {
    expect(withoutSettlementMarks({ exchange_credit: "true", paid_by: "cash", gift_card_id: "g" })).toEqual({ gift_card_id: "g" });
    expect(withoutSettlementMarks(undefined)).toEqual({});
  });
});
