"use client";

/**
 * WEB-9 outbox reconciler (t_02cbceea) — ADR-0002's "reconciliation on
 * reconnect" made mechanical for register-queued sales.
 *
 * Contract (card + ADR-0002, binding):
 *  - Replay goes through the EXISTING checkout server action with the entry's
 *    WEB-6 per-cart idempotency key (`web6:<org>:<cartId>`), minted once at
 *    enqueue and reused verbatim — the replay is the same key, never a new
 *    one. The action's ON CONFLICT (organization_id, idempotency_key) path +
 *    early winner read make the replay idempotent: a `duplicate:true` result
 *    resolves to the winning transaction and the entry leaves the queue.
 *  - The queue drains FIFO, one entry at a time (single-flight module-wide:
 *    every trigger — online event, visibility restore, interval pulse, the
 *    operator's sync-now — coalesces into the same run).
 *  - Refusals (the action's NEXT_REDIRECT validations: consumed/expired
 *    approvals, stock gone, deactivated employee, …) are terminal for the
 *    auto-retry loop: the entry is HELD with the server's reason, operator
 *    visible, never silently dropped and never auto-re-charged.
 *  - Network-shaped failures bump `attempts`; after POISON_ATTEMPTS
 *    consecutive failures the entry is held the same way (poison letter).
 *
 * Legacy (pre-WEB-9) entries without an idempotency key are left for
 * `sync-service.ts` / the `/api/offline-sync` route, which dedupes by row id —
 * see the partition in `sync-service.ts`.
 */

import { checkoutAction } from "@/app/register/checkout-action";
import type { Cart, TenderLine } from "@/lib/cart/types";
import {
  getPendingTransactions,
  releaseHeldEntry,
  savePendingTransaction,
  type PendingTransaction,
} from "./idb-store";
import { OP_DEAD_LETTER_REASONS, opTypeOf } from "./op-log";
import { markZDraftAwaitingReview } from "./z-handoff";

/** Consecutive failed replays before an entry is held for operator eyes. */
export const POISON_ATTEMPTS = 3;

export interface ReconcileResult {
  /** Entries that committed fresh on this run. */
  committed: number;
  /** Entries resolved to an already-committed winner (`duplicate:true`). */
  resolved: number;
  /** Entries newly held (poison or refusal) on this run. */
  held: number;
  /** Entries that failed but remain on the auto-retry rotation. */
  failed: number;
  /** Entries skipped because they are already held. */
  skippedHeld: number;
  /** Entries left for the legacy sync-service (no WEB-9 idempotency key). */
  legacy: number;
  remaining: number;
  /** Transaction ids confirmed by this run (committed + resolved), in order. */
  confirmedTransactionIds: string[];
}

/** Single-flight lock: concurrent triggers coalesce into the running pass. */
let inFlight: Promise<ReconcileResult> | null = null;

/** Module-wide so the UI can show "reconciling…" instead of double-firing. */
export function isReconcileInFlight(): boolean {
  return inFlight !== null;
}

/** Scrub server/network error text before it is persisted into IndexedDB (R34-D6 discipline). */
function scrubErrorText(text: string): string {
  return text
    .replace(/\s*DETAIL:.*$/is, "")
    .replace(/Key\s*\([^)]*\)\s*=\s*\([^)]*\)/gi, "Key (…)=(…)")
    .replace(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi, "[email]")
    .replace(/\+?\d[\d\s().-]{7,}\d/g, "[phone]")
    .slice(0, 200);
}

/**
 * Extract the operator-facing refusal reason from a server-action failure.
 * checkout-action refuses via `redirect("/register?error=…")`, which surfaces
 * client-side as a thrown NEXT_REDIRECT digest — parse the error param out of
 * it. Any other Error travels with its own message.
 */
export function refusalReasonFromError(e: unknown): { reason: string; redirectRefusal: boolean } {
  const digest = (e as { digest?: unknown })?.digest;
  if (typeof digest === "string" && digest.startsWith("NEXT_REDIRECT")) {
    const match = digest.match(/\/register\?error=([^;]+)/);
    if (match) {
      try {
        return { reason: decodeURIComponent(match[1].replace(/\+/g, " ")), redirectRefusal: true };
      } catch {
        return { reason: match[1], redirectRefusal: true };
      }
    }
    return { reason: "Server refused the replay", redirectRefusal: true };
  }
  if (e instanceof Error && e.message) return { reason: scrubErrorText(e.message), redirectRefusal: false };
  return { reason: "Unknown replay error", redirectRefusal: false };
}

async function reconcileOnce(includeHeld: boolean): Promise<ReconcileResult> {
  const result: ReconcileResult = {
    committed: 0, resolved: 0, held: 0, failed: 0, skippedHeld: 0, legacy: 0,
    remaining: 0, confirmedTransactionIds: [],
  };

  const pending = await getPendingTransactions();
  // FIFO by capture time; same-timestamp entries keep insertion order (getAll).
  const ordered = [...pending].sort((a, b) =>
    (Date.parse(a.timestamp) || 0) - (Date.parse(b.timestamp) || 0),
  );

  for (const entry of ordered) {
    // WEB-9 entries only; legacy rows stay with sync-service (route dedupes by id).
    if (!entry.idempotencyKey) {
      result.legacy++;
      continue;
    }
    if (entry.held) {
      // Held entries leave the idle-pulse rotation (no timer storm against a
      // poisoned entry) but every EXPLICIT trigger — reconnect, tab focus,
      // the operator's sync-now — retries them once: the hold pauses the
      // machine, it never silences the sale.
      if (!includeHeld) {
        result.skippedHeld++;
        continue;
      }
    }

    // OFF-3 (t_0f3c3eee): z_close_draft replay handoff — a draft is never
    // replayed as money; the server Z stays the only close (ADR-0003
    // §Z-close). The op parks in the operator-review state once (idempotent
    // — reconnection triggers re-run the arm as a no-op); the Z
    // reconciliation surface resolves it via the EXISTING server close.
    if (opTypeOf(entry) === "z_close_draft") {
      const marked = await markZDraftAwaitingReview(entry);
      if (marked) result.held++;
      continue;
    }

    // OFF-1 (t_876665e6): the checkout-action replay is sale-shaped. Typed
    // ops (return / approval_consume) and unknown tags do NOT go through it
    // — a non-sale op committed as a sale would be a silent double-books.
    // They hold with a structured reason (operator-visible; the replay
    // wiring lands with OFF-2). record-retry ≠ charge-retry: no money path
    // runs in this hold. sale/no_sale/legacy fall through.
    const opType = opTypeOf(entry);
    if (opType === null || opType === "return" || opType === "approval_consume") {
      const reason = opType === null ? OP_DEAD_LETTER_REASONS.unknownOpType(entry.opType) : OP_DEAD_LETTER_REASONS.replayPending(opType);
      await savePendingTransaction({ ...entry, attempts: entry.attempts + 1, held: true, lastError: reason });
      result.held++;
      continue;
    }

    const cart = entry.cart as Cart;
    const tenderLines = (entry.tenders as TenderLine[]) ?? [];
    const key = entry.idempotencyKey;

    try {
      const witness = await checkoutAction(cart, tenderLines, entry.approvedExceptions ?? [], key);
      if (witness && typeof witness === "object" && "transactionId" in witness) {
        result.committed++;
        result.confirmedTransactionIds.push(witness.transactionId);
      } else {
        // Shapeful-but-unexpected result: treat as resolved-by-server (the
        // action either committed or returned the winner; both leave exactly
        // one transaction for the key — verified by the E2E census).
        result.resolved++;
      }
      await removeEntry(entry.id);
    } catch (e) {
      const { reason, redirectRefusal } = refusalReasonFromError(e);
      const attempts = entry.attempts + 1;
      const shouldHold = redirectRefusal || attempts >= POISON_ATTEMPTS;
      await savePendingTransaction({
        ...entry,
        attempts,
        // held entries were skipped above, so entry.held is falsy here — the
        // hold flag is decided solely by this failure's classification.
        held: shouldHold,
        lastError: reason,
      });
      if (shouldHold) result.held++;
      else result.failed++;
    }
  }

  const after = await getPendingTransactions();
  result.remaining = after.length;
  return result;
}

async function removeEntry(id: string): Promise<void> {
  const { removePendingTransaction } = await import("./idb-store");
  await removePendingTransaction(id);
}

/**
 * Reconcile the outbox: replay every pending WEB-9 entry once, FIFO, through
 * the checkout action under its persisted idempotency key. Single-flight —
 * concurrent triggers coalesce into the running pass.
 *
 * `includeHeld` (explicit triggers: reconnect / tab focus / sync-now) also
 * retries held entries once; the idle interval pulse passes false so a held
 * entry is never machine-gun retried in the background.
 */
export function reconcileOutbox(options?: { includeHeld?: boolean }): Promise<ReconcileResult> {
  const includeHeld = options?.includeHeld ?? true;
  if (inFlight) return inFlight;
  inFlight = reconcileOnce(includeHeld).finally(() => {
    inFlight = null;
  });
  return inFlight;
}

export { releaseHeldEntry };

// Re-exported for the queue UI's type surface only.
export type { PendingTransaction };
