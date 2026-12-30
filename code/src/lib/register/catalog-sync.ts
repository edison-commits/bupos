import type { CatalogCopyMeta } from "@/lib/offline/catalog-copy";
import { CATALOG_FORMAT, EMPTY_CATALOG, toCatalog, type Catalog, type CatalogPage, type CatalogRow, type CatalogScope } from "./catalog-rows";

/** Fetch everything again after this long, in case a change was missed. */
export const FULL_REFRESH_MS = 12 * 60 * 60 * 1000;
/**
 * Ask for changes from a little before the last answer. A save that was still
 * running then has an earlier time on it, and would otherwise be missed.
 */
export const OVERLAP_MS = 2 * 60 * 1000;
/** Requests at once while the whole list downloads. Each is a separate trip to the server. */
export const PARALLEL_PARTS = 4;

export interface CatalogRequest {
  after?: string;
  until?: string;
  since?: string;
}

/**
 * Splits the items after `after` into ranges of ids that can be fetched at the
 * same time. Ids are random, so equal ranges hold about equally many items.
 * Each range is a little smaller than a full part, to fit in one request. A
 * range that holds more still arrives whole, in more than one request.
 */
export function splitRemaining(after: string, remaining: number, partSize: number): CatalogRequest[] {
  const start = Number.parseInt(after.slice(0, 8), 16);
  const count = remaining <= partSize ? 1 : Math.ceil(remaining / (partSize * 0.9));
  const step = (0xffffffff - start) / count;
  if (count === 1 || !(step >= 1)) return [{ after }];
  const edges = Array.from({ length: count - 1 }, (_, i) => {
    const head = Math.floor(start + step * (i + 1)).toString(16).padStart(8, "0");
    return `${head}-ffff-ffff-ffff-ffffffffffff`;
  });
  return [after, ...edges].map((from, i) => ({ after: from, until: edges[i] }));
}

export interface CatalogState extends Catalog {
  /** Every item is here. Until then "not found" may only mean "not loaded yet". */
  complete: boolean;
  /** Items fetched so far and in all, while the first download runs. */
  loaded: number;
  total: number | null;
  /** The last try failed and there are not enough items to sell with. */
  failed: boolean;
  /** When the server last confirmed these items (ms), or null. */
  checkedAt: number | null;
}

export const INITIAL_CATALOG_STATE: CatalogState = {
  ...EMPTY_CATALOG, complete: false, loaded: 0, total: null, failed: false, checkedAt: null,
};

export interface CatalogSyncDeps {
  fetchPage(request: CatalogRequest): Promise<CatalogPage>;
  readCopy(scope: CatalogScope): Promise<{ meta: CatalogCopyMeta; rows: CatalogRow[] } | null>;
  saveCopy(meta: CatalogCopyMeta, rows: Iterable<CatalogRow>, replace: boolean): Promise<void>;
  now(): number;
  onChange(state: CatalogState): void;
}

/**
 * Keeps the register's items up to date: the copy saved in this browser first,
 * then only what changed since. The whole list is fetched when there is no
 * copy, when it is old, or when the number of items doesn't add up.
 */
export function createCatalogSync(scope: CatalogScope, deps: CatalogSyncDeps) {
  let rows = new Map<string, CatalogRow>();
  let meta: CatalogCopyMeta | null = null;
  let state = INITIAL_CATALOG_STATE;
  let triedCopy = false;
  let running: Promise<void> | null = null;
  let again = false;
  let stopped = false;

  const publish = (next: Partial<CatalogState>) => {
    if (stopped) return;
    state = { ...state, ...next };
    deps.onChange(state);
  };

  async function fetchPart(request: CatalogRequest): Promise<CatalogPage> {
    const page = await deps.fetchPage(request);
    if (page.organizationId !== scope.organizationId || page.locationId !== scope.locationId) {
      throw new Error("This register is signed in to another store.");
    }
    if (stopped) throw new Error("Stopped");
    return page;
  }

  async function fetchAll(since: string | undefined, onPage?: (page: CatalogPage, loaded: number) => void) {
    // Changes are read from the time of the first answer, the oldest one.
    const first = await fetchPart({ since });
    let loaded = first.rows.length;
    let total = first.total;
    onPage?.(first, loaded);
    if (!first.next) return { rows: first.rows, asOf: first.asOf, total };

    // How many items changed is not known ahead, so changes come one part after another.
    const ranges = since ? [{ after: first.next, since }] : splitRemaining(first.next, total - loaded, first.rows.length);
    const found: CatalogRow[][] = ranges.map(() => []);
    let nextRange = 0;
    let failed = false;
    const work = async () => {
      while (nextRange < ranges.length && !failed) {
        const index = nextRange++;
        let request: CatalogRequest | null = ranges[index];
        while (request && !failed) {
          const page: CatalogPage = await fetchPart(request);
          for (const row of page.rows) found[index].push(row);
          loaded += page.rows.length;
          total = page.total;
          if (!failed) onPage?.(page, loaded);
          request = page.next ? { ...request, after: page.next } : null;
        }
      }
    };
    await Promise.all(Array.from({ length: PARALLEL_PARTS }, () => work().catch((error: unknown) => {
      failed = true;
      throw error;
    })));
    return { rows: [first.rows, ...found].flat(), asOf: first.asOf, total };
  }

  async function fetchEverything() {
    let first = true;
    const all = await fetchAll(undefined, (page, loaded) => {
      if (state.complete) return;
      // Show the first part at once. The rest only moves the count, because
      // sorting and drawing the list for every part would slow the download.
      const catalog = first ? toCatalog(page.rows, scope) : {};
      first = false;
      publish({ ...catalog, loaded, total: page.total, failed: false });
    });
    rows = new Map(all.rows.map((row) => [row[0], row]));
    const at = deps.now();
    meta = { ...scope, format: CATALOG_FORMAT, asOf: all.asOf, fullAt: at, checkedAt: at };
    publish({ ...toCatalog(rows.values(), scope), complete: true, loaded: rows.size, total: rows.size, failed: false, checkedAt: at });
    await deps.saveCopy(meta, all.rows, true).catch(() => undefined);
  }

  /** False when the list no longer adds up and has to be fetched whole. */
  async function fetchChanges(from: CatalogCopyMeta): Promise<boolean> {
    const since = new Date(Date.parse(from.asOf) - OVERLAP_MS).toISOString();
    const changes = await fetchAll(since);
    const changed = changes.rows.filter((row) => JSON.stringify(rows.get(row[0])) !== JSON.stringify(row));
    for (const row of changed) rows.set(row[0], row);
    if (rows.size !== changes.total) return false;
    const at = deps.now();
    meta = { ...from, asOf: changes.asOf, checkedAt: at };
    publish({ ...(changed.length > 0 ? toCatalog(rows.values(), scope) : {}), failed: false, checkedAt: at });
    await deps.saveCopy(meta, changed, false).catch(() => undefined);
    return true;
  }

  async function run() {
    if (!triedCopy) {
      triedCopy = true;
      const copy = await deps.readCopy(scope).catch(() => null);
      if (copy && copy.rows.length > 0) {
        rows = new Map(copy.rows.map((row) => [row[0], row]));
        meta = copy.meta;
        publish({ ...toCatalog(rows.values(), scope), complete: true, loaded: rows.size, total: rows.size, checkedAt: meta.checkedAt });
      }
    }
    try {
      const recent = meta && deps.now() - meta.fullAt < FULL_REFRESH_MS ? meta : null;
      if (!recent || !(await fetchChanges(recent))) await fetchEverything();
    } catch {
      // With a complete list the register keeps selling from it, and the
      // staleness banner says how old it is.
      if (!state.complete) publish({ failed: true });
    }
  }

  return {
    /** Bring the items up to date. A call during a sync makes it run once more. */
    sync(): Promise<void> {
      if (running) {
        again = true;
        return running;
      }
      running = (async () => {
        do {
          again = false;
          await run();
        } while (again && !stopped);
      })().finally(() => {
        running = null;
      });
      return running;
    },
    stop() {
      stopped = true;
    },
  };
}
