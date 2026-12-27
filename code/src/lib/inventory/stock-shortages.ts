import type { CartLineItem } from "@/lib/cart/types";
import { variantLabel } from "./variant-label";

export interface StockShortage {
  productVariantId: string;
  /** What to call it on screen, such as "Classic work pant, Khaki 34 × 32". */
  label: string;
  onHand: number;
  selling: number;
}

/**
 * Items in the sale that the stock count says aren't there. The register warns
 * about these and still sells them.
 *
 * An item with no count at all is left out: unknown is not the same as zero.
 */
export function findStockShortages(
  items: CartLineItem[],
  onHandByVariant: ReadonlyMap<string, number>,
): StockShortage[] {
  const selling = new Map<string, { quantity: number; label: string }>();
  const add = (id: string, quantity: number, label: string) => {
    const seen = selling.get(id);
    selling.set(id, { quantity: (seen?.quantity ?? 0) + quantity, label: seen?.label ?? label });
  };
  for (const item of items) {
    if (item.bundleId) {
      for (const part of item.bundleComponents ?? []) {
        add(part.productVariantId, part.quantity * item.quantity, `Part of ${item.productName}`);
      }
    } else {
      add(item.productVariantId, item.quantity, [item.productName, variantLabel(item.productName, item.variantName)].filter(Boolean).join(", "));
    }
  }
  const shortages: StockShortage[] = [];
  for (const [productVariantId, { quantity, label }] of selling) {
    const onHand = onHandByVariant.get(productVariantId);
    if (onHand !== undefined && quantity > onHand) {
      shortages.push({ productVariantId, label, onHand, selling: quantity });
    }
  }
  return shortages;
}
