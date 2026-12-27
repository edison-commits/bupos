/**
 * IndexedDB wrapper for offline POS data.
 *
 * Stores:
 *  - productCatalog: products, variants, categories, inventory cached from server
 *  - pendingTransactions: checkout payloads queued while offline
 */

import { isPracticeScope } from "@/lib/practice/practice-scope";
import type { PrintableReceipt } from "@/lib/receipt/printable-receipt";
import { captureOpPreconditions, type OpType, type OpPreconditions } from "./op-log";

/**
 * OFF-4 (t_c2f4fd33): the DB identity constants are EXPORTED — the session-open
 * honesty probe (`storage-probe.tsx`) asserts against the same constants this
 * module opens with, instead of a mirrored copy that can drift (the WEB-4-era
 * mirror existed only because that card's touch set excluded this file).
 */
export const DB_NAME = "basicuniformpos";
/**
 * Practice mode keeps its queue, catalog, drafts and day totals in a database
 * of its own. The replay engines send whatever is in the queue under the
 * CURRENT register session, so one shared queue would push real sales waiting
 * to sync at the practice company, and practice sales at the real one.
 */
export const PRACTICE_DB_NAME = "basicuniformpos-practice";

export function currentDbName(): string {
  return isPracticeScope() ? PRACTICE_DB_NAME : DB_NAME;
}
/**
 * OFF-1 (t_876665e6): v3 — the outbox entry becomes a typed op (ADR-0003
 * §Op-log). One-way migration only (ADR-0002: versioned one-way schema, a
 * database at an unexpected shape is REPORTED, never recreated or
 * downgraded): v2→v3 stamps every legacy pendingTransactions row
 * `opType:"sale"` (legacy entries were sales by construction) and adds the
 * `byOpType` index. The storage probe asserts the version at session open;
 * an old register reading a v3 store degrades loudly, never recreates.
 *
 * OFF-3 (t_0f3c3eee): v4 — the day-projection substrate (ADR-0003 §Z-close):
 *   - `ackedOps`     one row per op the server has acked, carrying the op's
 *                    money contribution — written in the SAME transaction
 *                    that drains the op from `pendingTransactions`, so the
 *                    acked+pending partition is census-exact under kill/cut
 *                    (a crash lands on one side, never both, never neither);
 *   - `zMeta`        key/value side records — the day baseline (the server Z
 *                    lines as captured at last online sync, version-stamped).
 *                  Both are display/cache projections: never books-of-record.
 * v3→v4 adds stores only; no data migration (fresh empty stores).
 */
export const DB_VERSION = 4;

/** The object stores the probe asserts at session open (ADR-0002 rule 1). */
export const IDB_STORES = [
  "pendingTransactions",
  "catalog",
  "cartDrafts",
  "ackedOps",
  "zMeta",
] as const;

/** The OFF-1 v3 op-log index the probe asserts (ADR-0003 acceptance 5). */
export const OP_LOG_INDEX = "byOpType" as const;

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

/**
 * OFF-4 per-section freshness stamps (read-models.ts). The extra sections and
 * stamps are OPTIONAL so snapshot rows written by pre-OFF-4 registers stay
 * readable — a row without stamps classifies as `unknown` (the staleness
 * banner stays silent; the probe records what is actually there, never
 * invents it).
 */

/**
 * OFF-3: durable census row for one acked op — the money contribution the
 * day projection may still count after the op leaves the pending queue.
 * Pure display/cache projection (ADR-0003: the browser is never a
 * books-of-record); the server Z remains the only truth the day closes against.
 */
export interface AckedOpRow {
  /** The op id, verbatim from the pending entry. */
  id: string;
  opType: OpType;
  /** ISO instant of the ack — the drain moment, used to delta against the baseline capture. */
  ackedAt: string;
  contribution: import("./z-day").OpContribution;
}
export interface CachedCatalog {
  categories: unknown[];
  /** When the register last had its items confirmed. The items are in catalog-copy.ts. */
  cachedAt: string;
  /** OFF-4: customer read model captured alongside the catalog. */
  customers?: unknown[];
  /**
   * OFF-4: customer-display surface config the org hands the register
   * (display name / welcome / idle copy) — the third projected read model.
   * Null when the session props did not include it.
   */
  customerDisplay?: { displayName?: string; welcomeText?: string; idleMessage?: string } | null;
  /** OFF-4 stamps. `catalogStamp.capturedAt` mirrors `cachedAt` when present. */
  catalogStamp?: { capturedAt: string; sourceVersion: string };
  customerStamp?: { capturedAt: string; sourceVersion: string };
  customerDisplayStamp?: { capturedAt: string; sourceVersion: string };
}

// Cache the DB instance to prevent connection leak over long POS sessions.
let _dbInstance: IDBDatabase | null = null;
let _dbInstanceName = DB_NAME;

function openDB(): Promise<IDBDatabase> {
  const dbName = currentDbName();
  if (_dbInstance && _dbInstanceName !== dbName) {
    _dbInstance.close();
    _dbInstance = null;
  }
  if (_dbInstance) return Promise.resolve(_dbInstance);
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(dbName, DB_VERSION);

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
      // OFF-3 v4: day-projection stores (created empty; no data migration).
      if (!db.objectStoreNames.contains("ackedOps")) {
        db.createObjectStore("ackedOps", { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains("zMeta")) {
        db.createObjectStore("zMeta", { keyPath: "key" });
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
      _dbInstanceName = dbName;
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

/** Leaving practice throws away its local queue. Best effort: never rejects. */
export function deletePracticeDatabase(): Promise<void> {
  if (_dbInstance && _dbInstanceName === PRACTICE_DB_NAME) {
    _dbInstance.close();
    _dbInstance = null;
  }
  return new Promise((resolve) => {
    // Another open practice tab can hold the delete up; don't wait on it.
    const timer = setTimeout(resolve, 1000);
    const done = () => {
      clearTimeout(timer);
      resolve();
    };
    try {
      const request = indexedDB.deleteDatabase(PRACTICE_DB_NAME);
      request.onsuccess = done;
      request.onerror = done;
      request.onblocked = done;
    } catch {
      done();
    }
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

/** Read a draft and delete it in one step, so two tabs can't both open it. */
export async function takeCartDraft(key: string): Promise<CartDraft | null> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction("cartDrafts", "readwrite");
    const store = tx.objectStore("cartDrafts");
    const request = store.get(key);
    let draft: CartDraft | null = null;
    request.onsuccess = () => {
      draft = (request.result as CartDraft | undefined) ?? null;
      if (draft) store.delete(key);
    };
    tx.oncomplete = () => resolve(draft);
    tx.onerror = () => reject(tx.error);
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

/**
 * OFF-4: the customer-display surface projects its own config stamp (same
 * honesty contract, second browser). Stored under its own key in the same
 * object store — no schema change, no version bump; the probe reads it via
 * readProjectionStamps. Fire-and-forget from the display client: a display
 * that never opens simply has no row (probe records null, never invents).
 */
export interface CustomerDisplayBrandingRecord {
  key: "customerDisplayBranding";
  /** The full display branding shape (customer-display.tsx CustomerDisplayBranding). */
  branding: { displayName?: string; welcomeText?: string; idleMessage?: string; accentColor?: string };
  stamp: { capturedAt: string; sourceVersion: string };
}

export async function cacheCustomerDisplayBranding(record: Omit<CustomerDisplayBrandingRecord, "key">): Promise<void> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction("catalog", "readwrite");
    tx.objectStore("catalog").put({ key: "customerDisplayBranding", ...record });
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

/**
 * OFF-4: read-only view of the projection stamps for the session-open honesty
 * probe. Reads the snapshot row as it IS — a missing row or a legacy row
 * without stamps yields nulls, not a rewrite; the probe records, never
 * repairs (ADR-0002 rule 1: an unexpected shape is REPORTED).
 */
export interface ProjectionStampsView {
  catalog: { capturedAt: string; sourceVersion: string } | null;
  customer: { capturedAt: string; sourceVersion: string } | null;
  customerDisplay: { capturedAt: string; sourceVersion: string } | null;
  customerDisplayBranding: { capturedAt: string; sourceVersion: string } | null;
}

export async function readProjectionStamps(): Promise<ProjectionStampsView> {
  const db = await openDB();
  const empty: ProjectionStampsView = {
    catalog: null,
    customer: null,
    customerDisplay: null,
    customerDisplayBranding: null,
  };
  return new Promise((resolve) => {
    let tx: IDBTransaction;
    try {
      tx = db.transaction("catalog", "readonly");
    } catch {
      resolve(empty); // store missing — the probe reports the store itself
      return;
    }
    const store = tx.objectStore("catalog");
    const snapReq = store.get("current");
    const brandReq = store.get("customerDisplayBranding");
    tx.oncomplete = () => {
      const view: ProjectionStampsView = { ...empty };
      const snap = snapReq.result as CachedCatalog | undefined;
      if (snap) {
        view.catalog = snap.catalogStamp ?? { capturedAt: snap.cachedAt, sourceVersion: "legacy" };
        view.customer = snap.customerStamp ?? null;
        view.customerDisplay = snap.customerDisplayStamp ?? null;
      }
      const brand = brandReq.result as { stamp?: { capturedAt: string; sourceVersion: string } } | undefined;
      if (brand?.stamp) view.customerDisplayBranding = brand.stamp;
      resolve(view);
    };
    tx.onerror = () => resolve(empty);
    tx.onabort = () => resolve(empty);
  });
}

// ── OFF-2 (t_c83bcb8d): op-log read-model caches (ADR-0003 §Offline approvals, §Returns) ──
// Same store, namespaced keys: the `catalog` object store is the register's
// key/value projection cache (display/cache only, NEVER a books-of-record —
// ADR-0003 §Why this shape). No schema bump: OFF-4 owns projection
// freshness/staleness UX; these caches only need to exist and be wipeable.

/** A server-committed sale as the receipt showed it — the return picker's only source. */
export interface CachedReceipt {
  key: string; // `receipt:<transactionId>`
  transactionId: string;
  soldAt: string;
  /** Grand total as issued on the receipt (verbatim-total rule: never locally re-derived). */
  total: number;
  employeeName?: string;
  customerName?: string | null;
  locationId?: string;
  lines: Array<{ variantId?: string; bundleId?: string; name: string; quantity: number; unitPrice: number }>;
  /** The receipt as printed, for an offline reprint. Missing on copies saved before reprint existed. */
  printable?: PrintableReceipt;
}

export const RECEIPT_KEY_PREFIX = "receipt:";
export const APPROVAL_MATRIX_KEY = "approvalMatrix";

export interface CachedApprovalMatrix {
  key: string; // `approvalMatrix`
  thresholds: Record<string, number>;
  /** approvalMatrixVersionOf(thresholds) — the stamp offline approval ops carry. */
  version: string;
  cachedAt: string;
}

async function putCatalogEntry(key: string, value: unknown): Promise<void> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction("catalog", "readwrite");
    tx.objectStore("catalog").put({ key, ...(value as Record<string, unknown>) });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function getCatalogEntry<T>(key: string): Promise<T | null> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction("catalog", "readonly");
    const req = tx.objectStore("catalog").get(key);
    req.onsuccess = () => resolve((req.result as T | undefined) ?? null);
    req.onerror = () => reject(req.error);
  });
}

/** Cache a completed sale for the offline return picker. One put, idempotent per transaction id. */
export async function saveCachedReceipt(receipt: Omit<CachedReceipt, "key">): Promise<void> {
  await putCatalogEntry(`${RECEIPT_KEY_PREFIX}${receipt.transactionId}`, receipt);
}

export async function getCachedReceipt(transactionId: string): Promise<CachedReceipt | null> {
  return getCatalogEntry<CachedReceipt>(`${RECEIPT_KEY_PREFIX}${transactionId}`);
}

/** All cached receipts, newest first — the offline return picker's sale list. */
export async function getCachedReceipts(): Promise<CachedReceipt[]> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction("catalog", "readonly");
    const req = tx.objectStore("catalog").getAll();
    req.onsuccess = () => {
      const rows = (req.result as Array<Record<string, unknown>> | undefined) ?? [];
      const receipts = rows
        .filter((r) => typeof r.key === "string" && r.key.startsWith(RECEIPT_KEY_PREFIX))
        .map((r) => r as unknown as CachedReceipt)
        .sort((a, b) => (Date.parse(b.soldAt) || 0) - (Date.parse(a.soldAt) || 0));
      resolve(receipts);
    };
    req.onerror = () => reject(req.error);
  });
}

/** Session-start cache of the approval matrix + version stamp (probe discipline arrives with OFF-4). */
export async function cacheApprovalMatrix(thresholds: Record<string, number>, version: string): Promise<void> {
  await putCatalogEntry(APPROVAL_MATRIX_KEY, {
    thresholds,
    version,
    cachedAt: new Date().toISOString(),
  });
}

export async function getCachedApprovalMatrix(): Promise<CachedApprovalMatrix | null> {
  return getCatalogEntry<CachedApprovalMatrix>(APPROVAL_MATRIX_KEY);
}

// R46-M3: wipe the cached catalog. Shared POS devices where one
// cashier logs out and a different-tenant cashier logs in would
// otherwise serve the previous tenant's products / inventory / prices
// to the new one during offline mode. Called from clearLocalRegisterState
// on logout.
export async function clearCatalog(): Promise<void> {
  const db = await openDB();
  // OFF-2: the store now also carries the op-log read-model caches
  // (receipts for the return picker, the approval-matrix snapshot) — all
  // tenant-scoped projections, so the logout wipe clears the whole store,
  // not just the `current` catalog row (R46-M3 cross-tenant rotation).
  return new Promise((resolve, reject) => {
    const tx = db.transaction("catalog", "readwrite");
    tx.objectStore("catalog").clear();
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

// ─── OFF-3: day-projection substrate (acked census + day baseline) ──────────

/**
 * OFF-3, the ack boundary made atomic: record the op's money contribution
 * into `ackedOps` and drain it from `pendingTransactions` in ONE idb
 * transaction. Kill/cut between the sides lands exactly once — the census
 * (acked rows + pending rows == every op ever enqueued) can never double
 * count or lose an op at the partition seam. This is the durability twin of
 * the enqueue put: the projection may claim an acked op only after this
 * commits, and the queue UI reflects the drain only after it (the shared
 * OUTBOX_CHANGED_EVENT fires on transaction completion).
 */
export async function ackPendingOp(
  id: string,
  contribution: import("./z-day").OpContribution,
): Promise<"acked" | "already-acked" | "missing"> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(["pendingTransactions", "ackedOps"], "readwrite");
    const pending = tx.objectStore("pendingTransactions");
    const acked = tx.objectStore("ackedOps");
    const getReq = pending.get(id);
    let outcome: "acked" | "already-acked" | "missing" = "missing";
    getReq.onsuccess = () => {
      const entry = getReq.result as PendingTransaction | undefined;
      const t = entry ? entry.opType ?? "sale" : null;
      const ackedGet = acked.get(id);
      ackedGet.onsuccess = () => {
        if (ackedEntryPresent(ackedGet.result)) {
          // Idempotent twin-ack (two engines converging on one op): the
          // census stays single-row; the pending drain below still runs.
          outcome = "already-acked";
        } else if (entry) {
          acked.put({
            id,
            opType: t as OpType,
            ackedAt: new Date().toISOString(),
            contribution,
          });
          outcome = "acked";
        }
        if (entry) pending.delete(id);
      };
    };
    tx.oncomplete = () => {
      notifyOutboxChanged();
      resolve(outcome);
    };
    tx.onerror = () => reject(tx.error);
  });
}

function ackedEntryPresent(v: unknown): boolean {
  return v !== undefined && v !== null;
}

export async function getAckedOps(): Promise<AckedOpRow[]> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction("ackedOps", "readonly");
    const request = tx.objectStore("ackedOps").getAll();
    request.onsuccess = () => resolve((request.result ?? []) as AckedOpRow[]);
    request.onerror = () => reject(request.error);
  });
}

/** purgeStaleDeadLetters' acked-side twin: census rows age out with the letters (30d default). */
export async function purgeStaleAckedOps(maxAgeDays = 30): Promise<number> {
  const cutoff = Date.now() - maxAgeDays * 86_400_000;
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction("ackedOps", "readwrite");
    const store = tx.objectStore("ackedOps");
    const getAll = store.getAll();
    getAll.onsuccess = () => {
      let purged = 0;
      for (const row of (getAll.result ?? []) as AckedOpRow[]) {
        const ts = Date.parse(row.ackedAt);
        if (Number.isFinite(ts) && ts > 0 && ts < cutoff) {
          store.delete(row.id);
          purged++;
        }
      }
      tx.oncomplete = () => resolve(purged);
      tx.onerror = () => reject(tx.error);
    };
    getAll.onerror = () => reject(getAll.error);
  });
}

// ─── OFF-3: day baseline (the server Z, cached at last online sync) ─────────

const DAY_BASELINE_KEY = "dayBaseline";

export async function saveDayBaseline(baseline: import("./z-day").DayBaseline): Promise<void> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction("zMeta", "readwrite");
    tx.objectStore("zMeta").put({ key: DAY_BASELINE_KEY, ...baseline });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function getDayBaseline(): Promise<import("./z-day").DayBaseline | null> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction("zMeta", "readonly");
    const request = tx.objectStore("zMeta").get(DAY_BASELINE_KEY);
    request.onsuccess = () => {
      const row = request.result as (import("./z-day").DayBaseline & { key: string }) | undefined;
      if (!row) return resolve(null);
      const { key: _key, ...baseline } = row;
      resolve(baseline);
    };
    request.onerror = () => reject(request.error);
  });
}

/**
 * R46-M3 discipline, OFF-3 surface: cross-cashier/cross-tenant logout clears
 * the money PROJECTIONS this device cached (baseline + acked census) along
 * with the synced sale rows — the next session re-baselines from the server
 * instead of showing the previous session's day.
 */
export async function clearDayProjection(): Promise<void> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(["zMeta", "ackedOps"], "readwrite");
    tx.objectStore("zMeta").clear();
    tx.objectStore("ackedOps").clear();
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}
