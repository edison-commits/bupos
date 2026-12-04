/**
 * OFF-3 (t_0f3c3eee) — v4 day-projection substrate (ADR-0003 §Z-close).
 *
 * The acked+pending partition is the census the reconciliation trust rests
 * on: `ackPendingOp` moves an op from the queue to the acked census in ONE
 * idb transaction, so a kill/cut at the ack boundary lands on exactly one
 * side — the day total can neither double-count (acked + still-pending) nor
 * lose an op (gone from pending, never censused). The baseline round-trip
 * and the logout wipe round out the substrate contract.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import type { PendingTransaction } from "@/lib/offline/idb-store";

async function freshIdb() {
  const mod = (await import("fake-indexeddb")) as unknown as { IDBFactory?: new () => IDBFactory };
  const Ctor = mod.IDBFactory as new () => IDBFactory;
  (globalThis as { indexedDB?: unknown }).indexedDB = new Ctor();
}

async function freshModules() {
  vi.resetModules();
  return { idb: await import("@/lib/offline/idb-store") };
}

function saleEntry(id: string, grand: number): PendingTransaction {
  return {
    id,
    cart: {},
    tenders: [{ type: "cash", amount: grand }],
    approvedExceptions: [],
    totals: { subtotal: grand, modifiersTotal: 0, discountTotal: 0, taxTotal: 0, grandTotal: grand, itemCount: 1 },
    timestamp: "2026-12-03T10:00:00.000Z",
    employeeName: "A",
    attempts: 0,
    opType: "sale",
  };
}

const CONTRIBUTION = {
  salesCount: 1, noSaleCount: 0, returnCount: 0,
  grossCents: 1250, refundedCents: 0, tenderCents: { cash: 1250 }, unknownCount: 0,
};

describe("OFF-3 v4 substrate: the ack boundary", () => {
  beforeEach(async () => { await freshIdb(); });

  it("ackPendingOp drains pending + writes the census row in one breath; census partitions exactly", async () => {
    const { idb } = await freshModules();
    await idb.savePendingTransaction(saleEntry("s1", 12.5));
    await idb.savePendingTransaction(saleEntry("s2", 20));

    const outcome = await idb.ackPendingOp("s1", CONTRIBUTION);
    expect(outcome).toBe("acked");

    const pending = await idb.getPendingTransactions();
    const acked = await idb.getAckedOps();
    expect(pending.map((p) => p.id).sort()).toEqual(["s2"]);
    expect(acked.map((a) => a.id)).toEqual(["s1"]);
    // census: acked + pending == every op ever enqueued, exactly once
    expect(acked.length + pending.length).toBe(2);
    expect(acked[0].opType).toBe("sale");
    expect(acked[0].contribution).toEqual(CONTRIBUTION);
    expect(Number.isFinite(Date.parse(acked[0].ackedAt))).toBe(true);
  });

  it("kill/cut simulation: the twin-ack is idempotent — a repeated ack never double-census", async () => {
    const { idb } = await freshModules();
    await idb.savePendingTransaction(saleEntry("s1", 12.5));
    // engine A acks; a crash-ish duplicate from engine B converges
    expect(await idb.ackPendingOp("s1", CONTRIBUTION)).toBe("acked");
    const second = await idb.ackPendingOp("s1", CONTRIBUTION);
    expect(second).toBe("already-acked");
    const acked = await idb.getAckedOps();
    expect(acked.length).toBe(1);
    expect((await idb.getPendingTransactions()).length).toBe(0);
  });

  it("ack of an unknown op is a structured missing — never a fabricated census row", async () => {
    const { idb } = await freshModules();
    expect(await idb.ackPendingOp("ghost", CONTRIBUTION)).toBe("missing");
    expect(await idb.getAckedOps()).toEqual([]);
  });

  it("v4 stores exist on a fresh open (probe schema lockstep)", async () => {
    const { idb } = await freshModules();
    await idb.getPendingTransactions();
    const version = await new Promise<number>((resolve, reject) => {
      const req = indexedDB.open("basicuniformpos");
      req.onsuccess = () => { const v = req.result.version; const names = Array.from(req.result.objectStoreNames); req.result.close(); resolve(v + (names.includes("ackedOps") && names.includes("zMeta") ? 0 : -1)); };
      req.onerror = () => reject(req.error);
    });
    expect(version).toBe(4);
  });
});

describe("OFF-3 v4 substrate: day baseline + logout projection wipe", () => {
  beforeEach(async () => { await freshIdb(); });

  it("baseline round-trips verbatim; absent reads null", async () => {
    const { idb } = await freshModules();
    expect(await idb.getDayBaseline()).toBeNull();
    const baseline = {
      capturedAt: "2026-12-03T09:00:00.000Z",
      lines: { transactionCount: 3, gross: 41.5, refunded: 0, tenders: [{ type: "cash", count: 2, total: 21.5 }] },
    };
    await idb.saveDayBaseline(baseline);
    expect(await idb.getDayBaseline()).toEqual(baseline);
  });

  it("clearDayProjection wipes baseline + census, leaves the pending queue (unsynced = real money)", async () => {
    const { idb } = await freshModules();
    await idb.savePendingTransaction(saleEntry("s1", 12.5));
    await idb.ackPendingOp("s1", CONTRIBUTION);
    await idb.savePendingTransaction(saleEntry("s2", 7));
    await idb.saveDayBaseline({
      capturedAt: "2026-12-03T09:00:00.000Z",
      lines: { transactionCount: 0, gross: 0, refunded: 0, tenders: [] },
    });

    await idb.clearDayProjection();

    expect(await idb.getDayBaseline()).toBeNull();
    expect(await idb.getAckedOps()).toEqual([]);
    expect((await idb.getPendingTransactions()).map((p) => p.id)).toEqual(["s2"]);
  });
});

describe("OFF-3 kill/cut: the draft survives the pre-ack window (census)", () => {
  beforeEach(async () => { await freshIdb(); });

  it("draft op put → kill (fresh module load, same idb) → exactly one draft, census intact; then the ack moves it once", async () => {
    // session A: the operator records a draft; the enqueue put is the
    // durability boundary — the kill lands right after it, pre-ack.
    let idb = (await freshModules()).idb;
    await idb.enqueueTypedOp({
      id: "zdraft-1", cart: {}, tenders: [], approvedExceptions: [], totals: null,
      timestamp: "2026-12-03T18:00:00.000Z", employeeName: "K", attempts: 0,
      opType: "z_close_draft",
      opPayload: { draftTotals: { salesCount: 3, grossCents: 4120 }, drawerCounted: { cash: 260 } },
      preconditionStamps: { stamps: { pendingOps: 3, ackedSince: 1 } },
    });

    // ── kill / cut: the tab dies; a fresh session reopens the same idb ──
    idb = (await freshModules()).idb;

    const drafts = (await idb.getPendingTransactions()).filter((p) => p.opType === "z_close_draft");
    expect(drafts.map((d) => d.id)).toEqual(["zdraft-1"]); // census: exactly one, data intact
    expect((drafts[0].opPayload as { drawerCounted: { cash: number } }).drawerCounted.cash).toBe(260);
    expect(await idb.getAckedOps()).toEqual([]);

    // reconnect: the handoff parks it; operator resolves; the ack drains it
    // exactly once — the census partition never doubles or drops the draft.
    const { markZDraftAwaitingReview, Z_DRAFT_REVIEW_REASON } = await import("@/lib/offline/z-handoff");
    const entry = drafts[0];
    expect(await markZDraftAwaitingReview(entry)).toBe(true);
    expect(await markZDraftAwaitingReview({ ...entry, held: true, lastError: Z_DRAFT_REVIEW_REASON })).toBe(false);
    expect(await idb.ackPendingOp("zdraft-1", { salesCount: 0, noSaleCount: 0, returnCount: 0, grossCents: 0, refundedCents: 0, tenderCents: {}, unknownCount: 0 })).toBe("acked");
    expect(await idb.getPendingTransactions()).toEqual([]);
    expect((await idb.getAckedOps()).map((a) => a.id)).toEqual(["zdraft-1"]);
  });
});
