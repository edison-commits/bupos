import "server-only";
/**
 * The practice company: a separate organization that copies the real one's
 * catalog and settings so cashiers can ring sales that change nothing real.
 *
 * Copied:  locations with their tax rates, categories, products, variants,
 *          modifiers, bundles, register limits, receipt and display text.
 * Not copied: customers, employees and their credentials, costs, promo codes,
 *          gift cards, suppliers, sales channels, report emails.
 * Made up: two practice cashiers, a practice manager, two customers, a gift
 *          card, a promo code and two practice items (one out of stock).
 */
import { randomUUID } from "@/lib/uuid";
import { hashPin } from "@/lib/auth/crypto";
import { refreshItemStatistics } from "@/lib/catalog/item-statistics";
import { orgQuery, orgTx } from "@/lib/supabase-rest";
import { PRACTICE_MANAGER_PIN, PRACTICE_RECEIPT_MARK } from "./constants";

/** Practice stock is never lower than this, so an item doesn't run out mid-lesson. */
const MIN_PRACTICE_STOCK = 25;

export interface RegisterCompany {
  isPractice: boolean;
  isActive: boolean;
  /** The live practice company of this (real) company, if one is set up. */
  practiceOrgId: string | null;
}

/** What the logged-out register needs to know about a store link's company. */
export async function getRegisterCompany(orgId: string): Promise<RegisterCompany | null> {
  const { rows } = await orgQuery(
    orgId,
    // check-pool-org-filter: scoped-by-organization-primary-key
    `SELECT o.is_practice, o.is_active, p.id::text AS practice_id
       FROM organizations o
       LEFT JOIN organizations p
         ON p.practice_of_organization_id = o.id AND p.is_practice AND p.is_active
      WHERE o.id = $1::uuid`,
    [orgId],
  );
  const row = rows[0] as
    | { is_practice: boolean; is_active: boolean; practice_id: string | null }
    | undefined;
  if (!row) return null;
  return {
    isPractice: row.is_practice === true,
    isActive: row.is_active === true,
    practiceOrgId: row.practice_id,
  };
}

export async function isPracticeOrganization(orgId: string): Promise<boolean> {
  return (await getRegisterCompany(orgId))?.isPractice === true;
}

export interface PracticeCompanyStatus {
  organizationId: string;
  createdAt: string;
}

export async function getPracticeCompanyStatus(realOrgId: string): Promise<PracticeCompanyStatus | null> {
  const { rows } = await orgQuery(
    realOrgId,
    // check-pool-org-filter: scoped-by-practice-of-organization-id
    `SELECT id::text AS id, created_at
       FROM organizations
      WHERE practice_of_organization_id = $1::uuid AND is_practice AND is_active`,
    [realOrgId],
  );
  const row = rows[0] as { id: string; created_at: string | Date } | undefined;
  return row ? { organizationId: row.id, createdAt: new Date(row.created_at).toISOString() } : null;
}

export type CreatePracticeResult =
  | { ok: true; practiceOrgId: string; retiredOrgIds: string[] }
  | { ok: false; reason: "already_exists" | "not_a_real_company" };

/**
 * New id for a copied row, derived from (practice company, source row). The
 * same source row always maps to the same new id inside one copy, so parents
 * and children line up without a mapping table. Shaped as a v4 UUID because
 * the API validators check the version and variant digits.
 */
const copyId = (source: string) =>
  `overlay(overlay(md5(($2::uuid)::text || (${source})::text) placing '4' from 13) placing '8' from 17)::uuid`;

/**
 * Create the practice company, or replace the current one with a fresh copy.
 * One transaction: a failure leaves the previous practice company in place.
 */
export async function createPracticeCompany(input: {
  realOrgId: string;
  actorEmployeeId: string;
  replaceExisting: boolean;
}): Promise<CreatePracticeResult> {
  const { realOrgId, actorEmployeeId, replaceExisting } = input;
  const practiceOrgId = randomUUID();
  const pinHash = await hashPin(PRACTICE_MANAGER_PIN);
  const ids = [realOrgId, practiceOrgId];

  const client = await orgTx(realOrgId);
  try {
    // Postgres knows nothing yet about rows copied in this transaction, so it
    // expects one row and compares every item with every other. With a full
    // catalog that ran past the 30-second statement limit.
    await client.query(`SET LOCAL enable_nestloop = off`);

    // Locks the real company's row, so two managers can't set up at once.
    const { rows: realRows } = await client.query(
      // check-pool-org-filter: scoped-by-organization-primary-key
      `SELECT is_practice FROM organizations WHERE id = $1::uuid FOR UPDATE`,
      [realOrgId],
    );
    const real = realRows[0] as { is_practice: boolean } | undefined;
    if (!real || real.is_practice) {
      await client.query("ROLLBACK");
      return { ok: false, reason: "not_a_real_company" };
    }

    const { rows: existing } = await client.query(
      // check-pool-org-filter: scoped-by-practice-of-organization-id
      `SELECT id::text AS id FROM organizations
        WHERE practice_of_organization_id = $1::uuid AND is_practice AND is_active`,
      [realOrgId],
    );
    const retiredOrgIds = (existing as { id: string }[]).map((r) => r.id);
    if (retiredOrgIds.length > 0 && !replaceExisting) {
      await client.query("ROLLBACK");
      return { ok: false, reason: "already_exists" };
    }

    // Retire, never delete: the sales ledgers refuse deletes. Inactive
    // employees and locations also end any practice session still open.
    for (const retiredId of retiredOrgIds) {
      await client.query(
        // check-pool-org-filter: scoped-by-practice-organization-primary-key
        `UPDATE organizations SET is_active = false, updated_at = now()
          WHERE id = $1::uuid AND is_practice`,
        [retiredId],
      );
      await client.query(
        `UPDATE employees SET is_active = false, updated_at = now() WHERE organization_id = $1::uuid`,
        [retiredId],
      );
      await client.query(
        `UPDATE locations SET is_active = false, updated_at = now() WHERE organization_id = $1::uuid`,
        [retiredId],
      );
      await client.query(
        `UPDATE sessions SET expires_at = now() WHERE organization_id = $1::uuid AND expires_at > now()`,
        [retiredId],
      );
    }

    // ── Company ────────────────────────────────────────────────────────────
    await client.query(
      // check-pool-org-filter: scoped-by-organization-primary-key
      `INSERT INTO organizations (
         id, name, slug, legal_name, timezone, currency_code, approval_thresholds, loyalty_config, plan,
         phone, receipt_header, receipt_footer, receipt_store_name, receipt_store_address,
         receipt_store_city, receipt_store_region, receipt_store_postal_code, receipt_store_phone,
         customer_display_display_name, customer_display_welcome_text, customer_display_idle_message,
         customer_display_accent_color, is_practice, practice_of_organization_id)
       SELECT $2::uuid, name || ' (Practice)', slug || '-practice-' || left(($2::uuid)::text, 8),
              legal_name || ' (Practice)', timezone, currency_code, approval_thresholds, loyalty_config, plan,
              phone, concat_ws(' | ', $3::text, nullif(receipt_header, '')), receipt_footer,
              receipt_store_name, receipt_store_address,
              receipt_store_city, receipt_store_region, receipt_store_postal_code, receipt_store_phone,
              customer_display_display_name, customer_display_welcome_text, customer_display_idle_message,
              customer_display_accent_color, true, id
         FROM organizations WHERE id = $1::uuid`,
      [...ids, PRACTICE_RECEIPT_MARK],
    );
    await client.query(
      `INSERT INTO locations (id, organization_id, name, code, address1, city, region, postal_code, phone, tax_rate, created_at)
       SELECT ${copyId("id")}, $2::uuid, name, code, address1, city, region, postal_code, phone, tax_rate, created_at
         FROM locations WHERE organization_id = $1::uuid AND is_active`,
      ids,
    );

    // ── People ─────────────────────────────────────────────────────────────
    const managerId = randomUUID();
    for (const [id, role, last] of [
      [randomUUID(), "cashier", "Cashier 1"],
      [randomUUID(), "cashier", "Cashier 2"],
      [managerId, "manager", "Manager"],
    ] as const) {
      await client.query(
        `INSERT INTO employees (id, organization_id, role_key, first_name, last_name, display_name, pin_hint, location_ids)
         SELECT $1::uuid, $2::uuid, $3::text, 'Practice', $4::text, 'Practice ' || $4::text, '',
                coalesce(array_agg(id), '{}')
           FROM locations WHERE organization_id = $2::uuid`,
        [id, practiceOrgId, role, last],
      );
    }
    // PIN only: with no email or password it can never open the back office.
    await client.query(
      // check-pool-org-filter: scoped-by-just-created-employee-id
      `INSERT INTO auth_credentials (employee_id, pin_hash, pin_last_rotated_at) VALUES ($1::uuid, $2::text, now())`,
      [managerId, pinHash],
    );

    // ── Catalog ────────────────────────────────────────────────────────────
    await client.query(
      `INSERT INTO categories (id, organization_id, name, slug, parent_category_id, sort_order, image_url, created_at)
       SELECT ${copyId("id")}, $2::uuid, name, slug, ${copyId("parent_category_id")}, sort_order, image_url, created_at
         FROM categories WHERE organization_id = $1::uuid`,
      ids,
    );
    await client.query(
      `INSERT INTO modifier_groups (id, organization_id, name, selection_mode, min_selections, max_selections, created_at)
       SELECT ${copyId("id")}, $2::uuid, name, selection_mode, min_selections, max_selections, created_at
         FROM modifier_groups WHERE organization_id = $1::uuid`,
      ids,
    );
    await client.query(
      `INSERT INTO modifiers (id, organization_id, modifier_group_id, name, price_delta, sort_order, created_at)
       SELECT ${copyId("m.id")}, $2::uuid, ${copyId("m.modifier_group_id")}, m.name, m.price_delta, m.sort_order, m.created_at
         FROM modifiers m
         JOIN modifier_groups g ON g.id = m.modifier_group_id AND g.organization_id = m.organization_id
        WHERE m.organization_id = $1::uuid`,
      ids,
    );
    await client.query(
      `INSERT INTO products (id, organization_id, category_id, name, slug, description, image_url, is_touch_favorite, modifier_group_ids, created_at)
       SELECT ${copyId("p.id")}, $2::uuid, ${copyId("p.category_id")}, p.name, p.slug, p.description, p.image_url, p.is_touch_favorite,
              ARRAY(SELECT ${copyId("g")} FROM unnest(p.modifier_group_ids) AS g), p.created_at
         FROM products p
         JOIN categories c ON c.id = p.category_id AND c.organization_id = p.organization_id
        WHERE p.organization_id = $1::uuid AND p.is_active`,
      ids,
    );
    await client.query(
      `INSERT INTO product_modifier_groups (product_id, modifier_group_id)
       SELECT p.id, g.id
         FROM product_modifier_groups pmg
         JOIN products src ON src.id = pmg.product_id AND src.organization_id = $1::uuid
         JOIN products p ON p.id = ${copyId("pmg.product_id")} AND p.organization_id = $2::uuid
         JOIN modifier_groups g ON g.id = ${copyId("pmg.modifier_group_id")} AND g.organization_id = $2::uuid`,
      ids,
    );
    // Cost stays behind: it is not needed to practice selling.
    await client.query(
      `INSERT INTO product_variants (id, organization_id, product_id, sku, barcode, name, size_label, waist, inseam, fit, color_label, price, compare_at_price, created_at)
       SELECT ${copyId("v.id")}, $2::uuid, ${copyId("v.product_id")}, v.sku, v.barcode, v.name, v.size_label, v.waist, v.inseam, v.fit, v.color_label, v.price, v.compare_at_price, v.created_at
         FROM product_variants v
         JOIN products np ON np.id = ${copyId("v.product_id")} AND np.organization_id = $2::uuid
        WHERE v.organization_id = $1::uuid AND v.is_active`,
      ids,
    );
    await client.query(
      `UPDATE products np SET default_variant_id = nv.id
         FROM products p, product_variants nv
        WHERE p.organization_id = $1::uuid AND np.organization_id = $2::uuid AND nv.organization_id = $2::uuid
          AND np.id = ${copyId("p.id")} AND nv.id = ${copyId("p.default_variant_id")}`,
      ids,
    );
    await client.query(
      `INSERT INTO inventory_levels (organization_id, location_id, product_variant_id, on_hand, reorder_point)
       SELECT $2::uuid, ${copyId("l.id")}, nv.id, greatest(coalesce(il.on_hand, 0), $3::int), coalesce(il.reorder_point, 0)
         FROM product_variants v
         JOIN product_variants nv ON nv.id = ${copyId("v.id")} AND nv.organization_id = $2::uuid
        CROSS JOIN locations l
         LEFT JOIN inventory_levels il ON il.product_variant_id = v.id AND il.location_id = l.id
        WHERE v.organization_id = $1::uuid AND l.organization_id = $1::uuid AND l.is_active`,
      [...ids, MIN_PRACTICE_STOCK],
    );
    // A bundle needs all its parts, so one with an inactive part is left out.
    await client.query(
      `INSERT INTO product_bundles (id, organization_id, name, slug, description, image_url, bundle_price, compare_at_price, created_at)
       SELECT ${copyId("b.id")}, $2::uuid, b.name, b.slug, b.description, b.image_url, b.bundle_price, b.compare_at_price, b.created_at
         FROM product_bundles b
        WHERE b.organization_id = $1::uuid AND b.is_active
          AND EXISTS (SELECT 1 FROM bundle_items bi WHERE bi.bundle_id = b.id)
          AND NOT EXISTS (
            SELECT 1 FROM bundle_items bi
             WHERE bi.bundle_id = b.id
               AND NOT EXISTS (
                 SELECT 1 FROM product_variants nv
                  WHERE nv.id = ${copyId("bi.product_variant_id")} AND nv.organization_id = $2::uuid))`,
      ids,
    );
    await client.query(
      `INSERT INTO bundle_items (organization_id, bundle_id, product_variant_id, quantity)
       SELECT $2::uuid, nb.id, ${copyId("bi.product_variant_id")}, bi.quantity
         FROM bundle_items bi
         JOIN product_bundles nb ON nb.id = ${copyId("bi.bundle_id")} AND nb.organization_id = $2::uuid
        WHERE bi.organization_id = $1::uuid`,
      ids,
    );

    // ── Made-up practice items, customers, gift card and promo code ────────
    const categoryId = randomUUID();
    await client.query(
      `INSERT INTO categories (id, organization_id, name, slug, sort_order)
       VALUES ($1::uuid, $2::uuid, 'Practice items', 'practice-items-' || left(($2::uuid)::text, 8), 9999)`,
      [categoryId, practiceOrgId],
    );
    for (const [name, sku, price, stock] of [
      ["Practice Shirt", "PRACTICE-SHIRT", 20, 100],
      ["Practice Sold-Out Shirt", "PRACTICE-SOLDOUT", 20, 0],
    ] as const) {
      const productId = randomUUID();
      const variantId = randomUUID();
      await client.query(
        `INSERT INTO products (id, organization_id, category_id, name, slug)
         VALUES ($1::uuid, $2::uuid, $3::uuid, $4::text, lower($5::text) || '-' || left(($2::uuid)::text, 8))`,
        [productId, practiceOrgId, categoryId, name, sku],
      );
      await client.query(
        `INSERT INTO product_variants (id, organization_id, product_id, sku, barcode, name, price)
         VALUES ($1::uuid, $2::uuid, $3::uuid, $4::text, $4::text, $5::text, $6::numeric)`,
        [variantId, practiceOrgId, productId, sku, name, price],
      );
      await client.query(
        `UPDATE products SET default_variant_id = $1::uuid WHERE id = $2::uuid AND organization_id = $3::uuid`,
        [variantId, productId, practiceOrgId],
      );
      await client.query(
        `INSERT INTO inventory_levels (organization_id, location_id, product_variant_id, on_hand)
         SELECT $1::uuid, id, $2::uuid, $3::int FROM locations WHERE organization_id = $1::uuid`,
        [practiceOrgId, variantId, stock],
      );
    }
    await client.query(
      `INSERT INTO customers (organization_id, first_name, last_name, loyalty_points, store_credit_balance, tax_exempt, notes)
       VALUES ($1::uuid, 'Practice', 'Customer', 500, 50, false, 'Made up for practice'),
              ($1::uuid, 'Practice', 'School (tax exempt)', 0, 0, true, 'Made up for practice')`,
      [practiceOrgId],
    );
    await client.query(
      `INSERT INTO gift_cards (organization_id, code, balance, initial_balance, status, activated_by, activated_at)
       VALUES ($1::uuid, 'PRACTICE50', 50, 50, 'active', $2::uuid, now())`,
      [practiceOrgId, managerId],
    );
    await client.query(
      `INSERT INTO promo_codes (organization_id, code, description, type, value, minimum_purchase, max_redemptions, status, starts_at)
       VALUES ($1::uuid, 'PRACTICE10', '10% off, for practice', 'percent', 10, 0, 100000, 'active', now())`,
      [practiceOrgId],
    );

    // The one row this writes to the real company: who set practice up.
    await client.query(
      `INSERT INTO audit_events (organization_id, actor_employee_id, entity_type, entity_id, event_kind, payload)
       VALUES ($1::uuid, $2::uuid, 'organization', $3::uuid, $4::text, $5::jsonb)`,
      [
        realOrgId, actorEmployeeId, practiceOrgId,
        retiredOrgIds.length > 0 ? "practice_company_reset" : "practice_company_created",
        JSON.stringify({ retired: retiredOrgIds }),
      ],
    );

    await client.query("COMMIT");
    await refreshItemStatistics(client);
    return { ok: true, practiceOrgId, retiredOrgIds };
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}
