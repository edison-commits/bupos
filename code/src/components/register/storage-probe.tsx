'use client';

/**
 * Register storage-honesty probe (WEB-4, card t_6c73cab6) — ADR-0002 rule 1
 * and rule 5 made mechanical: at session open the register asserts its
 * persistence state (IndexedDB database + object stores + version, the
 * `navigator.storage` persistence grant, and a quota estimate) and any
 * mismatch becomes an operator-visible degraded banner. A silently degraded
 * store is an open failure, never a quiet downgrade.
 *
 * Scope note (OFF-4, t_c2f4fd33): the constants are now IMPORTED from
 * `src/lib/offline/idb-store.ts` (DB name / version / store list / op-log
 * index) — the WEB-4-era mirrored copy could drift; the probe now asserts
 * against the very constants the store opens with. The upgrade path here
 * remains the canonical one — it creates exactly the stores `idb-store.ts`
 * would create on a fresh profile and never bumps the version; a database at
 * an unexpected shape is REPORTED, never recreated.
 */

import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
// Mirror lineage (OFF-3): v4 — day-projection substrate (`ackedOps` ack
// census, `zMeta` day-baseline side records). Constants are IMPORTED from
// idb-store.ts (OFF-4 single-source refactor) — the two schemas stay in
// lockstep because there is exactly one definition; an old register reading
// a newer store degrades loudly, never recreates (ADR-0002 rule 1).
import {
  DB_NAME as BP_IDB_NAME,
  DB_VERSION as BP_IDB_VERSION,
  IDB_STORES as BP_IDB_STORES,
  OP_LOG_INDEX as BP_OP_LOG_INDEX,
  readProjectionStamps,
  type ProjectionStampsView,
} from '@/lib/offline/idb-store';

/**
 * WEB-9 queue-substrate test (ADR-0002 "no durable queue => no offline
 * promises"). The outbox LIVES in IndexedDB, so the offline queue may promise
 * only when that substrate is verifiably intact: openable at the pinned
 * version with every store present (probe state degraded for any other
 * reason — persist-grant advisory, quota-estimate hiccup — stays banner-only:
 * lesson 1 records it, lesson 5 and the residual-risk row keep eviction a
 * watched banner + kiosk-image duty, and lesson 2's enqueue put remains the
 * actual durability boundary). `idle`/`checking` have no assertion yet and
 * count as not-ok: never promise durability without the assertion.
 */
export function outboxSubstrateOk(p: StorageProbeResult): boolean {
  if (p.idbVersion === null || p.idbVersion !== BP_IDB_VERSION) return false;
  return BP_IDB_STORES.every((s) => p.idbStores.includes(s));
}

/**
 * OFF-4: pure v3 op-log shape check over the index census — exported for the
 * substrate tests. A missing byOpType index is a degraded-banner reason, the
 * index is never created here (that is the upgrade transaction's job; the
 * probe reports, never repairs).
 */
export function opLogIndexFinding(ptxIndexes: string[]): { byOpTypeIndex: boolean; reason: string | null } {
  const byOpTypeIndex = ptxIndexes.includes(BP_OP_LOG_INDEX);
  return {
    byOpTypeIndex,
    reason: byOpTypeIndex
      ? null
      : `IndexedDB index "${BP_OP_LOG_INDEX}" on "pendingTransactions" is missing (op-log v3 shape)`,
  };
}

/** Hard-degraded: the register cannot trust its local persistence. */
export type ProbeState = 'idle' | 'checking' | 'ok' | 'degraded';

export interface StorageProbeResult {
  state: ProbeState;
  /** Operator-facing reasons when degraded (banner lines). Empty when ok. */
  reasons: string[];
  idbVersion: number | null;
  idbStores: string[];
  persistSupported: boolean;
  persistGranted: boolean | null;
  quotaBytes: number | null;
  usageBytes: number | null;
  /** OFF-4: the OFF-1 v3 op-log index the v3 shape must carry. */
  byOpTypeIndex: boolean | null;
  /** OFF-4: projection freshness stamps read at session open (read-only). */
  projections: ProjectionStampsView | null;
}

const IDLE: StorageProbeResult = {
  state: 'idle',
  reasons: [],
  idbVersion: null,
  idbStores: [],
  persistSupported: false,
  persistGranted: null,
  quotaBytes: null,
  usageBytes: null,
  byOpTypeIndex: null,
  projections: null,
};

async function probeIdb(): Promise<{ version: number; stores: string[]; ptxIndexes: string[] } | { error: string }> {
  if (typeof indexedDB === 'undefined') return { error: 'IndexedDB is not available in this browser' };
  return new Promise((resolve) => {
    let settled = false;
    const done = (r: { version: number; stores: string[]; ptxIndexes: string[] } | { error: string }) => {
      if (!settled) {
        settled = true;
        resolve(r);
      }
    };
    const timer = setTimeout(() => done({ error: 'IndexedDB open timed out after 5s' }), 5000);
    let request: IDBOpenDBRequest;
    try {
      // Version pinned to BP_IDB_VERSION: on a fresh profile this provisions
      // the canonical stores (same upgrade idb-store.ts runs); on an existing
      // v2 database it is a no-op. Any other shape falls into the checks below.
      request = indexedDB.open(BP_IDB_NAME, BP_IDB_VERSION);
    } catch {
      clearTimeout(timer);
      done({ error: 'IndexedDB open threw immediately' });
      return;
    }
    request.onupgradeneeded = () => {
      const db = request.result;
      if (request.transaction) request.transaction.onabort = () => done({ error: 'IndexedDB upgrade aborted' });
      for (const store of BP_IDB_STORES) {
        if (!db.objectStoreNames.contains(store)) {
          db.createObjectStore(store, { keyPath: store === 'pendingTransactions' || store === 'ackedOps' ? 'id' : 'key' });
        }
      }
      // Mirror idb-store v3+ exactly: a profile provisioned here (probe fires
      // before the register's first queue op) must carry the byOpType index,
      // else the store's no-op same-version open never adds it (same version
      // = no upgrade transaction).
      const ptx = request.transaction?.objectStore('pendingTransactions');
      if (ptx && !ptx.indexNames.contains('byOpType')) {
        ptx.createIndex('byOpType', 'opType');
      }
    };
    request.onerror = () => {
      clearTimeout(timer);
      done({ error: `IndexedDB open failed: ${request.error?.name ?? 'unknown error'}` });
    };
    request.onblocked = () => {
      clearTimeout(timer);
      done({ error: 'IndexedDB upgrade blocked by another tab holding an old version' });
    };
    request.onsuccess = () => {
      clearTimeout(timer);
      const db = request.result;
      const stores = Array.from(db.objectStoreNames);
      const version = db.version;
      // OFF-4: read (never mutate) the op-log store's index census so the
      // v3 shape assertion covers the OFF-1 byOpType index too.
      let ptxIndexes: string[] = [];
      if (stores.includes('pendingTransactions')) {
        try {
          const tx = db.transaction('pendingTransactions', 'readonly');
          ptxIndexes = Array.from(tx.objectStore('pendingTransactions').indexNames);
        } catch {
          ptxIndexes = []; // surfaces via the missing-index reason below
        }
      }
      db.close();
      done({ version, stores, ptxIndexes });
    };
  });
}

async function runProbe(forceUnavailable: boolean): Promise<StorageProbeResult> {
  if (forceUnavailable) {
    // Dev/lab fixture: prove the degraded banner end-to-end without having to
    // break a real browser profile (private mode, evicted storage, etc).
    return {
      state: 'degraded',
      reasons: [
        'Forced unavailable fixture (storage lab) — this is the degraded banner',
        'IndexedDB treated as unavailable',
        'navigator.storage treated as unavailable',
      ],
      idbVersion: null,
      idbStores: [],
      persistSupported: false,
      persistGranted: false,
      quotaBytes: null,
      usageBytes: null,
      byOpTypeIndex: null,
      projections: null,
    };
  }

  const reasons: string[] = [];
  const idb = await probeIdb();
  let idbVersion: number | null = null;
  let idbStores: string[] = [];
  let byOpTypeIndex: boolean | null = null;
  let projections: ProjectionStampsView | null = null;
  if ('error' in idb) {
    reasons.push(idb.error);
  } else {
    idbVersion = idb.version;
    idbStores = idb.stores;
    if (idb.version !== BP_IDB_VERSION) {
      reasons.push(`IndexedDB version is ${idb.version}, expected ${BP_IDB_VERSION}`);
    }
    for (const store of BP_IDB_STORES) {
      if (!idb.stores.includes(store)) {
        reasons.push(`IndexedDB object store "${store}" is missing`);
      }
    }
    // OFF-4: the v3 op-log shape includes the byOpType index (ADR-0003
    // acceptance 5 — the probe covers the op-log store's shape, not just the
    // pre-OFF-1 store trio). Absent index => degraded banner; never a re-create.
    if (idb.stores.includes('pendingTransactions') && idb.version === BP_IDB_VERSION) {
      const finding = opLogIndexFinding(idb.ptxIndexes);
      byOpTypeIndex = finding.byOpTypeIndex;
      if (finding.reason) reasons.push(finding.reason);
    }
    // OFF-4: read-only projection-stamp census — recorded, never repaired.
    // A missing/legacy snapshot is expected history, not degradation; an
    // UNREADABLE census is (the register could not even state its freshness).
    try {
      projections = await readProjectionStamps();
    } catch (e) {
      projections = null;
      reasons.push(`Register projection census unreadable: ${e instanceof Error ? e.message : 'unknown error'}`);
    }
  }

  let persistSupported = false;
  let persistGranted: boolean | null = null;
  let quotaBytes: number | null = null;
  let usageBytes: number | null = null;
  const storage = typeof navigator !== 'undefined' ? navigator.storage : undefined;
  if (!storage) {
    persistSupported = false;
    reasons.push('navigator.storage is unavailable — persistence cannot be asserted');
  } else {
    persistSupported = typeof storage.persist === 'function';
    if (!persistSupported) {
      reasons.push('navigator.storage.persist is unavailable');
    } else {
      try {
        const granted = await storage.persisted();
        persistGranted = granted;
        if (!granted) {
          const requested = await storage.persist();
          persistGranted = requested;
          if (!requested) {
            reasons.push('Persistent storage not granted — the browser may evict register data under quota pressure');
          }
        }
      } catch {
        persistGranted = null;
        reasons.push('storage.persist() check threw');
      }
    }
    if (typeof storage.estimate === 'function') {
      try {
        const est = await storage.estimate();
        quotaBytes = est.quota ?? null;
        usageBytes = est.usage ?? null;
        if (quotaBytes === null) {
          reasons.push('storage.estimate() returned no quota');
        } else if (quotaBytes <= 0) {
          reasons.push('storage quota reported as zero');
        }
      } catch {
        reasons.push('storage.estimate() threw');
      }
    }
  }

  return {
    state: reasons.length === 0 ? 'ok' : 'degraded',
    reasons,
    idbVersion,
    idbStores,
    persistSupported,
    persistGranted,
    quotaBytes,
    usageBytes,
    byOpTypeIndex,
    projections,
  };
}

interface StorageProbeContextValue extends StorageProbeResult {
  /** Re-run the probe (used by the lab page's re-check button). */
  recheck: () => void;
}

/** Exported for render tests: pin a probe state without mocking the module. */
export const StorageProbeContext = createContext<StorageProbeContextValue>({ ...IDLE, recheck: () => {} });

export function useStorageProbeState(): StorageProbeContextValue {
  return useContext(StorageProbeContext);
}

export function useStorageProbeResult(): StorageProbeResult {
  return useContext(StorageProbeContext);
}

/**
 * Mount ONE provider in the register shell. `sessionKey` (the register
 * session id) is the probe trigger: the check runs when a session exists —
 * ADR-0002 rule 1's "assert at session open" — and re-runs if the session
 * changes. The storage lab passes `forceUnavailable` + a truthy `sessionKey`
 * to exercise the degraded path deterministically.
 */
export function StorageProbeProvider({
  sessionKey,
  forceUnavailable = false,
  children,
}: {
  sessionKey?: string;
  forceUnavailable?: boolean;
  children: ReactNode;
}) {
  const [result, setResult] = useState<StorageProbeResult>(IDLE);
  const [nonce, setNonce] = useState(0);

  const recheck = () => setNonce((n) => n + 1);

  const runToken = `${sessionKey ?? ''}|${nonce}`;

  useEffect(() => {
    if (!runToken) {
      setResult(IDLE);
      return;
    }
    let cancelled = false;
    setResult((r) => (r.state === 'idle' ? { ...IDLE, state: 'checking' } : r));
    runProbe(forceUnavailable).then((next) => {
      if (!cancelled) setResult(next);
    });
    return () => {
      cancelled = true;
    };
  }, [runToken, forceUnavailable]);

  const value = useMemo<StorageProbeContextValue>(() => ({ ...result, recheck }), [result]);

  return <StorageProbeContext.Provider value={value}>{children}</StorageProbeContext.Provider>;
}


/**
 * Actionable failure banner (UX-1 P1.1, card t_34560e00 — ADR-0002 rule 1
 * "operator-visible degraded-mode banner, never a background recreate").
 *
 * UX-1 contract: the routine degraded read moved to the header status chip
 * (`Sync delayed`); THIS banner survives only for the actionable hard
 * failure — the local queue substrate itself is not trustworthy, so offline
 * sales genuinely cannot be saved on this device. That is worth interrupting
 * the cashier for; a persist-grant advisory is not. Dismissible per session
 * (component state — a remount re-runs the probe and re-announces).
 */
export function StorageDegradedBanner() {
  const probe = useStorageProbeResult();
  const [dismissed, setDismissed] = useState(false);
  const hardFailure = probe.state === 'degraded' && !outboxSubstrateOk(probe);
  if (!hardFailure || dismissed || probe.reasons.length === 0) return null;
  return (
    <div
      className="bp-storage-banner bp-storage-banner--actionable"
      role="status"
      aria-live="polite"
      data-testid="storage-degraded-banner"
      data-state="degraded"
    >
      <div className="bp-storage-banner__head">
        <span className="bp-storage-banner__title">
          Offline sales can’t be saved on this device — notify a manager
        </span>
        <span className="bp-storage-banner__sub">
          Sales still commit to the server, but the local offline queue is not trustworthy until this is fixed.
        </span>
      </div>
      <ul className="bp-storage-banner__list">
        {probe.reasons.map((reason) => (
          <li key={reason}>{reason}</li>
        ))}
      </ul>
      <button
        type="button"
        className="bp-storage-banner__dismiss"
        onClick={() => setDismissed(true)}
        data-testid="storage-banner-dismiss"
      >
        Dismiss
      </button>
    </div>
  );
}

/**
 * Machine-readable probe dump for operators and drivers — always rendered
 * (hidden) whenever the provider is mounted, so E2E can assert the probe
 * result itself, not just the banner.
 */
export function StorageProbeStateTag() {
  const result = useStorageProbeResult();
  return (
    <span hidden data-testid="storage-probe-state" data-state={result.state}>
      {JSON.stringify({
        state: result.state,
        reasons: result.reasons,
        idbVersion: result.idbVersion,
        idbStores: result.idbStores,
        persistSupported: result.persistSupported,
        persistGranted: result.persistGranted,
        quotaBytes: result.quotaBytes,
        usageBytes: result.usageBytes,
        byOpTypeIndex: result.byOpTypeIndex,
        projections: result.projections,
      })}
    </span>
  );
}
