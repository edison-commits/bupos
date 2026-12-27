/**
 * The back office side of layaways and gift cards.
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
import { sellGiftCardAction } from "@/app/register/gift-card-sale-action";
import { startLayawayAction } from "@/app/register/layaway-action";
import { readGiftCardLedger, readLayawayLedger } from "@/lib/admin/customer-ledgers";
import { hashSecret } from "@/lib/auth/crypto";
import type { Cart } from "@/lib/cart/types";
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
