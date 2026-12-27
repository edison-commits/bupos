/**
 * A one-register store in the integration database, for tests that call the
 * real register server actions. Each call makes a new company, so tests never
 * share rows and nothing needs cleaning up.
 *
 * The test file has to mock `next/headers` with a cookie jar, `next/cache` and
 * `server-only` itself, because vi.mock is hoisted per file.
 */
import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { hashSecret } from "@/lib/auth/crypto";
import type { Cart, CartLineItem } from "@/lib/cart/types";

export const MANAGER_PIN = "8642";

export async function createRegisterStore(db: Pool, options: { taxRate?: number } = {}) {
  const store = {
    org: randomUUID(),
    location: randomUUID(),
    cashier: randomUUID(),
    manager: randomUUID(),
    customer: randomUUID(),
    category: randomUUID(),
    authSession: randomUUID(),
    registerSession: randomUUID(),
    shift: randomUUID(),
    taxRate: options.taxRate ?? 0,
  };
  await db.query(
    `INSERT INTO organizations (id, name, slug, legal_name, timezone, currency_code, plan, is_active)
     VALUES ($1, 'Register test', $2, 'Register test', 'UTC', 'USD', 'free', true)`,
    [store.org, `register-${store.org}`],
  );
  await db.query(
    `INSERT INTO locations (id, organization_id, name, code, address1, city, region, postal_code, tax_rate, is_active)
     VALUES ($1, $2, 'Test store', $3, '1 St', 'LA', 'CA', '90001', $4, true)`,
    [store.location, store.org, store.location.slice(0, 8), store.taxRate],
  );
  for (const [id, role, name] of [
    [store.cashier, "cashier", "Casey"],
    [store.manager, "manager", "Morgan"],
  ]) {
    await db.query(
      `INSERT INTO employees (id, organization_id, role_key, first_name, last_name, display_name, email, pin_hint, is_active, location_ids)
       VALUES ($1, $2, $3, $4, 'Test', $4, $5, '', true, ARRAY[$6]::uuid[])`,
      [id, store.org, role, name, `${id}@bupos.test`, store.location],
    );
  }
  await db.query(
    `INSERT INTO auth_credentials (employee_id, pin_hash) VALUES ($1, $2)`,
    [store.manager, await hashSecret(MANAGER_PIN)],
  );
  await db.query(
    `INSERT INTO customers (id, organization_id, first_name, last_name, is_active) VALUES ($1, $2, 'Maria', 'Santos', true)`,
    [store.customer, store.org],
  );
  await db.query(
    `INSERT INTO categories (id, organization_id, name, slug, sort_order) VALUES ($1, $2, 'Uniforms', 'uniforms', 0)`,
    [store.category, store.org],
  );
  await db.query(
    `INSERT INTO sessions (id, organization_id, employee_id, location_id, scope, last_seen_at, expires_at)
     VALUES ($1, $2, $3, $4, 'register', now(), now() + interval '1 day')`,
    [store.authSession, store.org, store.cashier, store.location],
  );
  await db.query(
    `INSERT INTO register_sessions (id, auth_session_id, employee_id, location_id, status, started_at, organization_id)
     VALUES ($1, $2, $3, $4, 'active', now(), $5)`,
    [store.registerSession, store.authSession, store.cashier, store.location, store.org],
  );
  await db.query(
    `INSERT INTO shifts (id, location_id, employee_id, register_session_id, status, opened_at, opening_float, organization_id)
     VALUES ($1, $2, $3, $4, 'open', now(), 100, $5)`,
    [store.shift, store.location, store.cashier, store.registerSession, store.org],
  );
  await db.query(`UPDATE register_sessions SET active_shift_id = $1 WHERE id = $2`, [store.shift, store.registerSession]);
  return store;
}
export type RegisterStore = Awaited<ReturnType<typeof createRegisterStore>>;

export async function addItem(
  db: Pool,
  store: RegisterStore,
  item: { price: number; cost?: number | null; onHand?: number; name?: string },
): Promise<CartLineItem> {
  const product = randomUUID();
  const variant = randomUUID();
  const name = item.name ?? "Work pant";
  await db.query(
    `INSERT INTO products (id, organization_id, category_id, name, slug, is_active) VALUES ($1, $2, $3, $4, $5, true)`,
    [product, store.org, store.category, name, product],
  );
  await db.query(
    `INSERT INTO product_variants (id, organization_id, product_id, sku, name, price, cost, is_active)
     VALUES ($1, $2, $3, $4, 'Khaki 34', $5, $6, true)`,
    [variant, store.org, product, variant.slice(0, 8), item.price, item.cost ?? null],
  );
  if (item.onHand !== undefined) {
    await db.query(
      `INSERT INTO inventory_levels (organization_id, location_id, product_variant_id, on_hand) VALUES ($1, $2, $3, $4)`,
      [store.org, store.location, variant, item.onHand],
    );
  }
  return {
    id: randomUUID(),
    productVariantId: variant,
    productName: name,
    variantName: "Khaki 34",
    sku: variant.slice(0, 8),
    unitPrice: item.price,
    quantity: 1,
    modifierIds: [],
    modifierTotal: 0,
  };
}

export function cartOf(store: RegisterStore, items: CartLineItem[]): Cart {
  return {
    id: randomUUID(),
    registerSessionId: store.registerSession,
    employeeId: store.cashier,
    locationId: store.location,
    items,
    discountAmount: 0,
    discountMode: "fixed",
    taxRate: store.taxRate,
    status: "open",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
}
