/** Date filters, exports, late orders and order numbers follow the store's day, not UTC's. */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { Pool } from "pg";

const caller = vi.hoisted(() => {
  process.env.USE_POSTGRES = "true";
  process.env.DATABASE_URL ??= "postgresql://postgres:postgres@localhost:54329/bupos_test";
  return {} as Record<string, unknown>;
});
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined }),
  headers: async () => ({ get: () => undefined }),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/api/with-auth", () => {
  const as = (_permission: string, handler: (req: unknown, ctx: unknown) => unknown) => (req: unknown) => handler(req, caller);
  return { withAuth: as, withAdminAuth: as, withDualAuth: as };
});

import { NextRequest } from "next/server";
import { GET as audit } from "@/app/api/audit/route";
import { GET as exportCsv } from "@/app/api/export/route";
import { GET as adjustments } from "@/app/api/inventory/adjustments/route";
import { POST as createOrder } from "@/app/api/purchase-orders/route";
import { GET as supplierPerformance } from "@/app/api/purchase-orders/supplier-performance/route";
import { storeDay } from "@/lib/utils/store-time";
import { addItem, createRegisterStore, type RegisterStore } from "./helpers/register-store";

let db: Pool;
let store: RegisterStore;

beforeAll(() => { db = new Pool({ connectionString: process.env.DATABASE_URL, max: 3 }); });
afterAll(() => db.end());
beforeEach(async () => {
  store = await createRegisterStore(db);
  await inZone("America/Los_Angeles");
  Object.assign(caller, {
    orgId: store.org, locationId: store.location, allowedLocations: null,
    employee: { id: store.manager, organizationId: store.org, roleKey: "owner", locationIds: [store.location] },
  });
});

const inZone = (zone: string) => db.query(`UPDATE organizations SET timezone = $2 WHERE id = $1`, [store.org, zone]);
async function get(route: unknown, query = "") {
  const res = await (route as (req: NextRequest) => Promise<Response>)(new NextRequest(`http://localhost/api?${query}`));
  expect(res.status).toBe(200);
  return res;
}

// June 9, 10 and 11 in California. By UTC the middle two are both June 11.
const TIMES = ["2026-06-10T05:00:00Z", "2026-06-10T20:00:00Z", "2026-06-11T02:00:00Z", "2026-06-11T16:00:00Z"];

it("filters stock changes by whole store days, and calls only the night after hours", async () => {
  const item = await addItem(db, store, { price: 10, onHand: 5 });
  for (const [i, at] of TIMES.entries()) {
    await db.query(
      `INSERT INTO inventory_adjustments (inventory_level_id, product_variant_id, location_id, employee_id, organization_id, reason, delta, resulting_on_hand, created_at)
       SELECT id, product_variant_id, location_id, $2, organization_id, 'count', $3, 5, $4 FROM inventory_levels WHERE product_variant_id = $1`,
      [item.productVariantId, store.manager, i + 1, at],
    );
  }
  const deltas = async (query: string) => {
    const { adjustments: rows } = await (await get(adjustments, query)).json();
    return rows.map((r: { delta: number }) => r.delta).sort();
  };
  expect(await deltas("from=2026-06-10&to=2026-06-10")).toEqual([2, 3]);
  expect(await deltas("to=2026-06-10")).toEqual([1, 2, 3]);
  expect(await deltas("from=2026-06-11")).toEqual([4]);
  expect(await deltas("risk=after_hours")).toEqual([1]); // 10 PM. The others are 1 PM, 7 PM and 9 AM.
  expect((await (await get(adjustments)).json()).summary.after_hours_count).toBe(1);
});

it("filters the audit log by whole store days", async () => {
  for (const at of TIMES) {
    await db.query(
      `INSERT INTO audit_events (organization_id, location_id, actor_employee_id, entity_type, entity_id, event_kind, created_at)
       VALUES ($1, $2, $3, 'test', $4, 'store_day_test', $5)`,
      [store.org, store.location, store.manager, randomUUID(), at],
    );
  }
  const { events } = await (await get(audit, "from=2026-06-10&to=2026-06-10")).json();
  expect(events.map((e: { created_at: string }) => new Date(e.created_at).toISOString())).toEqual([
    "2026-06-11T02:00:00.000Z", "2026-06-10T20:00:00.000Z",
  ]);
});

it("writes store times in the sales file", async () => {
  await db.query(
    `INSERT INTO transactions (organization_id, location_id, employee_id, register_session_id, status, tender_type, cart_snapshot,
                               subtotal, discount_total, tax_total, grand_total, amount_tendered, change_due, created_at)
     VALUES ($1, $2, $3, $4, 'completed', 'cash', '{"items": []}', 10, 0, 0, 10, 10, 0, '2026-06-11T02:00:00Z')`,
    [store.org, store.location, store.cashier, store.registerSession],
  );
  const csv = await (await get(exportCsv, "type=transactions&from=2026-06-10&to=2026-06-10")).text();
  expect(csv.trim().split("\n")[1]).toMatch(/,2026-06-10 19:00:00$/);
  for (const type of ["customers", "gift-cards", "expenses"]) await get(exportCsv, `type=${type}`);
});

// These two zones are never on the same date, so one of them always differs from UTC.
it.each(["Pacific/Kiritimati", "Pacific/Pago_Pago"])("numbers orders and finds late ones by today in %s", async (zone) => {
  await inZone(zone);
  const today = storeDay(Date.now(), zone);
  const supplier = randomUUID();
  await db.query(`INSERT INTO suppliers (id, organization_id, name) VALUES ($1, $2, 'Cherokee')`, [supplier, store.org]);
  const item = await addItem(db, store, { price: 10 });
  const res = await (createOrder as unknown as (req: NextRequest) => Promise<Response>)(new NextRequest("http://localhost/api", {
    method: "POST",
    body: JSON.stringify({
      supplier_id: supplier, expected_at: `${today}T00:00:00Z`,
      lines: [{ product_variant_id: item.productVariantId, quantity: 1, unit_cost: 5 }],
    }),
  }));
  expect(res.status, await res.clone().text()).toBeLessThan(300);
  const { rows } = await db.query(`SELECT id, po_number FROM purchase_orders WHERE organization_id = $1`, [store.org]);
  expect(rows[0].po_number).toBe(`TES-PO-${today.slice(2).replace(/-/g, "")}-001`);

  const late = async () => (await (await get(supplierPerformance)).json()).summary.overdue_count;
  await db.query(`UPDATE purchase_orders SET status = 'submitted' WHERE id = $1`, [rows[0].id]);
  expect(await late()).toBe(0);
  await db.query(`UPDATE purchase_orders SET expected_at = expected_at - interval '1 day' WHERE id = $1`, [rows[0].id]);
  expect(await late()).toBe(1);
});
