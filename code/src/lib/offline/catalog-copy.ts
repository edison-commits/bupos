"use client";

import { isPracticeScope } from "@/lib/practice/practice-scope";
import { CATALOG_FORMAT, type CatalogRow, type CatalogScope } from "@/lib/register/catalog-rows";

/**
 * This browser's copy of the store's items, so the register opens without
 * fetching them all again.
 *
 * It has a database of its own. The one in idb-store.ts holds sales waiting to
 * sync, and nothing about this copy should ever be able to upgrade, fill or
 * clear that one. Losing this copy only costs a download.
 */
const NAME = "basicuniformpos-items";
const PRACTICE_NAME = "basicuniformpos-items-practice";
const ROWS = "rows";
const META = "meta";
const META_KEY = "current";
/**
 * Items are saved in up to 256 groups, by the start of their id. Reading
 * 30,000 separate records takes longer than downloading them, and one single
 * record would be written whole after every sale.
 */
function inGroups(rows: Iterable<CatalogRow>): Map<string, CatalogRow[]> {
  const groups = new Map<string, CatalogRow[]>();
  for (const row of rows) {
    const key = row[0].slice(0, 2);
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }
  return groups;
}

export interface CatalogCopyMeta extends CatalogScope {
  format: number;
  /** Database time the copy is up to date with. */
  asOf: string;
  /** When every item was last fetched, by this browser's clock. */
  fullAt: number;
  /** When the server last confirmed the copy, by this browser's clock. */
  checkedAt: number;
}

async function withDb<T>(work: (db: IDBDatabase) => Promise<T>): Promise<T> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(isPracticeScope() ? PRACTICE_NAME : NAME, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(ROWS);
      request.result.createObjectStore(META);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    return await work(db);
  } finally {
    db.close();
  }
}

function finished(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

/** The saved copy, or null when there is none for this company and store. */
export function readCatalogCopy(scope: CatalogScope): Promise<{ meta: CatalogCopyMeta; rows: CatalogRow[] } | null> {
  return withDb(async (db) => {
    const tx = db.transaction([ROWS, META], "readonly");
    const done = finished(tx);
    const metaRequest = tx.objectStore(META).get(META_KEY);
    const rowsRequest = tx.objectStore(ROWS).getAll();
    await done;
    const meta = metaRequest.result as CatalogCopyMeta | undefined;
    if (
      !meta || meta.format !== CATALOG_FORMAT ||
      meta.organizationId !== scope.organizationId || meta.locationId !== scope.locationId
    ) return null;
    return { meta, rows: (rowsRequest.result as CatalogRow[][]).flat() };
  });
}

/** Save changed items, or with `replace` the whole list. All of it is saved or none. */
export function saveCatalogCopy(meta: CatalogCopyMeta, rows: Iterable<CatalogRow>, replace: boolean): Promise<void> {
  return withDb(async (db) => {
    const tx = db.transaction([ROWS, META], "readwrite");
    const done = finished(tx);
    const store = tx.objectStore(ROWS);
    if (replace) store.clear();
    for (const [key, group] of inGroups(rows)) {
      if (replace) {
        store.put(group, key);
        continue;
      }
      const saved = store.get(key);
      saved.onsuccess = () => {
        const changed = new Set(group.map((row) => row[0]));
        const kept = ((saved.result as CatalogRow[] | undefined) ?? []).filter((row) => !changed.has(row[0]));
        store.put([...kept, ...group], key);
      };
    }
    tx.objectStore(META).put(meta, META_KEY);
    await done;
  });
}

/** Best effort: never rejects, and doesn't wait for another tab. */
export function deleteCatalogCopy(which: "real" | "practice"): Promise<void> {
  return new Promise((resolve) => {
    try {
      const request = indexedDB.deleteDatabase(which === "practice" ? PRACTICE_NAME : NAME);
      request.onsuccess = request.onerror = request.onblocked = () => resolve();
    } catch {
      resolve();
    }
  });
}
