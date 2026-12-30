/**
 * The money in returns and exchanges, on the real database: only what changes
 * hands is booked as cash or card, and the drawer agrees with it.
 */
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";

const jar = vi.hoisted(() => ({} as Record<string, string>));
vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => (jar[name] ? { name, value: jar[name] } : undefined) }),
  headers: async () => new Headers(),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, unstable_cache: (fn: unknown) => fn }));

import { checkoutAction } from "@/app/register/checkout-action";
import { findReceipt } from "@/app/register/receipt-lookup-action";
import { commitReturnAction, type ReturnCommitInput } from "@/app/register/return-commit-action";
import { lookupSaleForReturn } from "@/app/register/return-lookup-action";
import { voidCommittedSaleAction } from "@/app/register/void-commit-action";
import { setLineDiscount } from "@/lib/cart/cart";
import type { CartLineItem } from "@/lib/cart/types";
import { addItem, cartOf, createRegisterStore, type RegisterStore } from "./helpers/register-store";

let db: Pool;
let store: RegisterStore;

beforeAll(() => { db = new Pool({ connectionString: process.env.DATABASE_URL, max: 3 }); });
afterAll(() => db.end());
beforeEach(async () => {
  store = await createRegisterStore(db, { taxRate: 0.1 });
  jar["bupos_r"] = store.authSession;
});

const item = (price: number) => addItem(db, store, { price, onHand: 9 });
const sell = async (line: CartLineItem, type: "cash" | "card", amount: number) =>
  (await checkoutAction({ ...cartOf(store, [line]), taxRate: 0.1 }, [{ type, amount }])).transactionId;

type Committed = Extract<Awaited<ReturnType<typeof commitReturnAction>>, { ok: true }>;
async function bringBack(saleId: string, line: CartLineItem, more: Partial<ReturnCommitInput> = {}): Promise<Committed> {
  const result = await commitReturnAction({
    originalTransactionId: saleId, intentId: randomUUID(), reason: "wrong_size",
    items: [{ productVariantId: line.productVariantId, quantity: 1 }], ...more,
  });
  if (!result.ok) throw new Error(result.error);
  return result;
}

/** Cash and card as the shift close adds them up. */
async function taken() {
  const { rows } = await db.query(
    `SELECT tt.tender_type, SUM(tt.amount)::float8 AS amount
       FROM transaction_tenders tt JOIN transactions t ON t.id = tt.transaction_id
      WHERE t.organization_id = $1 GROUP BY 1`, [store.org]);
  return Object.fromEntries(rows.map((r) => [r.tender_type, Number(r.amount.toFixed(2))]));
}

it("books only the difference when the new item costs more", async () => {
  const [old, next] = [await item(50), await item(80)];
  const saleId = await sell(old, "cash", 55);
  const result = await bringBack(saleId, old, { exchangeItems: [next], differenceTenders: [{ type: "cash", amount: 40 }] });
  expect(result).toMatchObject({
    refundTotal: 55, refundTenders: [],
    items: [{ quantity: 1, unitPrice: 50 }],
    exchange: { saleTotal: 88, creditApplied: 55, differenceDue: 33, changeDue: 7, saleTenders: [{ type: "cash", amount: 33 }], items: [{ unitPrice: 80 }] },
  });
  // $55 for the first sale and $33 on top. The exchange credit cancels out.
  expect(await taken()).toEqual({ cash: 88, store_credit: 0 });
  const { rows } = await db.query(`SELECT amount_tendered::float8 AS amount FROM transactions WHERE id = $1`, [result.returnTransactionId]);
  expect(Math.abs(rows[0].amount)).toBe(0);
});

it("refunds only what is left when the new item costs less", async () => {
  const [old, next] = [await item(80), await item(50)];
  const saleId = await sell(old, "card", 88);
  const result = await bringBack(saleId, old, { exchangeItems: [next] });
  expect(result).toMatchObject({ refundTenders: [{ type: "card", amount: 33 }], exchange: { creditApplied: 55, differenceDue: 0, saleTenders: [] } });
  expect(await taken()).toEqual({ card: 55, store_credit: 0 });
});

it("answers a repeated exchange with the same figures", async () => {
  const [old, next] = [await item(50), await item(80)];
  const saleId = await sell(old, "cash", 55);
  const again = { intentId: randomUUID(), exchangeItems: [next], differenceTenders: [{ type: "cash" as const, amount: 40 }] };
  const first = await bringBack(saleId, old, again);
  const second = await bringBack(saleId, old, again);
  expect(second).toMatchObject({ duplicate: true, refundTenders: first.refundTenders, returnTransactionId: first.returnTransactionId });
  expect(second.exchange).toMatchObject({ saleTenders: first.exchange!.saleTenders, creditApplied: 55, changeDue: 7, differenceDue: 33 });
  expect(await taken()).toEqual({ cash: 88, store_credit: 0 });
});

it("prints one receipt for both halves, first time and on a reprint", async () => {
  const [old, next] = [await item(50), await item(80)];
  const saleId = await sell(old, "cash", 55);
  const result = await bringBack(saleId, old, { exchangeItems: [next], differenceTenders: [{ type: "cash", amount: 40 }] });
  const back = await findReceipt(result.returnTransactionId);
  expect(back).toMatchObject({ ok: true, receipt: {
    kind: "return", grandTotal: -55, tenders: [], changeDue: 7,
    lines: [{ unitPrice: 50 }],
    exchange: { saleNumber: result.exchange!.saleNumber, total: 88, lines: [{ unitPrice: 80 }], paid: [{ type: "cash", amount: 40 }] },
  } });
  const sale = await findReceipt(result.exchange!.saleTransactionId);
  expect(sale).toMatchObject({ ok: true, receipt: { kind: "sale", tenders: expect.arrayContaining([{ type: "exchange_credit", amount: 55 }]) } });
});

it("returns the exchanged item the way the customer paid, and never as a void", async () => {
  const [old, next] = [await item(5), await item(8)];
  const saleId = await sell(old, "cash", 5.5);
  const exchanged = (await bringBack(saleId, old, { exchangeItems: [next], differenceTenders: [{ type: "card", amount: 3.3 }] })).exchange!.saleTransactionId;
  expect(await lookupSaleForReturn(exchanged)).toMatchObject({ ok: true, lines: [{ remaining: 1 }], tenders: expect.arrayContaining([
    { type: "cash", amount: 5.5, hasGiftCardRef: false }, { type: "card", amount: 3.3, hasGiftCardRef: false },
  ]) });
  expect(await voidCommittedSaleAction({
    transactionId: exchanged, reason: "x", intentId: `void:${exchanged}`, approvalExceptionId: null,
  })).toMatchObject({ ok: false, error: expect.stringMatching(/exchange/) });
  const result = await bringBack(exchanged, next);
  expect(result.refundTenders).toHaveLength(2);
  expect(result.refundTenders).toEqual(expect.arrayContaining([{ type: "cash", amount: 5.5 }, { type: "card", amount: 3.3 }]));
  expect(await taken()).toEqual({ cash: 0, card: 0, store_credit: 0 });
});

it("pays an exchange settled in cash back as one cash refund", async () => {
  const [old, next] = [await item(5), await item(8)];
  const saleId = await sell(old, "cash", 5.5);
  const exchanged = (await bringBack(saleId, old, { exchangeItems: [next], differenceTenders: [{ type: "cash", amount: 3.3 }] })).exchange!.saleTransactionId;
  expect((await bringBack(exchanged, next)).refundTenders).toEqual([{ type: "cash", amount: 8.8 }]);
});

it("doesn't count the new item of an exchange as brought back", async () => {
  const [old, other] = [await item(50), await item(50)];
  const saleId = (await checkoutAction({ ...cartOf(store, [old, { ...other, quantity: 1 }]), taxRate: 0.1 }, [{ type: "cash", amount: 110 }])).transactionId;
  // Swap one item for a second of the other one, which was on the same sale.
  await bringBack(saleId, old, { exchangeItems: [other] });
  expect(await lookupSaleForReturn(saleId)).toMatchObject({ ok: true, lines: [{ remaining: 0 }, { remaining: 1 }] });
  expect(await bringBack(saleId, other)).toMatchObject({ refundTotal: 55 });
});

it("refunds a discounted item at what was paid for it, with its tax", async () => {
  const [cheap, full] = [await item(40), await item(100)];
  const cart = setLineDiscount({ ...cartOf(store, [cheap, full]), taxRate: 0.1 }, cheap.id, { mode: "percent", value: 25 });
  await db.query(
    `INSERT INTO register_session_exceptions (id, register_session_id, exception_code, status, approved_by, approved_amount, expires_at, created_at)
     VALUES ($1, $2, 'discount_threshold', 'pending', $3, 10, now() + interval '10 minutes', now())`,
    [randomUUID(), store.registerSession, store.manager]);
  const saleId = (await checkoutAction(cart, [{ type: "cash", amount: 143 }])).transactionId;
  const found = await lookupSaleForReturn(saleId);
  expect(found).toMatchObject({ ok: true, lines: [{ paidUnit: 30 }, { paidUnit: 100 }] });
  const first = await bringBack(saleId, cheap);
  expect(first).toMatchObject({ refundSubtotal: 30, refundTax: 3, refundTotal: 33, items: [{ lineDiscount: { mode: "fixed", value: 10 } }] });
  expect(await bringBack(saleId, full)).toMatchObject({ refundTotal: 110 });
  expect(await taken()).toEqual({ cash: 0 });
});

it("never refunds more than the sale over several part returns", async () => {
  const shirt = await item(0.05);
  const saleId = (await checkoutAction({ ...cartOf(store, [{ ...shirt, quantity: 3 }]), taxRate: 0.1 }, [{ type: "cash", amount: 0.17 }])).transactionId;
  let total = 0;
  for (let i = 0; i < 3; i++) total += (await bringBack(saleId, shirt)).refundTotal;
  expect(Number(total.toFixed(2))).toBeLessThanOrEqual(0.17);
});
