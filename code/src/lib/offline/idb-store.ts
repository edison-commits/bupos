/**
 * IndexedDB wrapper for offline POS data.
 *
 * Stores:
 *  - productCatalog: products, variants, categories, inventory cached from server
 *  - pendingTransactions: checkout payloads queued while offline
 */

import { captureOpPreconditions, type OpType, type OpPreconditions } from "./op-log";

const DB_NAME = "basicuniformpos";
/**
 * OFF-1 (t_876665e6): v3 — the outbox entry becomes a typed op (ADR-0003
 * §Op-log). One-way migration only (ADR-0002: versioned one-way schema, a
 * database at an unexpected shape is REPORTED, never recreated or
 * downgraded): v2→v3 stamps every legacy pendingTransactions row
 * `opType:"sale"` (legacy entries were sales by construction) and adds the
 * `byOpType` index. The storage probe asserts the version at session open;
 * an old register reading a v3 store degrades loudly, never recreates.
 */
const DB_VERSION = 3;

export interface CartDraft {
  key: string;
  cart: unknown;
  approvedExceptions: string[];
  appliedPromo?: { code: string; discountAmount: number } | null;
  exchangeCredit?: { originalTxnId: string; creditAmount: number; reason: string } | null;
  pendingApprovalIntent?: unknown | null;
  screen: "selling" | "tender";
  savedAt: string;
  registerSessionId: string;
  employeeId: string;
  locationId: string;
  deviceId: string;
}

export interface PendingTransaction {
  id: string;
  cart: unknown; // Cart snapshot
  tenders: unknown[]; // TenderEntry[]
  approvedExceptions: string[];
  totals: unknown; // CartTotals
  timestamp: string;
  employeeName: string;
  /** Number of sync attempts */
  attempts: number;
  /** Last error message if sync failed */
  lastError?: string;
  /**
   * WEB-9 (t_02cbceea): the WEB-6 per-cart idempotency key, minted ONCE at
   * enqueue (checkoutKeyFor) and reused verbatim on every replay — the replay
   * is the SAME key, never a new one, so the server's
   * (organization_id, idempotency_key) unique path deduplicates the commit.
   * Entries without it predate WEB-9 and replay through the legacy
   * /api/offline-sync route (sync-service), which dedupes by row id.
   */
  idempotencyKey?: string;
  /** Organization id at capture time — lets the reconciler re-derive the key for legacy entries. */
  orgId?: string;
  /**
   * OFF-1 (t_876665e6): typed op-log discriminant (ADR-0003 §Op-log).
   * Absent on legacy rows = `sale` (see opTypeOf) — the v3 migration stamps
   * those explicitly. Unknown tags are legal storage but dead-letter at
     * dispatch with a structured reason; they are never coerced.
   */
  opType?: OpType;
  /** OFF-1: the exact inputs captured at entry for non-sale ops (return refs/totals, approval burn, Z draft aggregates). */
  opPayload?: Record<string, unknown>;
  /** OFF-1: entity versions/stamps captured at enqueue — replay preconditions (op-log.ts). Frozen at capture. */
  preconditions?: OpPreconditions;
  /**
   * WEB-9 poison-letter hold: set once attempts reach POISON_ATTEMPTS (or the
   * server refuses the replay permanently). A held entry is operator-visible
   * state, never a silent drop — it leaves the auto-retry rotation until the
   * operator releases it from the queue UI.
   */
  held?: boolean;
}

export interface CachedCatalog {
  products: unknown[];
  variants: unknown[];
  categories: unknown[];
  inventory: unknown[];
  cachedAt: string;
}

// Cache the DB instance to prevent connection leak over long POS sessions.
let _dbInstance: IDBDatabase | null = null;

function openDB(): Promise<IDBDatabase> {
  if (_dbInstance) return Promise.resolve(_dbInstance);
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = (event) => {
      const db = request.result;
      // `oldVersion` rides the versionchange event (spec: IDBVersionChangeEvent);
      // read it there — portable across browsers and fake-IDB test doubles.
      const oldVersion = (event as IDBVersionChangeEvent | undefined)?.oldVersion ?? 0;
      if (!db.objectStoreNames.contains("pendingTransactions")) {
        db.createObjectStore("pendingTransactions", { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains("catalog")) {
        db.createObjectStore("catalog", { keyPath: "key" });
      }
      if (!db.objectStoreNames.contains("cartDrafts")) {
        db.createObjectStore("cartDrafts", { keyPath: "key" });
      }
      // OFF-1 one-way migration v2→v3: stamp legacy rows as sales, then add
      // the byOpType index. Runs inside the upgrade transaction — same
      // atomicity as the rest of the version bump (a partial migration
      // aborts the upgrade, the old version stays intact, the open fails
      // loudly; it never half-migrates).
      if (request.transaction && oldVersion < 3) {
        const store = request.transaction.objectStore("pendingTransactions");
        const cursorReq = store.openCursor();
        cursorReq.onsuccess = () => {
          const cursor = cursorReq.result;
          if (!cursor) return;
          const value = cursor.value as Record<string, unknown>;
          if (value && value.opType === undefined) {
            value.opType = "sale";
            cursor.update(value);
          }
          cursor.continue();
        };
        cursorReq.onerror = () => {
          /* let the upgrade transaction abort naturally; onerror at open surfaces it */
        };
      }
      const ptx = request.transaction?.objectStore("pendingTransactions");
      if (ptx && !ptx.indexNames.contains("byOpType")) {
        ptx.createIndex("byOpType", "opType");
      }
    };

    request.onsuccess = () => {
      _dbInstance = request.result;
      // Reset cached instance if the connection is closed externally
      _dbInstance.onclose = () => { _dbInstance = null; };
      // R76-FE-M: if another tab opens with a bumped DB_VERSION, this
      // `versionchange` event fires on the existing connection. Without
      // a handler, IndexedDB's upgrade transaction in the other tab
      // blocks indefinitely — the second POS tab hangs on boot with
      // no signal to the user. Close our connection and null the
      // cache so the next operation in THIS tab reopens at the new
      // version cleanly.
      _dbInstance.onversionchange = () => {
        _dbInstance?.close();
        _dbInstance = null;
      };
      resolve(_dbInstance);
    };
    // R76-FE-M: explicit handler for the case where our OWN upgrade is
    // blocked by another tab holding an older connection. Without this
    // the promise just hangs; with it we surface a recoverable error
    // so the caller can show a "close other tabs" message.
    request.onblocked = () =>
      reject(new Error("IndexedDB upgrade blocked by another open tab — close other POS tabs and retry."));
    request.onerror = () => reject(request.error);
  });
}

// ─── Cart drafts ───────────────────────────────────────────────────

export async function saveCartDraft(draft: CartDraft): Promise<void> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction("cartDrafts", "readwrite");
    tx.objectStore("cartDrafts").put(draft);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function getCartDraft(key: string): Promise<CartDraft | null> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction("cartDrafts", "readonly");
    const request = tx.objectStore("cartDrafts").get(key);
    request.onsuccess = () => resolve((request.result as CartDraft | undefined) ?? null);
    request.onerror = () => reject(request.error);
  });
}

export async function getAllCartDrafts(): Promise<CartDraft[]> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction("cartDrafts", "readonly");
    const request = tx.objectStore("cartDrafts").getAll();
    request.onsuccess = () => resolve(request.result as CartDraft[]);
    request.onerror = () => reject(request.error);
  });
}

export async function removeCartDraft(key: string): Promise<void> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction("cartDrafts", "readwrite");
    tx.objectStore("cartDrafts").delete(key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

/**
 * OFF-1: enqueue a typed op with its precondition stamps frozen AT ENTRY
 * (ADR-0003: preconditions are the entry-time state assumptions; the enqueue
 * put is the durability boundary — same single atomic put, same
 * ack-only-after-durable rule as the sale path).
 */
export async function enqueueTypedOp(entry: Omit<PendingTransaction, "preconditions"> & {
  opType: Exclude<OpType, "sale" | "no_sale">;
  opPayload: Record<string, unknown>;
  preconditionStamps: Omit<OpPreconditions, "capturedAt"> & { capturedAt?: string };
}): Promise<void> {
  const { preconditionStamps, ...rest } = entry;
  await savePendingTransaction({ ...rest, preconditions: captureOpPreconditions(preconditionStamps) });
}

// ─── Pending transactions ───────────────────────────────────────────

/**
 * WEB-9: cross-hook mutation notice. The outbox UI (`use-outbox.ts`) must
 * reflect an enqueue the instant it becomes durable (ack-only-after-durable
 * means the QUEUED receipt and the panel count land together) — not one idle
 * pulse later. Every pendingTransactions mutation fires this; the hook
 * listens and re-reads. Same-window CustomEvent: idb-store is client-only.
 */
export const OUTBOX_CHANGED_EVENT = "bupos:outbox-changed";
function notifyOutboxChanged(): void {
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(OUTBOX_CHANGED_EVENT));
}

export async function savePendingTransaction(txn: PendingTransaction): Promise<void> {
  const db = await openDB();
  // OFF-1: legacy callers (pre-typed-op enqueue sites) are sales by
  // construction — stamp the discriminant at the durability boundary so the
  // byOpType index is total without touching any call site. Explicit
  // opTypes (including novel ones, until dispatch knows them) pass through.
  const row: PendingTransaction = txn.opType === undefined ? { ...txn, opType: "sale" } : txn;
  return new Promise((resolve, reject) => {
    const tx = db.transaction("pendingTransactions", "readwrite");
    tx.objectStore("pendingTransactions").put(row);
    tx.oncomplete = () => {
      notifyOutboxChanged();
      resolve();
    };
    tx.onerror = () => reject(tx.error);
  });
}

export async function getPendingTransactions(): Promise<PendingTransaction[]> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction("pendingTransactions", "readonly");
    const request = tx.objectStore("pendingTransactions").getAll();
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function removePendingTransaction(id: string): Promise<void> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction("pendingTransactions", "readwrite");
    tx.objectStore("pendingTransactions").delete(id);
    tx.oncomplete = () => {
      notifyOutboxChanged();
      resolve();
    };
    tx.onerror = () => reject(tx.error);
  });
}

export async function getPendingCount(): Promise<number> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction("pendingTransactions", "readonly");
    const request = tx.objectStore("pendingTransactions").count();
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

/**
 * WEB-9: release a poison-held entry back into the auto-retry rotation.
 * Operator-gated (queue UI button): the hold exists so a repeatedly-failing
 * replay gets eyes, not silence; releasing clears the hold and the attempt
 * count so the next reconcile treats it like a fresh entry. The entry's
 * lastError is kept as history until the next attempt overwrites it.
 */
export async function releaseHeldEntry(id: string): Promise<void> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction("pendingTransactions", "readwrite");
    const store = tx.objectStore("pendingTransactions");
    const get = store.get(id);
    get.onsuccess = () => {
      const txn = get.result as PendingTransaction | undefined;
      if (txn) {
        store.put({ ...txn, held: false, attempts: 0 });
      }
      tx.oncomplete = () => {
        notifyOutboxChanged();
        resolve();
      };
      tx.onerror = () => reject(tx.error);
    };
    get.onerror = () => reject(get.error);
  });
}

/**
 * R32-D10: purge pending transactions older than `maxAgeDays`. Default
 * is 30 days — a retry-exhausted dead letter that never synced carries
 * a full cart snapshot (customer id, line items, tender amounts), and
 * without a TTL it sits in IndexedDB forever until the user uninstalls
 * the PWA. Called on app boot + periodically by use-online-status.
 * Returns the count of purged rows (so ops can surface it).
 */
export async function purgeStaleDeadLetters(maxAgeDays = 30): Promise<number> {
  const db = await openDB();
  const cutoff = Date.now() - maxAgeDays * 86_400_000;
  return new Promise((resolve, reject) => {
    const tx = db.transaction("pendingTransactions", "readwrite");
    const store = tx.objectStore("pendingTransactions");
    const getAll = store.getAll();
    getAll.onsuccess = () => {
      const all = getAll.result as PendingTransaction[];
      let purged = 0;
      for (const t of all) {
        const ts = t.timestamp ? Date.parse(t.timestamp) : 0;
        if (Number.isFinite(ts) && ts > 0 && ts < cutoff) {
          store.delete(t.id);
          purged++;
        }
      }
      tx.oncomplete = () => {
        if (purged > 0) notifyOutboxChanged();
        resolve(purged);
      };
      tx.onerror = () => reject(tx.error);
    };
    getAll.onerror = () => reject(getAll.error);
  });
}

// ─── Product catalog cache ──────────────────────────────────────────

export async function cacheCatalog(catalog: CachedCatalog): Promise<void> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction("catalog", "readwrite");
    tx.objectStore("catalog").put({ key: "current", ...catalog });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function getCachedCatalog(): Promise<CachedCatalog | null> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction("catalog", "readonly");
    const request = tx.objectStore("catalog").get("current");
    request.onsuccess = () => {
      const result = request.result;
      if (result) {
        // eslint-disable-next-line @typescript-eslint/no-unused-vars
        const { key, ...catalog } = result;
        resolve(catalog as CachedCatalog);
      } else {
        resolve(null);
      }
    };
    request.onerror = () => reject(request.error);
  });
}

// R46-M3: wipe the cached catalog. Shared POS devices where one
// cashier logs out and a different-tenant cashier logs in would
// otherwise serve the previous tenant's products / inventory / prices
// to the new one during offline mode. Called from clearLocalRegisterState
// on logout.
export async function clearCatalog(): Promise<void> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction("catalog", "readwrite");
    tx.objectStore("catalog").delete("current");
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}
