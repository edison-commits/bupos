/**
 * OFF-1 (t_876665e6) — typed op-log substrate pins (ADR-0003 §Op-log).
 *
 * Layers:
 *  - pure contract: op-type discrimination (legacy = sale, unknown = null),
 *    precondition capture (frozen at entry), replay serialization per type
 *    (sale parity with the legacy route body), amount-if-any for the queue UI;
 *  - IDB v3 migration (fake-indexeddb, real upgrade transaction): one-way
 *    v2→v3 stamps legacy rows `opType:"sale"` + adds `byOpType`, atomically,
 *    preserving row data; `onversionchange` releases the old connection so a
 *    newer-tab upgrade is never blocked (R76-FE-M behavior, now pinned);
 *  - enqueue path: typed ops keep their discriminant, preconditions freeze
 *    at the durability boundary, legacy callers are stamped `sale`.
 *
 * Red-before-green: the migration block was run against the v2 store
 * (receipt in docs/evidence/off1-op-log.md) before the version bump landed.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

import {
  OP_TYPES,
  OP_DEAD_LETTER_REASONS,
  OP_LABELS,
  opTypeOf,
  opAmount,
  captureOpPreconditions,
  serializeOpForReplay,
  type OpReplayPayload,
} from "@/lib/offline/op-log";

// ─── pure contract ───────────────────────────────────────────────────────────

describe("OFF-1 op-log: op-type discrimination", () => {
  it("legacy rows (no tag) read as sale — the v2 population, by construction", () => {
    expect(opTypeOf(undefined)).toBe("sale");
    expect(opTypeOf(null)).toBe("sale");
    expect(opTypeOf({})).toBe("sale");
    expect(opTypeOf({ opType: null })).toBe("sale");
  });

  it("every GA op type round-trips its discriminant", () => {
    for (const t of OP_TYPES) expect(opTypeOf({ opType: t })).toBe(t);
  });

  it("garbage tags are unknown (null) — never silently coerced to sale", () => {
    expect(opTypeOf({ opType: "refund" })).toBe(null);
    expect(opTypeOf({ opType: 7 })).toBe(null);
    expect(opTypeOf({ opType: {} })).toBe(null);
  });
});

describe("OFF-1 op-log: precondition capture (entity stamps at enqueue)", () => {
  it("freezes the stamp object; capturedAt defaults to entry time", () => {
    const p = captureOpPreconditions({ catalogVersion: "cat-41" });
    expect(Object.isFrozen(p)).toBe(true);
    expect(typeof p.capturedAt).toBe("string");
    expect(Number.isFinite(Date.parse(p.capturedAt as string))).toBe(true);
    expect(p.catalogVersion).toBe("cat-41");
  });

  it("copies caller stamps — later mutation of the source never edits the entry's claims", () => {
    const stamps = { stamps: { variant_123: 4 } };
    const p = captureOpPreconditions(stamps);
    stamps.stamps.variant_123 = 99;
    expect(p.stamps?.variant_123).toBe(4);
  });

  it("honors an explicit capturedAt (clock-injected tests) and omits unset stamps", () => {
    const p = captureOpPreconditions({ capturedAt: "2026-12-03T00:00:00.000Z", originSaleId: "sale-9" });
    expect(p.capturedAt).toBe("2026-12-03T00:00:00.000Z");
    expect("approvalMatrixVersion" in p).toBe(false);
    expect("stamps" in p).toBe(false);
  });
});

describe("OFF-1 op-log: replay serialization (route contract shapes)", () => {
  const base = { id: "op-1", timestamp: "2026-12-03T00:00:00.000Z" };

  it("sale/no_sale serialize with legacy body parity (cart/tenders/exceptions, id, timestamp)", () => {
    const entry = { ...base, cart: { items: [] }, tenders: [], approvedExceptions: ["X"] };
    for (const t of ["sale", "no_sale"] as const) {
      const r = serializeOpForReplay({ ...entry, opType: t });
      expect(r.ok).toBe(true);
      const p = (r as { ok: true; payload: OpReplayPayload }).payload;
      expect(p).toEqual({ opType: t, id: "op-1", timestamp: base.timestamp, cart: { items: [] }, tenders: [], approvedExceptions: ["X"] });
    }
  });

  it("return carries origin sale ref + server-issued total + preconditions", () => {
    const pre = captureOpPreconditions({ originSaleId: "srv-sale-1", returnWindowPolicyVersion: "rw-2" });
    const r = serializeOpForReplay({
      ...base, opType: "return",
      opPayload: { originSaleId: "srv-sale-1", returnTotal: 12.5 },
      preconditions: pre,
    });
    expect(r).toEqual({
      ok: true,
      payload: { opType: "return", id: "op-1", timestamp: base.timestamp, originSaleId: "srv-sale-1", returnTotal: 12.5, preconditions: pre },
    });
  });

  it("approval_consume carries the matrix version it consumed against", () => {
    const pre = captureOpPreconditions({ approvalMatrixVersion: "am-7" });
    const r = serializeOpForReplay({
      ...base, opType: "approval_consume",
      opPayload: { approvalMatrixVersion: "am-7", approval: { code: "MANAGER", employeeId: "e1" } },
      preconditions: pre,
    });
    expect(r.ok).toBe(true);
    expect((r as { ok: true; payload: Extract<OpReplayPayload, { opType: "approval_consume" }> }).payload.approvalMatrixVersion).toBe("am-7");
  });

  it("z_close_draft carries draft aggregates + drawer count, never a server close", () => {
    const pre = captureOpPreconditions({});
    const r = serializeOpForReplay({
      ...base, opType: "z_close_draft",
      opPayload: { draftTotals: { gross: 100 }, drawerCounted: { cash: 98 } },
      preconditions: pre,
    });
    expect(r.ok).toBe(true);
    const p = (r as { ok: true; payload: Extract<OpReplayPayload, { opType: "z_close_draft" }> }).payload;
    expect(p.draftTotals).toEqual({ gross: 100 });
    expect(p.drawerCounted).toEqual({ cash: 98 });
  });

  it("incomplete typed payloads refuse with a structured reason (no invented shape)", () => {
    const noTotal = serializeOpForReplay({ ...base, opType: "return", opPayload: {} });
    expect(noTotal).toEqual({ ok: false, reason: "op_payload_incomplete:return" });
    const noMatrix = serializeOpForReplay({ ...base, opType: "approval_consume", opPayload: {} });
    expect(noMatrix.ok).toBe(false);
    const noDraft = serializeOpForReplay({ ...base, opType: "z_close_draft", opPayload: {} });
    expect(noDraft.ok).toBe(false);
  });

  it("unknown tags refuse with the exact dead-letter reason string", () => {
    expect(serializeOpForReplay({ ...base, opType: "refund" })).toEqual({
      ok: false,
      reason: "unknown_op_type:refund",
    });
    expect(OP_DEAD_LETTER_REASONS.unknownOpType("refund")).toBe("unknown_op_type:refund");
    expect(OP_DEAD_LETTER_REASONS.replayPending("return")).toBe("op_replay_pending:return");
  });
});

describe("OFF-1 op-log: amount-if-any (queue UI)", () => {
  it("sale/no_sale surface the cart grand total; missing totals render — not 0", () => {
    expect(opAmount({ totals: { grandTotal: 42.5 } })).toBe(42.5);
    expect(opAmount({ opType: "no_sale", totals: {} })).toBe(null);
    expect(opAmount({})).toBe(null);
  });

  it("return surfaces the return total; approvals carry no money", () => {
    expect(opAmount({ opType: "return", opPayload: { returnTotal: 7.25 } })).toBe(7.25);
    expect(opAmount({ opType: "approval_consume", opPayload: {} })).toBe(null);
    expect(opAmount({ opType: "z_close_draft", opPayload: {} })).toBe(null);
  });

  it("labels exist for every type + unknown", () => {
    for (const t of [...OP_TYPES, "unknown"] as const) expect(OP_LABELS[t]).toBeTruthy();
  });
});

// ─── IDB v3 migration (real upgrade transaction via fake-indexeddb) ─────────

/** Fresh FDBFactory per test = isolated database universe (the module under test uses the global `indexedDB`). */
async function freshIdb() {
  // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
  const mod = (await import("fake-indexeddb")) as unknown as { IDBFactory?: new () => IDBFactory };
  const Ctor = mod.IDBFactory as new () => IDBFactory;
  const factory = new Ctor();
  (globalThis as { indexedDB?: unknown }).indexedDB = factory;
  return factory;
}

/** Fresh copy of the modules under test — idb-store caches its connection module-level. */
async function freshModules() {
  vi.resetModules();
  return {
    idb: await import("@/lib/offline/idb-store"),
    oplog: await import("@/lib/offline/op-log"),
  };
}

interface RawDB extends IDBDatabase { close(): void }

/** Provision a v2-shaped store with legacy rows, exactly as the v2 code did. */
async function seedLegacyV2(): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const req = indexedDB.open("basicuniformpos", 2);
    req.onupgradeneeded = () => {
      const db = req.result;
      db.createObjectStore("pendingTransactions", { keyPath: "id" });
      db.createObjectStore("catalog", { keyPath: "key" });
      db.createObjectStore("cartDrafts", { keyPath: "key" });
    };
    req.onsuccess = () => {
      const db = req.result;
      const tx = db.transaction("pendingTransactions", "readwrite");
      const store = tx.objectStore("pendingTransactions");
      store.put({ id: "legacy-1", cart: { items: [{ q: 1 }] }, tenders: [], attempts: 2, timestamp: "2026-12-01T10:00:00.000Z" });
      store.put({ id: "legacy-2", cart: { items: [] }, tenders: [], attempts: 0, timestamp: "2026-12-02T10:00:00.000Z" });
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => reject(tx.error);
    };
    req.onerror = () => reject(req.error);
  });
}

describe("OFF-1 IDB v3 one-way migration", () => {
    beforeEach(async () => {
    await freshIdb();
  });

  it("v2 store → v3: legacy rows stamped sale, data intact, byOpType index present, version 3", async () => {
    await seedLegacyV2();
    const { idb } = await freshModules();

    const rows = await idb.getPendingTransactions();
    expect(rows.map((r) => r.id).sort()).toEqual(["legacy-1", "legacy-2"]);
    for (const r of rows) expect(r.opType).toBe("sale");
    expect(rows.find((r) => r.id === "legacy-1")?.attempts).toBe(2);
    expect((rows.find((r) => r.id === "legacy-1")?.cart as { items: unknown[] }).items).toEqual([{ q: 1 }]);

    const meta = await new Promise<{ version: number; indexNames: string[] }>((resolve, reject) => {
      const req = indexedDB.open("basicuniformpos");
      req.onsuccess = () => {
        const db = req.result;
        const store = db.transaction("pendingTransactions").objectStore("pendingTransactions");
        resolve({ version: db.version, indexNames: Array.from(store.indexNames) });
        db.close();
      };
      req.onerror = () => reject(req.error);
    });
    expect(meta.version).toBe(3);
        expect(meta.indexNames).toContain("byOpType");
  });

  it("fresh v3 open provisions all stores + index; the enqueue path stamps legacy callers sale and freezes preconditions", async () => {
    const { idb } = await freshModules();
    await idb.savePendingTransaction({
      id: "plain", cart: {}, tenders: [], approvedExceptions: [], totals: {}, 
      timestamp: "2026-12-03T00:00:01.000Z", employeeName: "A", attempts: 0,
    });
    await idb.enqueueTypedOp({
      id: "ret-1", cart: {}, tenders: [], approvedExceptions: [], totals: {},
      timestamp: "2026-12-03T00:00:02.000Z", employeeName: "A", attempts: 0,
      opType: "return", opPayload: { originSaleId: "s1", returnTotal: 5 },
      preconditionStamps: { originSaleId: "s1", returnWindowPolicyVersion: "rw-2" },
    });

        const rows = await idb.getPendingTransactions();
    const plain = rows.find((r) => r.id === "plain");
    const ret = rows.find((r) => r.id === "ret-1");
    expect(plain?.opType).toBe("sale");
    expect(ret?.opType).toBe("return");
    expect(ret?.preconditions?.originSaleId).toBe("s1");
    expect(ret?.preconditions?.returnWindowPolicyVersion).toBe("rw-2");
    // (freeze holds at capture; the IDB put structured-clones, so read-back
    // equality of every stamped field is the durable contract)
    expect(ret?.preconditions).toEqual({
      capturedAt: ret?.preconditions?.capturedAt,
      originSaleId: "s1",
      returnWindowPolicyVersion: "rw-2",
    });
    expect(typeof ret?.preconditions?.capturedAt).toBe("string");
    // index is live: query it directly
    const byReturn = await new Promise<string[]>((resolve, reject) => {
      const req = indexedDB.open("basicuniformpos");
      req.onsuccess = () => {
        const db = req.result;
        const idx = db.transaction("pendingTransactions").objectStore("pendingTransactions").index("byOpType");
        const q = idx.getAll("return");
        q.onsuccess = () => { resolve((q.result as Array<{ id: string }>).map((r) => r.id)); db.close(); };
        q.onerror = () => reject(q.error);
      };
      req.onerror = () => reject(req.error);
    });
    expect(byReturn).toEqual(["ret-1"]);
  });

  it("onversionchange: the cached connection releases on a newer-version request — the upgrade completes unblocked (R76-FE-M pin)", async () => {
    const { idb } = await freshModules();
    await idb.getPendingTransactions(); // force the module's connection open (v3)

    // capture the module's live connection
    let conn: IDBDatabase | null = null;
    const origOpen = indexedDB.open.bind(indexedDB);
    (globalThis as { indexedDB: IDBFactory }).indexedDB = {
      open: (name: string, version?: number) => {
        const r = origOpen(name as never, version as never);
        // the first open after our spy is the module's cached instance reuse —
        // instead, track any connection to the db and keep the first v3 one
        void r; return r as IDBOpenDBRequest;
      },
    } as unknown as IDBFactory;
    // simpler: grab the live connection by opening readwrite ourselves is a DIFFERENT connection.
    // So: verify behaviorally — a v4 upgrade request must complete while the module holds its connection.
    const upgraded = new Promise<number>((resolve, reject) => {
      const req = indexedDB.open("basicuniformpos", 4);
      req.onupgradeneeded = () => { /* v4 shape change: none needed for the pin */ };
      req.onsuccess = () => { const db = req.result; const v = db.version; db.close(); resolve(v); };
      req.onerror = () => reject(req.error ?? new Error("upgrade failed"));
      req.onblocked = () => reject(new Error("upgrade blocked — onversionchange handler did not release the old connection"));
    });
    await expect(upgraded).resolves.toBe(4);
    void conn;
  });
});
