/** POST /api/products/bulk-update against a real Postgres. Each run uses a fresh org. */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { Pool } from "pg";

process.env.DATABASE_URL ??= "postgresql://postgres:postgres@localhost:54329/bupos_test";

const [ORG, OTHER_ORG, LOC, LOC2, OTHER_LOC, OWNER, PRODUCT, OTHER_PRODUCT] = Array.from({ length: 8 }, () => randomUUID());
const actor = { id: OWNER, organizationId: ORG, roleKey: "owner", locationIds: [LOC] as string[] };

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/session", () => ({
  getAdminSession: async () => ({ session: { id: "s" }, employee: actor }),
  getRegisterSession: async () => null,
}));
const passwordCheck = vi.hoisted(() => vi.fn(async ({ actorPassword }: { actorPassword?: string }) =>
  actorPassword === "x" ? { ok: true } : { ok: false, status: 401, error: "Your password is incorrect." }));
vi.mock("@/lib/auth/step-up", () => ({ requireStepUp: passwordCheck }));

const { POST } = await import("@/app/api/products/bulk-update/route");
const { takeSoldStock } = await import("@/lib/inventory/sold-stock");
let pool: Pool;

async function update(rows: object[], extra: object = {}) {
  const res = await POST(new NextRequest("http://localhost/api/products/bulk-update", {
    method: "POST",
    headers: { origin: "http://localhost", "content-type": "application/json" },
    body: JSON.stringify({ rows: rows.map((r, i) => ({ row_number: i + 2, ...r })), actorPassword: "x", ...extra }),
  }));
  return { status: res.status, body: await res.json() };
}

/** A new item with its stock row, the way the import leaves it. */
async function item(sku: string, barcode: string | null = null, org = ORG, active = true) {
  const id = randomUUID();
  await pool.query(
    `INSERT INTO product_variants (id, organization_id, product_id, sku, barcode, name, price, cost, is_active, updated_at)
     VALUES ($1, $2, $3, $4, $5, $4, 10, 0, $6, now() - interval '1 day')`,
    [id, org, org === ORG ? PRODUCT : OTHER_PRODUCT, sku, barcode, active]);
  await pool.query(
    `INSERT INTO inventory_levels (organization_id, location_id, product_variant_id, on_hand, updated_at) VALUES ($1, $2, $3, 0, now() - interval '1 day')`,
    [org, org === ORG ? LOC : OTHER_LOC, id]);
  return id;
}
const read = async (id: string, location = LOC) => (await pool.query(
  `SELECT v.sku, v.cost::float, v.price::float, i.on_hand, i.reorder_point,
          v.updated_at > now() - interval '1 hour' AS item_fresh, i.updated_at > now() - interval '1 hour' AS stock_fresh
     FROM product_variants v LEFT JOIN inventory_levels i ON i.product_variant_id = v.id AND i.location_id = $2 WHERE v.id = $1`, [id, location])).rows[0];
const ledger = async (id: string) => (await pool.query(
  `SELECT reason, delta, resulting_on_hand FROM inventory_adjustments WHERE product_variant_id = $1 ORDER BY created_at`, [id])).rows;
const sell = async (id: string, qty: number) => takeSoldStock(pool, { organizationId: ORG, locationId: LOC, employeeId: OWNER, quantities: new Map([[id, qty]]) });

beforeAll(async () => {
  pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 3 });
  for (const [org, loc, product] of [[ORG, LOC, PRODUCT], [OTHER_ORG, OTHER_LOC, OTHER_PRODUCT]]) {
    await pool.query(`INSERT INTO organizations (id, name, slug, legal_name, timezone, currency_code) VALUES ($1, 'Update Org', $2, 'Update LLC', 'America/New_York', 'USD')`, [org, `update-${org}`]);
    await pool.query(`INSERT INTO locations (id, organization_id, name, code, address1, city, region, postal_code, tax_rate) VALUES ($1, $2, 'Update Main', 'UPD', '1 St', 'NY', 'NY', '10001', 0)`, [loc, org]);
    const category = randomUUID();
    await pool.query(`INSERT INTO categories (id, organization_id, name, slug, sort_order) VALUES ($1, $2, 'Tops', 'tops', 0)`, [category, org]);
    await pool.query(`INSERT INTO products (id, organization_id, category_id, name, slug, is_active, is_touch_favorite) VALUES ($1, $2, $3, 'Polo', 'polo', true, false)`, [product, org, category]);
  }
  await pool.query(`INSERT INTO locations (id, organization_id, name, code, address1, city, region, postal_code, tax_rate) VALUES ($1, $2, 'Second', 'UP2', '1 St', 'NY', 'NY', '10001', 0)`, [LOC2, ORG]);
  await pool.query(`INSERT INTO employees (id, organization_id, role_key, first_name, last_name, display_name, email, pin_hint, is_active, location_ids) VALUES ($1, $2, 'owner', 'U', 'O', 'U O', $3, '', true, ARRAY[$4]::uuid[])`, [OWNER, ORG, `${OWNER}@update.test`, LOC]);
});
beforeEach(() => { actor.roleKey = "owner"; actor.locationIds = [LOC]; passwordCheck.mockClear(); });
afterAll(async () => { await pool.end(); });

describe("bulk item update", () => {
  it("fills in stock, cost, reorder point and item number, and nothing else", async () => {
    const id = await item("QB-10001", "0012345678905");
    // The file has the 12-digit form of the same barcode.
    const { status, body } = await update([{ barcode: "012345678905", sku: "1001", price: 12, cost: 6.254, stock: 24, reorder_point: 6 }]);
    expect(status).toBe(200);
    expect(body).toEqual({
      updated: 1, unchanged: 0, stock_changed: 1, cost_changed: 1, sku_changed: 1, reorder_changed: 1, price_differs: 1, notes: [], location_name: "Update Main",
    });
    expect(await read(id)).toEqual({ sku: "1001", cost: 6.25, price: 10, on_hand: 24, reorder_point: 6, item_fresh: true, stock_fresh: true });
    expect(await ledger(id)).toEqual([{ reason: "opening_stock", delta: 24, resulting_on_hand: 24 }]);
    const { rows } = await pool.query(`SELECT payload FROM audit_events WHERE organization_id = $1 AND event_kind = 'catalog_update'`, [ORG]);
    expect(rows[0].payload).toMatchObject({ total: 1, updated: 1, stock_changed: 1 });

    // The same file again changes nothing and adds nothing to the ledger.
    const again = await update([{ barcode: "012345678905", sku: "1001", cost: 6.254, stock: 24, reorder_point: 6 }]);
    expect(again.body).toMatchObject({ updated: 0, unchanged: 1, notes: [] });
    expect(await ledger(id)).toHaveLength(1);
  });

  it("leaves values alone when the file doesn't have them", async () => {
    const id = await item("QB-10002", "B2");
    await update([{ barcode: "B2", cost: 5, stock: 3, reorder_point: 2 }]);
    await update([{ barcode: "B2", cost: 7 }]);
    expect(await read(id)).toMatchObject({ sku: "QB-10002", cost: 7, on_hand: 3, reorder_point: 2 });
  });

  it("keeps a count that a sale changed, unless told to replace it", async () => {
    const id = await item("QB-10003", "B3");
    await update([{ barcode: "B3", stock: 10 }]);
    await sell(id, 1);
    const kept = await update([{ barcode: "B3", stock: 10, cost: 4 }]);
    expect(kept.body).toMatchObject({ stock_changed: 0, cost_changed: 1, notes: [{ row: 2, message: expect.stringMatching(/Stock stays at 9.*file has 10/) }] });
    expect(await read(id)).toMatchObject({ on_hand: 9, cost: 4 });

    expect((await update([{ barcode: "B3", stock: 10 }], { replace_moved: true })).body).toMatchObject({ stock_changed: 1, notes: [] });
    expect(await ledger(id)).toEqual([
      { reason: "opening_stock", delta: 10, resulting_on_hand: 10 }, { reason: "sale", delta: -1, resulting_on_hand: 9 },
      { reason: "opening_stock", delta: 1, resulting_on_hand: 10 },
    ]);
  });

  it("sets stock only at the location in use, adding a stock row there if needed", async () => {
    const id = await item("QB-10004", "B4");
    actor.locationIds = [LOC2];
    expect((await update([{ barcode: "B4", stock: 8 }])).body).toMatchObject({ stock_changed: 1, location_name: "Second" });
    expect((await read(id, LOC2)).on_hand).toBe(8);
    expect((await read(id)).on_hand).toBe(0);
  });

  it("sets stock at the chosen store, never at another company's or a closed one", async () => {
    const id = await item("QB-10021", "B21");
    const chosen = await update([{ barcode: "B21", stock: 8, reorder_point: 2 }], { location_id: LOC2 });
    expect(chosen.body).toMatchObject({ stock_changed: 1, location_name: "Second" });
    expect(await read(id, LOC2)).toMatchObject({ on_hand: 8, reorder_point: 2 });
    expect((await read(id)).on_hand).toBe(0);

    expect((await update([{ barcode: "B21", stock: 5 }], { location_id: OTHER_LOC })).status).toBe(400);
    await pool.query(`UPDATE locations SET is_active = false WHERE id = $1`, [LOC2]);
    try {
      expect((await update([{ barcode: "B21", stock: 5 }], { location_id: LOC2 })).status).toBe(400);
    } finally {
      await pool.query(`UPDATE locations SET is_active = true WHERE id = $1`, [LOC2]);
    }
    expect((await read(id, LOC2)).on_hand).toBe(8);
  });

  it("names a store that was saved with a blank name", async () => {
    await item("QB-10022", "B22");
    await pool.query(`UPDATE locations SET name = '', code = '', city = 'Bellview' WHERE id = $1`, [LOC2]);
    try {
      expect((await update([{ barcode: "B22", stock: 1 }], { location_id: LOC2 })).body.location_name).toBe("Unnamed store (Bellview)");
    } finally {
      await pool.query(`UPDATE locations SET name = 'Second', code = 'UP2', city = 'NY' WHERE id = $1`, [LOC2]);
    }
  });

  it("finds items without a barcode by their SKU, and never by a guess", async () => {
    const a = await item("QB-10005");
    const b = await item("KEEP-ME", "B6");
    const c = await item("QB-10007", "B7");
    await item("GONE", "B8", ORG, false);
    const { body } = await update([
      { current_sku: "qb-10005", sku: "2005", stock: 1 },
      { barcode: "B6", sku: "2006", stock: 2 }, // chosen SKU: kept, the rest is used
      { barcode: "B7", sku: "2005", stock: 3 }, // number taken by the first row
      { barcode: "B8", stock: 4 },
      { current_sku: "QB-10007", barcode: "B6", stock: 5 },
      { sku: "KEEP-ME", barcode: "OTHER", stock: 6 },
      { current_sku: "NOPE", stock: 7 },
    ]);
    expect(body).toMatchObject({ updated: 3, sku_changed: 1, stock_changed: 3 });
    expect(body.notes.map((n: { row: number; message: string }) => [n.row, n.message])).toEqual([
      [5, "Not in BUPOS yet. Add it with Import CSV"],
      [6, "Its SKU and its barcode belong to two different items"],
      [7, 'Item number "KEEP-ME" has a different barcode in BUPOS'],
      [8, 'No item in BUPOS has the SKU "NOPE"'],
      [3, 'It keeps its SKU "KEEP-ME". The file has item number "2006"'],
      [4, 'Item number "2005" is already used by another item'],
    ]);
    expect([await read(a), await read(b), await read(c)]).toMatchObject([
      { sku: "2005", on_hand: 1 }, { sku: "KEEP-ME", on_hand: 2 }, { sku: "QB-10007", on_hand: 3 },
    ]);
  });

  it("never touches another company's items", async () => {
    const id = await item("QB-10009", "B9", OTHER_ORG);
    expect((await update([{ barcode: "B9", stock: 5, cost: 1 }, { current_sku: "QB-10009", stock: 5 }])).body).toMatchObject({ updated: 0, notes: [{}, {}] });
    expect((await pool.query(`SELECT v.cost::float, i.on_hand FROM product_variants v JOIN inventory_levels i ON i.product_variant_id = v.id WHERE v.id = $1`, [id])).rows).toEqual([{ cost: 0, on_hand: 0 }]);
  });

  it("needs an owner or manager, the password and a location", async () => {
    const id = await item("QB-10010", "B10");
    const row = [{ barcode: "B10", stock: 5 }];
    expect((await update(row, { actorPassword: "wrong" })).status).toBe(401);
    actor.roleKey = "inventory_clerk";
    expect((await update(row)).status).toBe(403);
    actor.roleKey = "owner";
    actor.locationIds = [];
    expect((await update(row)).status).toBe(400);
    expect((await read(id)).on_hand).toBe(0);
  });

  it("asks for the password once for a file sent in several requests", async () => {
    await item("QB-10011", "B11");
    const row = [{ barcode: "B11", cost: 3 }];
    const first = await update(row, { rows_after: 1 });
    const second = await update(row, { rows_after: 0, update_grant: first.body.update_grant, actorPassword: undefined });
    expect([first.status, second.status]).toEqual([200, 200]);
    expect(passwordCheck).toHaveBeenCalledTimes(1);
    expect((await update([...row, ...row], { update_grant: first.body.update_grant, actorPassword: undefined })).status).toBe(401);
  });

  it("adds up when sales and an update run at the same moment", async () => {
    const ids = await Promise.all(Array.from({ length: 20 }, (_, i) => item(`RACE-${i}`, `R${i}`)));
    const rows = ids.map((_, i) => ({ barcode: `R${i}`, stock: 50 }));
    const [result] = await Promise.all([
      update(rows),
      ...Array.from({ length: 5 }, () => takeSoldStock(pool, { organizationId: ORG, locationId: LOC, employeeId: OWNER, quantities: new Map(ids.map((id) => [id, 1])) })),
    ]);
    expect(result.status).toBe(200);
    const { rows: off } = await pool.query(
      `SELECT i.on_hand, sum(a.delta)::int AS total FROM inventory_levels i JOIN inventory_adjustments a ON a.inventory_level_id = i.id
        WHERE i.product_variant_id = ANY($1::uuid[]) GROUP BY i.id HAVING sum(a.delta) <> i.on_hand`, [ids]);
    expect(off).toEqual([]);
  });
});
