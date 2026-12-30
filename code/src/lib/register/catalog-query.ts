import "server-only";

import type { CatalogPage, CatalogRow, CatalogScope } from "./catalog-rows";

/** Items in one part: about 1.3 MB of text, a small share of a Worker's 128 MB. */
export const CATALOG_PAGE_SIZE = 4000;

export interface CatalogPageRequest extends CatalogScope {
  /** Last item of the part before this one. */
  after?: string;
  /** Last item this part may hold, so that several parts can be read at once. */
  until?: string;
  /** Only items whose name, price, stock or similar changed since this time. */
  since?: string;
  pageSize?: number;
}

/**
 * One part of the catalog as JSON text (a CatalogPage). Postgres writes the
 * JSON and it is passed on as it is, so the server never holds the items as
 * objects.
 */
export async function readCatalogPage(request: CatalogPageRequest): Promise<string> {
  if (!process.env.USE_POSTGRES) return JSON.stringify(await readFromJsonStore(request));

  const { orgQuery } = await import("@/lib/supabase-rest");
  const limit = request.pageSize ?? CATALOG_PAGE_SIZE;
  const { rows } = await orgQuery(
    request.organizationId,
    `WITH page AS (
       SELECT v.id, json_build_array(
                v.id, p.id, p.name, p.slug, p.category_id, p.is_active, p.is_touch_favorite, p.default_variant_id,
                coalesce(v.sku, ''), v.barcode, v.name, v.size_label, v.waist, v.inseam, v.fit, v.color_label,
                v.price, v.is_active, il.on_hand
              ) AS item
         FROM product_variants v
         JOIN products p ON p.id = v.product_id AND p.organization_id = $1
         LEFT JOIN inventory_levels il
           ON il.product_variant_id = v.id AND il.location_id = $2 AND il.organization_id = $1
        WHERE v.organization_id = $1
          AND ($3::uuid IS NULL OR v.id > $3::uuid)
          AND ($6::uuid IS NULL OR v.id <= $6::uuid)
          AND ($4::timestamptz IS NULL
               OR v.updated_at >= $4::timestamptz OR p.updated_at >= $4::timestamptz OR il.updated_at >= $4::timestamptz)
        ORDER BY v.id
        LIMIT $5
     )
     SELECT json_build_object(
       'organizationId', $1::uuid,
       'locationId', $2::uuid,
       'rows', (SELECT coalesce(json_agg(item ORDER BY id), '[]') FROM page),
       'next', (SELECT id FROM page ORDER BY id OFFSET $5 - 1 LIMIT 1),
       'total', (SELECT count(*) FROM product_variants v
                   JOIN products p ON p.id = v.product_id AND p.organization_id = $1
                  WHERE v.organization_id = $1),
       'asOf', now()
     )::text AS page`,
    [request.organizationId, request.locationId, request.after ?? null, request.since ?? null, limit, request.until ?? null],
  );
  return rows[0].page as string;
}

/** The JSON-file store used in development without a database: everything in one part. */
async function readFromJsonStore({ organizationId, locationId }: CatalogScope): Promise<CatalogPage> {
  const { readStore } = await import("@/lib/persistence/store");
  const store = await readStore();
  const products = new Map(store.products.map((p) => [p.id, p]));
  const stock = new Map(store.inventory.filter((i) => i.locationId === locationId).map((i) => [i.productVariantId, i.onHand]));
  const rows = store.variants.flatMap((v): CatalogRow[] => {
    const p = products.get(v.productId);
    if (!p) return [];
    return [[
      v.id, p.id, p.name, p.slug, p.categoryId, p.isActive, p.isTouchFavorite, p.defaultVariantId ?? null,
      v.sku, v.barcode ?? null, v.name, v.sizeLabel ?? null, v.waist ?? null, v.inseam ?? null, v.fit ?? null,
      v.colorLabel ?? null, v.price, v.isActive, stock.get(v.id) ?? null,
    ]];
  });
  return { organizationId, locationId, rows, next: null, total: rows.length, asOf: new Date().toISOString() };
}
