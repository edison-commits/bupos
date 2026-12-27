/** Returning items without a receipt: store credit, or cash with a manager. */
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

import { verifyManagerApproval } from "@/app/register/approval-action";
import { commitNoReceiptReturnAction, type NoReceiptReturnInput } from "@/app/register/no-receipt-return-action";
import { checkoutAction } from "@/app/register/checkout-action";
import { commitReturnAction } from "@/app/register/return-commit-action";
import { buildZReport } from "@/app/api/shift-close/route";
import { addItem, cartOf, createRegisterStore, MANAGER_PIN, type RegisterStore } from "./helpers/register-store";

let db: Pool;
let store: RegisterStore;
let pant: string;
let polo: string;

beforeAll(() => { db = new Pool({ connectionString: process.env.DATABASE_URL, max: 4 }); });
afterAll(() => db.end());
beforeEach(async () => {
  store = await createRegisterStore(db, { taxRate: 0.11 });
  jar["bupos_r"] = store.authSession;
  pant = (await addItem(db, store, { price: 34.99, cost: 15, onHand: 2 })).productVariantId;
  polo = (await addItem(db, store, { price: 29.99, cost: 11, onHand: 5, name: "Polo" })).productVariantId;
});

const input = (over: Partial<NoReceiptReturnInput> = {}): NoReceiptReturnInput => ({
  intentId: randomUUID(),
  customerId: store.customer,
  lines: [
    { productVariantId: pant, quantity: 1, reason: "Wrong size", destination: "shelf" },
    { productVariantId: polo, quantity: 1, reason: "Defective", destination: "damaged" },
  ],
  expectedTotal: 72.13,
  refundAs: "store_credit",
  ...over,
});
const approve = (amount: number, pin = MANAGER_PIN) =>
  verifyManagerApproval(pin, {
    actionType: "return_no_receipt", triggerAmount: amount, thresholdAmount: 0,
    cashierEmployeeId: store.cashier, locationId: store.location, organizationId: store.org,
  });
const count = async (sql: string) => Number((await db.query(sql, [store.org])).rows[0].n);
const returns = () => count(`SELECT count(*) n FROM transactions WHERE organization_id = $1`);
const onHand = async (id: string) =>
  (await db.query(`SELECT on_hand FROM inventory_levels WHERE product_variant_id = $1`, [id])).rows[0].on_hand;

it("puts the refund on store credit, restocks only shelf items, and saves name and cost", async () => {
  const result = await commitNoReceiptReturnAction(input());
  expect(result).toMatchObject({ ok: true, subtotal: 64.98, tax: 7.15, total: 72.13, storeCreditBalance: 72.13 });
  expect(await onHand(pant)).toBe(3);
  expect(await onHand(polo)).toBe(5);
  const { rows } = await db.query(
    `SELECT t.customer_id, t.grand_total, l.amount, array_agg(c.unit_cost ORDER BY c.line_number) AS costs
       FROM transactions t
       JOIN store_credit_ledger l ON l.transaction_id = t.id
       JOIN transaction_line_costs c ON c.transaction_id = t.id
      WHERE t.organization_id = $1 GROUP BY t.id, l.amount`,
    [store.org],
  );
  expect(rows).toEqual([{ customer_id: store.customer, grand_total: "-72.13", amount: "72.13", costs: [15, 11] }]);
  expect((await buildZReport(store.org, store.shift)).expectedCash).toBe(100);
});

it("records one refund when the button is pressed twice", async () => {
  const same = input();
  const results = await Promise.all([commitNoReceiptReturnAction(same), commitNoReceiptReturnAction(same)]);
  expect(results.map((r) => r.ok && r.duplicate).sort()).toEqual([false, true]);
  expect(await returns()).toBe(1);
  expect(Number((await db.query(`SELECT store_credit_balance b FROM customers WHERE id = $1`, [store.customer])).rows[0].b)).toBe(72.13);
});

it("gives cash only with a manager, once, and takes it out of the drawer count", async () => {
  expect(await commitNoReceiptReturnAction(input({ refundAs: "cash" }))).toMatchObject({ ok: false });
  expect((await approve(72.13, "0000")).approved).toBe(false);

  const { exceptionId } = await approve(72.13);
  const paid = await commitNoReceiptReturnAction(input({ refundAs: "cash", approvalId: exceptionId }));
  expect(paid).toMatchObject({ ok: true, refundAs: "cash", storeCreditBalance: null });
  expect((await buildZReport(store.org, store.shift)).expectedCash).toBe(27.87);
  expect(await count(`SELECT count(*) n FROM store_credit_ledger WHERE organization_id = $1`)).toBe(0);

  // The approval is used up.
  expect(await commitNoReceiptReturnAction(input({ refundAs: "cash", approvalId: exceptionId }))).toMatchObject({ ok: false });
  expect(await returns()).toBe(1);
});

it("refuses cash above the approved amount or with no open drawer", async () => {
  const small = await approve(10);
  expect(await commitNoReceiptReturnAction(input({ refundAs: "cash", approvalId: small.exceptionId }))).toMatchObject({ ok: false });
  const full = await approve(72.13);
  await db.query(`UPDATE shifts SET status = 'closed', closed_at = now() WHERE id = $1`, [store.shift]);
  expect(await commitNoReceiptReturnAction(input({ refundAs: "cash", approvalId: full.exceptionId }))).toMatchObject({ ok: false });
  expect(await returns()).toBe(0);
});

it("refuses when the price changed after the screen loaded", async () => {
  await db.query(`UPDATE product_variants SET price = 20 WHERE id = $1`, [pant]);
  const result = await commitNoReceiptReturnAction(input());
  expect(result).toMatchObject({ ok: false, error: expect.stringContaining("The refund is now $55.49") });
  expect(await returns()).toBe(0);
});

it("gives no tax back to a tax-exempt customer", async () => {
  await db.query(`UPDATE customers SET tax_exempt = true WHERE id = $1`, [store.customer]);
  expect(await commitNoReceiptReturnAction(input({ expectedTotal: 64.98 }))).toMatchObject({ ok: true, tax: 0, total: 64.98 });
});

it("refuses another company's customer or item, and bad quantities", async () => {
  const other = await createRegisterStore(db);
  const theirs = (await addItem(db, other, { price: 5 })).productVariantId;
  const line = { quantity: 1, reason: "Wrong size", destination: "shelf" } as const;
  expect(await commitNoReceiptReturnAction(input({ customerId: other.customer }))).toMatchObject({ ok: false });
  expect(await commitNoReceiptReturnAction(input({ lines: [{ ...line, productVariantId: theirs }], expectedTotal: 5.55 }))).toMatchObject({ ok: false });
  expect(await commitNoReceiptReturnAction(input({ lines: [{ ...line, productVariantId: pant, quantity: -1 }] }))).toMatchObject({ ok: false });
  expect(await returns()).toBe(0);
});

it("charges no tax on an exchange for a tax-exempt customer on the current sale", async () => {
  await db.query(`UPDATE customers SET tax_exempt = true WHERE id = $1`, [store.customer]);
  const sold = await addItem(db, store, { price: 20, onHand: 5 });
  const swap = await addItem(db, store, { price: 30, onHand: 5 });
  await checkoutAction({ ...cartOf(store, [sold]), customerId: store.customer }, [{ type: "cash", amount: 20 }]);
  const original = (await db.query(`SELECT id FROM transactions WHERE organization_id = $1`, [store.org])).rows[0].id;
  const result = await commitReturnAction({
    originalTransactionId: original, intentId: randomUUID(), reason: "Wrong size",
    items: [{ productVariantId: sold.productVariantId, quantity: 1 }],
    exchangeItems: [swap], exchangeCustomerId: store.customer, differenceTenders: [{ type: "cash", amount: 10 }],
  });
  expect(result).toMatchObject({ ok: true, exchange: { saleTotal: 30, differenceDue: 10 } });
  const sale = await db.query(`SELECT customer_id, tax_total FROM transactions WHERE id = $1`, [result.ok && result.exchange!.saleTransactionId]);
  expect(sale.rows[0]).toEqual({ customer_id: store.customer, tax_total: "0.00" });
});
