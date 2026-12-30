/**
 * The items the register loads, against real Postgres: all of them in parts,
 * then only what changed, for one company and one store.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Pool } from "pg";
import type { CatalogPage } from "@/lib/register/catalog-rows";
import { addItem, createRegisterStore, type RegisterStore } from "./helpers/register-store";

process.env.USE_POSTGRES = "true";
process.env.DATABASE_URL ??= "postgresql://postgres:postgres@localhost:54329/bupos_test";

let session: unknown = null;
vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/session", () => ({ getRegisterSession: async () => session }));

let db: Pool;
let store: RegisterStore;
let other: RegisterStore;
let get: (query?: string) => Promise<Response>;
const signIn = (at: RegisterStore, roleKey = "cashier") => ({
  employee: { id: at.cashier, organizationId: at.org, roleKey }, location: { id: at.location },
});
const read = async (query = "") => (await (await get(query)).json()) as CatalogPage;

beforeAll(async () => {
  db = new Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
  store = await createRegisterStore(db);
  other = await createRegisterStore(db);
  for (let i = 0; i < 5; i++) await addItem(db, store, { name: `Pant ${i}`, price: 10 + i, cost: 3, onHand: i === 0 ? undefined : i });
  await addItem(db, other, { name: "Not ours", price: 1, onHand: 1 });
  const { NextRequest } = await import("next/server");
  const { GET } = await import("@/app/api/register/catalog/route");
  get = (query = "") => GET(new NextRequest(`http://localhost/api/register/catalog${query}`));
  session = signIn(store);
});
afterAll(() => db.end());

describe("register items", () => {
  it("sends this store's items and nothing about cost", async () => {
    const page = await read();
    expect(page).toMatchObject({ organizationId: store.org, locationId: store.location, next: null, total: 5 });
    expect(page.rows.map((r) => [r[2], r[16], r[18]]).sort()).toEqual([
      ["Pant 0", 10, null], ["Pant 1", 11, 1], ["Pant 2", 12, 2], ["Pant 3", 13, 3], ["Pant 4", 14, 4],
    ]);
    expect(page.rows.every((r) => r.length === 19)).toBe(true);
  });

  it("reads every item once across parts", async () => {
    const { readCatalogPage } = await import("@/lib/register/catalog-query");
    const ids: string[] = [];
    let after: string | undefined;
    let parts = 0;
    do {
      const page = JSON.parse(await readCatalogPage({ organizationId: store.org, locationId: store.location, after, pageSize: 2 })) as CatalogPage;
      ids.push(...page.rows.map((r) => r[0]));
      after = page.next ?? undefined;
      parts++;
    } while (after);
    expect(parts).toBe(3);
    expect(new Set(ids).size).toBe(5);
    expect(ids).toHaveLength(5);
  });

  it("reads ranges side by side without missing or repeating an item", async () => {
    const all = (await read()).rows.map((r) => r[0]);
    const edge = `${all[2].slice(0, 8)}-ffff-ffff-ffff-ffffffffffff`;
    const low = (await read(`?until=${edge}`)).rows.map((r) => r[0]);
    const high = (await read(`?after=${edge}`)).rows.map((r) => r[0]);
    expect(low).toEqual(all.slice(0, 3));
    expect([...low, ...high]).toEqual(all);
  });

  it("then sends only items whose stock, price or name changed", async () => {
    await db.query(`UPDATE products SET updated_at = now() - interval '1 hour' WHERE organization_id = $1`, [store.org]);
    await db.query(`UPDATE product_variants SET updated_at = now() - interval '1 hour' WHERE organization_id = $1`, [store.org]);
    await db.query(`UPDATE inventory_levels SET updated_at = now() - interval '1 hour' WHERE organization_id = $1`, [store.org]);
    const { asOf } = await read();
    const since = `?since=${encodeURIComponent(asOf)}`;
    expect((await read(since)).rows).toHaveLength(0);

    const { takeSoldStock } = await import("@/lib/inventory/sold-stock");
    const { rows: [sold] } = await db.query(`SELECT product_variant_id AS id FROM inventory_levels WHERE organization_id = $1 AND on_hand = 4`, [store.org]);
    await takeSoldStock(db, {
      organizationId: store.org, locationId: store.location, employeeId: store.cashier, quantities: new Map([[sold.id, 3]]),
    });
    const change = await read(since);
    expect(change.rows.map((r) => [r[2], r[18]])).toEqual([["Pant 4", 1]]);
    expect(change.total).toBe(5);

    await db.query(`UPDATE products SET name = 'Renamed', updated_at = now() WHERE organization_id = $1 AND name = 'Pant 0'`, [store.org]);
    expect((await read(since)).rows.map((r) => r[2]).sort()).toEqual(["Pant 4", "Renamed"]);
  });

  it("refuses anyone who can't sell", async () => {
    session = null;
    expect((await get()).status).toBe(401);
    session = signIn(store, "support");
    expect((await get()).status).toBe(403);
    session = signIn(store);
    expect((await get("?after=nope")).status).toBe(400);
    expect((await get(`?after=${randomUUID()}&since=yesterday`)).status).toBe(400);
  });

  it("the page's own data has no items in it", async () => {
    const { readRegisterPageData } = await import("@/lib/register/register-page-data");
    const data = await readRegisterPageData(store.org, store.location);
    expect(Object.keys(data).sort()).toEqual(["bundles", "categories", "customers", "organization", "promoCodes", "registerConfiguration", "scheduledDiscounts"]);
    expect(data.customers.map((c) => c.firstName)).toEqual(["Maria"]);
    expect(data.categories.map((c) => c.name)).toEqual(["Uniforms"]);
    await expect(readRegisterPageData(randomUUID(), store.location)).rejects.toThrow("not found");
  });
});
