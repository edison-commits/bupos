"use client";

import {
  getPendingTransactions,
  removePendingTransaction,
  savePendingTransaction,
  type PendingTransaction,
} from "./idb-store";
import { OP_DEAD_LETTER_REASONS, opTypeOf, serializeOpForReplay, type OpType } from "./op-log";
import { markZDraftAwaitingReview } from "./z-handoff";
import { replayTypedOp } from "./typed-replay";

const MAX_RETRY_ATTEMPTS = 10;
const BASE_DELAY_MS = 1000;
const MAX_DELAY_MS = 60_000;

function backoffDelay(attempt: number): number {
  const exponential = Math.min(BASE_DELAY_MS * 2 ** attempt, MAX_DELAY_MS);
  const jitter = exponential * 0.5 * Math.random();
  return exponential + jitter;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Attempt to sync all pending offline transactions to the server.
 * Uses exponential backoff between retries and skips transactions
 * that have exceeded MAX_RETRY_ATTEMPTS.
 */
/** Return transactions that have permanently failed (exceeded max retries). */
export async function getDeadLetterTransactions(): Promise<PendingTransaction[]> {
  const pending = await getPendingTransactions();
  return pending.filter((txn) => txn.attempts >= MAX_RETRY_ATTEMPTS);
}

export async function syncPendingTransactions(): Promise<{
  synced: number;
  failed: number;
  skipped: number;
  remaining: number;
  deadLetters: PendingTransaction[];
}> {
  const pending = await getPendingTransactions();
  if (pending.length === 0) return { synced: 0, failed: 0, skipped: 0, remaining: 0, deadLetters: [] };

  let synced = 0;
  let failed = 0;
  let skipped = 0;
  const deadLetters: PendingTransaction[] = [];

  // Separate out dead letters up front. WEB-9 (t_02cbceea): entries carrying a
  // WEB-9 idempotency key belong to the register's outbox reconciler
  // (outbox-reconciler.ts, replay via the checkout action) — the legacy route
  // path here skips them so one queue is never driven by two engines. The
  // reconciler's single-flight lock coalesces its own triggers.
  const active: PendingTransaction[] = [];
  for (const txn of pending) {
    if (txn.idempotencyKey) {
      skipped++;
      continue;
    }
    if (txn.attempts >= MAX_RETRY_ATTEMPTS) {
      skipped++;
      deadLetters.push(txn);
    } else {
      active.push(txn);
    }
  }

  /**
   * OFF-1 (t_876665e6): typed dispatch. One queue, one engine per entry shape
   * — the op discriminant picks the branch, it never changes the entry.
     *
     *   sale / no_sale        → the legacy route replay below (byte-identical
     *                           body — the online/bypass contract, ADR-0003
     *                           acceptance 4, is untouched);
     *   return /              → OFF-1 stub continues (serializes cleanly
     *   approval_consume        against the route contract; the replay wiring
     *                           lands with OFF-2). Held with a structured
     *                           reason — operator visible, never a silent
     *                           sale-shaped commit of a non-sale op.
     *                           record-retry ≠ charge-retry: no money path
     *                           runs in a stub.
     *   z_close_draft         → OFF-3 real handoff: parks the draft in the
     *                           operator-review state (z-handoff.ts); the Z
     *                           reconciliation surface owns it from there —
     *                           the server Z stays the only close.
     *   unknown tag           → structured dead-letter; a shape the dispatch
     *                           does not understand is never coerced to sale.
   */
  const dispatchOpType = (txn: PendingTransaction): OpType | null => opTypeOf(txn);

  const holdWithReason = async (txn: PendingTransaction, reason: string): Promise<void> => {
    await savePendingTransaction({
      ...txn,
      attempts: MAX_RETRY_ATTEMPTS,
      held: true,
      lastError: reason,
    });
    failed++;
  };

  // R32-H9: serialize sync. Prior CONCURRENCY = 4 with Promise.all
  // could dispatch a VOID after its underlying SALE but see them
  // finish in either order (parallel fetch completions are not
  // ordered). Cross-transaction dependencies (void-of-sale, exchange-
  // of-sale) could then flip: the server sees the void arrive first,
  // rejects it (no matching sale yet), and dead-letters it, while
  // the sale commits successfully — leaving orphaned sale + lost
  // void. Serial sync preserves the client-side capture order. The
  // backlog-after-reconnect cost is acceptable because offline
  // sessions are bounded by shift length.
  const CONCURRENCY = 1;
  const syncOne = async (txn: PendingTransaction): Promise<void> => {
    if (txn.attempts > 0) {
      await sleep(backoffDelay(txn.attempts));
    }
    const opType = dispatchOpType(txn);
    if (opType === null) {
      await holdWithReason(txn, OP_DEAD_LETTER_REASONS.unknownOpType(txn.opType));
      return;
    }
    if (opType === "z_close_draft") {
      // OFF-3: the real handoff replaces the OFF-1 stub. A draft is not
      // replayed — the server Z stays the only close (ADR-0003 §Z-close);
      // the op parks in the operator-review state (idempotent, no attempt
      // churn) until the Z reconciliation surface resolves it.
      const marked = await markZDraftAwaitingReview(txn);
      if (marked) failed++;
      return;
    }
    if (opType !== "sale" && opType !== "no_sale") {
      // OFF-2 (t_c83bcb8d): return / approval_consume replay for granted —
      // the OFF-1 hold-stub is replaced by the shared typed-replay engine
      // (one POST to the route's typed branches; server revalidates all).
      // z_close_draft stays a structured hold until OFF-3 lands its replay.
      // record-retry ≠ charge-retry: the engine performs one attempt and
      // never re-drives money; committed/duplicate entries leave the queue,
      // structured refusals hold with the exact server reason.
      if (opType === "z_close_draft") {
        const serialized = serializeOpForReplay(txn);
        await holdWithReason(
          txn,
          serialized.ok
            ? OP_DEAD_LETTER_REASONS.replayPending(opType)
            : serialized.reason,
        );
        return;
      }
      const outcome = await replayTypedOp(txn);
      if (outcome.kind === "committed" || outcome.kind === "duplicate") {
        await removePendingTransaction(txn.id);
        synced++;
      } else if (outcome.kind === "held") {
        await holdWithReason(txn, outcome.reason);
      } else {
        await savePendingTransaction({
          ...txn,
          attempts: txn.attempts + 1,
          lastError: outcome.error,
        });
        failed++;
      }
      return;
    }
    try {
      const res = await fetch("/api/offline-sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: txn.id,
          cart: txn.cart,
          tenders: txn.tenders,
          approvedExceptions: txn.approvedExceptions,
          timestamp: txn.timestamp,
        }),
      });
      if (res.ok) {
        // OFF-2 (t_c83bcb8d): ack-time receipt cache (see outbox-reconciler).
        try {
          const { saveCachedReceipt } = await import("./idb-store");
          const totals = (txn.totals ?? {}) as { grandTotal?: unknown };
          const cartItems = (Array.isArray((txn.cart as { items?: unknown[] } | undefined)?.items)
            ? ((txn.cart as { items: Array<{ productVariantId?: string; bundleId?: string; productName?: string; variantName?: string; quantity?: number; unitPrice?: number; overridePrice?: number }> }).items)
            : []);
          void saveCachedReceipt({
            transactionId: txn.id,
            soldAt: txn.timestamp,
            total: typeof totals.grandTotal === "number" ? totals.grandTotal : 0,
            employeeName: txn.employeeName,
            lines: cartItems.map((i) => ({
              variantId: i.productVariantId,
              bundleId: i.bundleId,
              name: i.variantName ? `${i.productName ?? ""} — ${i.variantName}` : (i.productName ?? ""),
              quantity: Number(i.quantity) || 0,
              unitPrice: i.overridePrice ?? (Number(i.unitPrice) || 0),
            })),
          }).catch(() => undefined);
        } catch {
          // best-effort
        }
        await removePendingTransaction(txn.id);
        synced++;
      } else if (res.status === 403) {
        // R37-H4: terminal 403s — the server refuses this sync
        // permanently, NOT because of a transient race. Current cases:
        //   • R36-H4: offline cart's capture-time employee is deactivated
        //     → "A manager must manually re-enter this sale."
        //   • Cross-org / tampered register_session / missing employee.
        // Retrying won't help; bump `attempts` to MAX so the cart hits
        // the dead-letter branch immediately and the offline-status-bar
        // can surface the real error instead of ticking "failed — will
        // retry" forever.
        const body = await res.json().catch(() => ({ error: "Forbidden" }));
        await savePendingTransaction({
          ...txn,
          attempts: MAX_RETRY_ATTEMPTS,
          lastError: body.error ?? "Server refused this offline sale (permanent).",
        });
        failed++;
      } else if (res.status === 409) {
        // 409s are either TRANSIENT (approval consumed by another
        // cashier, insufficient inventory right now, insufficient
        // loyalty points) or TERMINAL (promo deactivated/expired after
        // the offline save — server sets `retriable: false`). Trust the
        // server's signal; default to retriable so a missing flag
        // doesn't silently dead-letter a cart that would succeed on
        // retry once the racing condition clears.
        const body = await res.json().catch(() => ({ error: "Conflict", retriable: true }));
        if (body.retriable === false) {
          await savePendingTransaction({
            ...txn,
            attempts: MAX_RETRY_ATTEMPTS,
            lastError: body.error ?? "Cart no longer valid",
          });
        } else {
          await savePendingTransaction({
            ...txn,
            attempts: txn.attempts + 1,
            lastError: body.error ?? "Conflict",
          });
        }
        failed++;
      } else {
        const errText = await res.text().catch(() => "Unknown error");
        // R34-D6: scrub the raw server body before persisting it into
        // IndexedDB. Upstream error bodies can embed PII (customer
        // email, sku, phone) when a pg error bubbles through. IDB
        // persists across sessions, so a dead-letter from Alice's
        // session sits in the same DB Bob can inspect via devtools.
        // Strip Postgres DETAIL/KEY fragments, quotes, and anything
        // that looks like an email or phone number.
        const scrubbed = errText
          .replace(/\s*DETAIL:.*$/is, "")
          .replace(/Key\s*\([^)]*\)\s*=\s*\([^)]*\)/gi, "Key (…)=(…)")
          .replace(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi, "[email]")
          .replace(/\+?\d[\d\s().-]{7,}\d/g, "[phone]");
        await savePendingTransaction({
          ...txn,
          attempts: txn.attempts + 1,
          lastError: scrubbed.slice(0, 200),
        });
        failed++;
      }
    } catch {
      await savePendingTransaction({
        ...txn,
        attempts: txn.attempts + 1,
        lastError: "Network error",
      });
      failed++;
    }
  };

  // Simple worker-pool pattern: each worker pulls the next txn off a shared queue.
  const queue = active.slice();
  const worker = async () => {
    while (queue.length > 0) {
      const txn = queue.shift();
      if (!txn) return;
      await syncOne(txn);
    }
  };
  const workers = Array.from({ length: Math.min(CONCURRENCY, active.length) }, worker);
  await Promise.all(workers);

  const remaining = pending.length - synced;
  return { synced, failed, skipped, remaining, deadLetters };
}
