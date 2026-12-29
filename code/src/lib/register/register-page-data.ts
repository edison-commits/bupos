import "server-only";

import type { LocalStoreData } from "@/lib/persistence/types";
import { readScheduledDiscounts } from "./scheduled-discount-service";
import type { ScheduledDiscount } from "./scheduled-discounts";

/**
 * What the register page itself needs. Products, sizes and stock are left out
 * on purpose: a store can have tens of thousands, and this page is rendered
 * again after every sale. The browser gets them from /api/register/catalog.
 */
export type RegisterPageData = Pick<
  LocalStoreData,
  "organization" | "categories" | "customers" | "promoCodes" | "bundles" | "registerConfiguration"
> & { scheduledDiscounts: ScheduledDiscount[] };

type Row = Record<string, unknown>;

export async function readRegisterPageData(organizationId: string, locationId: string): Promise<RegisterPageData> {
  if (!process.env.USE_POSTGRES) {
    const { readStore } = await import("@/lib/persistence/store");
    const { organization, categories, customers, promoCodes, bundles, registerConfiguration } = await readStore();
    return { organization, categories, customers, promoCodes, bundles, registerConfiguration, scheduledDiscounts: [] };
  }

  const [{ orgQuery }, map] = await Promise.all([
    import("@/lib/supabase-rest"),
    import("@/lib/persistence/postgres-read-store"),
  ]);
  const [{ rows }, scheduledDiscounts] = await Promise.all([orgQuery(
    organizationId,
    `SELECT json_build_object(
       'org', (SELECT row_to_json(o) FROM organizations o WHERE o.id = $1),
       'categories', (SELECT json_agg(c.*) FROM categories c WHERE c.organization_id = $1),
       'customers', (SELECT json_agg(c.*) FROM customers c WHERE c.organization_id = $1),
       'preferences', (SELECT json_agg(cp.* ORDER BY cp.category) FROM customer_preferences cp WHERE cp.organization_id = $1),
       'promo_codes', (SELECT json_agg(pc.*) FROM promo_codes pc WHERE pc.organization_id = $1),
       'bundles', (SELECT json_agg(b.* ORDER BY b.created_at DESC) FROM product_bundles b WHERE b.organization_id = $1),
       'bundle_items', (SELECT json_agg(bi.* ORDER BY bi.created_at)
                          FROM bundle_items bi JOIN product_bundles b ON b.id = bi.bundle_id
                         WHERE b.organization_id = $1)
     ) AS data`,
    [organizationId],
  ), readScheduledDiscounts(organizationId)]);
  const data = (rows[0]?.data ?? {}) as Row;
  if (!data.org) throw new Error(`Organization ${organizationId} not found`);

  const list = (value: unknown) => map.parseArray<Row>(value);
  const customers = list(data.customers).map(map.toCustomer);
  map.attachPreferences(customers, list(data.preferences).map(map.toCustomerPreference));
  return {
    organization: map.toOrg(data.org as Row),
    categories: list(data.categories).map(map.toCategory),
    customers,
    promoCodes: list(data.promo_codes).map(map.toPromoCode),
    bundles: map.toBundles(list(data.bundles), list(data.bundle_items)),
    registerConfiguration: map.registerConfigurationFor(locationId),
    scheduledDiscounts,
  };
}
