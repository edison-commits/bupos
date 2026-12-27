/** A special order from deposit to pickup, and what each drawer ends up with. */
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

import { buildZReport } from "@/app/api/shift-close/route";
import { verifyManagerApproval } from "@/app/register/approval-action";
import { commitReturnAction } from "@/app/register/return-commit-action";
import {
  advanceSpecialOrderAction,
  cancelSpecialOrderAction,
  listSpecialOrdersAction,
  pickUpSpecialOrderAction,
  startSpecialOrderAction,
} from "@/app/register/special-order-action";
import { addItem, createRegisterStore, MANAGER_PIN, type RegisterStore } from "./helpers/register-store";

let db: Pool;
let store: RegisterStore;
let jean: string;

beforeAll(() => { db = new Pool({ connectionString: process.env.DATABASE_URL, max: 4 }); });
afterAll(() => db.end());
beforeEach(async () => {
  store = await createRegisterStore(db, { taxRate: 0.11 });
  jar["bupos_r"] = store.authSession;
  jean = (await addItem(db, store, { price: 49.99, cost: 22, onHand: 0 })).productVariantId;
});

const order = (over = {}) => ({
  intentId: randomUUID(), customerId: store.customer, lines: [{ productVariantId: jean, quantity: 2 }],
  expectedTotal: 110.98, deposit: 20, tenderType: "cash" as const, ...over,
});
const start = async (over = {}) => {
  const result = await startSpecialOrderAction(order(over));
  if (!result.ok) throw new Error(result.error);
  return result.orderId;
};
const drawer = async () => (await buildZReport(store.org, store.shift)).expectedCash;
const one = async (sql: string, args: unknown[]) => (await db.query(sql, args)).rows[0];

it("counts the deposit when it is taken and only the balance at pickup", async () => {
  const id = await start();
  expect(await drawer()).toBe(120);
  expect(await listSpecialOrdersAction()).toMatchObject({
    orders: [{ id, status: "requested", total: 110.98, balanceDue: 90.98, payments: [{ tenderType: "cash", amount: 20 }] }],
  });

  const pickup = { orderId: id, expectedBalance: 90.98, tenderType: "cash" as const };
  expect(await pickUpSpecialOrderAction(pickup)).toMatchObject({ ok: false, error: "Mark the order as arrived first." });
  await advanceSpecialOrderAction(id, "received");
  await advanceSpecialOrderAction(id, "ready");

  // Pressed twice: one sale.
  const results = await Promise.all([pickUpSpecialOrderAction(pickup), pickUpSpecialOrderAction(pickup)]);
  expect(results.map((r) => r.ok && r.duplicate).sort()).toEqual([false, true]);
  expect(await drawer()).toBe(210.98);

  const sale = await one(`SELECT id, grand_total, tax_total, customer_id FROM transactions WHERE organization_id = $1`, [store.org]);
  expect(sale).toMatchObject({ grand_total: "110.98", tax_total: "11.00", customer_id: store.customer });
  const { rows: tenders } = await db.query(
    `SELECT tender_type, amount, metadata->>'paid_by' AS paid_by FROM transaction_tenders WHERE transaction_id = $1 ORDER BY amount`, [sale.id],
  );
  expect(tenders).toEqual([
    { tender_type: "deposit", amount: "20.00", paid_by: "cash" },
    { tender_type: "cash", amount: "90.98", paid_by: null },
  ]);
  expect((await one(`SELECT unit_cost FROM transaction_line_costs WHERE transaction_id = $1`, [sale.id])).unit_cost).toBe("22.00");
  expect((await one(`SELECT on_hand FROM inventory_levels WHERE product_variant_id = $1`, [jean])).on_hand).toBe(-2);
  const dates = await one(`SELECT received_at, customer_told_at, fulfilled_at, status FROM special_orders WHERE id = $1`, [id]);
  expect(dates.status).toBe("fulfilled");
  expect([dates.received_at, dates.customer_told_at, dates.fulfilled_at].every(Boolean)).toBe(true);
  expect(await listSpecialOrdersAction()).toMatchObject({ orders: [] });

  // Everything was paid in cash, so a full return is all cash.
  const back = await commitReturnAction({
    originalTransactionId: sale.id, intentId: randomUUID(), reason: "Wrong size", items: [{ productVariantId: jean, quantity: 2 }],
  });
  expect(back).toMatchObject({ ok: true, refundTotal: 110.98 });
  expect(await drawer()).toBe(100);
});

it("keeps a card deposit out of the cash count", async () => {
  await start({ tenderType: "card", cardReference: "004417" });
  const report = await buildZReport(store.org, store.shift);
  expect(report.expectedCash).toBe(100);
  expect(await one(`SELECT tender_type, amount, card_reference FROM register_payments WHERE organization_id = $1`, [store.org]))
    .toEqual({ tender_type: "card", amount: "20.00", card_reference: "004417" });
});

it("takes one order and one deposit when the button is pressed twice", async () => {
  const same = order();
  const results = await Promise.all([startSpecialOrderAction(same), startSpecialOrderAction(same)]);
  expect(results.every((r) => r.ok)).toBe(true);
  expect(await drawer()).toBe(120);
  expect((await one(`SELECT count(*)::int AS n FROM special_orders WHERE organization_id = $1`, [store.org])).n).toBe(1);
});

it("refuses a wrong total, too large a deposit, a closed drawer and another company's customer", async () => {
  const other = await createRegisterStore(db);
  for (const bad of [{ expectedTotal: 99 }, { deposit: 500 }, { deposit: -5 }, { customerId: other.customer }, { lines: [] }]) {
    expect(await startSpecialOrderAction(order(bad))).toMatchObject({ ok: false });
  }
  await db.query(`UPDATE shifts SET status = 'closed', closed_at = now() WHERE id = $1`, [store.shift]);
  expect(await startSpecialOrderAction(order())).toMatchObject({ ok: false });
  expect((await one(`SELECT count(*)::int AS n FROM special_orders WHERE organization_id = $1`, [store.org])).n).toBe(0);
});

it("gives the deposit back the way it was paid, and asks a manager at the cash limit", async () => {
  const small = await start({ deposit: 15 }); // the limit is $20
  expect(await cancelSpecialOrderAction({ orderId: small })).toMatchObject({ ok: true, refunded: [{ tenderType: "cash", amount: 15 }] });
  expect(await drawer()).toBe(100);

  const large = await start({ deposit: 60 });
  expect(await cancelSpecialOrderAction({ orderId: large })).toMatchObject({ ok: false, error: expect.stringContaining("manager") });
  const { exceptionId } = await verifyManagerApproval(MANAGER_PIN, {
    actionType: "cash_payout", triggerAmount: 60, thresholdAmount: 50,
    cashierEmployeeId: store.cashier, locationId: store.location, organizationId: store.org,
  });
  expect(await cancelSpecialOrderAction({ orderId: large, approvalId: exceptionId })).toMatchObject({ ok: true });
  expect(await cancelSpecialOrderAction({ orderId: large })).toMatchObject({ ok: true, refunded: [] });
  expect(await drawer()).toBe(100);
});

it("won't touch another store's order", async () => {
  const id = await start();
  const other = await createRegisterStore(db);
  jar["bupos_r"] = other.authSession;
  expect(await advanceSpecialOrderAction(id, "received")).toMatchObject({ ok: false });
  expect(await listSpecialOrdersAction()).toMatchObject({ orders: [] });
});
