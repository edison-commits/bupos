import { NextResponse } from "next/server";
import { withAdminAuth } from "@/lib/api/with-auth";
import { itemSearchQuery, type ItemSearchResult } from "@/lib/catalog/item-search";
import { safeErr } from "@/lib/logging/safe-err";
import { orgQuery } from "@/lib/supabase-rest";

/** GET /api/items/search?q=polo+navy: the first items that match, for the back office pickers. */
export const GET = withAdminAuth("catalog.manage", async (req, { orgId }) => {
  const text = (req.nextUrl.searchParams.get("q") ?? "").trim();
  if (!text || text.length > 200) return NextResponse.json({ items: [], exact: false } satisfies ItemSearchResult);
  try {
    const { sql, values } = itemSearchQuery(orgId, text);
    // check-pool-org-filter: scoped-by-itemSearchQuery-organization-id-param-1
    const { rows } = await orgQuery(orgId, sql, values);
    return NextResponse.json({
      items: rows.map((r) => ({
        variantId: r.id, productId: r.product_id, productName: r.product_name,
        variantName: r.variant_name, sku: r.sku, price: Number(r.price),
      })),
      exact: rows.filter((r) => r.exact).length === 1,
    } satisfies ItemSearchResult);
  } catch (error) {
    console.error("GET /api/items/search error:", safeErr(error));
    return NextResponse.json({ error: "Items could not be searched" }, { status: 500 });
  }
});
