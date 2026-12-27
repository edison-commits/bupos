/**
 * PATCH /api/products import_csv against a real Postgres.
 *
 * The bulk INSERTs used to number their placeholders wrongly, so every import
 * containing a new product or category failed with a 500. Source-matching
 * tests could not see that; only running the SQL can.
 *
 * Each run uses a fresh org because audit_events is append-only, so an org
 * with an import in it cannot be deleted again.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { Pool } from "pg";

process.env.DATABASE_URL ??= "postgresql://postgres:postgres@localhost:54329/bupos_test";

const ORG = randomUUID();
const LOC = randomUUID();
const OWNER = randomUUID();
const actor = { id: OWNER, organizationId: ORG, roleKey: "owner", locationIds: [LOC] as string[] };

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/session", () => ({
  getAdminSession: async () => ({ session: { id: "s" }, employee: actor }),
  getRegisterSession: async () => null,
}));
const passwordCheck = vi.hoisted(() => vi.fn(async ({ actorPassword }: { actorPassword?: string }) =>
  actorPassword === "x" ? { ok: true } : { ok: false, status: 401, error: "Your password is incorrect." }));
vi.mock("@/lib/auth/step-up", () => ({ requireStepUp: passwordCheck }));

const { MAX_CATALOG_ITEMS, MAX_IMPORT_ROWS } = await import("@/lib/catalog/product-csv");
const { PATCH } = await import("@/app/api/products/route");
let pool: Pool;

async function importRows(rows: object[], extra: object = {}) {
  const res = await PATCH(new NextRequest("http://localhost/api/products", {
    method: "PATCH",
    headers: { origin: "http://localhost", "content-type": "application/json" },
    body: JSON.stringify({ action: "import_csv", rows, actorPassword: "x", ...extra }),
  }));
  return { status: res.status, body: await res.json() };
}

const stockOf = async (sku: string) => {
  const { rows } = await pool.query(
    `SELECT pv.id, pv.sku, pv.name, pv.barcode, pv.price::float, pv.cost::float, p.name AS product, p.default_variant_id, c.name AS category,
            i.on_hand, i.reorder_point, i.location_id
       FROM product_variants pv JOIN products p ON p.id = pv.product_id JOIN categories c ON c.id = p.category_id
       LEFT JOIN inventory_levels i ON i.product_variant_id = pv.id
      WHERE pv.organization_id = $1 AND lower(pv.sku) = lower($2)`, [ORG, sku]);
  return rows;
};

beforeAll(async () => {
  pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
  await pool.query(`INSERT INTO organizations (id, name, slug, legal_name, timezone, currency_code) VALUES ($1, 'Import Org', $2, 'Import LLC', 'America/New_York', 'USD')`, [ORG, `import-${ORG}`]);
  await pool.query(`INSERT INTO locations (id, organization_id, name, code, address1, city, region, postal_code, tax_rate) VALUES ($1, $2, 'Import Main', 'IMP', '1 St', 'NY', 'NY', '10001', 0)`, [LOC, ORG]);
  await pool.query(`INSERT INTO employees (id, organization_id, role_key, first_name, last_name, display_name, email, pin_hint, is_active, location_ids) VALUES ($1, $2, 'owner', 'I', 'O', 'I O', $3, '', true, ARRAY[$4]::uuid[])`, [OWNER, ORG, `${OWNER}@import.test`, LOC]);
});
afterAll(async () => { await pool.end(); });

describe("product import", () => {
  it("loads products, categories and stock counts", async () => {
    const { status, body } = await importRows([
      { row_number: 2, name: "Pique Polo", sku: "POLO-M", price: 14.99, cost: 6.25, category: "Boys Tops", size: "M", color: "Navy", barcode: "0123", stock: 24, reorder_point: 6 },
      { row_number: 3, name: "Pique Polo", sku: "POLO-L", price: 14.99, category: "Boys Tops", size: "L", color: "Navy", stock: 0 },
      { row_number: 4, name: "Belt", sku: "BELT", price: 9 },
    ]);
    expect(status).toBe(200);
    expect(body).toMatchObject({ created: 3, skipped: 0, total: 3, stock_units: 24, location_name: "Import Main" });

    const [polo] = await stockOf("POLO-M");
    expect(polo).toMatchObject({
      sku: "POLO-M", name: "M / Navy", barcode: "0123", price: 14.99, cost: 6.25, product: "Pique Polo",
      category: "Boys Tops", on_hand: 24, reorder_point: 6, location_id: LOC,
    });
    expect(polo.default_variant_id).toBe(polo.id);
    expect((await stockOf("POLO-L"))[0].on_hand).toBe(0);
    expect((await stockOf("BELT"))[0]).toMatchObject({ category: "Uncategorized", on_hand: 0 });
    const { rows: products } = await pool.query(`SELECT 1 FROM products WHERE organization_id = $1 AND name = 'Pique Polo'`, [ORG]);
    expect(products).toHaveLength(1);
  });

  it("writes the opening count to the stock ledger and the audit trail", async () => {
    const { rows } = await pool.query(`SELECT reason, delta, resulting_on_hand, employee_id FROM inventory_adjustments WHERE organization_id = $1`, [ORG]);
    expect(rows).toEqual([{ reason: "opening_stock", delta: 24, resulting_on_hand: 24, employee_id: OWNER }]);
    const { rows: audit } = await pool.query(`SELECT location_id, payload FROM audit_events WHERE organization_id = $1 AND event_kind = 'catalog_import'`, [ORG]);
    expect(audit[0]).toMatchObject({ location_id: LOC, payload: { created: 3, stock_units: 24 } });
  });

  it("importing the same file again changes nothing and says so", async () => {
    const { body } = await importRows([{ row_number: 2, name: "Pique Polo", sku: "polo-m", price: 1, stock: 999 }]);
    expect(body).toMatchObject({ created: 0, skipped: 1, stock_units: 0 });
    expect(body.results[0]).toMatchObject({ row: 2, status: "skipped", message: expect.stringMatching(/already exists/) });
    expect((await stockOf("POLO-M"))[0]).toMatchObject({ price: 14.99, on_hand: 24 });
  });

  it("skips duplicate SKUs and barcodes without failing the other rows", async () => {
    const { status, body } = await importRows([
      { name: "Sock", sku: "SOCK", price: 3, stock: 5, barcode: "777" },
      { name: "Sock", sku: "sock", price: 3, stock: 5 },
      { name: "Tie", sku: "TIE", price: 8, stock: 5, barcode: "777" },
      { name: "Tie 2", sku: "TIE2", price: 8, stock: 5, barcode: "0123" },
      { name: "Free", sku: "FREE", price: 0, stock: 5 },
    ]);
    expect(status).toBe(200);
    expect(body).toMatchObject({ created: 1, skipped: 4, stock_units: 5 });
    expect(await stockOf("TIE")).toHaveLength(0);
  });

  it("copes with names that share a slug, in the file or with a deleted product", async () => {
    await pool.query(`UPDATE products SET is_active = false WHERE organization_id = $1 AND name = 'Belt'`, [ORG]);
    const { status, body } = await importRows([
      { name: "Belt", sku: "BELT-2", price: 9, category: "Boys & Tops", stock: 1 },
      { name: "Cap - Red", sku: "CAP-1", price: 9, category: "Boys  Tops", stock: 1 },
      { name: "Cap Red", sku: "CAP-2", price: 9, stock: 1 },
    ]);
    expect(status).toBe(200);
    expect(body.created).toBe(3);
    const { rows } = await pool.query(`SELECT slug, is_active FROM products WHERE organization_id = $1 AND (slug LIKE 'belt%' OR slug LIKE 'cap%') ORDER BY slug`, [ORG]);
    expect(rows).toEqual([
      { slug: "belt", is_active: false }, { slug: "belt-2", is_active: true },
      { slug: "cap-red", is_active: true }, { slug: "cap-red-2", is_active: true },
    ]);
  });

  it("refuses to import when there is no location for the stock", async () => {
    actor.locationIds = [];
    try {
      const { status, body } = await importRows([{ name: "Nowhere", sku: "NOWHERE", price: 1, stock: 4 }]);
      expect(status).toBe(400);
      expect(body.error).toMatch(/Nothing was imported/);
      expect(await stockOf("NOWHERE")).toHaveLength(0);
    } finally {
      actor.locationIds = [LOC];
    }
  });

  it("loads as many rows as one request may carry", async () => {
    const rows = Array.from({ length: MAX_IMPORT_ROWS }, (_, i) => ({ name: `Bulk ${i % 200}`, sku: `BULK-${i}`, price: 5, category: `Cat ${i % 40}`, size: String(i), stock: 2 }));
    const { status, body } = await importRows(rows);
    expect(status).toBe(200);
    expect(body).toMatchObject({ created: rows.length, stock_units: rows.length * 2 });
    expect(body.import_grant).toBeUndefined(); // nothing left to send
    // Postgres knows about them at once, so the register's query is planned for them.
    const { rows: [seen] } = await pool.query(`SELECT reltuples FROM pg_class WHERE oid = 'product_variants'::regclass`);
    const { rows: [real] } = await pool.query(`SELECT count(*)::int AS n FROM product_variants`);
    expect(seen.reltuples).toBeGreaterThan(real.n * 0.9);
  });

  it("asks for the password once for a file sent in several requests", async () => {
    const row = (n: number) => [{ name: `Part ${n}`, sku: `PART-${n}`, price: 5 }];
    passwordCheck.mockClear();
    const first = await importRows(row(1), { rows_after: 2 });
    const second = await importRows(row(2), { rows_after: 1, import_grant: first.body.import_grant, actorPassword: undefined });
    const third = await importRows(row(3), { rows_after: 0, import_grant: second.body.import_grant, actorPassword: undefined });
    expect([first.status, second.status, third.status]).toEqual([200, 200, 200]);
    expect(passwordCheck).toHaveBeenCalledTimes(1);

    // More rows than the file had left, or no grant at all, needs the password.
    const extra = await importRows([...row(4), ...row(5)], { import_grant: second.body.import_grant, actorPassword: undefined });
    expect(extra.status).toBe(401);
    expect((await importRows(row(4), { actorPassword: undefined })).status).toBe(401);
    expect(await stockOf("PART-4")).toHaveLength(0);
  });

  it("saves waist and inseam, and treats a UPC with or without its leading 0 as one barcode", async () => {
    const { body } = await importRows([
      { name: "Work Pant", sku: "WP-1", price: 30, size: "34x32", barcode: "0012345678905" },
      { name: "Work Pant", sku: "WP-2", price: 30, size: "36x32", barcode: "012345678905" },
    ]);
    expect(body).toMatchObject({ created: 1, skipped: 1 });
    expect(body.results[1].message).toMatch(/already used/);
    const { rows } = await pool.query(`SELECT size_label, waist, inseam FROM product_variants WHERE organization_id = $1 AND sku = 'WP-1'`, [ORG]);
    expect(rows).toEqual([{ size_label: "34x32", waist: "34", inseam: "32" }]);

    const { GET } = await import("@/app/api/barcode-lookup/route");
    for (const code of ["0012345678905", "012345678905"]) {
      const res = await GET(new NextRequest(`http://localhost/api/barcode-lookup?code=${code}`));
      expect((await res.json()).variant?.sku).toBe("WP-1");
    }
  });

  it("refuses a file that would make the catalog too large, before saving any of it", async () => {
    const { status, body } = await importRows([{ name: "One Too Many", sku: "BIG-1", price: 5 }], { rows_after: MAX_CATALOG_ITEMS });
    expect(status).toBe(400);
    expect(body.error).toMatch(/register can handle 40,000/);
    expect(await stockOf("BIG-1")).toEqual([]);
  });
});
