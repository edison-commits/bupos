/**
 * UX-1 P2.1 (card t_34560e00): the line-removal undo state machine.
 *
 * Contract (register consensus, DeepSeek + Codex): routine line removal is
 * REMOVE-THEN-UNDO, not ask-first. The confirm modal survives ONLY for
 * void-all-sale. The undo affordance is a strip under the cart
 * (`Removed 2 × Classic Crew Tee — Undo`) whose lifetime is:
 *
 *   - REPLACED by the next removal (the strip always shows the MOST RECENT
 *     removal — an older strip would lie about what Undo restores);
 *   - CLEARED when the sale moves to payment (the payment pad owns the
 *     screen; a stale strip behind a modal invites a blind tap);
 *   - EXPIRED 6s after the removal it names (idle expiry — the cashier has
 *     moved on; a strip that restores a line minutes later desyncs the
 *     cashier's mental cart).
 *
 * The card's "whichever LONGER" phrasing is resolved as this document's
 * final rule: the strip shows the most recent removal and lives until the
 * FIRST of {replacement, payment, 6s idle}. Rationale: a replacement strip
 * carries strictly fresher information, and payment removes the strip from
 * view entirely — both make the older entry un-actionable, so extending its
 * life past them would only invite restoring a line the cashier believes is
 * long gone.
 *
 * Restoration is EXACT: the captured `CartLineItem` is reinserted at its
 * original index with the same id, quantity, modifiers and discounts — undo
 * after a discount must bring the discount back.
 *
 * Pure module (no React, no clock reads) so the state machine is unit-testable
 * in isolation; the hook owns `Date.now()` and React state.
 */
import type { Cart, CartLineItem } from './types';

/** Idle expiry for a live undo entry (ms). */
export const UNDO_IDLE_MS = 6_000;

export interface UndoEntry {
  /** The EXACT line object removed (same id/qty/modifiers/discounts). */
  line: CartLineItem;
  /** Its index in `cart.items` at removal time. */
  index: number;
  /** Epoch ms of the removal (drives the idle expiry). */
  removedAt: number;
}

export interface UndoState {
  entry: UndoEntry | null;
}

export const initialUndoState: UndoState = { entry: null };

export interface UndoRemoval {
  /** The cart with the line removed (unchanged when lineId is unknown). */
  cart: Cart;
  /** The next undo state (previous entry replaced / refreshed). */
  undo: UndoState;
  /** The removed line, for the `Removed n × name` copy — null if unknown id. */
  removed: CartLineItem | null;
}

/** Remove a line and arm (or replace) the undo entry. */
export function removeLineWithUndo(
  cart: Cart,
  undo: UndoState,
  lineId: string,
  now: number,
): UndoRemoval {
  const index = cart.items.findIndex((i) => i.id === lineId);
  if (index === -1) return { cart, undo, removed: null };
  const removed = cart.items[index];
  return {
    cart: {
      ...cart,
      items: cart.items.filter((i) => i.id !== lineId),
      updatedAt: new Date(now).toISOString(),
    },
    undo: { entry: { line: removed, index, removedAt: now } },
    removed,
  };
}

/** Undo the live entry: reinsert EXACTLY the captured line at its index. */
export function applyUndo(cart: Cart, undo: UndoState, now: number): { cart: Cart; undo: UndoState } {
  const entry = liveUndo(undo, now);
  if (!entry) return { cart, undo: { entry: null } };
  const items = [...cart.items];
  items.splice(Math.min(entry.index, items.length), 0, entry.line);
  return {
    cart: { ...cart, items, updatedAt: new Date(now).toISOString() },
    undo: { entry: null },
  };
}

/** The entry, if it is within its 6s idle window. */
export function liveUndo(undo: UndoState, now: number): UndoEntry | null {
  const { entry } = undo;
  if (!entry) return null;
  return now - entry.removedAt <= UNDO_IDLE_MS ? entry : null;
}

/** Clear on payment / void / new sale — no condition, idempotent. */
export function clearUndo(): UndoState {
  return { entry: null };
}

/** Strip copy: `Removed 2 × Classic Crew Tee`. */
export function undoLabel(entry: UndoEntry): string {
  return `Removed ${entry.line.quantity} \u00D7 ${entry.line.productName}`;
}
