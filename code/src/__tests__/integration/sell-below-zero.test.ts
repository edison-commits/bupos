/** The register sells an item even when the count says there is none left. */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { Pool } from "pg";

const jar = vi.hoisted(() => {
  process.env.USE_POSTGRES = "true";
  process.env.DATABASE_URL ??= "postgresql://postgres:postgres@localhost:54329/bupos_test";
  return {} as Record<string, string>;
});
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => (jar[name] ? { value: jar[name] } : undefined) }),
  headers: async () => ({ get: () => undefined }),
  draftMode: async () => ({ isEnabled: false }),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));
vi.mock("server-only", () => ({}));

import { NextRequest } from "next/server";
import { checkoutAction } from "@/app/register/checkout-action";
import { commitReturnAction } from "@/app/register/return-commit-action";
import { POST as offlineSync } from "@/app/api/offline-sync/route";
import { applyOnlineDecrement } from "@/lib/channels/repo";
import { pgAdjustInventory } from "@/lib/persistence/postgres-store";
import { addItem, cartOf, createRegisterStore, type RegisterStore } from "./helpers/register-store";

let db: Pool;
let store: RegisterStore;

beforeAll(() => { db = new Pool({ connectionString: process.env.DATABASE_URL, max: 4 }); });
afterAll(() => db.end());
beforeEach(async () => {
  store = await createRegisterStore(db);
  jar["bupos_r"] = store.authSession;
});

async function level(variantId: string) {
  const { rows } = await db.query(`SELECT id, on_hand FROM inventory_levels WHERE product_variant_id = $1`, [variantId]);
  return rows[0] as { id: string; on_hand: number } | undefined;
}
async function history(variantId: string) {
  const { rows } = await db.query(
    `SELECT reason, delta, resulting_on_hand FROM inventory_adjustments WHERE product_variant_id = $1 ORDER BY created_at`,
    [variantId],
  );
  return rows.map((r) => [r.reason, r.delta, r.resulting_on_hand]);
}

it("records the sale, goes below zero, and lands right when the delivery is received", async () => {
  const pant = await addItem(db, store, { price: 30, onHand: 1 });
  // The same item on two lines counts together.
  await checkoutAction(cartOf(store, [{ ...pant, quantity: 2 }, { ...pant, id: randomUUID() }]), [{ type: "cash", amount: 90 }]);
  expect((await level(pant.productVariantId))!.on_hand).toBe(-2);
  expect(await history(pant.productVariantId)).toEqual([["sale", -3, -2]]);

  const { id } = (await level(pant.productVariantId))!;
  await pgAdjustInventory(id, 10, store.manager, "received", store.org);
  expect((await level(pant.productVariantId))!.on_hand).toBe(8);
});

it("sells an item that was never stocked at this store", async () => {
  const pant = await addItem(db, store, { price: 30 });
  await checkoutAction(cartOf(store, [pant]), [{ type: "cash", amount: 30 }]);
  expect((await level(pant.productVariantId))!.on_hand).toBe(-1);
});

it("exchanges for an item that shows none left", async () => {
  const pant = await addItem(db, store, { price: 30, onHand: 5 });
  const other = await addItem(db, store, { price: 30, onHand: 0 });
  const sale = await checkoutAction(cartOf(store, [pant]), [{ type: "cash", amount: 30 }]);
  const result = await commitReturnAction({
    originalTransactionId: sale.transactionId, intentId: randomUUID(),
    items: [{ productVariantId: pant.productVariantId, quantity: 1 }], reason: "wrong_size", exchangeItems: [other],
  });
  expect(result.ok).toBe(true);
  expect((await level(pant.productVariantId))!.on_hand).toBe(5);
  expect((await level(other.productVariantId))!.on_hand).toBe(-1);
});

it("records an offline sale once, even if another register sold the last one first", async () => {
  const pant = await addItem(db, store, { price: 30, onHand: 1 });
  await checkoutAction(cartOf(store, [pant]), [{ type: "cash", amount: 30 }]);
  const body = JSON.stringify({
    id: randomUUID(), registerSessionId: store.registerSession,
    cart: cartOf(store, [pant]), tenders: [{ type: "cash", amount: 30 }],
  });
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await offlineSync(new NextRequest("http://localhost:3111/api/offline-sync", {
      method: "POST", headers: { "content-type": "application/json", origin: "http://localhost:3111" }, body,
    }));
    expect(res.status).toBe(200);
  }
  expect((await level(pant.productVariantId))!.on_hand).toBe(-1);
});

it("handles two registers selling the same two items at once", async () => {
  const a = await addItem(db, store, { price: 30, onHand: 1 });
  const b = await addItem(db, store, { price: 30, onHand: 1 });
  await Promise.all([[a, b], [b, a], [a, b], [b, a]].map((items) =>
    checkoutAction(cartOf(store, items), [{ type: "cash", amount: 60 }]).catch((e) => e)));
  const { rows } = await db.query(`SELECT count(*)::int AS n FROM transactions WHERE organization_id = $1`, [store.org]);
  expect((await level(a.productVariantId))!.on_hand).toBe(1 - rows[0].n);
  expect((await level(b.productVariantId))!.on_hand).toBe(1 - rows[0].n);
  expect(rows[0].n).toBeGreaterThan(0);
});

it("does not lift a count that is below zero back up to zero", async () => {
  const pant = await addItem(db, store, { price: 30, onHand: -3 });
  const { id } = (await level(pant.productVariantId))!;
  await pgAdjustInventory(id, 1, store.manager, "found", store.org);
  expect((await level(pant.productVariantId))!.on_hand).toBe(-2);
  await applyOnlineDecrement(db, store.org, store.location, store.manager, [{ variantId: pant.productVariantId, qty: 1 }]);
  expect((await level(pant.productVariantId))!.on_hand).toBe(-2);
});
