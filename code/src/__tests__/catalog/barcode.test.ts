import { describe, expect, it } from "vitest";
import { barcodeForms, barcodeKey } from "@/lib/catalog/barcode";
import { findItems } from "@/components/register/item-finder";

describe("barcodes", () => {
  it("treats a 12-digit UPC and its 13-digit form with a leading 0 as the same", () => {
    expect(barcodeKey("0012345678905")).toBe(barcodeKey("012345678905"));
    expect(barcodeForms("0012345678905")).toEqual(barcodeForms("012345678905"));
  });
  it("leaves every other code alone", () => {
    expect(barcodeKey("4006381333931")).toBe("4006381333931");
    expect(barcodeKey(" AB-12 ")).toBe("ab-12");
    expect(barcodeForms("0123")).toEqual(["0123"]);
    expect(barcodeKey(null)).toBe("");
  });
  it.each(["0012345678905", "012345678905"])("finds an item by scanning %s", (code) => {
    const item = { productVariantId: "v", productName: "Pant", variantName: "34x32", sku: "1", price: 5 };
    const other = { ...item, productVariantId: "w", sku: "2", barcode: "" };
    expect(findItems([other, { ...item, barcode: "0012345678905" }], code).map((i) => i.productVariantId)).toEqual(["v"]);
    expect(findItems([other, { ...item, barcode: "012345678905" }], code).map((i) => i.productVariantId)).toEqual(["v"]);
  });
});
