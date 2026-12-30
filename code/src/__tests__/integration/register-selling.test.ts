/**
 * Price changes, promo codes, discounts, balances, layaway and gift cards,
 * through the same server actions the register calls.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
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
import { checkoutAction } from "@/app/register/checkout-action";
import { getCustomerBalancesAction } from "@/app/register/customer-balance-action";
import { sellGiftCardAction } from "@/app/register/gift-card-sale-action";
import { lookupGiftCardAction } from "@/app/register/gift-card-lookup-action";
import { collectLayawayAction, listLayawaysAction, payLayawayAction, startLayawayAction } from "@/app/register/layaway-action";
import { commitReturnAction } from "@/app/register/return-commit-action";
import { voidCommittedSaleAction } from "@/app/register/void-commit-action";
import { hashSecret } from "@/lib/auth/crypto";
import { setPriceOverride } from "@/lib/cart/cart";
import type { Cart, TenderLine } from "@/lib/cart/types";
import { registerPaymentTotals } from "@/lib/register/register-payments";
import { addItem, cartOf, createRegisterStore, type RegisterStore } from "./helpers/register-store";

let db: Pool;
let store: RegisterStore;

beforeAll(() => { db = new Pool({ connectionString: process.env.DATABASE_URL, max: 3 }); });
afterAll(() => db.end());
beforeEach(async () => {
  store = await createRegisterStore(db);
  jar["bupos_r"] = store.authSession;
});

/** What the cashier reads when checkout sends the sale back. */
async function refusal(work: Promise<unknown>): Promise<string> {
  try {
    await work;
  } catch (e) {
    const digest = String((e as { digest?: string }).digest ?? "");
    const url = digest.split(";").find((part) => part.startsWith("/register?error="));
    if (url) return new URL(url, "http://x").searchParams.get("error")!;
    throw e;
  }
  throw new Error("expected a refusal");
}

const approve = (code: string, amount: number) =>
  db.query(
    `INSERT INTO register_session_exceptions (id, register_session_id, exception_code, status, approved_by, approved_amount, expires_at, created_at)
     VALUES ($1, $2, $3, 'pending', $4, $5, now() + interval '10 minutes', now())`,
    [randomUUID(), store.registerSession, code, store.manager, amount],
  );

async function addPromo(p: { type?: string; value?: number; minimum?: number; max?: number; perCustomer?: number; expires?: string } = {}) {
  const id = randomUUID();
  await db.query(
    `INSERT INTO promo_codes (id, organization_id, code, type, value, minimum_purchase, max_redemptions, max_redemptions_per_customer, current_redemptions, status, starts_at, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 0, 'active', now() - interval '30 days', $9)`,
    [id, store.org, `C${id.slice(0, 6)}`, p.type ?? "percent", p.value ?? 10, p.minimum ?? 0, p.max ?? 0, p.perCustomer ?? null, p.expires ?? null],
  );
  // The register's copy can be wrong, so tests send a generous one.
  return { id, code: "X", type: "percent" as const, value: 99, minimumPurchase: 0 };
}

const one = async (sql: string, args: unknown[]) => (await db.query(sql, args)).rows[0];
const onHand = async (variantId: string) =>
  Number((await one(`SELECT on_hand FROM inventory_levels WHERE product_variant_id = $1`, [variantId])).on_hand);
const cash = (amount: number): TenderLine[] => [{ type: "cash", amount }];
const withCustomer = (cart: Cart): Cart => ({ ...cart, customerId: store.customer, customerName: "Maria Santos" });
const setBalances = (credit: number, points: number) =>
  db.query(`UPDATE customers SET store_credit_balance = $1, loyalty_points = $2 WHERE id = $3`, [credit, points, store.customer]);
const drawerCash = async () =>
  Number((await one(`SELECT COALESCE(SUM(CASE WHEN direction = 'pay_in' THEN amount ELSE -amount END), 0) AS n FROM pay_in_outs WHERE shift_id = $1`, [store.shift])).n);

describe("changed prices", () => {
  it("needs a manager for the change on every unit, and keeps the reason", async () => {
    const pant = await addItem(db, store, { price: 30, onHand: 9 });
    const cart = setPriceOverride(cartOf(store, [{ ...pant, quantity: 3 }]), pant.id, 25, "Price match");
    expect(await refusal(checkoutAction(cart, cash(75)))).toMatch(/Price override/);
    await approve("price_override", 5); // one unit's worth
    expect(await refusal(checkoutAction(cart, cash(75)))).toMatch(/Price override/);
    await approve("price_override", 15);
    const sale = await checkoutAction(cart, cash(75));
    const row = await one(`SELECT grand_total, cart_snapshot FROM transactions WHERE id = $1`, [sale.transactionId]);
    expect(Number(row.grand_total)).toBe(75);
    expect(row.cart_snapshot.items[0]).toMatchObject({ overridePrice: 25, overrideReason: "Price match" });
  });

  it("refunds what the customer paid", async () => {
    const pant = await addItem(db, store, { price: 30, onHand: 9 });
    await approve("price_override", 10);
    const sale = await checkoutAction(setPriceOverride(cartOf(store, [pant]), pant.id, 20, "Damaged item"), cash(20));
    const result = await commitReturnAction({
      originalTransactionId: sale.transactionId,
      intentId: randomUUID(),
      items: [{ productVariantId: pant.productVariantId, quantity: 1 }],
      reason: "wrong_size",
    });
    expect(result).toMatchObject({ ok: true, refundTotal: 20 });
  });
});

describe("manager approvals", () => {
  const ask = (pin: string) => verifyManagerApproval(pin, {
    actionType: "price_override", triggerAmount: 5, thresholdAmount: 0, details: "Work pant",
    cashierEmployeeId: store.cashier, locationId: store.location, organizationId: store.org,
  });
  beforeEach(async () => {
    await db.query(
      `INSERT INTO auth_credentials (employee_id, email, pin_hash) VALUES ($1, $2, $3)
       ON CONFLICT (employee_id) DO UPDATE SET pin_hash = EXCLUDED.pin_hash`,
      [store.manager, `${store.manager}@bupos.test`, await hashSecret("482913")],
    );
  });

  it("doesn't run out while the manager gets the PIN right", async () => {
    for (let i = 0; i < 6; i++) expect(await ask("482913")).toMatchObject({ approved: true });
  });

  it("still stops wrong PINs", async () => {
    for (let i = 0; i < 3; i++) expect(await ask("111111")).toMatchObject({ approved: false, reason: "Invalid manager PIN." });
    expect(await ask("482913")).toMatchObject({ approved: false, reason: expect.stringMatching(/Too many attempts/) });
  });
});

describe("promo codes", () => {
  it("uses the saved terms, records the use, and needs no manager", async () => {
    const pant = await addItem(db, store, { price: 100, onHand: 9 });
    const promo = await addPromo({ value: 60 });
    const sale = await checkoutAction({ ...cartOf(store, [pant]), promo }, cash(40));
    expect(sale.grandTotal).toBe(40);
    expect(Number((await one(`SELECT discount_amount FROM promo_redemptions WHERE transaction_id = $1`, [sale.transactionId])).discount_amount)).toBe(60);
    expect((await one(`SELECT current_redemptions AS n FROM promo_codes WHERE id = $1`, [promo.id])).n).toBe(1);
  });

  it("takes a whole-sale discount off what the code leaves", async () => {
    const pant = await addItem(db, store, { price: 100, onHand: 9 });
    const promo = await addPromo({ type: "fixed", value: 20 });
    const cart: Cart = { ...cartOf(store, [pant]), promo, discountMode: "percent", discountAmount: 5 };
    expect((await checkoutAction(cart, cash(76))).grandTotal).toBe(76);
  });

  it("refuses a used-up, short, expired or foreign code", async () => {
    const pant = await addItem(db, store, { price: 40, onHand: 9 });
    const buy = (promo: Cart["promo"]) => checkoutAction({ ...cartOf(store, [pant]), promo }, cash(40));
    const once = await addPromo({ max: 1 });
    await buy(once);
    expect(await refusal(buy(once))).toMatch(/used up/);
    expect(await refusal(buy(await addPromo({ minimum: 50 })))).toMatch(/at least \$50\.00/);
    expect(await refusal(buy(await addPromo({ expires: new Date(Date.now() - 1000).toISOString() })))).toMatch(/expired/);
    const mine = store;
    store = await createRegisterStore(db);
    const foreign = await addPromo();
    store = mine;
    expect(await refusal(buy(foreign))).toMatch(/Unknown promo code/);
  });

  it("still honors a code on a sale rung up offline just before it expired", async () => {
    const pant = await addItem(db, store, { price: 40, onHand: 9 });
    const promo = await addPromo({ value: 10, expires: new Date(Date.now() - 60 * 60 * 1000).toISOString() });
    const rungUp = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
    expect((await checkoutAction({ ...cartOf(store, [pant]), promo, updatedAt: rungUp }, cash(36))).grandTotal).toBe(36);
  });

  it("counts uses per customer and gives one back when the sale is voided", async () => {
    const pant = await addItem(db, store, { price: 20, onHand: 9 });
    const promo = await addPromo({ type: "fixed", value: 5, perCustomer: 1 });
    const buy = (cart: Cart) => checkoutAction({ ...cart, promo }, cash(15));
    expect(await refusal(buy(cartOf(store, [pant])))).toMatch(/Attach the customer/);
    const first = await buy(withCustomer(cartOf(store, [pant])));
    expect(await refusal(buy(withCustomer(cartOf(store, [pant]))))).toMatch(/already used/);
    const voided = await voidCommittedSaleAction({
      transactionId: first.transactionId, reason: "mistake", intentId: `void:${first.transactionId}`, approvalExceptionId: null,
    });
    expect(voided.ok).toBe(true);
    expect((await buy(withCustomer(cartOf(store, [pant])))).grandTotal).toBe(15);
  });
});

describe("store credit and points", () => {
  it("takes both off the customer and settles the rest in cash", async () => {
    await setBalances(5, 600);
    const pant = await addItem(db, store, { price: 20, onHand: 9 });
    expect(await getCustomerBalancesAction(store.customer)).toMatchObject({ storeCredit: 5, points: 600, pointValue: 0.01, minimumPoints: 100 });
    const sale = await checkoutAction(withCustomer(cartOf(store, [pant])), [
      { type: "store_credit", amount: 5 }, { type: "loyalty", amount: 6 }, { type: "cash", amount: 10 },
    ]);
    expect(sale.changeDue).toBe(1);
    const customer = await one(`SELECT store_credit_balance, loyalty_points FROM customers WHERE id = $1`, [store.customer]);
    expect(Number(customer.store_credit_balance)).toBe(0);
    expect(Number(customer.loyalty_points)).toBe(600 - 600 + sale.loyaltyPointsEarned);
  });

  it("refuses more than the balance, too few points, or no customer", async () => {
    await setBalances(5, 600);
    const pant = await addItem(db, store, { price: 9, onHand: 9 });
    const cart = () => withCustomer(cartOf(store, [pant]));
    expect(await refusal(checkoutAction(cart(), [{ type: "store_credit", amount: 9 }]))).toMatch(/Insufficient store credit/i);
    expect(await refusal(checkoutAction(cart(), [{ type: "loyalty", amount: 9 }]))).toMatch(/Insufficient loyalty/);
    expect(await refusal(checkoutAction(cart(), [{ type: "loyalty", amount: 0.5 }, ...cash(8.5)]))).toMatch(/At least 100 points/);
    expect(await refusal(checkoutAction(cartOf(store, [pant]), [{ type: "store_credit", amount: 9 }]))).toMatch(/Attach a customer/);
  });

  it("lets nobody settle a sale as if it were a layaway", async () => {
    const pant = await addItem(db, store, { price: 9, onHand: 9 });
    expect(await refusal(checkoutAction(cartOf(store, [pant]), [{ type: "deposit", amount: 9 }]))).toMatch(/Invalid payment/);
  });
});

describe("layaway", () => {
  const start = (cart: Cart, deposit: number, tenderType: "cash" | "card" = "cash") => startLayawayAction({ cart, deposit, tenderType });
  async function started(price = 100, deposit = 20) {
    const pant = await addItem(db, store, { price, onHand: 2 });
    const cart = withCustomer(cartOf(store, [pant]));
    const result = await start(cart, deposit);
    if (!result.ok) throw new Error(result.error);
    return { pant, cart, id: result.layawayId };
  }

  it("goes from first payment to pick-up, once each, with the money in the right place", async () => {
    const { pant, cart, id } = await started();
    expect(await onHand(pant.productVariantId)).toBe(1);
    expect(await drawerCash()).toBe(20);
    // A second press of the same button changes nothing.
    expect(await start(cart, 20)).toMatchObject({ ok: true, layawayId: id, duplicate: true });
    expect(await drawerCash()).toBe(20);

    expect(await collectLayawayAction(id)).toMatchObject({ ok: false, error: expect.stringMatching(/\$80\.00 is still owed/) });
    const card = { layawayId: id, amount: 50, tenderType: "card" as const, idempotencyKey: "a" };
    expect(await payLayawayAction(card)).toMatchObject({ ok: true, balanceDue: 30 });
    expect(await payLayawayAction(card)).toMatchObject({ ok: true, balanceDue: 30, duplicate: true });
    expect(await payLayawayAction({ ...card, amount: 31, idempotencyKey: "b" })).toMatchObject({ ok: false, error: "Only $30.00 is still owed." });
    expect(await payLayawayAction({ layawayId: id, amount: 30, tenderType: "cash", idempotencyKey: "c" })).toMatchObject({ ok: true, balanceDue: 0 });
    expect(await drawerCash()).toBe(50);

    const list = await listLayawaysAction();
    expect(list.ok && list.layaways).toMatchObject([{ id, customerName: "Maria Santos", status: "paid_in_full", paid: 100, balanceDue: 0 }]);

    const picked = await collectLayawayAction(id);
    if (!picked.ok) throw new Error(picked.error);
    expect(await collectLayawayAction(id)).toMatchObject({ ok: true, transactionId: picked.transactionId, duplicate: true });
    // The sale is recorded without counting the money or the stock again.
    expect(await drawerCash()).toBe(50);
    expect(await onHand(pant.productVariantId)).toBe(1);
    const { rows: tenders } = await db.query(
      `SELECT tender_type, amount::float8 AS amount, metadata->>'paid_by' AS paid_by FROM transaction_tenders WHERE transaction_id = $1 ORDER BY amount`,
      [picked.transactionId],
    );
    expect(tenders).toEqual([
      { tender_type: "deposit", amount: 50, paid_by: "card" },
      { tender_type: "deposit", amount: 50, paid_by: "cash" },
    ]);
    const client = await db.connect();
    const totals = await registerPaymentTotals(client, store.org, store.shift);
    client.release();
    expect(totals).toEqual([
      { kind: "layaway_payment", tenderType: "card", count: 1, amount: 50 },
      { kind: "layaway_payment", tenderType: "cash", count: 2, amount: 50 },
    ]);
  });

  it("can be returned after pick-up but not voided", async () => {
    const { pant, id } = await started(15, 15);
    const picked = await collectLayawayAction(id);
    if (!picked.ok) throw new Error(picked.error);
    expect(await voidCommittedSaleAction({
      transactionId: picked.transactionId, reason: "x", intentId: `void:${picked.transactionId}`, approvalExceptionId: null,
    })).toMatchObject({ ok: false, error: expect.stringMatching(/Use a return/) });
    const returned = await commitReturnAction({
      originalTransactionId: picked.transactionId, intentId: randomUUID(),
      items: [{ productVariantId: pant.productVariantId, quantity: 1 }], reason: "wrong_size",
    });
    expect(returned).toMatchObject({ ok: true, refundTotal: 15, refundTenders: [{ type: "cash", amount: 15 }] });
    expect(await onHand(pant.productVariantId)).toBe(2);
  });

  it("refuses what it can't promise", async () => {
    const pant = await addItem(db, store, { price: 100, onHand: 1 });
    const cart = withCustomer(cartOf(store, [pant]));
    expect(await start(cart, 5)).toMatchObject({ ok: false, error: "The first payment must be at least $10.00." });
    expect(await start({ ...cart, items: [{ ...pant, quantity: 2 }] }, 50)).toMatchObject({ ok: false, error: expect.stringMatching(/only 1 of Work pant.*tick the box/) });
    expect(await start(cartOf(store, [pant]), 50)).toMatchObject({ ok: false, error: expect.stringMatching(/Attach a customer/) });
    expect(await start({ ...cart, items: [{ ...pant, unitPrice: 1 }] }, 1)).toMatchObject({ ok: false, error: expect.stringMatching(/price of Work pant has changed/) });
    expect(await start({ ...cart, discountAmount: 60 }, 40)).toMatchObject({ ok: false, error: expect.stringMatching(/manager's approval/) });
    expect(await onHand(pant.productVariantId)).toBe(1);
    expect(await drawerCash()).toBe(0);
  });

  it("holds items the count says aren't there once the cashier says they are", async () => {
    // One counted at 0, and one never counted at this store.
    const [empty, uncounted] = [await addItem(db, store, { price: 100, onHand: 0 }), await addItem(db, store, { price: 50, onHand: 0 })];
    await db.query(`DELETE FROM inventory_levels WHERE product_variant_id = $1`, [uncounted.productVariantId]);
    const cart = withCustomer(cartOf(store, [empty, { ...uncounted, quantity: 2 }]));
    expect(await start(cart, 20)).toMatchObject({ ok: false, error: expect.stringMatching(/tick the box/) });
    const begun = await startLayawayAction({ cart, deposit: 200, tenderType: "cash", itemsInHand: true });
    if (!begun.ok) throw new Error(begun.error);
    expect(await onHand(empty.productVariantId)).toBe(-1);
    expect(await onHand(uncounted.productVariantId)).toBe(-2);
    expect(await db.query(`SELECT delta FROM inventory_adjustments WHERE organization_id = $1 AND reason = 'layaway_hold' ORDER BY delta`, [store.org]))
      .toMatchObject({ rows: [{ delta: -2 }, { delta: -1 }] });
    // Picking it up is the sale, and must not take the stock twice.
    expect(await collectLayawayAction(begun.layawayId)).toMatchObject({ ok: true });
    expect(await onHand(empty.productVariantId)).toBe(-1);
  });

  it("stops when the drawer is closed", async () => {
    const { id } = await started();
    await db.query(`UPDATE shifts SET status = 'closed', closed_at = now() WHERE id = $1`, [store.shift]);
    const result = await payLayawayAction({ layawayId: id, amount: 10, tenderType: "cash", idempotencyKey: "late" });
    expect(result).toMatchObject({ ok: false, error: expect.stringMatching(/drawer/) });
  });

  it("keeps layaways inside the company", async () => {
    const { id } = await started();
    store = await createRegisterStore(db);
    jar["bupos_r"] = store.authSession;
    expect(await payLayawayAction({ layawayId: id, amount: 10, tenderType: "cash", idempotencyKey: "x" })).toMatchObject({ ok: false, error: "That layaway was not found." });
    expect(await listLayawaysAction()).toEqual({ ok: true, layaways: [] });
  });
});

describe("gift cards", () => {
  it("sells a card once, counts the cash, and the card pays for a sale", async () => {
    const card = { code: ` gc-${store.org.slice(0, 8)} `, amount: 50, tenderType: "cash" as const, idempotencyKey: "k1" };
    const sold = await sellGiftCardAction(card);
    if (!sold.ok) throw new Error(sold.error);
    expect(await sellGiftCardAction(card)).toMatchObject({ ok: true, giftCardId: sold.giftCardId, duplicate: true });
    expect(await drawerCash()).toBe(50);
    expect(await sellGiftCardAction({ ...card, idempotencyKey: "k2" })).toMatchObject({ ok: false });

    const found = await lookupGiftCardAction(sold.code);
    expect(found).toMatchObject({ id: sold.giftCardId, balance: 50 });
    const pant = await addItem(db, store, { price: 30, onHand: 5 });
    await checkoutAction(cartOf(store, [pant]), [
      { type: "gift_card", amount: 30, metadata: { gift_card_id: sold.giftCardId, gift_card_code: sold.code } },
    ]);
    expect(await lookupGiftCardAction(sold.code)).toMatchObject({ balance: 20 });
  });

  it("refuses an amount over the limit", async () => {
    expect(await sellGiftCardAction({ code: "GC-BIG1", amount: 5001, tenderType: "card", idempotencyKey: "k" })).toMatchObject({ ok: false });
  });
});
