"use client";

/**
 * WEB-9 (t_02cbceea): React surface over the outbox reconciler.
 *
 * Triggers (ADR-0002 reconciliation, as pinned by the card):
 *  - `online` event            → explicit reconcile (held entries retried once)
 *  - visibility → visible      → explicit reconcile (same)
 *  - idle pulse (20 s)         → reconcile WITHOUT held entries (no timer
 *                                storm against a poison-held sale)
 *  - operator "sync now"       → explicit reconcile
 *
 * Every trigger coalesces through the reconciler's single-flight lock, so
 * mounting this hook once per register is enough no matter how many
 * components observe the queue.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { getPendingTransactions, OUTBOX_CHANGED_EVENT, type PendingTransaction } from "./idb-store";
import { POISON_ATTEMPTS, reconcileOutbox, type ReconcileResult } from "./outbox-reconciler";

/** Idle pulse cadence. Slow, pending-gated in the reconciler, single-flight. */
const PULSE_MS = 20_000;

export function useOutbox() {
  const [entries, setEntries] = useState<PendingTransaction[]>([]);
  const [lastResult, setLastResult] = useState<ReconcileResult | null>(null);
  const [reconciling, setReconciling] = useState(false);
  const mountedRef = useRef(true);

    const refresh = useCallback(async () => {
    try {
      const all = await getPendingTransactions();
      if (mountedRef.current) setEntries(all);
    } catch {
      // IDB unavailable (degraded storage): the panel shows zero rather than
      // lying; the probe banner carries the real storage state.
    }
  }, []);

  const run = useCallback(async (includeHeld: boolean) => {
    setReconciling(true);
    try {
      const res = await reconcileOutbox({ includeHeld });
      if (mountedRef.current) setLastResult(res);
    } catch {
      // A thrown reconcile is bookkeeping failure, not a sale lost — the
      // entries and their attempts live in IndexedDB; next trigger retries.
    } finally {
      if (mountedRef.current) setReconciling(false);
      await refresh();
    }
  }, [refresh]);

  useEffect(() => {
    mountedRef.current = true;
    const onOnline = () => { void run(true); };
    const onVisible = () => {
      if (typeof document !== "undefined" && document.visibilityState === "visible") void run(true);
    };
    window.addEventListener("online", onOnline);
    document.addEventListener("visibilitychange", onVisible);
    // WEB-9: idb-store fires OUTBOX_CHANGED_EVENT on every durable queue
    // mutation (enqueue / drain-delete / hold-release / purge) — the panel
    // reflects the queue the moment it changes, not one pulse later.
    const onMutated = () => { void refresh(); };
    window.addEventListener(OUTBOX_CHANGED_EVENT, onMutated);
    void refresh();
    const pulse = window.setInterval(() => { void run(false); }, PULSE_MS);
    return () => {
      mountedRef.current = false;
      window.removeEventListener("online", onOnline);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener(OUTBOX_CHANGED_EVENT, onMutated);
      window.clearInterval(pulse);
    };
  }, [run, refresh]);

  const syncNow = useCallback(() => run(true), [run]);

  return { entries, lastResult, reconciling, refresh, syncNow, poisonAttempts: POISON_ATTEMPTS };
}
