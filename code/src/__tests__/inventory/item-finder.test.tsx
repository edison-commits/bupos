import { describe, expect, it } from "vitest";
import { findItems, type FindableItem } from "@/components/register/item-finder";
import { totalWithTax } from "@/lib/cart/total-with-tax";

const item = (over: Partial<FindableItem>): FindableItem => ({
  productVariantId: over.sku ?? "x", productName: "Classic work pant", variantName: "Khaki, 34 x 32", sku: "WP34", price: 34.99, ...over,
});

describe("findItems", () => {
  const items = [item({ sku: "WP34" }), item({ sku: "WP34L", variantName: "Khaki, 34 x 34" }), item({ sku: "PO1", productName: "Polo", variantName: "Navy, M", barcode: "00123" })];
  it("returns only the scanned item, even when other codes contain it", () => {
    expect(findItems(items, "wp34").map((i) => i.sku)).toEqual(["WP34"]);
    expect(findItems(items, "00123").map((i) => i.sku)).toEqual(["PO1"]);
  });
  it("matches every word in any order, and nothing for an empty search", () => {
    expect(findItems(items, "34 khaki work").map((i) => i.sku)).toEqual(["WP34", "WP34L"]);
    expect(findItems(items, "navy pant")).toEqual([]);
    expect(findItems(items, "  ")).toEqual([]);
  });
});

it("adds tax in whole cents", () => {
  expect(totalWithTax([{ price: 34.99, quantity: 1 }, { price: 29.99, quantity: 1 }], 0.11)).toEqual({ subtotal: 64.98, tax: 7.15, total: 72.13 });
  // 199.5 cents of tax rounds up, although 2850 * 0.07 is not exactly 199.5.
  expect(totalWithTax([{ price: 28.5, quantity: 1 }], 0.07).tax).toBe(2);
  expect(totalWithTax([{ price: 0.1, quantity: 3 }], 0)).toEqual({ subtotal: 0.3, tax: 0, total: 0.3 });
});
