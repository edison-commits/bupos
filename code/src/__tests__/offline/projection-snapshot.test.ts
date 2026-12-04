/**
 * OFF-4 (t_c2f4fd33) — the projection snapshot carries captured-at + source
 * version per section (ADR-0002 rule 1 as extended by ADR-0003 acceptance 5),
 * legacy/pre-OFF-4 rows stay readable, and the probe's census (readProjection
 * Stamps) records what IS there — it never writes, never recreates.
 * fake-indexeddb, real upgrade transactions; fresh module copies per test
 * (idb-store caches its connection module-level) — same pattern as the
 * OFF-1 substrate oracle.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

async function freshIdb() {
  const mod = (await import("fake-indexeddb")) as unknown as { IDBFactory?: new () => IDBFactory };
  const Ctor = mod.IDBFactory as new () => IDBFactory;
  (globalThis as { indexedDB?: unknown }).indexedDB = new Ctor();
}

async function freshModules() {
  vi.resetModules();
  return { idb: await import("@/lib/offline/idb-store") };
}

/** Legacy row shape: pre-OFF-4 writer, no customers / no stamps. */
const LEGACY_SNAPSHOT = {
  key: "current",
  products: [{ id: "p1", updatedAt: "2026-12-01T10:00:00Z" }],
  variants: [],
  categories: [],
  inventory: [],
  cachedAt: "2026-12-02T09:00:00.000Z",
};

async function seedLegacyRow(): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const req = indexedDB.open("basicuniformpos", 3);
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const store of ["pendingTransactions", "catalog", "cartDrafts"]) {
        if (!db.objectStoreNames.contains(store)) {
          db.createObjectStore(store, { keyPath: store === "pendingTransactions" ? "id" : "key" });
        }
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      const tx = db.transaction("catalog", "readwrite");
      tx.objectStore("catalog").put(LEGACY_SNAPSHOT);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => reject(tx.error);
    };
    req.onerror = () => reject(req.error);
  });
}

describe("OFF-4 projection snapshot honesty", () => {
  beforeEach(async () => {
    await freshIdb();
  });

  it(" stamped write → census reads every section stamp verbatim; getCachedCatalog round-trips", async () => {
    const { idb } = await freshModules();
    const capturedAt = "2026-12-03T12:00:00.000Z";
    await idb.cacheCatalog({
      products: [{ id: "p1", updatedAt: "2026-12-03T10:00:00Z" }],
      variants: [{ id: "v1", updatedAt: "2026-12-03T09:00:00Z" }],
      categories: [],
      inventory: [],
      customers: [{ id: "c1", updatedAt: "2026-12-03T11:00:00Z" }],
      customerDisplay: { welcomeText: "Welcome" },
      cachedAt: capturedAt,
      catalogStamp: { capturedAt, sourceVersion: "v1;n=2;max=2026-12-03T10:00:00Z" },
      customerStamp: { capturedAt, sourceVersion: "v1;n=1;max=2026-12-03T11:00:00Z" },
      customerDisplayStamp: { capturedAt, sourceVersion: "v1;h=abcd1234" },
    });

    const view = await idb.readProjectionStamps();
    expect(view.catalog).toEqual({ capturedAt, sourceVersion: "v1;n=2;max=2026-12-03T10:00:00Z" });
    expect(view.customer).toEqual({ capturedAt, sourceVersion: "v1;n=1;max=2026-12-03T11:00:00Z" });
    expect(view.customerDisplay).toEqual({ capturedAt, sourceVersion: "v1;h=abcd1234" });
    expect(view.customerDisplayBranding).toBeNull();

    const snap = await idb.getCachedCatalog();
    expect(snap?.customers).toEqual([{ id: "c1", updatedAt: "2026-12-03T11:00:00Z" }]);
    expect(snap?.customerDisplay).toEqual({ welcomeText: "Welcome" });
  });

  it("legacy (pre-OFF-4) row: catalog stamp falls back to cachedAt/legacy, other sections null — never rewritten", async () => {
    await seedLegacyRow();
    const { idb } = await freshModules();

    const view = await idb.readProjectionStamps();
    expect(view.catalog).toEqual({ capturedAt: "2026-12-02T09:00:00.000Z", sourceVersion: "legacy" });
    expect(view.customer).toBeNull();
    expect(view.customerDisplay).toBeNull();

    // the read-back upgraded nothing: the row on disk is untouched
    const snap = await idb.getCachedCatalog();
    expect(snap?.customerStamp).toBeUndefined();
    expect(snap?.cachedAt).toBe("2026-12-02T09:00:00.000Z");
  });

  it("no snapshot at all: census is all-null (fresh profile), still no write", async () => {
    const { idb } = await freshModules();
    // touching the store creates the DB at v3 with empty stores (the canonical
    // upgrade) — the census then reports nulls, not invented stamps
    await idb.getPendingCount();
    const view = await idb.readProjectionStamps();
    expect(view).toEqual({
      catalog: null,
      customer: null,
      customerDisplay: null,
      customerDisplayBranding: null,
    });
  });

  it("customer-display branding record round-trips through the census", async () => {
    const { idb } = await freshModules();
    await idb.cacheCustomerDisplayBranding({
      branding: { displayName: "Basic Uniform", welcomeText: "Welcome!", accentColor: "#14b8a6" },
      stamp: { capturedAt: "2026-12-03T12:00:00.000Z", sourceVersion: "v1;h=facefeed" },
    });
    const view = await idb.readProjectionStamps();
    expect(view.customerDisplayBranding).toEqual({
      capturedAt: "2026-12-03T12:00:00.000Z",
      sourceVersion: "v1;h=facefeed",
    });
  });

  it("the probe's v3 op-log shape check: index present => no reason; absent => banner reason, never a fix", async () => {
    const { opLogIndexFinding } = await import("@/components/register/storage-probe");
    const ok = opLogIndexFinding(["byOpType"]);
    expect(ok).toEqual({ byOpTypeIndex: true, reason: null });
    const missing = opLogIndexFinding([]);
    expect(missing.byOpTypeIndex).toBe(false);
    expect(missing.reason).toContain('byOpType');
    expect(missing.reason).toContain("op-log v3 shape");
  });
});
