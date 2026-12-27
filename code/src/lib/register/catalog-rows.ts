import type { InventoryLevel, Product, ProductVariant } from "@/lib/domain/types";

/**
 * One size of one product, as /api/register/catalog sends it and as the
 * register's browser stores it. A plain list instead of an object, because a
 * store can have more than 30,000 of these. The SQL in catalog-query.ts builds
 * the same order; change CATALOG_FORMAT when either changes.
 */
export type CatalogRow = [
  variantId: string,
  productId: string,
  productName: string,
  productSlug: string,
  categoryId: string,
  productActive: boolean,
  favorite: boolean,
  defaultVariantId: string | null,
  sku: string,
  barcode: string | null,
  variantName: string,
  sizeLabel: string | null,
  waist: string | null,
  inseam: string | null,
  fit: string | null,
  colorLabel: string | null,
  price: number,
  variantActive: boolean,
  /** Units at the register's store. Null when the item was never counted there. */
  onHand: number | null,
];

/** Copies saved in another format are thrown away and fetched again. */
export const CATALOG_FORMAT = 1;

export interface CatalogPage {
  organizationId: string;
  locationId: string;
  rows: CatalogRow[];
  /** Ask for the next part with this. Null on the last one. */
  next: string | null;
  /** Items the store has in all, to notice deleted ones. */
  total: number;
  /** Database time when this part was read. */
  asOf: string;
}

export interface CatalogScope {
  organizationId: string;
  locationId: string;
}

export interface Catalog {
  products: Product[];
  variants: ProductVariant[];
  inventory: InventoryLevel[];
}

export const EMPTY_CATALOG: Catalog = { products: [], variants: [], inventory: [] };

const byName = new Intl.Collator("en", { numeric: true, sensitivity: "base" });

/** Rows in the shapes the sell screen works with, favorites first and then by name. */
export function toCatalog(rows: Iterable<CatalogRow>, { organizationId, locationId }: CatalogScope): Catalog {
  const products = new Map<string, Product>();
  const variants: ProductVariant[] = [];
  const inventory: InventoryLevel[] = [];
  // The register never shows when an item was made or changed.
  const undated = { createdAt: "", updatedAt: "" };
  for (const [
    id, productId, productName, slug, categoryId, productActive, isTouchFavorite, defaultVariantId, sku, barcode,
    name, sizeLabel, waist, inseam, fit, colorLabel, price, isActive, onHand,
  ] of rows) {
    if (!products.has(productId)) {
      products.set(productId, {
        ...undated, id: productId, organizationId, categoryId, name: productName, slug, isActive: productActive,
        isTouchFavorite, defaultVariantId: defaultVariantId ?? undefined, modifierGroupIds: [],
      });
    }
    variants.push({
      ...undated, id, organizationId, productId, sku, barcode: barcode ?? undefined, name,
      sizeLabel: sizeLabel ?? undefined, waist: waist ?? undefined, inseam: inseam ?? undefined, fit: fit ?? undefined,
      colorLabel: colorLabel ?? undefined, price, isActive,
    });
    if (onHand !== null) {
      inventory.push({ ...undated, id, organizationId, locationId, productVariantId: id, onHand, reserved: 0, reorderPoint: 0 });
    }
  }
  return {
    products: [...products.values()].sort(
      (a, b) => Number(b.isTouchFavorite) - Number(a.isTouchFavorite) || byName.compare(a.name, b.name),
    ),
    variants,
    inventory,
  };
}
