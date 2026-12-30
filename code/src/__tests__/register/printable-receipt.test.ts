import { describe, expect, it } from "vitest";
import type { ReceiptData } from "@/components/register/usePOSTerminal";
import { formatPrintableReceipt, wrapText } from "@/lib/receipt/escpos-receipt";
import {
  printableFromRegister,
  receiptHeadline,
  tendersAsHandedOver,
  toReceiptLine,
  touchesCash,
  type PrintableReceipt,
} from "@/lib/receipt/printable-receipt";

const ID = "a1b2c3d4-0000-4000-8000-000000000001";

const sale = (over: Partial<ReceiptData> = {}) => ({
  transactionId: ID,
  cart: { id: "cart", items: [{ productName: "Polo", variantName: "Navy M", unitPrice: 20, modifierTotal: 5, quantity: 2 }] },
  totals: { subtotal: 40, modifiersTotal: 10, discountTotal: 5, taxTotal: 3.6, grandTotal: 48.6, itemCount: 2 },
  tenders: [{ type: "cash", amount: 60 }],
  changeDue: 11.4,
  timestamp: "2026-12-26T20:00:00.000Z",
  loyaltyPointsEarned: 0,
  loyaltyPointsRedeemed: 0,
  ...over,
}) as unknown as ReceiptData;

const store = { storeName: "Casualwear", locationName: "Main St", receiptFooter: "Returns within 30 days", cashierName: "Casey C." };
const text = (r: PrintableReceipt, paper: 80 | 58 = 80) => new TextDecoder("latin1").decode(formatPrintableReceipt(r, paper));

describe("printable receipt", () => {
  it("carries the committed amounts and the store's own number", () => {
    const r = printableFromRegister(sale(), store);
    expect(r).toMatchObject({
      saleNumber: "A1B2C3D4", kind: "sale", reprint: false,
      subtotal: 50, discountTotal: 5, taxTotal: 3.6, grandTotal: 48.6, changeDue: 11.4,
      tenders: [{ type: "cash", amount: 60 }],
      lines: [{ name: "Polo", variant: "Navy M", quantity: 2, unitPrice: 25, lineTotal: 50, discount: 0 }],
    });
    expect(r.subtotal - r.discountTotal + r.taxTotal).toBeCloseTo(r.grandTotal, 2);
  });

  it("gives a queued offline sale no number, because the store has not issued one", () => {
    const r = printableFromRegister(sale({ queued: true }), store);
    expect(r.saleNumber).toBeNull();
    expect(text(r)).not.toContain("A1B2C3D4");
    expect(text(r)).toContain("Saved offline");
  });

  it("uses the overridden price when a manager changed it", () => {
    expect(toReceiptLine({ productName: "Polo", variantName: "Polo", unitPrice: 20, overridePrice: 0, quantity: 3 }))
      .toMatchObject({ variant: "", unitPrice: 0, lineTotal: 0 });
  });

  it("does not repeat the product name in the variant", () => {
    const variant = (variantName: string) => toReceiptLine({ productName: "Polo", variantName, unitPrice: 1, quantity: 1 }).variant;
    expect(["Polo", "Polo M Navy", "M Navy", "Polonaise"].map(variant)).toEqual(["", "M Navy", "M Navy", "Polonaise"]);
  });

  it.each([
    ["stored net of change", [{ type: "cash", amount: 48.6 }], [{ type: "cash", amount: 60 }]],
    ["already as handed over", [{ type: "cash", amount: 60 }], [{ type: "cash", amount: 60 }]],
    ["split, change from cash", [{ type: "card", amount: 40 }, { type: "cash", amount: 8.6 }], [{ type: "card", amount: 40 }, { type: "cash", amount: 20 }]],
  ])("shows the cash handed over: %s", (_name, stored, shown) => {
    expect(tendersAsHandedOver(stored, 48.6, 11.4)).toEqual(shown);
  });

  it("knows when the cashier needs the drawer", () => {
    expect(touchesCash({ changeDue: 0, tenders: [{ type: "card", amount: 5 }] })).toBe(false);
    expect(touchesCash({ changeDue: 0, tenders: [{ type: "cash", amount: 5 }] })).toBe(true);
    expect(touchesCash({ changeDue: 0, tenders: [{ type: "cash", amount: -5 }] })).toBe(true);
  });
});

describe("ESC/POS receipt", () => {
  it.each([[80, 48], [58, 32]] as const)("keeps every line within %i mm paper", (paper, width) => {
    const r = printableFromRegister(sale(), {
      ...store,
      receiptFooter: "A long returns policy that has to wrap over several lines on either paper width we support",
    });
    r.lines[0].name = "Heavyweight long sleeve pocket work shirt with reinforced elbows";
    const printed = text(r, paper).split("\n").map((l) => l.replace(/\x1b[@aEdp!][\s\S]?|\x1d[!VB][\s\S]?/g, ""));
    for (const line of printed) expect(line.length, JSON.stringify(line)).toBeLessThanOrEqual(width);
  });

  it("marks a reprint and never opens the drawer by itself", () => {
    const r = { ...printableFromRegister(sale(), store), reprint: true };
    expect(text(r)).toContain("*** REPRINT ***");
    expect(text(r)).not.toContain("\x1bp");
    expect(text(printableFromRegister(sale(), store))).not.toContain("REPRINT");
  });

  it("names the original sale on a return", () => {
    const r = printableFromRegister(sale({
      variant: "return", referenceSaleNumber: "FFFF0000", changeDue: 0,
      totals: { subtotal: -20, modifiersTotal: 0, discountTotal: 0, taxTotal: -1.6, grandTotal: -21.6, itemCount: 0 },
      tenders: [{ type: "cash", amount: -21.6 }] as ReceiptData["tenders"],
    }), store);
    expect(text(r)).toContain("Against sale FFFF0000");
    expect(text(r)).toContain("Refund, Cash");
  });

  it("wraps at spaces and splits a word longer than the paper", () => {
    expect(wrapText("one two three", 7)).toEqual(["one two", "three"]);
    expect(wrapText("abcdefghij", 4)).toEqual(["abcd", "efgh", "ij"]);
  });
});

describe("exchange receipt", () => {
  const line = (productName: string, unitPrice: number) => ({ productName, variantName: "", unitPrice, quantity: 1 });
  const exchange = (o: { back: number; next: number; refund?: number; paid?: number; change?: number }) => printableFromRegister(sale({
    variant: "return", referenceSaleNumber: "FFFF0000", changeDue: o.change ?? 0,
    cart: { id: "cart", items: [line("Old shirt", o.back)] } as unknown as ReceiptData["cart"],
    totals: { subtotal: -o.back, modifiersTotal: 0, discountTotal: 0, taxTotal: 0, grandTotal: -o.back, itemCount: 1 },
    tenders: o.refund ? [{ type: "cash", amount: o.refund }] : [],
    exchange: { saleNumber: "EEEE1111", items: [line("New jacket", o.next)], total: o.next, tenders: o.paid ? [{ type: "cash", amount: o.paid }] : [] },
  }), store);

  it.each([
    ["customer pays with the right money", { back: 50, next: 80, paid: 30 }, { label: "Customer paid", amount: 30 }, ["Paid, Cash"], true],
    ["customer gets change", { back: 50, next: 80, paid: 30, change: 10 }, { label: "Change due", amount: 10 }, ["Paid, Cash", "Change"], true],
    ["customer gets money back", { back: 80, next: 50, refund: 30 }, { label: "Refund", amount: 30 }, ["Refund, Cash"], true],
    ["same price", { back: 50, next: 50 }, { label: "Even exchange", amount: 0 }, ["Even exchange"], false],
  ])("shows only the money that moved: %s", (_name, amounts, headline, rows, drawer) => {
    const r = exchange(amounts);
    expect(receiptHeadline(r)).toEqual(headline);
    expect(touchesCash(r)).toBe(drawer);
    const printed = text(r);
    for (const row of rows) expect(printed).toContain(row);
    expect(printed).toContain("EXCHANGE");
    expect(printed).toContain("Old shirt");
    expect(printed).toContain("New items, sale EEEE1111");
    expect(printed).toContain("New jacket");
  });

  it("shows the cash handed over, with the change under it", () => {
    expect(exchange({ back: 50, next: 80, paid: 30, change: 10 }).exchange!.paid).toEqual([{ type: "cash", amount: 40 }]);
  });
});
