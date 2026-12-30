import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { StockWarning } from "@/components/register/stock-warning";
import { findStockShortages } from "@/lib/inventory/stock-shortages";
import type { CartLineItem } from "@/lib/cart/types";

const line = (over: Partial<CartLineItem>): CartLineItem => ({
  id: Math.random().toString(), productVariantId: "pant", productName: "Work pant", variantName: "Khaki 34",
  sku: "WP34", unitPrice: 30, quantity: 1, modifierIds: [], modifierTotal: 0, ...over,
});

describe("findStockShortages", () => {
  it("adds up the same item across lines", () => {
    const stock = new Map([["pant", 2]]);
    expect(findStockShortages([line({}), line({})], stock)).toEqual([]);
    expect(findStockShortages([line({ quantity: 2 }), line({})], stock)).toEqual([
      { productVariantId: "pant", label: "Work pant, Khaki 34", onHand: 2, selling: 3 },
    ]);
  });

  it("does not warn about an item that has no count", () => {
    expect(findStockShortages([line({})], new Map())).toEqual([]);
  });

  it("checks the parts of a bundle", () => {
    const bundle = line({
      productVariantId: "set", bundleId: "set", productName: "Starter set", quantity: 2,
      bundleComponents: [{ productVariantId: "pant", quantity: 1 }],
    });
    expect(findStockShortages([bundle], new Map([["pant", 1]]))).toEqual([
      { productVariantId: "pant", label: "Part of Starter set", onHand: 1, selling: 2 },
    ]);
  });
});

it("tells the cashier the sale can go ahead, and never shows a count below zero", () => {
  const html = renderToStaticMarkup(
    <StockWarning shortages={[{ productVariantId: "pant", label: "Work pant, Khaki 34", onHand: -3, selling: 1 }]} />,
  );
  expect(html).toContain("You can still sell this");
  expect(html).toContain("BUPOS shows 0 in stock, and this sale has 1.");
});

it("stays one line tall however many items are short", () => {
  const html = renderToStaticMarkup(
    <StockWarning shortages={["Polo", "Work pant", "Scrub top"].map((label) => ({ productVariantId: label, label, onHand: 0, selling: 1 }))} />,
  );
  expect(html).toMatch(/<summary>The stock count is too low for 3 items\. You can still sell these\.<\/summary>/);
  expect(html).not.toMatch(/<details[^>]* open/);
  expect(html.match(/<li>/g)).toHaveLength(3);
});
