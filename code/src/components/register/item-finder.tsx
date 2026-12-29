"use client";

import { useState } from "react";
import type { Product, ProductVariant } from "@/lib/domain/types";
import { barcodeKey } from "@/lib/catalog/barcode";
import { formatCurrency } from "@/lib/format";
import { variantLabel } from "@/lib/inventory/variant-label";
import { BpTouchInput } from "./bp-touch-input";

import "./register-form.css";

export interface FindableItem {
  productVariantId: string;
  productName: string;
  variantName: string;
  sku: string;
  barcode?: string | null;
  price: number;
}

const MAX_MATCHES = 8;

export function toFindableItems(products: Product[], variants: ProductVariant[]): FindableItem[] {
  const nameById = new Map(products.map((p) => [p.id, p.name]));
  return variants
    .filter((v) => v.price > 0 && nameById.has(v.productId))
    .map((v) => ({
      productVariantId: v.id, productName: nameById.get(v.productId)!, variantName: variantLabel(nameById.get(v.productId)!, v.name), sku: v.sku, barcode: v.barcode, price: v.price,
    }));
}

export function findItems(items: FindableItem[], text: string): FindableItem[] {
  const query = text.trim().toLowerCase();
  if (!query) return [];
  // A scan is an exact code. It must not also match items that contain it.
  const scanned = items.filter((i) => i.sku.toLowerCase() === query || (i.barcode && barcodeKey(i.barcode) === barcodeKey(query)));
  if (scanned.length > 0) return scanned;
  const words = query.split(/\s+/);
  return items
    .filter((i) => {
      const label = `${i.productName} ${i.variantName} ${i.sku}`.toLowerCase();
      return words.every((w) => label.includes(w));
    })
    .slice(0, MAX_MATCHES);
}

/** Scan or search for one size of an item, for panels that build their own list. */
export function ItemFinder({ label, items, onPick }: { label: string; items: FindableItem[]; onPick: (item: FindableItem) => void }) {
  const [search, setSearch] = useState("");
  const matches = findItems(items, search);
  const pick = (item: FindableItem) => {
    setSearch("");
    onPick(item);
  };
  return (
    <>
      <BpTouchInput
        label={label}
        isLabelHidden={false}
        value={search}
        onChange={setSearch}
        onEnter={() => matches.length === 1 && pick(matches[0])}
        placeholder="Scan or search items"
        data-testid="item-finder"
      />
      {search.trim() !== "" && (
        <ul className="rf-matches" aria-label="Matching items">
          {matches.map((item) => (
            <li key={item.productVariantId}>
              <button type="button" onClick={() => pick(item)}>
                <span><strong>{item.productName}</strong><br />{item.variantName}</span>
                <strong>{formatCurrency(item.price)}</strong>
              </button>
            </li>
          ))}
          {matches.length === 0 && <li className="rf-empty">No item matches. Check the tag or search by name.</li>}
        </ul>
      )}
    </>
  );
}
