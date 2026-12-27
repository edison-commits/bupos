import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

import { buildSizeGrid, compareSizes, sizeChoices } from "@/lib/catalog/size-grid";
import { baseSizeLabel, parseWaistInseam, resolveSizeFields } from "@/lib/catalog/variant-size";
import { SizeGrid } from "@/components/register/size-grid";
import type { Product, ProductVariant } from "@/lib/domain/types";

let n = 0;
const v = (over: Partial<ProductVariant>): ProductVariant => {
  n++;
  return { id: `v${n}`, organizationId: "o", productId: "p", sku: `S${n}`, name: over.sizeLabel ?? `Item ${n}`, price: 10, isActive: true, createdAt: "", updatedAt: "", ...over };
};
const skus = (cells: (ProductVariant | null)[]) => cells.map((c) => c?.sku ?? null);

describe("reading waist and inseam from a size", () => {
  it.each([
    ["32x30", "32", "30"], ["32 X 30", "32", "30"], ["32 × 30", "32", "30"], ["W32 L30", "32", "30"],
    ["W32xL30", "32", "30"], ["32W/30L", "32", "30"], ["32W x 30L", "32", "30"], ["33x33.5", "33", "33.5"],
  ])("%s", (label, waist, inseam) => expect(parseWaistInseam(label)).toEqual({ waist, inseam }));

  it.each(["M", "30", "34/36", "30-32", "16x34", "6x8", "10.5 W", "2XL", "", undefined, "32x30 Relaxed"])(
    "leaves %s alone", (label) => expect(parseWaistInseam(label)).toBeNull());
});

describe("what is stored for a size", () => {
  it("splits a waist by inseam label and keeps the fit in the full label", () => {
    expect(resolveSizeFields({ sizeLabel: "32x30", fit: " Relaxed " })).toEqual({ sizeLabel: "32x30 Relaxed", waist: "32", inseam: "30", fit: "Relaxed" });
  });
  it("builds the label when an import gives separate columns", () => {
    expect(resolveSizeFields({ waist: "32", inseam: "Unhemmed" })).toMatchObject({ sizeLabel: "32xUnhemmed", waist: "32", inseam: "Unhemmed" });
  });
  it("gives the same answer when run on its own result", () => {
    for (const input of [{ sizeLabel: "L", fit: "Tall" }, { waist: "32", inseam: "30", fit: "Slim" }, { sizeLabel: "M" }, {}]) {
      const once = resolveSizeFields(input);
      expect(resolveSizeFields(once)).toEqual(once);
    }
  });
  it("strips the fit back off for editing", () => {
    expect(baseSizeLabel({ sizeLabel: "L Tall", fit: "tall" })).toBe("L");
    expect(baseSizeLabel({ sizeLabel: "Tall", fit: "Tall" })).toBe("Tall");
  });
});

describe("arranging sizes", () => {
  it("orders sizes the way a rack does", () => {
    expect(["2XL", "10", "S", "9.5", "XL", "One size", "XS", "M", "8", "L", "3XL", "XXL"].sort(compareSizes))
      .toEqual(["XS", "S", "M", "L", "XL", "2XL", "XXL", "3XL", "8", "9.5", "10", "One size"]);
  });

  it("puts waist across and inseam down, with gaps for sizes that are not made", () => {
    const a = v({ sizeLabel: "34x32" }), b = v({ sizeLabel: "30x30" }), c = v({ waist: "34", inseam: "30" });
    const grid = buildSizeGrid([a, b, c]);
    expect(grid).toMatchObject({ kind: "waist-inseam", columns: ["30", "34"], others: [] });
    expect(grid.rows.map((r) => [r.label, ...skus(r.cells)])).toEqual([["30", b.sku, c.sku], ["32", null, a.sku]]);
  });

  it("keeps the same columns for every color and shows only the chosen color", () => {
    const navy = v({ sizeLabel: "30x30", colorLabel: "Navy" }), black = v({ sizeLabel: "44x30", colorLabel: "Black" });
    expect(sizeChoices([navy, black]).colors).toEqual(["Black", "Navy"]);
    expect(skus(buildSizeGrid([navy, black], "navy").rows[0].cells)).toEqual([navy.sku, null]);
    expect(skus(buildSizeGrid([navy, black], "Black").rows[0].cells)).toEqual([null, black.sku]);
  });

  it("shows size across and fit down for tops", () => {
    const l = v({ sizeLabel: "L" }), lt = v({ sizeLabel: "L Tall", fit: "Tall" });
    const grid = buildSizeGrid([lt, l]);
    expect(grid).toMatchObject({ kind: "size-fit", columns: ["L"] });
    expect(grid.rows.map((r) => [r.label, ...skus(r.cells)])).toEqual([["Standard", l.sku], ["Tall", lt.sku]]);
  });

  it("uses one run of sizes when there is nothing to cross", () => {
    expect(buildSizeGrid([v({ sizeLabel: "30" }), v({ sizeLabel: "28" })])).toMatchObject({ kind: "sizes", columns: ["28", "30"] });
  });

  it("never loses an item, whatever its labels", () => {
    const odd = [
      v({ sizeLabel: "32x30", colorLabel: "Navy" }), v({ sizeLabel: "32x30", colorLabel: "navy " }),
      v({ sizeLabel: "32x30 Slim", fit: "Slim", colorLabel: "Navy" }), v({ sizeLabel: "32", colorLabel: "Navy" }),
      v({ waist: "32", colorLabel: "Navy" }), v({ name: "Sample" }), v({ sizeLabel: "XL", fit: "Tall", colorLabel: "Black" }),
    ];
    const { colors, fits } = sizeChoices(odd);
    const found = new Set<string>();
    for (const color of colors) for (const fit of fits) {
      const grid = buildSizeGrid(odd, color, fit);
      const shown = [...grid.rows.flatMap((r) => r.cells).filter((x) => x !== null), ...grid.others].map((x) => x.sku);
      expect(new Set(shown).size).toBe(shown.length);
      shown.forEach((s) => found.add(s));
    }
    expect(found).toEqual(new Set(odd.map((o) => o.sku)));
  });
});

describe("the picker", () => {
  const product = { id: "p", name: "Work pant", slug: "work-pant" } as Product;
  const draw = (variants: ProductVariant[], stock: [string, number][], extra: object = {}) =>
    renderToStaticMarkup(<SizeGrid product={product} variants={variants} stockByVariantId={new Map(stock)} isOnline onPick={() => {}} onBack={() => {}} {...extra} />);

  it("tells zero stock apart from never counted", () => {
    const a = v({ sizeLabel: "32x30" }), b = v({ sizeLabel: "34x30" });
    const html = draw([a, b], [[a.id, 0]]);
    expect(html).toContain('aria-label="32 x 30, 0 in stock"');
    expect(html).toContain('aria-label="34 x 30, not counted"');
  });

  it("shows a count below zero as 0", () => {
    const a = v({ sizeLabel: "32x30" });
    expect(draw([a], [[a.id, -2]])).toContain('aria-label="32 x 30, 0 in stock"');
  });

  it("shows each price when sizes cost different amounts", () => {
    const html = draw([v({ sizeLabel: "L" }), v({ sizeLabel: "3XL", price: 13 })], []);
    expect(html).toContain("$10.00 to $13.00");
    expect(html).toContain("3XL, $13.00");
  });

  it("marks what is in the sale and says when counts are from before going offline", () => {
    const a = v({ sizeLabel: "32x30" });
    const html = draw([a], [[a.id, 5]], { inSaleByVariantId: new Map([[a.id, 2]]), isOnline: false });
    expect(html).toContain("5 in stock, 2 in this sale");
    expect(html).toContain("You are offline");
  });
});
