'use client';

/**
 * Register storage-honesty probe (WEB-4, card t_6c73cab6) — ADR-0002 rule 1
 * and rule 5 made mechanical: at session open the register asserts its
 * persistence state (IndexedDB database + object stores + version, the
 * `navigator.storage` persistence grant, and a quota estimate) and any
 * mismatch becomes an operator-visible degraded banner. A silently degraded
 * store is an open failure, never a quiet downgrade.
 *
 * Scope note: the mirrored constants below duplicate `src/lib/offline/
 * idb-store.ts` (DB name / version / store list) because this card's touch
 * set is `src/components/register/**` + `src/app/register/**` only. The
 * upgrade path here is the canonical one — it creates exactly the stores
 * `idb-store.ts` would create on a fresh profile and never bumps the version
 * past 2; a database at an unexpected shape is REPORTED, never recreated.
 */

import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';

/** Mirrored from src/lib/offline/idb-store.ts — keep in sync (see header). */
const BP_IDB_NAME = 'basicuniformpos';
// OFF-1 (t_876665e6): v3 — typed op-log (idb-store.ts). The probe provisions
// the canonical v3 shape on a fresh profile, INCLUDING the byOpType index the
// store's own upgrade builds — the two schemas must stay in lockstep, and an
// old register (v2 expectations) reading this store degrades loudly, never
// recreates (ADR-0002 rule 1).
const BP_IDB_VERSION = 3;
const BP_IDB_STORES = ['pendingTransactions', 'catalog', 'cartDrafts'] as const;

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
};

async function probeIdb(): Promise<{ version: number; stores: string[] } | { error: string }> {
  if (typeof indexedDB === 'undefined') return { error: 'IndexedDB is not available in this browser' };
  return new Promise((resolve) => {
    let settled = false;
    const done = (r: { version: number; stores: string[] } | { error: string }) => {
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
          db.createObjectStore(store, { keyPath: store === 'pendingTransactions' ? 'id' : 'key' });
        }
      }
      // Mirror idb-store v3 exactly: a profile provisioned here (probe fires
      // before the register's first queue op) must carry the byOpType index,
      // else the store's no-op v3 open never adds it (same version = no
      // upgrade transaction).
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
      db.close();
      done({ version, stores });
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
    };
  }

  const reasons: string[] = [];
  const idb = await probeIdb();
  let idbVersion: number | null = null;
  let idbStores: string[] = [];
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
  };
}

interface StorageProbeContextValue extends StorageProbeResult {
  /** Re-run the probe (used by the lab page's re-check button). */
  recheck: () => void;
}

const StorageProbeContext = createContext<StorageProbeContextValue>({ ...IDLE, recheck: () => {} });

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
 * Operator-facing degraded banner (ADR-0002 rule 1: "operator-visible
 * degraded-mode banner, never a background recreate"). Renders nothing while
 * the probe is ok/idle; announces degraded state politely when not.
 */
export function StorageDegradedBanner() {
  const { state, reasons } = useStorageProbeResult();
  if (state !== 'degraded' || reasons.length === 0) return null;
  return (
    <div
      className="bp-storage-banner"
      role="status"
      aria-live="polite"
      data-testid="storage-degraded-banner"
      data-state="degraded"
    >
      <div className="bp-storage-banner__head">
        <span className="bp-storage-banner__title">Register storage is degraded</span>
        <span className="bp-storage-banner__sub">
          Sales still commit to the server, but local offline drafts and the queue are not trustworthy until this is fixed.
        </span>
      </div>
      <ul className="bp-storage-banner__list">
        {reasons.map((reason) => (
          <li key={reason}>{reason}</li>
        ))}
      </ul>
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
      })}
    </span>
  );
}
