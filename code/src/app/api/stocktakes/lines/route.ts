import { NextResponse } from "next/server";
import { z } from "zod";
import { withAdminAuth } from "@/lib/api/with-auth";
import { barcodeForms } from "@/lib/catalog/barcode";
import { csvCell } from "@/lib/format/csv-sanitize";
import { safeErr } from "@/lib/logging/safe-err";
import { orgQuery } from "@/lib/supabase-rest";

const querySchema = z.object({
  stocktakeId: z.string().uuid(),
  show: z.enum(["all", "uncounted", "variance"]).default("all"),
  q: z.string().trim().max(200).default(""),
  page: z.coerce.number().int().min(1).max(100_000).default(1),
  pageSize: z.coerce.number().int().min(10).max(200).default(50),
  format: z.enum(["json", "csv"]).default("json"),
});

export interface StocktakeLineRow {
  id: string;
  productName: string;
  variantName: string;
  sku: string;
  expectedQty: number;
  countedQty: number | null;
  variance: number | null;
  varianceReason: string | null;
}

const CSV_HEADER = ["SKU", "Product", "Expected", "Counted", "Variance", "Variance reason", "Counted at"];

/**
 * GET /api/stocktakes/lines?stocktakeId=…: one page of a stock count's lines,
 * or all of them as a CSV file with format=csv. A full count has a line for
 * every item in the store, so they never travel with the page itself.
 */
export const GET = withAdminAuth("inventory.adjust", async (req, { orgId, allowedLocations }) => {
  const parsed = querySchema.safeParse(Object.fromEntries(req.nextUrl.searchParams));
  if (!parsed.success) return NextResponse.json({ error: "Invalid stock count request" }, { status: 400 });
  const { stocktakeId, show, q, page, pageSize, format } = parsed.data;
  const csv = format === "csv";

  try {
    const { rows: found } = await orgQuery(
      orgId,
      `SELECT 1 FROM stocktakes WHERE id = $1 AND organization_id = $2 AND ($3::uuid[] IS NULL OR location_id = ANY($3::uuid[]))`,
      [stocktakeId, orgId, allowedLocations],
    );
    if (found.length === 0) return NextResponse.json({ error: "Stocktake not found" }, { status: 404 });

    const words = q.toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8).map((w) => `%${w.replace(/[%_\\]/g, "\\$&")}%`);
    const { rows } = await orgQuery(
      orgId,
      `SELECT l.id, l.expected_qty, l.counted_qty, l.variance, l.variance_reason, l.counted_at,
              v.sku, v.name AS variant_name, p.name AS product_name, count(*) OVER () AS total
         FROM stocktake_lines l
         JOIN stocktakes s ON s.id = l.stocktake_id AND s.organization_id = $2
         JOIN product_variants v ON v.id = l.product_variant_id AND v.organization_id = $2
         JOIN products p ON p.id = v.product_id AND p.organization_id = $2
        WHERE l.stocktake_id = $1
          AND ($3 = 'all' OR ($3 = 'uncounted' AND l.counted_qty IS NULL) OR ($3 = 'variance' AND l.variance <> 0))
          AND (lower(v.barcode) = ANY($5::text[]) OR lower(concat_ws(' ', p.name, v.name, v.sku, v.barcode)) LIKE ALL($4::text[]))
        ORDER BY p.name, v.name, l.id
        LIMIT $6 OFFSET $7`,
      [stocktakeId, orgId, csv ? "all" : show, csv ? [] : words, barcodeForms(q.toLowerCase()), csv ? null : pageSize, csv ? 0 : (page - 1) * pageSize],
    );

    if (csv) {
      const lines = rows.map((r) => [
        r.sku, `${r.product_name} ${r.variant_name}`.trim(), r.expected_qty, r.counted_qty ?? "", r.variance ?? "",
        r.variance_reason ?? "", r.counted_at ? new Date(r.counted_at as string).toISOString() : "",
      ]);
      return new NextResponse([CSV_HEADER, ...lines].map((line) => line.map(csvCell).join(",")).join("\n"), {
        headers: {
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": `attachment; filename="cycle-count-${stocktakeId.slice(0, 8)}.csv"`,
        },
      });
    }

    const total = Number(rows[0]?.total ?? 0);
    return NextResponse.json({
      lines: rows.map((r): StocktakeLineRow => ({
        id: r.id as string,
        productName: r.product_name as string,
        variantName: r.variant_name as string,
        sku: r.sku as string,
        expectedQty: Number(r.expected_qty),
        countedQty: r.counted_qty == null ? null : Number(r.counted_qty),
        variance: r.variance == null ? null : Number(r.variance),
        varianceReason: (r.variance_reason as string) ?? null,
      })),
      pagination: { page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)) },
    });
  } catch (error) {
    console.error("GET /api/stocktakes/lines error:", safeErr(error));
    return NextResponse.json({ error: "The count could not be loaded" }, { status: 500 });
  }
});
