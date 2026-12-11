/**
 * UX-1 P2.1 (card t_34560e00): the line-removal undo state machine.
 * Pure-module tests over src/lib/cart/undo.ts — rapid remove/undo/remove
 * chains, payment-while-live, idle expiry, exact restore (qty + discounts).
 */
import { describe, expect, expectTypeOf, it } from "vitest";

import {
  UNDO_IDLE_MS,
  applyUndo,
  clearUndo,
  initialUndoState,
  liveUndo,
  removeLineWithUndo,
  undoLabel,
} from "@/lib/cart/undo";
import { addItem, setLineDiscount } from "@/lib/cart/cart";
import { createCart } from "@/lib/cart/cart";
import type { Cart, CartLineItem } from "@/lib/cart/types";

function cartWithTwoLines(): { cart: Cart; a: CartLineItem; b: CartLineItem } {
  let cart = createCart("sess", "emp", "loc");
  cart = addItem(cart, {
    productVariantId: "v-a",
    productName: "Classic Crew Tee",
    variantName: "M / Navy",
    sku: "TEE-M-NVY",
    unitPrice: 19.5,
    quantity: 2,
    modifierIds: [],
    modifierTotal: 0,
  });
  const a = cart.items[0];
  cart = setLineDiscount(cart, a.id, { mode: "fixed", value: 2 });
    cart = addItem(cart, {
    productVariantId: "v-b",
    productName:Beanie() ,
    variantName: "One size",
    sku: "BEANIE",
    unitPrice: 12,
    quantity: 1,
    modifierIds: [],
    modifierTotal: 0,
  });
  const b = cart.items[1];
  return { cart, a, b };
}
function Beanie(): string { return "Beanie"; }

describe("UX-1 undo state machine", () => {
  it("remove captures the EXACT line + index; undo restores qty and discount", () => {
    const t0 = 1_000_000;
    const { cart, a } = cartWithTwoLines();
    const discounted = cart.items.find((i) => i.id === a.id)!;
    expect(discounted.lineDiscount).toBeDefined();

    const r = removeLineWithUndo(cart, initialUndoState, a.id, t0);
    expect(r.removed?.id).toBe(a.id);
    expect(r.cart.items.length).toBe(1);
    expect(r.undo.entry?.line).toEqual(discounted);
    expect(r.undo.entry?.index).toBe(0);

    const u = applyUndo(r.cart, r.undo, t0 + 100);
    expect(u.cart.items.length).toBe(2);
    expect(u.cart.items[0]).toEqual(discounted); // same id, qty 2, discount intact
    expect(u.undo.entry).toBeNull();
  });

  it("rapid remove-undo-remove: each removal replaces the entry; final undo restores the LAST removal", () => {
    const t0 = 1_000_000;
    let cart: ReturnType<typeof cartWithTwoLines>['cart'];
    const { cart: c0, a, b } = cartWithTwoLines();
    cart = c0;
    let undo = initialUndoState;

    let r = removeLineWithUndo(cart, undo, a.id, t0);
    cart = r.cart; undo = r.undo;

    const u1 = applyUndo(cart, undo, t0 + 50);
    cart = u1.cart; undo = u1.undo;
    expect(cart.items.length).toBe(2);

    r = removeLineWithUndo(cart, undo, b.id, t0 + 100);
    cart = r.cart; undo = r.undo;
    expect(undo.entry?.line.id).toBe(b.id); // replaced, not merged

    const u2 = applyUndo(cart, undo, t0 + 150);
    expect(u2.cart.items.map((i) => i.id)).toEqual([a.id, b.id]);
    expect(u2.undo.entry).toBeNull();
  });

  it("removal inside the idle window replaces the entry (no double restore)", () => {
    const t0 = 1_000_000;
    let cart: ReturnType<typeof cartWithTwoLines>['cart'];
    const { cart: c0, a, b } = cartWithTwoLines();
    cart = c0;
    let undo = initialUndoState;
    const r1 = removeLineWithUndo(cart, undo, a.id, t0);
    cart = r1.cart; undo = r1.undo;
    const r2 = removeLineWithUndo(cart, undo, b.id, t0 + 1000);
    cart = r2.cart; undo = r2.undo;
    expect(cart.items.length).toBe(0);
    // one undo restores ONLY the most recent removal
    const u = applyUndo(cart, undo, t0 + 2000);
    expect(u.cart.items.map((i) => i.id)).toEqual([b.id]);
    const u2 = applyUndo(u.cart, u.undo, t0 + 2100);
    expect(u2.cart.items.length).toBe(1);
  });

  it("payment-while-live: clearUndo drops the entry; applyUndo after is a no-op", () => {
    const t0 = 1_000_000;
    const { cart, a } = cartWithTwoLines();
    const remainingId = cart.items.find((i) => i.id !== a.id)!.id;
    const r = removeLineWithUndo(cart, initialUndoState, a.id, t0);
    const paid = clearUndo();
    expect(liveUndo(paid, t0 + 10)).toBeNull();
    const u = applyUndo(r.cart, paid, t0 + 10);
    expect(u.cart.items.map((i) => i.id)).toEqual([remainingId]); // nothing restored
  });

  it("idle expiry: live inside 6s, dead at the boundary+", () => {
    const t0 = 1_000_000;
    const { cart, a } = cartWithTwoLines();
    const r = removeLineWithUndo(cart, initialUndoState, a.id, t0);
    expect(UNDO_IDLE_MS).toBe(6000);
    expect(liveUndo(r.undo, t0 + UNDO_IDLE_MS)?.line.id).toBe(a.id);
    expect(liveUndo(r.undo, t0 + UNDO_IDLE_MS + 1)).toBeNull();
    const u = applyUndo(r.cart, r.undo, t0 + UNDO_IDLE_MS + 1);
    expect(u.cart.items.length).toBe(1); // expired: no restore
  });

  it("unknown line id: removal is a no-op that leaves undo untouched", () => {
    const t0 = 1_000_000;
    const { cart } = cartWithTwoLines();
    const r = removeLineWithUndo(cart, initialUndoState, "nope", t0);
    expect(r.cart).toBe(cart);
    expect(r.removed).toBeNull();
    expect(r.undo).toBe(initialUndoState);
  });

  it("undo reinserts at the ORIGINAL index even after other lines moved", () => {
    const t0 = 1_000_000;
    let cart: ReturnType<typeof cartWithTwoLines>['cart'];
    const { cart: c0, a, b } = cartWithTwoLines();
    cart = c0;
    let undo = initialUndoState;
    const r = removeLineWithUndo(cart, undo, a.id, t0); // a was index 0
    cart = r.cart; undo = r.undo;
    // cart now [b]; undo must put a back at 0, not append
    const u = applyUndo(cart, undo, t0 + 100);
    expect(u.cart.items[0].id).toBe(a.id);
    expect(u.cart.items[1].id).toBe(b.id);
  });

  it("strip copy names qty and product", () => {
    const t0 = 1_000_000;
    const { cart, a } = cartWithTwoLines();
    const r = removeLineWithUndo(cart, initialUndoState, a.id, t0);
    expect(undoLabel(r.undo.entry!)).toBe("Removed 2 \u00D7 Classic Crew Tee");
  });

  it("types: entry carries the full line", () => {
    expectTypeOf(initialUndoState.entry).toEqualTypeOf<UndoEntryish | null>();
  });
});

type UndoEntryish = { line: CartLineItem; index: number; removedAt: number };
