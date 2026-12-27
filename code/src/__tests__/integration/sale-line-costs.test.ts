/** Each sale keeps the item's cost at the moment it was sold (migration 099). */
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
import { addItem, cartOf, createRegisterStore, type RegisterStore } from "./helpers/register-store";

let db: Pool;
let store: RegisterStore;

beforeAll(() => { db = new Pool({ connectionString: process.env.DATABASE_URL, max: 2 }); });
afterAll(() => db.end());
beforeEach(async () => {
  store = await createRegisterStore(db);
  jar["bupos_r"] = store.authSession;
});

async function savedCosts(transactionId: string) {
  const { rows } = await db.query(
    `SELECT quantity, unit_cost, is_bundle FROM transaction_line_costs WHERE transaction_id = $1 ORDER BY line_number`,
    [transactionId],
  );
  return rows.map((r) => ({
    quantity: r.quantity as number,
    cost: r.unit_cost === null ? null : Number(r.unit_cost),
    ...(r.is_bundle ? { bundle: true } : {}),
  }));
}

it("saves today's cost with the sale and keeps it when the cost changes later", async () => {
  const pant = await addItem(db, store, { price: 30, cost: 12.5, onHand: 5 });
  const shirt = await addItem(db, store, { price: 20, cost: null, onHand: 5 });
  const sale = await checkoutAction(cartOf(store, [{ ...pant, quantity: 2 }, shirt]), [{ type: "cash", amount: 80 }]);

  await db.query(`UPDATE product_variants SET cost = 99 WHERE id = $1`, [pant.productVariantId]);

  // No cost on file is saved as unknown, not as zero.
  expect(await savedCosts(sale.transactionId)).toEqual([{ quantity: 2, cost: 12.5 }, { quantity: 1, cost: null }]);
});

it("reverses the original cost on a return, and uses the new cost on the exchanged item", async () => {
  const pant = await addItem(db, store, { price: 30, cost: 12.5, onHand: 5 });
  const sale = await checkoutAction(cartOf(store, [{ ...pant, quantity: 2 }]), [{ type: "cash", amount: 60 }]);
  await db.query(`UPDATE product_variants SET cost = 15 WHERE id = $1`, [pant.productVariantId]);

  const result = await commitReturnAction({
    originalTransactionId: sale.transactionId,
    intentId: randomUUID(),
    items: [{ productVariantId: pant.productVariantId, quantity: 1 }],
    reason: "wrong_size",
    exchangeItems: [pant],
  });
  if (!result.ok) throw new Error(result.error);

  expect(await savedCosts(result.returnTransactionId)).toEqual([{ quantity: 1, cost: 12.5 }]);
  expect(await savedCosts(result.exchange!.saleTransactionId)).toEqual([{ quantity: 1, cost: 15 }]);
});

it("adds up the parts of a bundle", async () => {
  const pant = await addItem(db, store, { price: 30, cost: 12, onHand: 5 });
  const shirt = await addItem(db, store, { price: 20, cost: 7, onHand: 5 });
  const bundleId = randomUUID();
  await db.query(
    `INSERT INTO product_bundles (id, organization_id, name, slug, bundle_price) VALUES ($1, $2, 'Set', 'set', 60)`,
    [bundleId, store.org],
  );
  for (const [item, quantity] of [[pant, 1], [shirt, 2]] as const) {
    await db.query(
      `INSERT INTO bundle_items (bundle_id, product_variant_id, quantity, organization_id) VALUES ($1, $2, $3, $4)`,
      [bundleId, item.productVariantId, quantity, store.org],
    );
  }
  const line = { ...pant, productVariantId: bundleId, bundleId, unitPrice: 60 };
  const sale = await checkoutAction(cartOf(store, [line]), [{ type: "cash", amount: 60 }]);
  expect(await savedCosts(sale.transactionId)).toEqual([{ quantity: 1, cost: 26, bundle: true }]);
});

it("covers sales that were rung offline", async () => {
  const pant = await addItem(db, store, { price: 30, cost: 12.5, onHand: 5 });
  const id = randomUUID();
  const res = await offlineSync(new NextRequest("http://localhost:3111/api/offline-sync", {
    method: "POST",
    headers: { "content-type": "application/json", origin: "http://localhost:3111" },
    body: JSON.stringify({ id, registerSessionId: store.registerSession, cart: cartOf(store, [pant]), tenders: [{ type: "cash", amount: 30 }] }),
  }));
  expect(res.status).toBe(200);
  expect(await savedCosts(id)).toEqual([{ quantity: 1, cost: 12.5 }]);
});

it("does not let a saved cost be changed or deleted", async () => {
  const pant = await addItem(db, store, { price: 30, cost: 12.5, onHand: 5 });
  const sale = await checkoutAction(cartOf(store, [pant]), [{ type: "cash", amount: 30 }]);
  await expect(db.query(`UPDATE transaction_line_costs SET unit_cost = 1 WHERE transaction_id = $1`, [sale.transactionId])).rejects.toThrow(/append-only/);
  await expect(db.query(`DELETE FROM transaction_line_costs WHERE transaction_id = $1`, [sale.transactionId])).rejects.toThrow(/append-only/);
});
