/* eslint-disable @typescript-eslint/no-unused-vars */
/**
 * BuPOS Product Catalog API
 * @tags products
 */
import { orgQuery, orgTx, getPool } from '@/lib/supabase-rest';
import { NextResponse } from 'next/server';
import { invalidateProductsCache, invalidateVariantsCache } from '@/lib/persistence/postgres-store';
import { withDualAuth, withAdminAuth } from '@/lib/api/with-auth';
import { randomUUID } from '@/lib/uuid';
import { validateBody, productCreateSchema, productUpdateSchema, productDeleteSchema, productImportSchema } from '@/lib/validation/schemas';
import { resolveSizeFields } from '@/lib/catalog/variant-size';
import { barcodeKey } from '@/lib/catalog/barcode';
import { IMPORT_GRANT_MS, checkImportGrant, mintImportGrant } from '@/lib/auth/import-grant';
import { refreshItemStatistics } from '@/lib/catalog/item-statistics';
import { MAX_CATALOG_ITEMS } from '@/lib/catalog/product-csv';
import { checkRateLimit } from '@/lib/auth/rate-limit';

import { safeErr } from "@/lib/logging/safe-err";
// R14-L-2: the route-level 30s in-memory response cache was removed.
// Cross-route mutations (inventory adjust, transfer receive, PO receive,
// bundle admin actions) never invalidated it, so admin UIs saw stale
// data for up to 30s after legitimate writes. The cross-org cardinality
// (N orgs × M query strings) also churned past MAX_CACHE_SIZE=50 so the
// cache mostly thrashed anyway. The underlying store has its own
// per-org TTL cache (postgres-store.ts invalidateProductsCache) that IS
// correctly invalidated by every mutating path.

export const GET = withDualAuth("catalog.manage", async (request, ctx) => {
  const { orgId, locationId } = ctx;

  try {
    const searchParams = request.nextUrl.searchParams;
    const search = searchParams.get('search')?.toLowerCase() || '';
    const category = searchParams.get('category') || '';
    const active = searchParams.get('active');

    // Opt-in server-side pagination + sorting. Absent `page`, the response
    // is the legacy full list — existing consumers are unaffected.
    const page = Math.max(0, parseInt(searchParams.get('page') ?? '0', 10) || 0); // 0 = not requested
    const pageSize = Math.min(200, Math.max(10, parseInt(searchParams.get('pageSize') ?? '50', 10) || 50));
    // Whitelisted sort expressions — NEVER interpolate user input into SQL.
    const SORT_EXPRS: Record<string, string> = {
      name: 'p.name',
      updated: 'MAX(p.updated_at)',
      price: 'MIN(pv.price)',
      stock: 'COALESCE(SUM(i.on_hand), 0)',
    };
    const sortExpr = SORT_EXPRS[searchParams.get('sort') ?? 'name'] ?? SORT_EXPRS.name;
    const sortDir = searchParams.get('dir') === 'desc' ? 'DESC' : 'ASC';

    // R26-F1: explicit organization_id filter. The `postgres` role has
    // BYPASSRLS in prod, so the RLS policy on products DOES NOT fire.
    // Without this filter the GET /api/products handler leaks every
    // product across every org. Same applies to the summary + CSV
    // paths below — they all MUST include `p.organization_id = $` (or
    // equivalent) in the WHERE clause, NEVER rely on RLS.
    //
    // R30-C3: split extra-filters (`extra`) from the static org + loc
    // predicates. Prior shape prepended locationId to `[orgId, …]` at
    // call-site, clashing with `p.organization_id = $1` — the `$1` slot
    // at runtime actually bound locationId (since it was prepended),
    // so the org filter failed to match any row and products GET
    // silently returned empty. Pin slot-ordering explicitly: $1 = orgId,
    // $2 = locationId, $3+ = extras.
    const extra: string[] = [];
    // locationId may be null for admin contexts without a location
    // attached; cast to string for the slot (LEFT JOIN with
    // `i.location_id = $2` then never matches — OK, stock returns 0).
    const params: (string | boolean)[] = [orgId, (locationId ?? "") as string];

    if (search) {
      const escaped = search.replace(/[%_\\]/g, '\\$&');
      extra.push(
        `(LOWER(p.name) ILIKE $${params.length + 1} OR LOWER(pv.sku) ILIKE $${params.length + 1})`
      );
      params.push(`%${escaped}%`);
    }

    if (category) {
      extra.push(`p.category_id = $${params.length + 1}`);
      params.push(category);
    }

    if (active !== null) {
      extra.push(`p.is_active = $${params.length + 1}`);
      params.push(active === 'true');
    }

    const andClause = extra.length > 0 ? ` AND ${extra.join(' AND ')}` : '';

    // Run all 3 queries on ONE shared Neon client. Parallel orgQuery ×3 was
    // opening 3 concurrent one-shot pools per request; serialising on a
    // single orgTx client cuts the handshake count to 1 without materially
    // increasing wall time (the metadata queries are fast).
    // R30-M2: defense-in-depth org filters on every LEFT JOIN — categories,
    // suppliers, product_variants. A cross-tenant category/supplier/variant
    // FK (shouldn't exist given p.organization_id gate, but cheap insurance)
    // can't splice foreign rows into this tenant's list.
    const client = await orgTx(orgId);
    let productsResult, categoriesResult, summaryResult;
    let pageIds: string[] | null = null;
    let pagination: { page: number; pageSize: number; total: number; totalPages: number } | null = null;
    try {
      if (page > 0) {
        // Resolve the page of PRODUCT ids first (the main query returns one
        // row per variant, so LIMIT there would truncate mid-product). Both
        // queries keep the exact same join set as the main query so the
        // $1/$2 slots stay bound.
        const countResult = await client.query(
          `
          SELECT COUNT(DISTINCT p.id)::int AS total
          FROM products p
          LEFT JOIN product_variants pv ON p.id = pv.product_id AND pv.organization_id = $1
          LEFT JOIN inventory_levels i ON pv.id = i.product_variant_id AND i.location_id = $2 AND i.organization_id = $1
          WHERE p.organization_id = $1${andClause}
          `,
          params
        );
        const total = (countResult.rows[0] as { total: number } | undefined)?.total ?? 0;
        const pageResult = await client.query(
          `
          SELECT p.id
          FROM products p
          LEFT JOIN product_variants pv ON p.id = pv.product_id AND pv.organization_id = $1
          LEFT JOIN inventory_levels i ON pv.id = i.product_variant_id AND i.location_id = $2 AND i.organization_id = $1
          WHERE p.organization_id = $1${andClause}
          GROUP BY p.id
          ORDER BY ${sortExpr} ${sortDir}, p.name ASC
          LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}
          `,
          params
        );
        pageIds = (pageResult.rows as { id: string }[]).map((r) => r.id);
        pagination = { page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)) };
      }
      const pageFilter = pageIds ? ` AND p.id = ANY($${params.length + 1}::uuid[])` : '';
      const mainParams = pageIds ? [...params, pageIds] : params;
      productsResult = await client.query(
        `
        SELECT
          p.id,
          p.name,
          p.slug,
          p.category_id,
          c.name as category_name,
          p.description,
          p.image_url,
          p.is_active,
          p.is_touch_favorite,
          p.supplier_id,
          s.name as supplier_name,
          p.updated_at as product_updated_at,
          pv.id as variant_id,
          pv.sku,
          pv.barcode,
          pv.name as variant_name,
          pv.size_label,
          pv.waist,
          pv.inseam,
          pv.fit,
          pv.color_label,
          pv.price,
          pv.compare_at_price,
          pv.cost,
          pv.is_active as variant_is_active,
          pv.updated_at as variant_updated_at,
          COALESCE(i.on_hand, 0) as stock
        FROM products p
        LEFT JOIN categories c ON p.category_id = c.id AND c.organization_id = $1
        LEFT JOIN suppliers s ON p.supplier_id = s.id AND s.organization_id = $1
        LEFT JOIN product_variants pv ON p.id = pv.product_id AND pv.organization_id = $1
        LEFT JOIN inventory_levels i ON pv.id = i.product_variant_id AND i.location_id = $2 AND i.organization_id = $1
        WHERE p.organization_id = $1${andClause}${pageFilter}
        ORDER BY p.name, pv.sku
        `,
        mainParams
      );

      // R26-F1: explicit org filters on the metadata queries too.
      categoriesResult = await client.query(
        `SELECT id, name, slug FROM categories WHERE organization_id = $1 ORDER BY name`,
        [orgId]
      );

      // ISO-LOW2: belt-and-suspenders org filter on JOIN-side tables
      // (R36-M4 pattern). p.organization_id = $1 already gates the
      // outer scope — this defends against future FK uniqueness drift.
      summaryResult = await client.query(
        `
        SELECT
          COUNT(DISTINCT p.id) as total_products,
          COUNT(DISTINCT CASE WHEN p.is_active THEN p.id END) as active_products,
          COUNT(DISTINCT pv.id) as total_variants,
          COUNT(DISTINCT c.id) as categories_count
        FROM products p
        LEFT JOIN product_variants pv ON p.id = pv.product_id AND pv.organization_id = $1
        LEFT JOIN categories c ON p.category_id = c.id AND c.organization_id = $1
        WHERE p.organization_id = $1
        `,
        [orgId]
      );
      await client.query("COMMIT");
    } catch (e) {
      await client.query("ROLLBACK").catch(() => {});
      throw e;
    } finally {
      client.release();
    }

    // Transform raw rows into product hierarchy
    const productsMap = new Map();
    const priceRanges = new Map();

    productsResult.rows.forEach((row: Record<string, unknown>) => {
      if (!productsMap.has(row.id)) {
        productsMap.set(row.id, {
          id: row.id,
          name: row.name,
          slug: row.slug,
          category_id: row.category_id,
          category_name: row.category_name,
          description: row.description,
          image_url: row.image_url,
          is_active: row.is_active,
          is_touch_favorite: row.is_touch_favorite,
          supplier_id: row.supplier_id,
          supplier_name: row.supplier_name,
          updatedAt: row.product_updated_at,
          variants: [],
        });
        priceRanges.set(row.id, []);
      }

      if (row.variant_id) {
        productsMap.get(row.id).variants.push({
          id: row.variant_id,
          sku: row.sku,
          barcode: row.barcode,
          name: row.variant_name,
          size_label: row.size_label,
          waist: row.waist,
          inseam: row.inseam,
          fit: row.fit,
          color_label: row.color_label,
          price: parseFloat(row.price as string),
          compare_at_price: row.compare_at_price ? parseFloat(row.compare_at_price as string) : null,
          cost: parseFloat(row.cost as string),
          is_active: row.variant_is_active as boolean,
          stock: row.stock as number,
          updatedAt: row.variant_updated_at as string,
        });
        priceRanges.get(row.id as string)!.push(parseFloat(row.price as string));
      }
    });

    // Calculate aggregates
    const products = Array.from(productsMap.values()).map(product => {
      const prices = priceRanges.get(product.id) || [];
      return {
        ...product,
        variant_count: product.variants.length,
        price_range:
          prices.length > 0
            ? { min: Math.min(...prices), max: Math.max(...prices) }
            : null,
        total_stock: product.variants.reduce((sum: number, v: { stock: number }) => sum + v.stock, 0),
      };
    });

    // The main query orders by name for stable variant grouping; re-apply
    // the requested sort using the page-id order resolved above.
    if (pageIds) {
      const orderIdx = new Map(pageIds.map((id, i) => [id, i]));
      products.sort((a, b) => (orderIdx.get(a.id) ?? 0) - (orderIdx.get(b.id) ?? 0));
    }

    const categories = categoriesResult.rows;
    const summary = summaryResult.rows[0];

    const response = {
      products,
      categories,
      summary,
      ...(pagination ? { pagination } : {}),
    };
    const resp = NextResponse.json(response);
    resp.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    return resp;
  } catch (error) {
    console.error('Products GET error:', safeErr(error));
    return NextResponse.json(
      { error: 'Failed to fetch products' },
      { status: 500, headers: { 'Cache-Control': 'no-store' } }
    );
  }
});

// R27-H2: products mutations are admin-only. A manager-PIN register
// session should NOT be able to create / update / delete the catalog
// — those flows belong in the admin panel only. GET stays withDualAuth
// since the register terminal legitimately renders the catalog.
export const POST = withAdminAuth("catalog.manage", async (request, ctx) => {
  const { orgId, employee } = ctx;
  const rl = checkRateLimit(`products:post:${orgId}:${employee.id}`, { maxAttempts: 60, windowMs: 60_000 });
  if (!rl.allowed) {
    return NextResponse.json({ error: 'Too many requests. Try again shortly.' }, { status: 429 });
  }
  const pool = await getPool();
  const client = await pool.connect();
  try {
    const body = await request.json();

    // Set RLS context
    await client.query('BEGIN');
    await client.query("SELECT set_config('app.current_org_id', $1, true)", [orgId]);

    // Handle category creation
    // R66-M1: validate the category sub-payload. Prior shape read
    // body.category.name/.slug with no Zod schema, no length cap,
    // no type check — the route-level productCreateSchema hadn't
    // been applied yet at this point (it runs AFTER the category
    // branch returns early). A catalog.manage holder could stuff
    // arbitrary strings up to the ~2MB request-body cap, or pass
    // objects/arrays that would coerce unpredictably at bind-time.
    if (body.category) {
      const { z } = await import('zod');
      const categoryBranchSchema = z.object({
        category: z.object({
          name: z.string().trim().min(1).max(200),
          slug: z.string().trim().max(200).optional(),
        }).strict(),
      }).strict();
      const cv = categoryBranchSchema.safeParse({ category: body.category });
      if (!cv.success) {
        await client.query('ROLLBACK');
        return NextResponse.json(
          { error: cv.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') },
          { status: 400 },
        );
      }
      const { name, slug: rawSlug } = cv.data.category;
      // R68-H6: `categories.slug` and `.sort_order` are NOT NULL
      // with no defaults (migration 001). Prior shape passed
      // `slug ?? null` (NULL violates the constraint) and omitted
      // sort_order entirely — every admin Add-Category POST 500'd
      // with a 23502. Derive slug from name when absent (mirror the
      // Server Action's canonicalizer) and default sort_order to 0.
      const finalSlug = rawSlug && rawSlug.length > 0
        ? rawSlug
        : name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
      let result;
      try {
        result = await client.query(
          `INSERT INTO categories (id, organization_id, name, slug, sort_order, created_at, updated_at)
           VALUES (gen_random_uuid(), $1, $2, $3, 0, NOW(), NOW())
           RETURNING id, name, slug`,
          [orgId, name, finalSlug]
        );
      } catch (err) {
        // R72-A: friendly 409 on `uniq_categories_org_slug` collision
        // (prior shape returned generic 500). Mirror barcode-lookup's
        // pattern at line ~215.
        const e = err as { code?: string };
        if (e.code === '23505') {
          await client.query('ROLLBACK');
          return NextResponse.json({ error: `A category with slug "${finalSlug}" already exists` }, { status: 409 });
        }
        throw err;
      }
      // R68-M1: audit INSIDE the tx. Server Action
      // `createCategoryAction` emits a catalog_update event; REST
      // surface was the lossier twin. Mirror it.
      await client.query(
        `INSERT INTO audit_events (id, organization_id, location_id, actor_employee_id, entity_type, entity_id, event_kind, payload, created_at)
         VALUES ($1, $2, $3, $4, 'category', $5, 'catalog_update', $6, now())`,
        [
          randomUUID(), orgId, null, ctx.employee.id, result.rows[0].id,
          JSON.stringify({ action: 'created', name, slug: finalSlug }),
        ],
      );
      await client.query('COMMIT');
      invalidateProductsCache(orgId);
      return NextResponse.json(result.rows[0], { status: 201 });
    }

    // Handle variant creation
    if (body.product_id && body.variant) {
      const { sku, barcode, name, color_label, price: rawPrice, compare_at_price, cost: rawCost } = body.variant;
      const size = resolveSizeFields({
        sizeLabel: body.variant.size_label, waist: body.variant.waist, inseam: body.variant.inseam, fit: body.variant.fit,
      });
      if (!sku) {
        await client.query('ROLLBACK');
        return NextResponse.json({ error: 'SKU is required for variants' }, { status: 400 });
      }
      // R58-1 / R60-B2: coerce via Number() + Number.isFinite, but
      // first REJECT non-numeric types. Prior R58-1 accepted
      // `Number(null)=0`, `Number([])=0`, `Number("")=0`,
      // `Number(false)=0` which all pass Number.isFinite — so a
      // request like `{"price":null}` would silently reprice to $0
      // rather than being a no-op. Acceptable inputs are `number`
      // and `string` (the original string-coercion use case);
      // everything else becomes a 400.
      const isAcceptablePriceInput = (v: unknown): v is number | string | undefined =>
        v === undefined || typeof v === 'number' || typeof v === 'string';
      if (!isAcceptablePriceInput(rawPrice)) {
        await client.query('ROLLBACK');
        return NextResponse.json({ error: 'Price must be a number' }, { status: 400 });
      }
      if (!isAcceptablePriceInput(rawCost)) {
        await client.query('ROLLBACK');
        return NextResponse.json({ error: 'Cost must be a number' }, { status: 400 });
      }
      if (!isAcceptablePriceInput(compare_at_price)) {
        await client.query('ROLLBACK');
        return NextResponse.json({ error: 'compare_at_price must be a number' }, { status: 400 });
      }
      const priceNum = rawPrice !== undefined ? Number(rawPrice) : undefined;
      const costNum = rawCost !== undefined ? Number(rawCost) : undefined;
      if (priceNum !== undefined && (!Number.isFinite(priceNum) || priceNum < 0)) {
        await client.query('ROLLBACK');
        return NextResponse.json({ error: 'Price must be a non-negative number' }, { status: 400 });
      }
      if (costNum !== undefined && (!Number.isFinite(costNum) || costNum < 0)) {
        await client.query('ROLLBACK');
        return NextResponse.json({ error: 'Cost must be a non-negative number' }, { status: 400 });
      }
      // R56-A2: variant creation carries a `price` (and optional
      // `cost`) — same fraud-relevant surface as a reprice.
      const { hasPermission } = await import("@/lib/domain/permissions");
      if (!hasPermission(employee.roleKey, "pricing.manage")) {
        await client.query('ROLLBACK');
        return NextResponse.json(
          { error: 'Variant creation requires pricing.manage (owner / manager) because it sets a price.' },
          { status: 403 },
        );
      }
      // R58-5 (was R56-A2): unconditional step-up on variant-create.
      // Prior shape skipped step-up when `price === 0` — a stolen
      // cookie could still mint $0 variants (accounting noise /
      // shoplifting-cover via zero-dollar rings at checkout). Variant
      // create is low-frequency (setup / catalog expansion) so
      // always-gating is acceptable UX.
      {
        const { requireStepUp } = await import('@/lib/auth/step-up');
        const stepUp = await requireStepUp({
          actorId: employee.id,
          orgId,
          actorPassword: (body as { actorPassword?: string })?.actorPassword,
          bucketKey: 'variant-price-stepup',
        });
        if (!stepUp.ok) {
          await client.query('ROLLBACK');
          return NextResponse.json({ error: stepUp.error }, { status: stepUp.status });
        }
      }
      // Verify the parent product belongs to THIS org. Without this, an
      // attacker with catalog.manage on org X who knows (or guesses) a
      // product UUID from org Y could attach a variant to that foreign
      // product — the variant's own organization_id stays X, but the FK
      // dangles a pointer into org Y's catalog, silently polluting any
      // report that joins product_variants → products.
      //
      // R62-M3: also reject when the parent product is
      // soft-deleted. A "deleted" product should accept no further
      // mutations; otherwise you can re-populate the catalog via
      // variant-create after deletion, which bypasses the intent of
      // R58-2's soft-delete model. The new variant would be
      // is_active=true by default and reachable from any code path
      // that trusts variant.is_active alone.
      // R64-M2: FOR SHARE prevents a concurrent soft-delete
      // (UPDATE products SET is_active=false) from landing between
      // this check and the variant INSERT below — which would re-
      // create the orphan state migration 073 backfilled. FOR SHARE
      // (not FOR UPDATE) is the minimum lock: we're not mutating
      // the parent row, just requiring it to exist + be active
      // through our commit.
      const parentCheck = await client.query(
        `SELECT is_active FROM products WHERE id = $1 AND organization_id = $2 LIMIT 1 FOR SHARE`,
        [body.product_id, orgId],
      );
      if (parentCheck.rows.length === 0) {
        await client.query('ROLLBACK');
        return NextResponse.json({ error: 'product_id does not exist in this organization' }, { status: 400 });
      }
      if (parentCheck.rows[0].is_active === false) {
        await client.query('ROLLBACK');
        return NextResponse.json(
          { error: 'Cannot add a variant to a deleted product. Reactivate the product first.' },
          { status: 400 },
        );
      }
      // Reject duplicate SKU within this org
      const dupCheck = await client.query(
        `SELECT id FROM product_variants WHERE organization_id = $1 AND LOWER(sku) = LOWER($2) LIMIT 1`,
        [orgId, sku],
      );
      if (dupCheck.rows.length > 0) {
        await client.query('ROLLBACK');
        return NextResponse.json({ error: `SKU "${sku}" already exists` }, { status: 409 });
      }
      // R58-1 / R60-B1: bind the coerced numeric values. Also
      // validate compare_at_price the same way — the column has no
      // CHECK constraint (unlike product_bundles.compare_at_price)
      // so a negative value would persist. Not a fraud-relevant
      // surface but the resulting "was" strikethrough would be
      // deceptive.
      const compareAtPriceNum = compare_at_price !== undefined ? Number(compare_at_price) : undefined;
      if (compareAtPriceNum !== undefined && (!Number.isFinite(compareAtPriceNum) || compareAtPriceNum < 0)) {
        await client.query('ROLLBACK');
        return NextResponse.json({ error: 'compare_at_price must be a non-negative number' }, { status: 400 });
      }
      const result = await client.query(
        `INSERT INTO product_variants (id, organization_id, product_id, sku, barcode, name, size_label, color_label, price, compare_at_price, cost, waist, inseam, fit, is_active, created_at, updated_at)
         VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, true, NOW(), NOW())
         RETURNING id, sku, barcode, name, size_label, waist, inseam, fit, color_label, price, compare_at_price, cost, is_active`,
        [orgId, body.product_id, sku, barcode, name, size.sizeLabel, color_label, priceNum, compareAtPriceNum, costNum, size.waist, size.inseam, size.fit]
      );
      // R56-A2: audit the variant creation — prior shape had no
      // audit row, making the variant unattributable post-creation.
      await client.query(
        `INSERT INTO audit_events (id, organization_id, location_id, actor_employee_id, entity_type, entity_id, event_kind, payload, created_at)
         VALUES ($1, $2, $3, $4, 'product_variant', $5, 'variant_created', $6, now())`,
        [
          randomUUID(), orgId, null, employee.id, result.rows[0].id,
          JSON.stringify({
            id: result.rows[0].id,
            sku: result.rows[0].sku,
            price: result.rows[0].price,
            cost: result.rows[0].cost,
            product_id: body.product_id,
          }),
        ],
      );
      await client.query('COMMIT');
      invalidateProductsCache(orgId);
      invalidateVariantsCache(orgId);
      return NextResponse.json(result.rows[0], { status: 201 });
    }

    // Handle product creation
    const pv = validateBody(productCreateSchema, body);
    if (!pv.success) {
      await client.query('ROLLBACK');
      return NextResponse.json({ error: pv.error }, { status: 400 });
    }
    const { name, slug, category_id, description, image_url, is_active = true } = pv.data;
    const is_touch_favorite = pv.data.is_touch_favorite ?? false;
    // AUDIT9: products.category_id + slug are NOT NULL with no default (mig
    // 001), but productCreateSchema makes both optional — so omitting them
    // passed zod and 23502'd at the INSERT (guaranteed 500). Mirror the
    // category (R68-H6) and bundle create branches: require category_id and
    // derive slug from name when absent. Reading pv.data (not raw body) also
    // applies imageUrlField's trim/sanitize.
    if (!category_id) {
      return NextResponse.json({ error: "category_id is required" }, { status: 400 });
    }
    const finalSlug = slug && slug.length > 0
      ? slug
      : name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
    let result;
    try {
      result = await client.query(
        `INSERT INTO products (id, organization_id, category_id, name, slug, description, image_url, is_active, is_touch_favorite, created_at, updated_at)
         VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6, $7, $8, NOW(), NOW())
         RETURNING id, name, slug, category_id, description, image_url, is_active, is_touch_favorite`,
        [orgId, category_id, name, finalSlug, description || null, image_url || null, is_active, is_touch_favorite]
      );
    } catch (err) {
      // R72-A: friendly 409 on `uniq_products_org_slug` collision.
      const e = err as { code?: string };
      if (e.code === '23505') {
        await client.query('ROLLBACK');
        return NextResponse.json({ error: `A product with slug "${slug}" already exists` }, { status: 409 });
      }
      throw err;
    }
    const newProduct = result.rows[0];
    // R49: audit INSIDE the tx. Prior shape committed then called
    // pgInsertAuditEvent via waitUntilOrAwait — on failure the product
    // existed with no audit row. Catalog mutations are the foundation
    // of pricing-evidence chain; audit drop is unacceptable.
    await client.query(
      `INSERT INTO audit_events (id, organization_id, location_id, actor_employee_id, entity_type, entity_id, event_kind, payload, created_at)
       VALUES ($1, $2, $3, $4, 'product', $5, 'product_created', $6, now())`,
      [
        randomUUID(), orgId, null, employee.id, newProduct.id,
        JSON.stringify({ id: newProduct.id, name: newProduct.name, slug: newProduct.slug }),
      ],
    );
    await client.query('COMMIT');
    invalidateProductsCache(orgId);
    return NextResponse.json(newProduct, { status: 201 });
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('Products POST error:', safeErr(error));
    return NextResponse.json(
      { error: 'Failed to create product' },
      { status: 500 }
    );
  } finally {
    client.release();
  }
});

// R27-H2: admin-only (see POST above).
export const PUT = withAdminAuth("catalog.manage", async (request, ctx) => {
  const { orgId, employee } = ctx;
  // R62-L1: per-actor bucket at 60/60s — matches the barcode-save
  // precedent. Prior shape inherited PIN-brute-force defaults
  // (3 attempts / 5 min) which 429'd routine admin catalog CRUD.
  const rl = checkRateLimit(`products:put:${orgId}:${employee.id}`, { maxAttempts: 60, windowMs: 60_000 });
  if (!rl.allowed) {
    return NextResponse.json({ error: 'Too many requests. Try again shortly.' }, { status: 429 });
  }
  const pool = await getPool();
  const client = await pool.connect();
  try {
    const body = await request.json();
    const pv = validateBody(productUpdateSchema, body);
    if (!pv.success) return NextResponse.json({ error: pv.error }, { status: 400 });
    const id = pv.data.product_id;
    const updates = pv.data; // AUDIT9: use validated/sanitized data, not raw body

    // R64-C1: schema makes `product_id` optional so a variant-only
    // update (with just variant_id + price/cost) passes Zod. But
    // ANY product-update mutation (name/slug/description/etc) still
    // needs `product_id`. Reject early rather than landing a UPDATE
    // with `id = undefined` which returns 0 rows and confuses the
    // optimistic-locking 409 branch.
    const wantsProductUpdate = !!(
      updates.name || updates.slug ||
      updates.description !== undefined || updates.image_url !== undefined ||
      updates.is_active !== undefined || updates.is_touch_favorite !== undefined ||
      updates.category_id !== undefined
    );
    const wantsVariantUpdate = !!(updates.variant_id && (updates.price !== undefined || updates.cost !== undefined));
    if (wantsProductUpdate && !id) {
      return NextResponse.json({ error: 'product_id is required for product updates' }, { status: 400 });
    }
    if (!wantsProductUpdate && !wantsVariantUpdate) {
      return NextResponse.json({ error: 'Nothing to update' }, { status: 400 });
    }

    await client.query('BEGIN');
    await client.query("SELECT set_config('app.current_org_id', $1, true)", [orgId]);

    // Handle product update
    // R66-M2: include `category_id` so a category-only reassignment
    // (e.g. moving a product to a new category) routes through the
    // UPDATE branch instead of silently falling through to
    // "No updates made". Prior shape had `category_id` in the
    // `wantsProductUpdate` guard but not in this branch predicate —
    // the API returned 200 OK while the DB never got the change.
    if (updates.name || updates.slug || updates.description !== undefined || updates.image_url !== undefined || updates.is_active !== undefined || updates.is_touch_favorite !== undefined || updates.category_id !== undefined) {
      const fields = [];
      const values = [];
      let paramIndex = 1;

      if (updates.name) {
        fields.push(`name = $${paramIndex}`);
        values.push(updates.name);
        paramIndex++;
      }
      if (updates.slug) {
        fields.push(`slug = $${paramIndex}`);
        values.push(updates.slug);
        paramIndex++;
      }
      if (updates.description !== undefined) {
        fields.push(`description = $${paramIndex}`);
        values.push(updates.description);
        paramIndex++;
      }
      if (updates.image_url !== undefined) {
        fields.push(`image_url = $${paramIndex}`);
        values.push(updates.image_url);
        paramIndex++;
      }
      if (updates.is_active !== undefined) {
        fields.push(`is_active = $${paramIndex}`);
        values.push(updates.is_active);
        paramIndex++;
      }
      if (updates.is_touch_favorite !== undefined) {
        fields.push(`is_touch_favorite = $${paramIndex}`);
        values.push(updates.is_touch_favorite);
        paramIndex++;
      }
      if (updates.category_id !== undefined) {
        // R68-M2: FK tenant check. categories.id is not tenant-
        // scoped at the FK level — prior shape let an attacker with
        // a stolen catalog.manage cookie guess/scrape a category
        // UUID from another org and reassign their product to it.
        // R68-M3: also reject null/empty (column is NOT NULL in the
        // schema; would 23502 otherwise).
        if (updates.category_id === null || updates.category_id === '') {
          await client.query('ROLLBACK');
          return NextResponse.json({ error: 'category_id cannot be null' }, { status: 400 });
        }
        const catFkCheck = await client.query(
          `SELECT 1 FROM categories WHERE id = $1 AND organization_id = $2 LIMIT 1 FOR SHARE`,
          [updates.category_id, orgId],
        );
        if (catFkCheck.rows.length === 0) {
          await client.query('ROLLBACK');
          return NextResponse.json({ error: 'category_id does not exist in this organization' }, { status: 400 });
        }
        fields.push(`category_id = $${paramIndex}`);
        values.push(updates.category_id);
        paramIndex++;
      }

      fields.push('updated_at = NOW()');

      // R26-F1: explicit organization_id filter. Without it, a PATCH
      // with any product id from another org succeeds (postgres role
      // bypasses RLS).
      // R30-C3: the `organization_id = $N` predicate is STATIC in the
      // SQL below so the guardrail sees it regardless of the dynamic
      // `${extraWhere}` used for optimistic-locking. Prior shape buried
      // the org filter inside the dynamic whereClause and the guardrail
      // couldn't see it.
      // Optimistic locking: check updated_at if expectedUpdatedAt is provided
      const whereValues: unknown[] = [...values, id, orgId];
      const idSlot = paramIndex;
      const orgSlot = paramIndex + 1;
      paramIndex += 2;
      let extraWhere = '';
      if (updates.expectedUpdatedAt) {
        extraWhere = ` AND updated_at = $${paramIndex}`;
        whereValues.push(updates.expectedUpdatedAt);
        paramIndex++;
      }

      let result;
      try {
        result = await client.query(
          `UPDATE products SET ${fields.join(', ')} WHERE id = $${idSlot} AND organization_id = $${orgSlot}${extraWhere} RETURNING id, name, slug, category_id, description, image_url, is_active, is_touch_favorite, updated_at`,
          whereValues
        );
      } catch (err) {
        // R72-A: friendly 409 on `uniq_products_org_slug` collision
        // when the UPDATE changes slug. Same class as the POST
        // product-create handling above.
        const e = err as { code?: string };
        if (e.code === '23505') {
          await client.query('ROLLBACK');
          return NextResponse.json(
            { error: `A product with slug "${updates.slug ?? '?'}" already exists` },
            { status: 409 },
          );
        }
        throw err;
      }

      if (result.rows.length === 0) {
        await client.query('ROLLBACK');
        return NextResponse.json(
          { error: 'Product was modified by another user. Please refresh and try again.' },
          { status: 409 }
        );
      }

      const updatedProduct = result.rows[0];
      // R49: audit INSIDE the tx.
      await client.query(
        `INSERT INTO audit_events (id, organization_id, location_id, actor_employee_id, entity_type, entity_id, event_kind, payload, created_at)
         VALUES ($1, $2, $3, $4, 'product', $5, 'product_updated', $6, now())`,
        [
          randomUUID(), orgId, null, employee.id, id,
          JSON.stringify({ id, name: updatedProduct.name, slug: updatedProduct.slug }),
        ],
      );
      await client.query('COMMIT');
      invalidateProductsCache(orgId);
      return NextResponse.json(updatedProduct);
    }

    // Handle variant update
    if (updates.variant_id && (updates.price !== undefined || updates.cost !== undefined)) {
      // R33-H4: re-gate price/cost mutations on `pricing.manage`.
      // The route-level gate is `catalog.manage` so inventory_clerk
      // (who needs catalog CRUD) can POST/PUT product shape. But
      // `pricing.manage` is separately assigned to owner/manager only
      // — an inventory_clerk should NOT be able to reprice a variant
      // to $0.01 and self-check-out. Check at the price/cost branch
      // rather than at the route level so the non-pricing shape-edit
      // branches still work for clerks.
      const { hasPermission } = await import("@/lib/domain/permissions");
      if (!hasPermission(employee.roleKey, "pricing.manage")) {
        await client.query('ROLLBACK');
        return NextResponse.json(
          { error: 'Pricing changes require pricing.manage permission (owner / manager).' },
          { status: 403 },
        );
      }
      // R58-1 / R60-B2: coerce via Number() + Number.isFinite after
      // rejecting non-numeric types. Prior R58-1 accepted
      // `Number(null)=0`, `Number([])=0` etc — a `{"price":null}`
      // PUT would silently reprice to $0 instead of being a no-op.
      // Reject anything that isn't number/string.
      const isAcceptableUpdate = (v: unknown): v is number | string | undefined =>
        v === undefined || typeof v === 'number' || typeof v === 'string';
      if (!isAcceptableUpdate(updates.price)) {
        await client.query('ROLLBACK');
        return NextResponse.json({ error: 'Price must be a number' }, { status: 400 });
      }
      if (!isAcceptableUpdate(updates.cost)) {
        await client.query('ROLLBACK');
        return NextResponse.json({ error: 'Cost must be a number' }, { status: 400 });
      }
      const priceNum = updates.price !== undefined ? Number(updates.price) : undefined;
      const costNum = updates.cost !== undefined ? Number(updates.cost) : undefined;
      if (priceNum !== undefined && (!Number.isFinite(priceNum) || priceNum < 0)) {
        await client.query('ROLLBACK');
        return NextResponse.json({ error: 'Price must be a non-negative number' }, { status: 400 });
      }
      if (costNum !== undefined && (!Number.isFinite(costNum) || costNum < 0)) {
        await client.query('ROLLBACK');
        return NextResponse.json({ error: 'Cost must be a non-negative number' }, { status: 400 });
      }
      // R52-A: step-up re-auth on variant reprice. Snapshot-compare
      // against the SELECT … FOR UPDATE prior row; the lock closes
      // the TOCTOU race where two rapid PUTs would each see the
      // pre-existing value.
      const { rows: priorRows } = await client.query(
        `SELECT price, cost FROM product_variants WHERE id = $1 AND organization_id = $2 FOR UPDATE`,
        [updates.variant_id, orgId],
      );
      if (priorRows.length === 0) {
        await client.query('ROLLBACK');
        return NextResponse.json({ error: 'Variant not found' }, { status: 404 });
      }
      const prior = priorRows[0] as { price: string; cost: string | null };
      const priorPrice = Number(prior.price);
      const priorCost = prior.cost != null ? Number(prior.cost) : null;
      const newPrice = priceNum !== undefined ? priceNum : priorPrice;
      const newCost = costNum !== undefined ? costNum : priorCost;
      const priceChanged = priceNum !== undefined && Math.abs(priorPrice - newPrice) > 0.005;
      const costChanged =
        costNum !== undefined &&
        priorCost !== null &&
        newCost !== null &&
        Math.abs(priorCost - newCost) > 0.005;
      if (priceChanged || costChanged) {
        const { requireStepUp } = await import('@/lib/auth/step-up');
        const stepUp = await requireStepUp({
          actorId: employee.id,
          orgId,
          actorPassword: (body as { actorPassword?: string })?.actorPassword,
          bucketKey: 'variant-price-stepup',
        });
        if (!stepUp.ok) {
          await client.query('ROLLBACK');
          return NextResponse.json({ error: stepUp.error }, { status: stepUp.status });
        }
      }
      const fields = [];
      const values = [];
      let paramIndex = 1;

      // R58-1: bind the coerced numeric values (not raw
      // updates.price / updates.cost which could still be strings).
      if (priceNum !== undefined) {
        fields.push(`price = $${paramIndex}`);
        values.push(priceNum);
        paramIndex++;
      }
      if (costNum !== undefined) {
        fields.push(`cost = $${paramIndex}`);
        values.push(costNum);
        paramIndex++;
      }

      fields.push('updated_at = NOW()');

      // R26-F1: explicit org filter on variant update.
      // R30-C3: static org predicate + static id predicate — see
      // parallel fix in the `products` UPDATE above.
      // Optimistic locking: check updated_at if expectedUpdatedAt is provided
      const whereValues: unknown[] = [...values, updates.variant_id, orgId];
      const idSlot = paramIndex;
      const orgSlot = paramIndex + 1;
      paramIndex += 2;
      let extraWhere = '';
      if (updates.expectedUpdatedAt) {
        extraWhere = ` AND updated_at = $${paramIndex}`;
        whereValues.push(updates.expectedUpdatedAt);
        paramIndex++;
      }

      const result = await client.query(
        `UPDATE product_variants SET ${fields.join(', ')} WHERE id = $${idSlot} AND organization_id = $${orgSlot}${extraWhere} RETURNING id, sku, price, cost, updated_at`,
        whereValues
      );

      if (result.rows.length === 0) {
        await client.query('ROLLBACK');
        return NextResponse.json(
          { error: 'Product was modified by another user. Please refresh and try again.' },
          { status: 409 }
        );
      }

      const updatedVariant = result.rows[0];
      // R49: audit INSIDE the tx. variant_updated includes price + cost
      // mutations (pricing.manage gate above); audit must land with the
      // price change to support fraud-investigation price drift.
      await client.query(
        `INSERT INTO audit_events (id, organization_id, location_id, actor_employee_id, entity_type, entity_id, event_kind, payload, created_at)
         VALUES ($1, $2, $3, $4, 'product_variant', $5, 'variant_updated', $6, now())`,
        [
          randomUUID(), orgId, null, employee.id, updates.variant_id,
          JSON.stringify({ id: updates.variant_id, sku: updatedVariant.sku }),
        ],
      );
      await client.query('COMMIT');
      invalidateProductsCache(orgId);
      invalidateVariantsCache(orgId);
      return NextResponse.json(updatedVariant);
    }

    await client.query('COMMIT');
    invalidateProductsCache(orgId);
    return NextResponse.json({ message: 'No updates made' });
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('Products PUT error:', safeErr(error));
    return NextResponse.json(
      { error: 'Failed to update product' },
      { status: 500 }
    );
  } finally {
    client.release();
  }
});

// R27-H2: admin-only (see POST above).
export const DELETE = withAdminAuth("catalog.manage", async (request, ctx) => {
  const { orgId, employee } = ctx;
  // R60-B3 / R62-L1: per-actor bucket at 60/60s. Prior R60-B3
  // shape inherited PIN-brute-force defaults (3/5min) which 429'd
  // routine catalog cleanup (e.g. deleting 4 discontinued SKUs).
  // Per-actor key so one admin's activity doesn't throttle peers.
  const rl = checkRateLimit(`products:del:${orgId}:${employee.id}`, { maxAttempts: 60, windowMs: 60_000 });
  if (!rl.allowed) {
    return NextResponse.json({ error: 'Too many requests. Try again shortly.' }, { status: 429 });
  }
  const pool = await getPool();
  const client = await pool.connect();
  try {
    const body = await request.json();
    const dv = validateBody(productDeleteSchema, body);
    if (!dv.success) return NextResponse.json({ error: dv.error }, { status: 400 });
    const { product_id: id } = dv.data;

    await client.query('BEGIN');
    await client.query("SELECT set_config('app.current_org_id', $1, true)", [orgId]);

    // R26-F1: explicit org filter on soft-delete.
    // Soft delete: set is_active to false
    const result = await client.query(
      `UPDATE products SET is_active = false, updated_at = NOW()
       WHERE id = $1 AND organization_id = $2 RETURNING id, name`,
      [id, orgId]
    );
    if (result.rows.length === 0) {
      await client.query('ROLLBACK');
      return NextResponse.json({ error: 'Product not found' }, { status: 404 });
    }

    // R60-A3: cascade soft-delete to variants in the SAME tx, so
    // direct variant lookups (barcode scan, checkout variant-lookup,
    // offline-sync) can't still ring up a "deleted" product. Mirrors
    // the hard-delete semantics the prior shape relied on via FK
    // CASCADE.
    const variantRes = await client.query(
      `UPDATE product_variants SET is_active = false, updated_at = NOW()
       WHERE product_id = $1 AND organization_id = $2`,
      [id, orgId]
    );

    // R56-A3: audit INSIDE the tx. The REST DELETE was the lossier
    // surface — the parallel Server Action `deleteProductAction`
    // already audits (admin/actions.ts). A stolen catalog.manage
    // cookie could `fetch('/api/products', {method:'DELETE'})` to
    // soft-delete any product with no attribution. Mirror the
    // Server Action by emitting `product_deleted` inside the tx.
    await client.query(
      `INSERT INTO audit_events (id, organization_id, location_id, actor_employee_id, entity_type, entity_id, event_kind, payload, created_at)
       VALUES ($1, $2, $3, $4, 'product', $5, 'product_deleted', $6, now())`,
      [
        randomUUID(), orgId, null, ctx.employee.id, result.rows[0].id,
        JSON.stringify({
          id: result.rows[0].id,
          name: result.rows[0].name,
          soft_delete: true,
          variants_deactivated: variantRes.rowCount ?? 0,
        }),
      ],
    );

    await client.query('COMMIT');
    invalidateProductsCache(orgId);
    invalidateVariantsCache(orgId);
    return NextResponse.json({ message: 'Product deleted', id: result.rows[0].id });
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('Products DELETE error:', safeErr(error));
    return NextResponse.json(
      { error: 'Failed to delete product' },
      { status: 500 }
    );
  } finally {
    client.release();
  }
});

// R27-H2: admin-only (see POST above).
export const PATCH = withAdminAuth("catalog.manage", async (request, ctx) => {
  const { orgId, employee, locationId } = ctx;
  // R60-B3 / R62-L1: per-actor bucket at 60/60s (PATCH is
  // CSV-import-heavy; the per-org-shared default would throttle
  // bulk onboarding). CSV-import itself still step-up-gates which
  // limits aggregate minting attempts.
  const rl = checkRateLimit(`products:patch:${orgId}:${employee.id}`, { maxAttempts: 60, windowMs: 60_000 });
  if (!rl.allowed) {
    return NextResponse.json({ error: 'Too many requests. Try again shortly.' }, { status: 429 });
  }
  const pool = await getPool();
  const client = await pool.connect();
  try {
    const body = await request.json();
    const { action } = body;

    if (action === 'import_csv') {
      // R54-M3: step-up re-auth on CSV bulk-import. The import
      // handler creates variants with arbitrary price + cost fields
      // from the CSV. Single-variant reprice (R52-A) is gated with
      // bucketKey:'variant-price-stepup'; the bulk path was a bypass
      // — attacker with stolen cookie could mint N $0.01 variants
      // for self-checkout. Share the same bucket so the aggregate-
      // per-actor cap covers both surfaces. CSV imports are low-
      // frequency (setup / batch onboarding) so unconditional gating
      // is acceptable UX.
      //
      // R56-A1: ALSO require `pricing.manage` — every imported row
      // carries a price. The route-level gate is `catalog.manage`
      // so an inventory_clerk (has CSV import access via the
      // catalog permission) could otherwise bulk-mint variants at
      // $0.01. The single-variant PUT path (line 470) gates
      // pricing.manage; CSV was asymmetric.
      const { hasPermission } = await import("@/lib/domain/permissions");
      if (!hasPermission(employee.roleKey, "pricing.manage")) {
        return NextResponse.json(
          { error: 'CSV import requires pricing.manage (owner / manager) since each row sets a price.' },
          { status: 403 },
        );
      }

      const iv = validateBody(productImportSchema, {
        action: 'import', rows: body.rows, rows_after: body.rows_after, import_grant: body.import_grant,
      });
      if (!iv.success) return NextResponse.json({ error: iv.error }, { status: 400 });

      // A large file takes more requests than the password check allows tries.
      // The first request checks the password; its answer carries a grant for
      // the rest of that file, for this person's session and location only.
      const rowsAfter = iv.data.rows_after ?? 0;
      const grantFor = { orgId, employeeId: employee.id, sessionId: ctx.session.id, locationId: locationId ?? '', action: 'import' as const };
      let grantExpiresAt = iv.data.import_grant
        ? await checkImportGrant(iv.data.import_grant, grantFor, iv.data.rows.length + rowsAfter)
        : null;
      if (!grantExpiresAt) {
        const { requireStepUp } = await import('@/lib/auth/step-up');
        const stepUp = await requireStepUp({
          actorId: employee.id,
          orgId,
          actorPassword: (body as { actorPassword?: string })?.actorPassword,
          bucketKey: 'variant-price-stepup',
        });
        if (!stepUp.ok) {
          return NextResponse.json({ error: stepUp.error }, { status: stepUp.status });
        }
        grantExpiresAt = Date.now() + IMPORT_GRANT_MS;
      }
      // Made before anything is saved, so a failure here loses nothing.
      const importGrant = rowsAfter > 0 ? await mintImportGrant(grantFor, rowsAfter, grantExpiresAt) : undefined;
      const rows = iv.data.rows;

      // Stock belongs to a location. Refuse rather than import a catalog whose
      // counts have nowhere to go.
      if (!locationId) {
        return NextResponse.json(
          { error: 'Your account is not assigned to a location, so stock cannot be imported. Nothing was imported.' },
          { status: 400 },
        );
      }

      const results: { row: number; status: 'created' | 'skipped'; name: string; message?: string }[] = [];

      await client.query('BEGIN');
      await client.query("SELECT set_config('app.current_org_id', $1, true)", [orgId]);

      const locationResult = await client.query(
        `SELECT name FROM locations WHERE id = $1 AND organization_id = $2 AND is_active = true`,
        [locationId, orgId],
      );
      if (locationResult.rows.length === 0) {
        await client.query('ROLLBACK');
        return NextResponse.json({ error: 'Your current location is not active. Nothing was imported.' }, { status: 400 });
      }
      const locationName = locationResult.rows[0].name as string;

      // Lookup maps. Keys are lower-cased; stored values keep the file's casing.
      const catsResult = await client.query(
        `SELECT id, name, slug FROM categories WHERE organization_id = $1`,
        [orgId]
      );
      const catMap = new Map<string, string>(catsResult.rows.map((r: { id: string; name: string }) => [r.name.toLowerCase(), r.id]));
      const categorySlugs = new Set<string>(catsResult.rows.map((r: { slug: string }) => r.slug));

      // R64-H1: soft-deleted products are left out of the name lookup so an
      // import can't resurrect a deleted product by adding active variants to
      // it. A row with that name creates a fresh product instead.
      const existingResult = await client.query(
        `SELECT id, name, slug, is_active FROM products WHERE organization_id = $1`,
        [orgId]
      );
      const existingProducts = existingResult.rows as { id: string; name: string; slug: string; is_active: boolean }[];
      const productsByName = new Map(existingProducts.filter((p) => p.is_active).map((p) => [p.name.toLowerCase(), p.id]));

      // Slugs are unique per org INCLUDING deleted products, and distinct names
      // can share one ("Polo - Navy" / "Polo Navy"), so pick free ones here
      // instead of letting one collision fail the whole file.
      const productSlugs = new Set(existingProducts.map((p) => p.slug));
      const freeSlug = (name: string, taken: Set<string>) => {
        const base = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '') || 'item';
        let slug = base;
        for (let n = 2; taken.has(slug); n++) slug = `${base}-${n}`;
        taken.add(slug);
        return slug;
      };

      const variantResult = await client.query(
        `SELECT sku, barcode, is_active FROM product_variants WHERE organization_id = $1`,
        [orgId]
      );
      const existingSkus = new Set<string>();
      const existingBarcodes = new Set<string>();
      let catalogItems = 0;
      for (const v of variantResult.rows as { sku: string; barcode: string | null; is_active: boolean }[]) {
        existingSkus.add(v.sku.toLowerCase());
        if (v.is_active) catalogItems++;
        if (v.barcode && v.is_active) existingBarcodes.add(barcodeKey(v.barcode));
      }

      const newCategories: { displayName: string; slug: string }[] = [];
      const newProducts: { id: string; categoryKey: string; name: string; slug: string; description: string | null; imageUrl: string | null; isActive: boolean; defaultVariantId: string }[] = [];
      const newVariants: { id: string; levelId: string; productId: string; sku: string; barcode: string | null; name: string; size: string | null; waist: string | null; inseam: string | null; color: string | null; price: number; compareAtPrice: number | null; cost: number; isActive: boolean; stock: number; reorderPoint: number }[] = [];
      const batchSkus = new Set<string>();
      const batchBarcodes = new Set<string>();

      rows.forEach((row, i) => {
        const rowNum = row.row_number ?? i + 2; // +2 for 1-indexed + header row
        const skip = (message: string) => { results.push({ row: rowNum, status: 'skipped', name: row.name, message }); };

        const skuKey = row.sku.toLowerCase();
        const codeKey = row.barcode ? barcodeKey(row.barcode) : undefined;
        if (row.price <= 0) return skip('Price must be above zero');
        if (existingSkus.has(skuKey)) return skip(`SKU "${row.sku}" already exists. Its price and stock were not changed`);
        if (batchSkus.has(skuKey)) return skip(`SKU "${row.sku}" appears more than once in the file`);
        // One barcode on two items would ring up the wrong one, and the unique
        // index would fail the whole import.
        if (codeKey && (existingBarcodes.has(codeKey) || batchBarcodes.has(codeKey))) {
          return skip(`Barcode "${row.barcode}" is already used by another item`);
        }
        batchSkus.add(skuKey);
        if (codeKey) batchBarcodes.add(codeKey);

        const isActive = row.is_active?.toLowerCase() !== 'false';
        const variantId = randomUUID();
        const nameKey = row.name.toLowerCase();
        let productId = productsByName.get(nameKey);
        if (!productId) {
          // products.category_id is NOT NULL, so rows without one share a bucket.
          const categoryName = row.category ?? 'Uncategorized';
          const categoryKey = categoryName.toLowerCase();
          if (!catMap.has(categoryKey) && !newCategories.some((c) => c.displayName.toLowerCase() === categoryKey)) {
            newCategories.push({ displayName: categoryName, slug: freeSlug(categoryName, categorySlugs) });
          }
          productId = randomUUID();
          productsByName.set(nameKey, productId);
          newProducts.push({
            id: productId, categoryKey, name: row.name, slug: freeSlug(row.name, productSlugs),
            description: row.description ?? null, imageUrl: row.image_url ?? null,
            isActive, defaultVariantId: variantId,
          });
        }
        const size = resolveSizeFields({ sizeLabel: row.size });
        newVariants.push({
          id: variantId, levelId: randomUUID(), productId, sku: row.sku, barcode: row.barcode ?? null,
          name: [size.sizeLabel, row.color].filter(Boolean).join(' / ') || row.name,
          size: size.sizeLabel ?? null, waist: size.waist ?? null, inseam: size.inseam ?? null, color: row.color ?? null,
          price: row.price, compareAtPrice: row.compare_at_price ?? null, cost: row.cost ?? 0, isActive,
          stock: row.stock ?? 0, reorderPoint: row.reorder_point ?? 0,
        });
        results.push({ row: rowNum, status: 'created', name: row.name });
      });

      const created = newVariants.length;
      // Checked against the whole file before any of it is saved.
      const catalogAfter = catalogItems + newVariants.filter((v) => v.isActive).length + rowsAfter;
      if (created > 0 && catalogAfter > MAX_CATALOG_ITEMS) {
        await client.query('ROLLBACK');
        return NextResponse.json(
          { error: `This would bring the catalog to ${catalogAfter.toLocaleString('en-US')} items, and the register can handle ${MAX_CATALOG_ITEMS.toLocaleString('en-US')}. Nothing from this batch was imported. Leave out items you no longer sell.` },
          { status: 400 },
        );
      }
      const skipped = rows.length - created;
      const stockUnits = newVariants.reduce((sum, v) => sum + v.stock, 0);

      if (newCategories.length > 0) {
        // R68-M4: sort_order is NOT NULL with no default. $1 is the org, so
        // per-row placeholders start at $2.
        const catValues: string[] = [];
        const catParams: string[] = [];
        let idx = 2;
        for (const cat of newCategories) {
          catValues.push(`(gen_random_uuid(), $1, $${idx}, $${idx + 1}, 0, NOW(), NOW())`);
          catParams.push(cat.displayName, cat.slug);
          idx += 2;
        }
        const newCatResult = await client.query(
          `INSERT INTO categories (id, organization_id, name, slug, sort_order, created_at, updated_at) VALUES ${catValues.join(', ')} RETURNING id, name`,
          [orgId, ...catParams]
        );
        for (const r of newCatResult.rows as { id: string; name: string }[]) catMap.set(r.name.toLowerCase(), r.id);
      }

      if (newProducts.length > 0) {
        await client.query(
          `INSERT INTO products (id, organization_id, category_id, name, slug, description, image_url, is_active, is_touch_favorite, created_at, updated_at)
           SELECT t.id, $1, t.category_id, t.name, t.slug, t.description, t.image_url, t.is_active, false, NOW(), NOW()
             FROM unnest($2::uuid[], $3::uuid[], $4::text[], $5::text[], $6::text[], $7::text[], $8::boolean[])
               AS t(id, category_id, name, slug, description, image_url, is_active)`,
          [
            orgId, newProducts.map((p) => p.id), newProducts.map((p) => catMap.get(p.categoryKey)),
            newProducts.map((p) => p.name), newProducts.map((p) => p.slug), newProducts.map((p) => p.description),
            newProducts.map((p) => p.imageUrl), newProducts.map((p) => p.isActive),
          ]
        );
      }

      if (newVariants.length > 0) {
        const variantIds = newVariants.map((v) => v.id);
        await client.query(
          `INSERT INTO product_variants (id, organization_id, product_id, sku, barcode, name, size_label, color_label, price, compare_at_price, cost, is_active, waist, inseam, created_at, updated_at)
           SELECT t.id, $1, t.product_id, t.sku, t.barcode, t.name, t.size_label, t.color_label, t.price, t.compare_at_price, t.cost, t.is_active, t.waist, t.inseam, NOW(), NOW()
             FROM unnest($2::uuid[], $3::uuid[], $4::text[], $5::text[], $6::text[], $7::text[], $8::text[], $9::numeric[], $10::numeric[], $11::numeric[], $12::boolean[], $13::text[], $14::text[])
               AS t(id, product_id, sku, barcode, name, size_label, color_label, price, compare_at_price, cost, is_active, waist, inseam)`,
          [
            orgId, variantIds, newVariants.map((v) => v.productId), newVariants.map((v) => v.sku),
            newVariants.map((v) => v.barcode), newVariants.map((v) => v.name), newVariants.map((v) => v.size),
            newVariants.map((v) => v.color), newVariants.map((v) => v.price), newVariants.map((v) => v.compareAtPrice),
            newVariants.map((v) => v.cost), newVariants.map((v) => v.isActive),
            newVariants.map((v) => v.waist), newVariants.map((v) => v.inseam),
          ]
        );

        // Every variant gets a stock row, even at 0: stocktakes only list
        // items that have one.
        const levelIds = newVariants.map((v) => v.levelId);
        const stocks = newVariants.map((v) => v.stock);
        await client.query(
          `INSERT INTO inventory_levels (id, organization_id, location_id, product_variant_id, on_hand, reserved, reorder_point, created_at, updated_at)
           SELECT t.id, $1, $2, t.variant_id, t.on_hand, 0, t.reorder_point, NOW(), NOW()
             FROM unnest($3::uuid[], $4::uuid[], $5::int[], $6::int[]) AS t(id, variant_id, on_hand, reorder_point)`,
          [orgId, locationId, levelIds, variantIds, stocks, newVariants.map((v) => v.reorderPoint)]
        );
        // The stock ledger is the sum of its movements, so opening counts
        // need a movement too.
        await client.query(
          `INSERT INTO inventory_adjustments (organization_id, inventory_level_id, product_variant_id, location_id, employee_id, reason, delta, resulting_on_hand)
           SELECT $1, t.level_id, t.variant_id, $2, $3, 'opening_stock', t.on_hand, t.on_hand
             FROM unnest($4::uuid[], $5::uuid[], $6::int[]) AS t(level_id, variant_id, on_hand)
            WHERE t.on_hand > 0`,
          [orgId, locationId, employee.id, levelIds, variantIds, stocks]
        );
      }

      // fk_products_default_variant_id is not deferrable (R23-H-2), so this
      // can only be set once the variants exist.
      if (newProducts.length > 0) {
        await client.query(
          `UPDATE products p SET default_variant_id = t.variant_id
             FROM unnest($2::uuid[], $3::uuid[]) AS t(id, variant_id)
            WHERE p.id = t.id AND p.organization_id = $1`,
          [orgId, newProducts.map((p) => p.id), newProducts.map((p) => p.defaultVariantId)]
        );
      }

      // R56-A1: audit INSIDE the orgTx. Bulk CSV import lands N
      // categories/products/variants with per-row prices — the exact
      // fraud-relevant anchor a post-incident investigation needs to
      // answer "who imported these zero-price SKUs, and when." Single
      // catalog_import event summarizes the batch (actor + counts)
      // rather than one row per SKU so audit_events doesn't explode
      // on a 10k-row import.
      await client.query(
        `INSERT INTO audit_events (id, organization_id, location_id, actor_employee_id, entity_type, entity_id, event_kind, payload, created_at)
         VALUES ($1, $2, $3, $4, 'product_catalog', $5, 'catalog_import', $6, now())`,
        [
          randomUUID(), orgId, locationId, employee.id, orgId,
          JSON.stringify({
            total: rows.length,
            created,
            skipped,
            stock_units: stockUnits,
            variants_inserted: newVariants.length,
            products_inserted: newProducts.length,
            categories_inserted: newCategories.length,
          }),
        ],
      );

      await client.query('COMMIT');
      if (created > 0) await refreshItemStatistics(client);
      invalidateProductsCache(orgId);
      invalidateVariantsCache(orgId);
      return NextResponse.json({ created, skipped, total: rows.length, stock_units: stockUnits, location_name: locationName, import_grant: importGrant, results });
    }

    return NextResponse.json({ error: 'Unknown action' }, { status: 400 });
  } catch (error) {
    await client.query('ROLLBACK');
    // Someone added the same SKU, barcode or name while this import ran.
    if ((error as { code?: string })?.code === '23505') {
      return NextResponse.json(
        { error: 'The catalog changed while the import was running. Nothing from this batch was imported; try again.' },
        { status: 409 },
      );
    }
    console.error('Products PATCH error:', safeErr(error));
    return NextResponse.json({ error: 'Failed to process request' }, { status: 500 });
  } finally {
    client.release();
  }
});
