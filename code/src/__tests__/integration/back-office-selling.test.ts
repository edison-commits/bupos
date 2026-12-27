/**
 * The back office side of layaways, gift cards, store credit, hours worked and
 * scheduled discounts, and the register and checkout using what was set up there.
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

import { activateGiftCardAction, disableGiftCardAction, reloadGiftCardAction } from "@/app/admin/gift-card-actions";
import { cancelLayawayAction, collectLayawayAction, makeLayawayPaymentAction } from "@/app/admin/layaway-actions";
import {
  deleteScheduledDiscountAction, saveScheduledDiscountAction, setScheduledDiscountActiveAction, type ScheduledDiscountInput,
} from "@/app/admin/scheduled-discount-actions";
import { checkoutAction } from "@/app/register/checkout-action";
import { sellGiftCardAction } from "@/app/register/gift-card-sale-action";
import { startLayawayAction } from "@/app/register/layaway-action";
import { issueStoreCreditAction } from "@/app/admin/store-credit-actions";
import { clockAction, clockStateAction } from "@/app/register/time-clock-action";
import { readWorkedTime } from "@/lib/admin/worked-time-ledger";
import { readGiftCardLedger, readLayawayLedger, readStoreCreditLedger } from "@/lib/admin/customer-ledgers";
import { hashSecret } from "@/lib/auth/crypto";
import type { Cart, LineDiscount } from "@/lib/cart/types";
import { readScheduledDiscounts } from "@/lib/register/scheduled-discount-service";
import { storeClock } from "@/lib/register/scheduled-discounts";
import { addItem, cartOf, createRegisterStore, type RegisterStore } from "./helpers/register-store";

const PASSWORD = "Correct-horse-9";
let db: Pool;
let store: RegisterStore;

beforeAll(() => { db = new Pool({ connectionString: process.env.DATABASE_URL, max: 3 }); });
afterAll(() => db.end());
beforeEach(async () => { store = await newStore(); });

/** A register with the cashier on it, and its manager signed in to the back office. */
async function newStore() {
  const created = await createRegisterStore(db);
  await signInAs(created, created.manager);
  jar["bupos_r"] = created.authSession;
  return created;
}

async function signInAs(at: RegisterStore, employee: string) {
  const session = randomUUID();
  await db.query(
    `INSERT INTO auth_credentials (employee_id, password_hash) VALUES ($1, $2)
     ON CONFLICT (employee_id) DO UPDATE SET password_hash = EXCLUDED.password_hash`,
    [employee, await hashSecret(PASSWORD)],
  );
  await db.query(
    `INSERT INTO sessions (id, organization_id, employee_id, scope, last_seen_at, expires_at)
     VALUES ($1, $2, $3, 'admin', now(), now() + interval '1 day')`,
    [session, at.org, employee],
  );
  jar["bupos_a"] = session;
}

const form = (values: Record<string, string>) => {
  const fd = new FormData();
  for (const [key, value] of Object.entries(values)) fd.set(key, value);
  return fd;
};
const one = async (sql: string, args: unknown[]) => (await db.query(sql, args)).rows[0];
const withCustomer = (cart: Cart): Cart => ({ ...cart, customerId: store.customer, customerName: "Maria Santos" });
const onHand = async (variant: string) => Number((await one(`SELECT on_hand FROM inventory_levels WHERE product_variant_id = $1`, [variant])).on_hand);
const drawerCash = async () =>
  Number((await one(`SELECT COALESCE(SUM(CASE WHEN direction = 'pay_in' THEN amount ELSE -amount END), 0) AS n FROM pay_in_outs WHERE shift_id = $1`, [store.shift])).n);

/** What the cashier reads when checkout sends the sale back. */
async function refusal(work: Promise<unknown>): Promise<string> {
  try {
    await work;
  } catch (e) {
    const url = String((e as { digest?: string }).digest ?? "").split(";").find((part) => part.startsWith("/register?error="));
    if (url) return new URL(url, "http://x").searchParams.get("error")!;
    throw e;
  }
  throw new Error("expected a refusal");
}

describe("the layaways list", () => {
  async function start() {
    const pant = await addItem(db, store, { price: 50, onHand: 5 });
    const result = await startLayawayAction({ cart: withCustomer(cartOf(store, [{ ...pant, quantity: 2 }])), deposit: 20, tenderType: "cash" });
    if (!result.ok) throw new Error(result.error);
    return { id: result.layawayId, variant: pant.productVariantId };
  }

  it("shows a layaway started at the register, with its items and payments", async () => {
    const { id } = await start();
    const ledger = await readLayawayLedger(store.org);
    expect(ledger.totals).toEqual({ open: 1, readyForPickup: 0, paidOnOpen: 20, balanceDue: 80 });
    expect(ledger.layaways).toMatchObject([{
      id, status: "partially_paid", customerName: "Maria Santos", storeName: "Test store", startedBy: "Casey",
      grandTotal: 100, paid: 20, balanceDue: 80,
      items: [{ name: "Work pant", variant: "Khaki 34", quantity: 2 }],
      payments: [{ tenderType: "cash", amount: 20, takenBy: "Casey" }],
    }]);
    const other = await createRegisterStore(db);
    expect((await readLayawayLedger(other.org)).layaways).toEqual([]);
  });

  it("takes the rest of the money and hands the goods over", async () => {
    const { id } = await start();
    const pay = (amount: string, actorPassword = PASSWORD) =>
      makeLayawayPaymentAction(form({ layawayId: id, amount, tenderType: "cash", actorPassword }));
    expect(await pay("80", "wrong")).toEqual({ ok: false, error: "Your password is incorrect." });
    expect(await pay("81")).toEqual({ ok: false, error: "Payment exceeds balance due" });
    expect(await pay("80")).toEqual({ ok: true });
    expect(await drawerCash()).toBe(100);
    expect((await readLayawayLedger(store.org)).totals).toMatchObject({ open: 1, readyForPickup: 1, balanceDue: 0 });

    expect(await collectLayawayAction(id, PASSWORD)).toEqual({ ok: true });
    const after = await readLayawayLedger(store.org);
    expect(after.totals.open).toBe(0);
    expect(after.layaways).toMatchObject([{ id, status: "collected" }]);
  });

  it("cancels: the cash comes out of the drawer and the goods go back", async () => {
    const { id, variant } = await start();
    expect(await onHand(variant)).toBe(3);
    expect(await cancelLayawayAction(id, "Changed mind", "refund_cash", PASSWORD)).toEqual({ ok: true });
    expect(await onHand(variant)).toBe(5);
    expect(await drawerCash()).toBe(0);
    expect((await readLayawayLedger(store.org)).layaways).toMatchObject([{ id, status: "cancelled" }]);
    expect(await cancelLayawayAction(id, "", "refund_store_credit", PASSWORD)).toEqual({ ok: false, error: "Cannot cancel cancelled layaway" });
  });

  it("says a drawer has to be open first, and hides surprises", async () => {
    const { id } = await start();
    await db.query(`UPDATE shifts SET status = 'closed', closed_at = now() WHERE id = $1`, [store.shift]);
    expect(await makeLayawayPaymentAction(form({ layawayId: id, amount: "10", tenderType: "card", actorPassword: PASSWORD })))
      .toEqual({ ok: false, error: "Open a cash drawer at the store holding this layaway first." });
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await makeLayawayPaymentAction(form({ layawayId: "not-an-id", amount: "10", tenderType: "card", actorPassword: PASSWORD })))
      .toEqual({ ok: false, error: "Something went wrong, and nothing was saved. Try again." });
    log.mockRestore();
  });
});

describe("the gift cards list", () => {
  it("shows cards sold at the register and in the back office, without their codes", async () => {
    expect(await sellGiftCardAction({ code: "REG-CARD-7788", amount: 40, tenderType: "cash", idempotencyKey: randomUUID() })).toMatchObject({ ok: true });
    expect(await activateGiftCardAction(form({ code: "OFFICE-1234", amount: "25", customerId: store.customer, actorPassword: PASSWORD }))).toEqual({ ok: true });
    expect(await activateGiftCardAction(form({ code: "office-1234", amount: "25", actorPassword: PASSWORD })))
      .toEqual({ ok: false, error: `Gift card code "office-1234" already exists` });

    const ledger = await readGiftCardLedger(store.org);
    expect(ledger.totals).toEqual({ cards: 2, active: 2, outstanding: 65 });
    expect(ledger.cards).toMatchObject([
      { codeEnding: "1234", balance: 25, customerName: "Maria Santos", activatedBy: "Morgan", history: [{ type: "activation", amount: 25 }] },
      { codeEnding: "7788", balance: 40, customerName: null, activatedBy: "Casey" },
    ]);
    expect(JSON.stringify(ledger)).not.toMatch(/OFFICE|REG-CARD/);

    const [card] = ledger.cards;
    expect(await reloadGiftCardAction(form({ giftCardId: card.id, amount: "5", actorPassword: PASSWORD }))).toEqual({ ok: true });
    expect((await readGiftCardLedger(store.org)).cards[0]).toMatchObject({ balance: 30, history: [{ type: "reload" }, { type: "activation" }] });
    expect(await disableGiftCardAction(card.id, PASSWORD)).toEqual({ success: true });
    expect((await readGiftCardLedger(store.org)).totals).toEqual({ cards: 2, active: 1, outstanding: 40 });
  });

  it("finds a card by name, whole code or ending, but not by part of a code", async () => {
    await activateGiftCardAction(form({ code: "ABCD-EFGH-9876", amount: "10", customerId: store.customer, actorPassword: PASSWORD }));
    const found = async (q: string) => (await readGiftCardLedger(store.org, q)).matching;
    expect(await found("maria s")).toBe(1);
    expect(await found("abcd-efgh-9876")).toBe(1);
    expect(await found(" 9876 ")).toBe(1);
    expect(await found("H-9876")).toBe(0);
    expect(await found("ABCD")).toBe(0);
    expect(await found("%")).toBe(0);
  });
});

describe("the store credit history", () => {
  it("shows credit given by hand and from a cancelled layaway", async () => {
    const give = (amount: string, actorPassword = PASSWORD) =>
      issueStoreCreditAction(form({ customerId: store.customer, amount, reason: "Goodwill", actorPassword }));
    expect(await give("15", "wrong")).toEqual({ ok: false, error: "Your password is incorrect." });
    expect(await give("6000")).toEqual({ ok: false, error: "Amount exceeds maximum of $5000" });
    expect(await give("15")).toEqual({ ok: true });
    const pant = await addItem(db, store, { price: 50, onHand: 5 });
    const started = await startLayawayAction({ cart: withCustomer(cartOf(store, [pant])), deposit: 20, tenderType: "cash" });
    if (!started.ok) throw new Error(started.error);
    expect(await cancelLayawayAction(started.layawayId, "Changed mind", "refund_store_credit", PASSWORD)).toEqual({ ok: true });
    await db.query(`UPDATE customers SET store_credit_balance = store_credit_balance - 5 WHERE id = $1`, [store.customer]);
    await db.query(
      `INSERT INTO store_credit_ledger (organization_id, customer_id, transaction_type, amount, balance_after, employee_id, reason)
       VALUES ($1, $2, 'redemption', -5, 30, $3, 'Checkout redemption')`, [store.org, store.customer, store.cashier]);

    const ledger = await readStoreCreditLedger(store.org);
    expect(ledger.totals).toEqual({ outstanding: 30, customersWithCredit: 1, added: 35, used: 5 });
    expect(ledger.issuedBy).toEqual([{ employeeName: "Morgan", count: 1, total: 15 }]);
    expect(ledger).toMatchObject({ accountCount: 1, accounts: [{ customerName: "Maria Santos", balance: 30, history: [
      { type: "redemption", amount: -5, employeeName: "Casey" },
      { type: "refund", amount: 20, employeeName: "Morgan" },
      { type: "issuance", amount: 15, reason: "Goodwill", employeeName: "Morgan" },
    ] }] });
    const other = await createRegisterStore(db);
    expect(await readStoreCreditLedger(other.org)).toMatchObject({ accounts: [], accountCount: 0, totals: { outstanding: 0 }, issuedBy: [] });
  });
});

describe("the hours worked", () => {
  it("come from the register's time clock, once per clock-in", async () => {
    expect(await clockStateAction()).toBe("clocked_out");
    expect(await clockAction("clock_out")).toEqual({ ok: false, error: "You're not clocked in." });
    const taps = await Promise.all([clockAction("clock_in"), clockAction("clock_in")]);
    expect(taps.filter((t) => t.ok)).toHaveLength(1);
    expect(await clockStateAction()).toBe("clocked_in");
    await db.query(`UPDATE time_clock_entries SET created_at = created_at - interval '3 hours' WHERE organization_id = $1`, [store.org]);
    expect((await readWorkedTime(store.org, "UTC")).shifts).toMatchObject([{ employeeName: "Casey", storeName: "Test store", region: "CA", state: "working" }]);

    expect(await clockAction("clock_out")).toEqual({ ok: true });
    const { shifts, since, today } = await readWorkedTime(store.org, "UTC");
    expect(shifts).toMatchObject([{ state: "finished" }]);
    expect(shifts[0].workedMs / 3600_000).toBeCloseTo(3, 1);
    expect(new Date(`${since}T00:00:00Z`).getUTCDay()).toBe(1);
    expect(since < today).toBe(true);
    const other = await createRegisterStore(db);
    expect((await readWorkedTime(other.org, "UTC")).shifts).toEqual([]);
  });
});

describe("scheduled discounts", () => {
  const everyDay = { type: "weekly" as const, days: [0, 1, 2, 3, 4, 5, 6], from: "00:00", to: "23:59" };
  const input = (over: Partial<ScheduledDiscountInput> = {}): ScheduledDiscountInput => ({
    name: "Uniform week", mode: "percent", value: 20, scope: "all", categoryId: null, productIds: [], schedule: everyDay, isActive: true, ...over,
  });
  const save = async (over: Partial<ScheduledDiscountInput> = {}, replaces: string | null = null) => {
    expect(await saveScheduledDiscountAction(input(over), replaces, PASSWORD)).toEqual({ ok: true });
    return (await readScheduledDiscounts(store.org))[0];
  };
  /** What a register with a wrong copy could send. */
  const claimed = (scheduledId: string): LineDiscount => ({ mode: "percent", value: 95, reason: "x", scheduledId });
  const sale = async (lineDiscount: LineDiscount, over: Partial<Cart> = {}) => {
    const pant = await addItem(db, store, { price: 100, onHand: 9 });
    return { ...cartOf(store, [{ ...pant, quantity: 3, lineDiscount }]), ...over };
  };

  it("keeps what was saved, asks for the password, and explains mistakes", async () => {
    const saved = await save({ schedule: { type: "weekly", days: [5, 1], from: "09:30", to: "17:00" }, scope: "category", categoryId: store.category });
    expect(saved).toMatchObject({
      name: "Uniform week", mode: "percent", value: 20, scope: "category", categoryId: store.category, isActive: true,
      schedule: { type: "weekly", days: [1, 5], from: "09:30", to: "17:00" },
    });
    const dates = { type: "dates" as const, from: "2027-01-02", to: "2027-01-09" };
    expect(await save({ mode: "fixed", value: 2.5, schedule: dates }, saved.id)).toMatchObject({ mode: "fixed", value: 2.5, schedule: dates });
    expect(await readScheduledDiscounts(store.org)).toHaveLength(1);
    expect(await saveScheduledDiscountAction(input(), saved.id, PASSWORD)).toMatchObject({ ok: false, error: expect.stringMatching(/Someone else changed/) });

    const wrong = async (over: Partial<ScheduledDiscountInput>, password = PASSWORD) => {
      const result = await saveScheduledDiscountAction(input(over), null, password);
      return result.ok ? null : result.error;
    };
    expect(await wrong({ value: 120 })).toBe("A percentage can't be more than 100.");
    expect(await wrong({ schedule: { ...everyDay, from: "18:00", to: "09:00" } })).toBe("The end time must be after the start time.");
    expect(await wrong({ schedule: { ...everyDay, days: [] } })).toBe("Choose at least one day.");
    expect(await wrong({ scope: "products" })).toBe("Choose at least one product.");
    expect(await wrong({ scope: "category", categoryId: randomUUID() })).toBe("That category was not found.");
    expect(await wrong({}, "nope")).toBe("Your password is incorrect.");
    expect(await readScheduledDiscounts(store.org)).toHaveLength(1);
  });

  it("is only for owners and managers", async () => {
    await db.query(`UPDATE employees SET role_key = 'inventory_clerk' WHERE id = $1`, [store.manager]);
    await expect(saveScheduledDiscountAction(input(), null, PASSWORD)).rejects.toMatchObject({ digest: expect.stringContaining("Unauthorized") });
    expect(await readScheduledDiscounts(store.org)).toEqual([]);
  });

  it("charges the saved terms, without a manager", async () => {
    const { id } = await save();
    // 20% of $300 is over the manager limit for discounts given by hand.
    const result = await checkoutAction(await sale(claimed(id)), [{ type: "cash", amount: 240 }]);
    expect(result).toMatchObject({ grandTotal: 240 });
    const row = await one(`SELECT discount_total, cart_snapshot FROM transactions WHERE id = $1`, [result.transactionId]);
    expect(Number(row.discount_total)).toBe(60);
    expect(row.cart_snapshot.items[0].lineDiscount).toEqual({ mode: "percent", value: 20, reason: "Uniform week", scheduledId: id });

    const dollars = await save({ mode: "fixed", value: 7, name: "Seven off" });
    expect(await checkoutAction(await sale(claimed(dollars.id)), [{ type: "cash", amount: 279 }])).toMatchObject({ grandTotal: 279 });
  });

  it("goes on a layaway the same way", async () => {
    const { id } = await save();
    const started = await startLayawayAction({ cart: withCustomer(await sale(claimed(id))), deposit: 40, tenderType: "cash" });
    expect(started).toMatchObject({ ok: true, grandTotal: 240, balanceDue: 200 });
  });

  it("refuses one that is off, over, for other items or from another company", async () => {
    const pay = (cart: Cart) => refusal(checkoutAction(cart, [{ type: "cash", amount: 300 }]));
    const paused = await save({ isActive: false });
    expect(await pay(await sale(claimed(paused.id)))).toMatch(/isn't running now/);
    const over = await save({ schedule: { type: "dates", from: "2026-01-01", to: "2026-01-02" } });
    expect(await pay(await sale(claimed(over.id)))).toMatch(/isn't running now/);
    const other = await addItem(db, store, { price: 5 });
    const { product_id } = await one(`SELECT product_id FROM product_variants WHERE id = $1`, [other.productVariantId]);
    const elsewhere = await save({ scope: "products", productIds: [product_id] });
    expect(await pay(await sale(claimed(elsewhere.id)))).toMatch(/isn't running now/);
    const mine = store;
    const theirs = (store = await newStore(), await save());
    store = mine;
    jar["bupos_r"] = mine.authSession;
    expect(await pay(await sale(claimed(theirs.id)))).toMatch(/can't be used/);
    expect(await pay(await sale(claimed("1 OR 1=1")))).toMatch(/isn't valid/);
  });

  it("honors a sale rung up before the discount changed, and not one rung up after", async () => {
    const { id } = await save();
    const before = await sale(claimed(id), { updatedAt: new Date(Date.now() - 3600_000).toISOString() });
    const after = await sale(claimed(id));
    expect(await setScheduledDiscountActiveAction(id, false)).toEqual({ ok: true });
    await db.query(`UPDATE scheduled_discounts SET retired_at = now() - interval '30 minutes' WHERE id = $1`, [id]);
    expect(await checkoutAction(before, [{ type: "cash", amount: 240 }])).toMatchObject({ grandTotal: 240 });
    expect(await refusal(checkoutAction(after, [{ type: "cash", amount: 240 }]))).toMatch(/isn't running now/);
  });

  it("turns off, on again with a password, and deletes", async () => {
    const first = await save();
    await setScheduledDiscountActiveAction(first.id, false);
    const [off] = await readScheduledDiscounts(store.org);
    expect(off).toMatchObject({ ...first, id: off.id, isActive: false });
    expect(await setScheduledDiscountActiveAction(off.id, true)).toMatchObject({ ok: false });
    expect(await setScheduledDiscountActiveAction(off.id, true, PASSWORD)).toEqual({ ok: true });
    const [on] = await readScheduledDiscounts(store.org);
    expect(on.isActive).toBe(true);
    expect(await deleteScheduledDiscountAction(on.id)).toEqual({ ok: true });
    expect(await readScheduledDiscounts(store.org)).toEqual([]);
  });

  it("accepts today by the store's own date", async () => {
    await db.query(`UPDATE organizations SET timezone = 'Pacific/Kiritimati' WHERE id = $1`, [store.org]);
    const { date } = storeClock(Date.now(), "Pacific/Kiritimati");
    const { id } = await save({ schedule: { type: "dates", from: date, to: date } });
    expect(await checkoutAction(await sale(claimed(id)), [{ type: "cash", amount: 240 }])).toMatchObject({ grandTotal: 240 });
  });
});
