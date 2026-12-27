import { barcodeForms } from "./barcode";

export interface FoundItem {
  variantId: string;
  productId: string;
  productName: string;
  variantName: string;
  sku: string;
  price: number;
}

export interface ItemSearchResult {
  items: FoundItem[];
  /** The text is exactly one item's SKU or barcode, as a scanner would send it. */
  exact: boolean;
}

export const ITEM_SEARCH_LIMIT = 50;

/** SQL and values that find active items whose name, size, SKU or barcode holds every word typed. */
export function itemSearchQuery(organizationId: string, text: string): { sql: string; values: unknown[] } {
  const words = text.trim().toLowerCase().split(/\s+/).slice(0, 8).map((w) => `%${w.replace(/[%_\\]/g, "\\$&")}%`);
  return {
    sql: `SELECT v.id, v.product_id, p.name AS product_name, v.name AS variant_name, v.sku, v.price,
                 (lower(v.sku) = $3 OR lower(v.barcode) = ANY($4::text[])) IS TRUE AS exact
            FROM product_variants v
            JOIN products p ON p.id = v.product_id AND p.organization_id = $1
           WHERE v.organization_id = $1 AND v.is_active AND p.is_active
             AND ((lower(v.sku) = $3 OR lower(v.barcode) = ANY($4::text[]))
                  OR lower(concat_ws(' ', p.name, v.name, v.sku, v.barcode)) LIKE ALL($2::text[]))
           ORDER BY exact DESC, p.name, v.name, v.id
           LIMIT ${ITEM_SEARCH_LIMIT}`,
    values: [organizationId, words, text.trim().toLowerCase(), barcodeForms(text.trim().toLowerCase())],
  };
}
