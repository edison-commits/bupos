/**
 * How the back office reads items, against real Postgres: totals added up by
 * the database, items by search or a page at a time, and never another
 * company's or another store's.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Pool } from "pg";
import type { ItemSearchResult } from "@/lib/catalog/item-search";
import type { MarginReport } from "@/lib/reports/margins";
import { addItem, createRegisterStore, type RegisterStore } from "./helpers/register-store";

process.env.USE_POSTGRES = "true";
process.env.DATABASE_URL ??= "postgresql://postgres:postgres@localhost:54329/bupos_test";

let employee: { id: string; organizationId: string; roleKey: string; locationIds: string[] };
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/auth/session", () => ({
  getAdminSession: async () => ({ session: { id: "s" }, employee }),
  getRegisterSession: async () => null,
}));
vi.mock("@/lib/auth/admin", () => ({ requireAdminPermission: async () => ({ session: { id: "s" }, employee }) }));
vi.mock("@/lib/auth/step-up", () => ({ requireStepUp: async () => ({ ok: true }) }));

let db: Pool;
let store: RegisterStore;
let other: RegisterStore;
const secondLocation = randomUUID();
const variants: string[] = [];

const signIn = (roleKey: string, locationIds: string[] = [store.location]) => {
  employee = { id: store.manager, organizationId: store.org, roleKey, locationIds };
};
const routes = {
  "items/search": () => import("@/app/api/items/search/route"),
  inventory: () => import("@/app/api/inventory/route"),
  "reports/margins": () => import("@/app/api/reports/margins/route"),
  transfers: () => import("@/app/api/transfers/route"),
  "stocktakes/lines": () => import("@/app/api/stocktakes/lines/route"),
};
async function get<T>(route: keyof typeof routes, query = ""): Promise<{ status: number; body: T; text: string }> {
  const { NextRequest } = await import("next/server");
  const { GET } = await routes[route]();
  const res = await GET(new NextRequest(`http://localhost/api/${route}${query}`));
  const text = await res.text();
  return { status: res.status, text, body: (res.headers.get("content-type")?.includes("json") ? JSON.parse(text) : null) as T };
}

beforeAll(async () => {
  db = new Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
  store = await createRegisterStore(db);
  other = await createRegisterStore(db);
  await db.query(
    `INSERT INTO locations (id, organization_id, name, code, address1, city, region, postal_code, tax_rate, is_active)
     VALUES ($1, $2, 'Second store', $3, '2 St', 'LA', 'CA', '90001', 0, true)`,
    [secondLocation, store.org, secondLocation.slice(0, 8)],
  );
  // On hand 0, 3, 6, 9 and so on; the first four have a reorder point of 5.
  for (let i = 0; i < 12; i++) {
    const item = await addItem(db, store, { name: `Polo ${String(i).padStart(2, "0")}`, price: 10, cost: i === 11 ? null : 4 + i / 10, onHand: i * 3 });
    variants.push(item.productVariantId);
    await db.query(`UPDATE product_variants SET sku = $2, barcode = $3 WHERE id = $1`, [item.productVariantId, `BO-${i}`, String(880000000000 + i)]);
    if (i < 4) await db.query(`UPDATE inventory_levels SET reorder_point = 5 WHERE product_variant_id = $1`, [item.productVariantId]);
  }
  await addItem(db, other, { name: "Polo not ours", price: 999, cost: 1, onHand: 50 });
  signIn("owner");
});
afterAll(() => db.end());

describe("back office home", () => {
  it("adds up stock for each store and holds no items", async () => {
    const { readStoreOverview } = await import("@/lib/persistence/store");
    const overview = await readStoreOverview(store.org);
    for (const key of ["products", "variants", "inventory", "stocktakes", "stocktakeLines", "transfers", "transferLines"]) {
      expect(overview).not.toHaveProperty(key);
    }
    expect(overview.stock).toEqual([expect.objectContaining({
      locationId: store.location,
      outOfStock: 1, // 0
      lowStock: 1, // 3
      atOrBelowReorder: 2,
      retailValue: 1980, // 198 units at 10
    })]);
    expect(overview.stockAlerts.map((a) => [a.productName, a.alertType])).toEqual([["Polo 00", "out_of_stock"], ["Polo 01", "below_reorder"]]);
    expect(JSON.stringify(overview)).not.toMatch(/password_hash|pin_hash|not ours/);
  });
});

describe("finding an item", () => {
  const search = async (q: string) => (await get<ItemSearchResult>("items/search", `?q=${encodeURIComponent(q)}`)).body;

  it("matches every word, in any order", async () => {
    expect((await search("polo")).items).toHaveLength(12);
    expect((await search("07 pol")).items.map((i) => i.sku)).toEqual(["BO-7"]);
    expect(await search("polo zebra")).toEqual({ items: [], exact: false });
    expect((await search("%")).items).toEqual([]);
  });

  it("knows a scanned code from typed text", async () => {
    expect(await search("880000000003")).toMatchObject({ exact: true, items: [{ sku: "BO-3" }] });
    expect(await search("0880000000003")).toMatchObject({ exact: true, items: [{ sku: "BO-3" }] });
    const sku = await search("bo-1"); // BO-10 and BO-11 match too
    expect(sku.exact).toBe(true);
    expect(sku.items.map((i) => i.sku)).toEqual(["BO-1", "BO-10", "BO-11"]);
  });
});

describe("inventory page", () => {
  interface Listed { products: { name: string }[]; pagination: { total: number; totalPages: number } | null }
  const list = async (query: string) => (await get<Listed>("inventory", `?location=${store.location}${query}`)).body;
  const names = (page: Listed) => page.products.map((p) => p.name);

  it("lists each product once across its pages", async () => {
    const pages = [await list("&page=1&pageSize=10"), await list("&page=2&pageSize=10")];
    expect(pages[0].pagination).toMatchObject({ total: 12, totalPages: 2 });
    expect(pages.flatMap(names)).toEqual(Array.from({ length: 12 }, (_, i) => `Polo ${String(i).padStart(2, "0")}`));
  });

  it("shows only the sizes that match a search", async () => {
    const shop = await createRegisterStore(db);
    const item = await addItem(db, shop, { name: "Scrub top", price: 10, onHand: 1 });
    await db.query(
      `INSERT INTO product_variants (id, organization_id, product_id, sku, name, price, is_active)
       SELECT gen_random_uuid(), organization_id, product_id, 'EXTRA-SIZE', 'XXL', 10, true FROM product_variants WHERE id = $1`,
      [item.productVariantId],
    );
    employee = { id: shop.manager, organizationId: shop.org, roleKey: "owner", locationIds: [shop.location] };
    const { body } = await get<{ products: { name: string; variants: { sku: string }[] }[] }>("inventory", "?search=extra-size&page=1");
    signIn("owner");
    expect(body.products.map((p) => [p.name, p.variants.map((v) => v.sku)])).toEqual([["Scrub top", ["EXTRA-SIZE"]]]);
  });

  it("sorts and filters all of them, not only the page shown", async () => {
    expect(names(await list("&page=1&pageSize=10&sort=stock&dir=desc"))[0]).toBe("Polo 11");
    expect(names(await list("&page=1&pageSize=10&stock=out"))).toEqual(["Polo 00"]);
    const low = await list("&page=1&pageSize=10&stock=low");
    expect(names(low)).toEqual(["Polo 01"]);
    expect(low.pagination).toMatchObject({ total: 1 });
  });
});

describe("margins", () => {
  it("totals every item and lists one page", async () => {
    const { body } = await get<MarginReport>("reports/margins", "?pageSize=10&sort=sku&dir=asc");
    expect(body.rows).toHaveLength(10);
    expect(body.totals).toMatchObject({ itemCount: 12, retailValue: 1980 });
    expect(body.highest?.productName).toBe("Polo 00");
    expect(body.lowest?.productName).toBe("Polo 10");
    expect(body.categories).toHaveLength(1);
  });

  it("puts items without a cost last, whichever way it is sorted", async () => {
    for (const dir of ["asc", "desc"]) {
      const { body } = await get<MarginReport>("reports/margins", `?sort=marginPercent&dir=${dir}&pageSize=50`);
      expect(body.rows.at(-1)).toMatchObject({ productName: "Polo 11", cost: null, marginPercent: null });
    }
  });

  it("refuses a sort it does not know", async () => {
    expect((await get("reports/margins", "?sort=price;drop")).status).toBe(400);
  });
});

describe("transfers and stock counts", () => {
  const form = (values: Record<string, string>) => {
    const fd = new FormData();
    for (const [key, value] of Object.entries(values)) fd.set(key, value);
    return fd;
  };

  it("lists a created transfer with its items, to the stores it concerns", async () => {
    const { createTransferAction } = await import("@/app/admin/transfer-actions");
    const { readTransferList } = await import("@/lib/inventory/back-office-lists");
    await createTransferAction(form({
      sourceLocationId: store.location, destinationLocationId: secondLocation, actorPassword: "x",
      lines: JSON.stringify([{ productVariantId: variants[5], quantity: 2 }, { productVariantId: variants[6], quantity: 1 }]),
    }));
    const all = await readTransferList(store.org, null);
    expect(all.countByStatus).toEqual({ requested: 1 });
    expect(all.rows).toEqual([expect.objectContaining({ status: "requested", lineCount: 2, sourceLocationId: store.location })]);
    expect((await readTransferList(store.org, [secondLocation])).rows).toHaveLength(1);
    expect((await readTransferList(store.org, [randomUUID()])).rows).toHaveLength(0);
    expect((await readTransferList(other.org, null)).rows).toHaveLength(0);

    const { body } = await get<{ lines: { product_name: string; variant_name: string; quantity_requested: number }[] }>("transfers", `?id=${all.rows[0].id}`);
    expect(body.lines.map((l) => [l.product_name, l.quantity_requested]).sort()).toEqual([["Polo 05", 2], ["Polo 06", 1]]);
    expect(body.lines[0].variant_name).toBeTruthy();
  });

  interface Lines { lines: { id: string; sku: string; countedQty: number | null; variance: number | null }[]; pagination: { total: number } }

  it("counts a store a page at a time and accepts it", async () => {
    const { acceptStocktakeAction, createStocktakeAction, recordCountAction } = await import("@/app/admin/stocktake-actions");
    const { readStocktakeList } = await import("@/lib/inventory/back-office-lists");
    await createStocktakeAction(form({ locationId: store.location, countType: "full" }));
    const [{ id }] = (await readStocktakeList(store.org, null)).rows;
    const lines = async (query = "") => (await get<Lines>("stocktakes/lines", `?stocktakeId=${id}${query}`)).body;

    const first = await lines("&pageSize=10");
    const second = await lines("&pageSize=10&page=2");
    expect(first.pagination.total).toBe(12);
    expect(new Set([...first.lines, ...second.lines].map((l) => l.sku)).size).toBe(12);

    // Scan one and count it short, then count another as expected.
    const [scanned] = (await lines("&q=0880000000008")).lines;
    expect(scanned.sku).toBe("BO-8");
    await recordCountAction(form({ lineId: scanned.id, countedQty: "12", varianceReason: "Damaged" }));
    const [exact] = (await lines("&q=polo%2002")).lines;
    await recordCountAction(form({ lineId: exact.id, countedQty: "6" }));
    expect((await lines("&show=uncounted")).pagination.total).toBe(10);
    expect((await lines("&show=variance")).lines).toEqual([expect.objectContaining({ sku: "BO-8", countedQty: 12, variance: -12 })]);
    expect((await readStocktakeList(store.org, null)).rows[0]).toMatchObject({ lineCount: 12, countedCount: 2, unitVariance: 12, highVarianceCount: 1 });

    const csv = await get("stocktakes/lines", `?stocktakeId=${id}&format=csv`);
    expect(csv.text.split("\n")).toHaveLength(13);
    expect(csv.text).toContain("Damaged");

    await acceptStocktakeAction(id, "x");
    const { rows } = await db.query(`SELECT on_hand FROM inventory_levels WHERE product_variant_id = ANY($1) ORDER BY on_hand`, [[variants[8], variants[2], variants[9]]]);
    expect(rows.map((r) => r.on_hand)).toEqual([6, 12, 27]);
    expect((await readStocktakeList(store.org, null)).countByStatus).toEqual({ accepted: 1 });
  });

  it("keeps a count from a clerk at another store and from another company", async () => {
    const { readStocktakeList, locationsVisibleTo } = await import("@/lib/inventory/back-office-lists");
    const [{ id }] = (await readStocktakeList(store.org, null)).rows;
    const status = async () => (await get("stocktakes/lines", `?stocktakeId=${id}`)).status;
    signIn("inventory_clerk", [secondLocation]);
    expect(await status()).toBe(404);
    expect((await readStocktakeList(store.org, locationsVisibleTo(employee))).rows).toHaveLength(0);
    signIn("inventory_clerk");
    expect(await status()).toBe(200);
    signIn("cashier");
    expect(await status()).toBe(403);
    employee = { id: other.manager, organizationId: other.org, roleKey: "owner", locationIds: [other.location] };
    expect(await status()).toBe(404);
    signIn("owner");
  });
});
