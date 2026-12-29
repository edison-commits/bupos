/**
 * Practice mode against a real database: set up the practice company, clock in
 * to it, ring a sale through the REAL checkout action, and prove that not one
 * row of the real company changed.
 *
 * The browser in this test is also signed in to the back office of the real
 * company, because that is how a manager's computer looks.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const jar = vi.hoisted(() => {
  process.env.USE_POSTGRES = "true";
  process.env.DATABASE_URL =
    process.env.DATABASE_URL ?? "postgresql://postgres:postgres@127.0.0.1:54329/bupos_test";
  return {} as Record<string, string>;
});

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {}, updateTag: () => {} }));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (jar[name] ? { value: jar[name] } : undefined),
    set: (name: string, value: string) => void (jar[name] = value),
    delete: (name: string) => void delete jar[name],
  }),
  headers: async () => new Headers(),
}));

import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { Client } from "pg";
import type { Cart, CartLineItem } from "@/lib/cart/types";
import { PRACTICE_HEADER, PRACTICE_MANAGER_PIN } from "@/lib/practice/constants";

// Fresh ids per run: the ledgers are append-only, so nothing is cleaned up.
const REAL = randomUUID();
const LOC = randomUUID();
const OWNER = randomUUID();
const CASHIER = randomUUID();
const VARIANT = randomUUID();
const PART = randomUUID();
const RETIRED_VARIANT = randomUUID();
const CUSTOMER = randomUUID();
const ADMIN_SESSION = randomUUID();

let db: Client;
let practiceOrg: string;

const one = async (sql: string, params: unknown[] = []) => (await db.query(sql, params)).rows[0];

/** Every row the real company owns, in every table that has an owner. */
async function realCompanyFingerprint(): Promise<Record<string, string>> {
  const { rows: tables } = await db.query(
    `SELECT c.table_name FROM information_schema.columns c
       JOIN information_schema.tables t USING (table_schema, table_name)
      WHERE c.table_schema = 'public' AND c.column_name = 'organization_id' AND t.table_type = 'BASE TABLE'`,
  );
  const out: Record<string, string> = {};
  for (const { table_name } of tables) {
    // last_seen_at moves when the owner's own back office session is read.
    const row = await one(
      `SELECT count(*)::int AS n, md5(coalesce(string_agg(j, '|' ORDER BY j), '')) AS h
         FROM (SELECT (to_jsonb(t) - 'last_seen_at')::text AS j FROM "${table_name}" t WHERE organization_id = $1) s`,
      [REAL],
    );
    out[table_name] = `${row.n}:${row.h}`;
  }
  out.organizations = (await one(`SELECT md5(o::text) AS h FROM organizations o WHERE id = $1`, [REAL])).h;
  return out;
}

/** Run a server action; returns the path it redirected to, if it did. */
async function redirectOf(run: () => Promise<unknown>): Promise<string | null> {
  try {
    await run();
    return null;
  } catch (e) {
    const digest = (e as { digest?: string }).digest;
    if (!digest?.startsWith("NEXT_REDIRECT")) throw e;
    return decodeURIComponent(digest.split(";")[2].replace(/\+/g, " "));
  }
}

async function clockIn(orgId: string, displayName: string, pin?: string) {
  const { signRegisterStoreToken } = await import("@/lib/auth/device-cookie");
  const { clockInAction } = await import("@/app/register/actions");
  const employee = await one(
    `SELECT id, location_ids[1] AS location FROM employees WHERE organization_id = $1 AND display_name = $2`,
    [orgId, displayName],
  );
  const form = new FormData();
  form.set("employeeId", employee.id);
  form.set("locationId", employee.location);
  form.set("deviceId", randomUUID());
  form.set("storeToken", await signRegisterStoreToken(orgId));
  if (pin) form.set("pin", pin);
  return redirectOf(() => clockInAction(form));
}

/** Count the starting cash and open the drawer, as the register now asks. */
async function openDrawer(amount: string) {
  const { openShiftAction } = await import("@/app/register/actions");
  const form = new FormData();
  form.set("openingFloat", amount);
  return redirectOf(() => openShiftAction(form));
}

async function cartFor(variantId: string, price: number, over: Partial<CartLineItem> = {}): Promise<Cart> {
  const { getRegisterSession } = await import("@/lib/auth/session");
  const { addItem, createCart } = await import("@/lib/cart/cart");
  const s = (await getRegisterSession())!;
  return addItem(createCart(s.registerSession.id, s.employee.id, s.location.id), {
    productVariantId: variantId, productName: "Polo", variantName: "M", sku: "POLO-M",
    unitPrice: price, quantity: 2, modifierIds: [], modifierTotal: 0, ...over,
  });
}

const apiRequest = (path: string, init: { method?: string; body?: unknown; practice?: boolean } = {}) =>
  new NextRequest(`http://localhost:3111${path}`, {
    method: init.method ?? "GET",
    headers: {
      origin: "http://localhost:3111",
      ...(init.practice === false ? {} : { [PRACTICE_HEADER]: "1" }),
    },
    ...(init.body ? { body: JSON.stringify(init.body) } : {}),
  });

beforeAll(async () => {
  db = new Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  const cat = randomUUID();
  const product = randomUUID();
  const oldProduct = randomUUID();
  const group = randomUUID();
  const bundle = randomUUID();
  const oldBundle = randomUUID();
  const shift = randomUUID();
  await db.query(
    `INSERT INTO organizations (id, name, slug, legal_name, timezone, currency_code, receipt_header)
     VALUES ($1::uuid, 'Real Store', 'real-' || ($1::uuid)::text, 'Real Store LLC', 'America/Los_Angeles', 'USD', 'Thanks!')`, [REAL]);
  await db.query(
    `INSERT INTO locations (id, organization_id, name, code, address1, city, region, postal_code, tax_rate)
     VALUES ($1, $2, 'Main', 'M', '1 Way', 'Town', 'CA', '90000', 0.10)`, [LOC, REAL]);
  await db.query(
    `INSERT INTO employees (id, organization_id, role_key, first_name, last_name, display_name, pin_hint, location_ids)
     VALUES ($1, $3, 'owner', 'Real', 'Owner', 'Real Owner', '', ARRAY[$4]::uuid[]),
            ($2, $3, 'cashier', 'Real', 'Cashier', 'Real Cashier', '', ARRAY[$4]::uuid[])`, [OWNER, CASHIER, REAL, LOC]);
  await db.query(`INSERT INTO categories (id, organization_id, name, slug, sort_order) VALUES ($1, $2, 'Tops', 'tops', 1)`, [cat, REAL]);
  await db.query(
    `INSERT INTO modifier_groups (id, organization_id, name, selection_mode, min_selections, max_selections)
     VALUES ($1, $2, 'Hem', 'single', 0, 1)`, [group, REAL]);
  await db.query(`INSERT INTO modifiers (organization_id, modifier_group_id, name, price_delta, sort_order) VALUES ($1, $2, 'Hem it', 5, 1)`, [REAL, group]);
  await db.query(
    `INSERT INTO products (id, organization_id, category_id, name, slug, modifier_group_ids, is_active)
     VALUES ($1, $3, $4, 'Polo', 'polo', ARRAY[$5]::uuid[], true), ($2, $3, $4, 'Old', 'old', '{}', false)`,
    [product, oldProduct, REAL, cat, group]);
  await db.query(`INSERT INTO product_modifier_groups (product_id, modifier_group_id) VALUES ($1, $2)`, [product, group]);
  await db.query(
    `INSERT INTO product_variants (id, organization_id, product_id, sku, barcode, name, price, cost)
     VALUES ($1, $4, $5, 'POLO-M', '111', 'M', 34, 12), ($2, $4, $5, 'POLO-L', '222', 'L', 36, 12), ($3, $4, $6, 'OLD', '333', 'Old', 9, 1)`,
    [VARIANT, PART, RETIRED_VARIANT, REAL, product, oldProduct]);
  await db.query(`UPDATE product_variants SET size_label = '32x30 Slim', waist = '32', inseam = '30', fit = 'Slim' WHERE id = $1`, [PART]);
  await db.query(`UPDATE products SET default_variant_id = $1 WHERE id = $2`, [VARIANT, product]);
  await db.query(
    `INSERT INTO inventory_levels (organization_id, location_id, product_variant_id, on_hand) VALUES ($1, $2, $3, 40), ($1, $2, $4, 0)`,
    [REAL, LOC, VARIANT, PART]);
  await db.query(
    `INSERT INTO product_bundles (id, organization_id, name, slug, bundle_price) VALUES ($1, $3, 'Pair', 'pair', 60), ($2, $3, 'Old pair', 'old-pair', 40)`,
    [bundle, oldBundle, REAL]);
  await db.query(
    `INSERT INTO bundle_items (organization_id, bundle_id, product_variant_id, quantity)
     VALUES ($1, $2, $4, 1), ($1, $2, $5, 1), ($1, $3, $4, 1), ($1, $3, $6, 1)`,
    [REAL, bundle, oldBundle, VARIANT, PART, RETIRED_VARIANT]);
  await db.query(
    `INSERT INTO customers (id, organization_id, first_name, last_name, email) VALUES ($1, $2, 'Real', 'Shopper', 'shopper@example.test')`, [CUSTOMER, REAL]);
  await db.query(
    `INSERT INTO shifts (id, organization_id, location_id, employee_id, status, opened_at, opening_float) VALUES ($1, $2, $3, $4, 'open', now(), 100)`,
    [shift, REAL, LOC, CASHIER]);
  await db.query(
    `INSERT INTO sessions (id, organization_id, employee_id, scope, last_seen_at, expires_at) VALUES ($1, $2, $3, 'admin', now(), now() + interval '1 hour')`,
    [ADMIN_SESSION, REAL, OWNER]);
  jar.bupos_a = ADMIN_SESSION;

  const { createPracticeCompany } = await import("@/lib/practice/practice-company");
  const created = await createPracticeCompany({ realOrgId: REAL, actorEmployeeId: OWNER, replaceExisting: false });
  if (!created.ok) throw new Error(created.reason);
  practiceOrg = created.practiceOrgId;
});

afterAll(async () => {
  await db.end();
});

describe("the practice company", () => {
  it("copies the catalog, prices and tax, and none of the people or money", async () => {
    const org = await one(`SELECT * FROM organizations WHERE id = $1`, [practiceOrg]);
    expect(org).toMatchObject({ is_practice: true, practice_of_organization_id: REAL, name: "Real Store (Practice)" });
    expect(org.receipt_header).toBe("PRACTICE - NOT A REAL SALE | Thanks!");
    expect(org.digest_config.dailyEnabled).toBe(false);
    expect((await one(`SELECT tax_rate FROM locations WHERE organization_id = $1`, [practiceOrg])).tax_rate).toBe("0.1000");

    const { rows: stock } = await db.query(
      `SELECT v.sku, v.price::float AS price, v.cost, i.on_hand FROM product_variants v
         JOIN inventory_levels i ON i.product_variant_id = v.id WHERE v.organization_id = $1 ORDER BY v.sku`, [practiceOrg]);
    const { rows: [sized] } = await db.query(
      `SELECT size_label, waist, inseam, fit FROM product_variants WHERE organization_id = $1 AND sku = 'POLO-L'`, [practiceOrg]);
    expect(sized).toEqual({ size_label: "32x30 Slim", waist: "32", inseam: "30", fit: "Slim" });
    expect(stock).toEqual([
      { sku: "POLO-L", price: 36, cost: null, on_hand: 25 },
      { sku: "POLO-M", price: 34, cost: null, on_hand: 40 },
      { sku: "PRACTICE-SHIRT", price: 20, cost: null, on_hand: 100 },
      { sku: "PRACTICE-SOLDOUT", price: 20, cost: null, on_hand: 0 },
    ]);
    // Links point inside the copy: default size, extras, bundles.
    const polo = await one(
      `SELECT v.sku, g.name AS extra, g.organization_id AS extra_org FROM products p
         JOIN product_variants v ON v.id = p.default_variant_id AND v.organization_id = p.organization_id
         JOIN modifier_groups g ON g.id = p.modifier_group_ids[1]
        WHERE p.organization_id = $1 AND p.slug = 'polo'`, [practiceOrg]);
    expect(polo).toEqual({ sku: "POLO-M", extra: "Hem", extra_org: practiceOrg });
    const { rows: bundles } = await db.query(
      `SELECT b.slug, count(*)::int AS parts FROM product_bundles b JOIN bundle_items i ON i.bundle_id = b.id
        WHERE b.organization_id = $1 GROUP BY 1`, [practiceOrg]);
    expect(bundles).toEqual([{ slug: "pair", parts: 2 }]);

    const { rows: customers } = await db.query(`SELECT first_name, email FROM customers WHERE organization_id = $1`, [practiceOrg]);
    expect(customers).toEqual([{ first_name: "Practice", email: null }, { first_name: "Practice", email: null }]);
    const { rows: people } = await db.query(
      `SELECT e.display_name, c.email, c.password_hash FROM employees e LEFT JOIN auth_credentials c ON c.employee_id = e.id
        WHERE e.organization_id = $1 ORDER BY 1`, [practiceOrg]);
    expect(people).toEqual(["Practice Cashier 1", "Practice Cashier 2", "Practice Manager"].map((display_name) => (
      { display_name, email: null, password_hash: null })));
  });

  it("is one per company, and never a copy of a copy", async () => {
    const { createPracticeCompany, getRegisterCompany } = await import("@/lib/practice/practice-company");
    const actor = { actorEmployeeId: OWNER, replaceExisting: false };
    expect(await createPracticeCompany({ realOrgId: REAL, ...actor })).toEqual({ ok: false, reason: "already_exists" });
    expect(await createPracticeCompany({ realOrgId: practiceOrg, ...actor })).toEqual({ ok: false, reason: "not_a_real_company" });
    expect(await getRegisterCompany(REAL)).toEqual({ isPractice: false, isActive: true, practiceOrgId: practiceOrg });
  });
});

describe("a practice sale", () => {
  it("runs the full checkout and changes nothing in the real company", async () => {
    const before = await realCompanyFingerprint();

    expect(await clockIn(practiceOrg, "Practice Cashier 1")).toBe("/register?notice=Clocked in");
    expect(await openDrawer("150")).not.toContain("error=");
    expect(await one(`SELECT opening_float::float AS cash FROM shifts WHERE organization_id = $1 AND status = 'open'`, [practiceOrg])).toEqual({ cash: 150 });
    const { readStoreOverview } = await import("@/lib/persistence/store");
    expect((await readStoreOverview(practiceOrg)).organization.isPractice).toBe(true);

    const { checkoutAction } = await import("@/app/register/checkout-action");
    const variant = await one(`SELECT id FROM product_variants WHERE organization_id = $1 AND sku = 'POLO-M'`, [practiceOrg]);
    const customer = await one(`SELECT id FROM customers WHERE organization_id = $1 AND NOT tax_exempt`, [practiceOrg]);
    const cart = { ...(await cartFor(variant.id, 34)), customerId: customer.id };
    const result = await checkoutAction(cart, [{ type: "cash", amount: 80 }]);
    // 2 x $34 plus 10% tax.
    expect(result.grandTotal).toBeCloseTo(74.8, 2);
    expect(result.changeDue).toBeCloseTo(5.2, 2);

    const sale = await one(`SELECT organization_id, grand_total::float AS total FROM transactions WHERE id = $1`, [result.transactionId]);
    expect(sale).toEqual({ organization_id: practiceOrg, total: 74.8 });
    expect((await one(`SELECT on_hand FROM inventory_levels WHERE product_variant_id = $1`, [variant.id])).on_hand).toBe(38);

    // The back office cookie on this computer must not answer for practice.
    const shiftClose = await import("@/app/api/shift-close/route");
    const report = JSON.stringify(await (await shiftClose.GET(apiRequest("/api/shift-close"))).json());
    expect(report).toContain("74.8");

    // And the receipt can't be emailed.
    const send = vi.spyOn(globalThis, "fetch");
    const email = await import("@/app/api/email-receipt/route");
    const res = await email.POST(apiRequest("/api/email-receipt", {
      method: "POST", body: { to: "someone@example.test", transactionId: result.transactionId },
    }));
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe("Practice mode does not send email.");
    expect(send).not.toHaveBeenCalled();
    send.mockRestore();

    expect(await realCompanyFingerprint()).toEqual(before);
  });

  it("refuses the real company's items", async () => {
    const before = await realCompanyFingerprint();
    const { checkoutAction } = await import("@/app/register/checkout-action");
    const cart = await cartFor(VARIANT, 34);
    const refused = await redirectOf(() => checkoutAction(cart, [{ type: "cash", amount: 80 }]));
    expect(refused).toContain("/register?error=");
    expect(await realCompanyFingerprint()).toEqual(before);
  });
});

describe("moving between practice and the real store", () => {
  it("will not take over a live session, and only ends practice ones", async () => {
    const { leavePracticeAction } = await import("@/app/register/practice-action");
    const { getRegisterSession } = await import("@/lib/auth/session");

    // Still signed in to practice from the sale above.
    expect(await clockIn(REAL, "Real Cashier")).toContain("already signed in");
    const { signRegisterStoreToken, verifyRegisterStoreToken } = await import("@/lib/auth/device-cookie");
    const { REGISTER_STORE_COOKIE } = await import("@/lib/register/store-cookie");
    expect(await verifyRegisterStoreToken(jar[REGISTER_STORE_COOKIE])).toBe(practiceOrg);
    await leavePracticeAction(await signRegisterStoreToken(REAL));
    expect(await getRegisterSession()).toBeNull();
    // This browser goes back to the real store's names, not the practice ones.
    expect(await verifyRegisterStoreToken(jar[REGISTER_STORE_COOKIE])).toBe(REAL);

    expect(await clockIn(REAL, "Real Cashier")).toBe("/register?notice=Clocked in");
    expect(await clockIn(practiceOrg, "Practice Cashier 1")).toContain("already signed in");
    await leavePracticeAction();
    expect((await getRegisterSession())?.employee.organizationId).toBe(REAL);

    // A practice page left open must not reach the real store's data.
    const shiftClose = await import("@/app/api/shift-close/route");
    expect((await shiftClose.GET(apiRequest("/api/shift-close"))).status).toBe(403);
    expect((await shiftClose.GET(apiRequest("/api/shift-close", { practice: false }))).status).toBe(200);
    delete jar.bupos_r;
  });

  it("starting over retires the old copy and signs its people out", async () => {
    expect(await clockIn(practiceOrg, "Practice Manager", PRACTICE_MANAGER_PIN)).toBe("/register?notice=Clocked in");
    const { createPracticeCompany, getRegisterCompany } = await import("@/lib/practice/practice-company");
    const again = await createPracticeCompany({ realOrgId: REAL, actorEmployeeId: OWNER, replaceExisting: true });
    expect(again).toMatchObject({ ok: true, retiredOrgIds: [practiceOrg] });
    const { getRegisterSession } = await import("@/lib/auth/session");
    expect(await getRegisterSession()).toBeNull();
    expect(await getRegisterCompany(practiceOrg)).toMatchObject({ isPractice: true, isActive: false });
    // The practice sale is still there: ledgers are never erased.
    expect((await one(`SELECT count(*)::int AS n FROM transactions WHERE organization_id = $1`, [practiceOrg])).n).toBe(1);
  });
});
