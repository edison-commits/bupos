import { NextResponse } from "next/server";
import { z } from "zod";
import { withAdminAuth } from "@/lib/api/with-auth";
import { safeErr } from "@/lib/logging/safe-err";
import { orgQuery } from "@/lib/supabase-rest";
import type { MarginReport } from "@/lib/reports/margins";

// The only column expressions that can reach ORDER BY.
const SORTS = {
  productName: "lower(product_name)",
  variant: "lower(variant_name)",
  sku: "lower(sku)",
  price: "price",
  cost: "cost",
  marginDollar: "margin_dollar",
  marginPercent: "margin_percent",
  onHand: "on_hand",
  potentialRevenue: "on_hand * price",
} as const;

const querySchema = z.object({
  category: z.string().uuid().optional(),
  sort: z.enum(Object.keys(SORTS) as [keyof typeof SORTS, ...(keyof typeof SORTS)[]]).default("marginPercent"),
  dir: z.enum(["asc", "desc"]).default("desc"),
  page: z.coerce.number().int().min(1).max(100_000).default(1),
  pageSize: z.coerce.number().int().min(10).max(200).default(50),
});

/** GET /api/reports/margins: totals for every item, and one page of the items. */
export const GET = withAdminAuth("audit.view", async (req, { orgId }) => {
  const parsed = querySchema.safeParse(Object.fromEntries(req.nextUrl.searchParams));
  if (!parsed.success) return NextResponse.json({ error: "Invalid report request" }, { status: 400 });
  const { category, sort, dir, page, pageSize } = parsed.data;

  try {
    const { rows } = await orgQuery(
      orgId,
      `WITH items AS (
         SELECT v.id, v.name AS variant_name, v.sku, v.price::float8 AS price, p.name AS product_name, p.category_id,
                CASE WHEN v.cost > 0 THEN v.cost::float8 END AS cost,
                CASE WHEN v.cost > 0 THEN (v.price - v.cost)::float8 END AS margin_dollar,
                CASE WHEN v.cost > 0 THEN ((v.price - v.cost) / v.cost * 100)::float8 END AS margin_percent,
                coalesce(stock.on_hand, 0)::float8 AS on_hand
           FROM product_variants v
           JOIN products p ON p.id = v.product_id AND p.organization_id = $1
           LEFT JOIN (SELECT product_variant_id, sum(on_hand) AS on_hand
                        FROM inventory_levels WHERE organization_id = $1 GROUP BY product_variant_id) stock
             ON stock.product_variant_id = v.id
          WHERE v.organization_id = $1 AND ($2::uuid IS NULL OR p.category_id = $2::uuid)
       )
       SELECT json_build_object(
         'totals', (SELECT json_build_object(
                      'itemCount', count(*),
                      'retailValue', coalesce(sum(on_hand * price), 0),
                      'costValue', coalesce(sum(on_hand * cost), 0),
                      'weightedMargin', coalesce(sum(margin_percent * on_hand) FILTER (WHERE on_hand > 0)
                                          / nullif(sum(on_hand) FILTER (WHERE on_hand > 0 AND cost IS NOT NULL), 0), 0)) FROM items),
         'highest', (SELECT json_build_object('productName', product_name, 'marginPercent', margin_percent)
                       FROM items WHERE cost IS NOT NULL ORDER BY margin_percent DESC, id LIMIT 1),
         'lowest', (SELECT json_build_object('productName', product_name, 'marginPercent', margin_percent)
                      FROM items WHERE cost IS NOT NULL ORDER BY margin_percent, id LIMIT 1),
         'categories', (SELECT coalesce(json_agg(c.*), '[]') FROM (
                          SELECT category_id AS "categoryId", count(*) AS "itemCount",
                                 sum(on_hand * price) AS "retailValue", coalesce(sum(on_hand * cost), 0) AS "costValue"
                            FROM items GROUP BY category_id) c),
         'rows', (SELECT coalesce(json_agg(json_build_object(
                    'id', r.id, 'productName', r.product_name, 'variantName', r.variant_name, 'sku', r.sku, 'price', r.price,
                    'cost', r.cost, 'marginDollar', r.margin_dollar, 'marginPercent', r.margin_percent, 'onHand', r.on_hand
                  ) ORDER BY r.place), '[]') FROM (
                    SELECT *, row_number() OVER (ORDER BY ${SORTS[sort]} ${dir === "asc" ? "ASC" : "DESC"} NULLS LAST, id) AS place
                      FROM items ORDER BY place LIMIT $3 OFFSET $4) r)
       ) AS report`,
      [orgId, category ?? null, pageSize, (page - 1) * pageSize],
    );
    return NextResponse.json(rows[0].report as MarginReport);
  } catch (error) {
    console.error("GET /api/reports/margins error:", safeErr(error));
    return NextResponse.json({ error: "The margins could not be loaded" }, { status: 500 });
  }
});
