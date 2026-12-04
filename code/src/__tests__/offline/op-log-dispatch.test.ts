/**
 * OFF-1 (t_876665e6) — typed dispatch pins for both replay engines.
 *
 *   sync-service (legacy, keyless lane): sale/no_sale keep the byte-identical
 *   legacy route body (ADR-0003 acceptance 4 — the online/bypass contract is
 *   untouched); typed ops hold with the structured stub reason (no network, no
 *   money path — record-retry ≠ charge-retry); unknown tags dead-letter with
 *   `unknown_op_type:<tag>` without a guessed shape.
 *
 *   reconciler (WEB-9 keyed lane): the checkout-action replay is sale-shaped;
 *   typed/unknown entries hold with the same structured reasons and never
 *   commit as sales.
 *
 * Route contract: /api/offline-sync rejects unknown opType with structured
 * `{ reason: "unknown_op_type" }` (validated at the zod+route layer in the
 * integration suite; the exact rejection shape is pinned in
 * api/offline-sync-payload.test.ts's successor assertions below via the
 * shared OP_TYPES source of truth).
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

// ── hoisted fakes ────────────────────────────────────────────────────────────
const idb = vi.hoisted(() => {
  const rows: Record<string, Record<string, unknown>> = {};
  return { rows };
});

const fetchState = vi.hoisted(() => ({ calls: [] as Array<{ url: string; body: Record<string, unknown> }> }));

const checkoutState = vi.hoisted(() => ({ calls: [] as unknown[][] }));

vi.mock("@/lib/offline/idb-store", () => {
  const clone = (r: Record<string, unknown>): Record<string, unknown> => JSON.parse(JSON.stringify(r));
  return {
    getPendingTransactions: async () => Object.values(idb.rows).map(clone),
    savePendingTransaction: async (entry: Record<string, unknown> & { id: string }) => {
      idb.rows[String(entry.id)] = clone(entry);
    },
    removePendingTransaction: async (id: string) => {
      delete idb.rows[id];
    },
    releaseHeldEntry: async (id: string) => {
      const row = idb.rows[id];
      if (row) row.held = false;
    },
    // OFF-2 projection-cache helpers (unused state; present so the committed
    // sale path's ack-time receipt cache write resolves)
    saveCachedReceipt: async () => undefined,
    getCachedReceipt: async () => null,
    getCachedReceipts: async () => [],
    clearCachedReceipts: async () => undefined,
    saveApprovalMatrixCache: async () => undefined,
    getApprovalMatrixCache: async () => null,
  };
});

vi.mock("@/app/register/checkout-action", () => ({
  checkoutAction: async (...args: unknown[]) => {
    checkoutState.calls.push(args);
    return { transactionId: `tx-${checkoutState.calls.length}` };
  },
}));

const baseEntry = {
  cart: { items: [] },
  tenders: [],
  approvedExceptions: [] as string[],
  totals: { grandTotal: 10 },
  timestamp: "2026-12-03T00:00:00.000Z",
  employeeName: "A",
  attempts: 0,
};

describe("OFF-1 sync-service typed dispatch (legacy, keyless lane)", () => {
  let syncPendingTransactions: typeof import("@/lib/offline/sync-service").syncPendingTransactions;

  beforeEach(async () => {
    for (const k of Object.keys(idb.rows)) delete idb.rows[k];
    fetchState.calls = [];
    globalThis.fetch = (async (url: unknown, init?: { body?: string }) => {
      fetchState.calls.push({ url: String(url), body: JSON.parse(String(init?.body)) });
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as unknown as typeof fetch;
    vi.resetModules();
    ({ syncPendingTransactions } = await import("@/lib/offline/sync-service"));
  });

  it("legacy sale body stays byte-identical: no opType leaks into the route payload", async () => {
    idb.rows["s1"] = { ...baseEntry, id: "s1" };
    const res = await syncPendingTransactions();
    expect(res.synced).toBe(1);
    expect(fetchState.calls).toHaveLength(1);
    expect(fetchState.calls[0].url).toBe("/api/offline-sync");
    expect(Object.keys(fetchState.calls[0].body).sort()).toEqual(
      ["approvedExceptions", "cart", "id", "tenders", "timestamp"],
    );
    const store = await import("@/lib/offline/idb-store");
    expect(await store.getPendingTransactions()).toEqual([]);
  });

  it("WEB-9-keyed entries are skipped for the reconciler (partition unchanged)", async () => {
    idb.rows["s2"] = { ...baseEntry, id: "s2", idempotencyKey: "web6:o:c1" };
    const res = await syncPendingTransactions();
    expect(res.skipped).toBe(1);
    expect(fetchState.calls).toHaveLength(0);
  });

<<<<<<< HEAD
  it("typed ops (return/approval_consume) hold with the structured stub reason — no network, no money path", async () => {
    for (const [i, t] of ["return", "approval_consume"].entries()) {
      idb.rows[`t${i}`] = {
        ...baseEntry, id: `t${i}`, opType: t,
        opPayload: { originSaleId: "s", returnTotal: 1, approvalMatrixVersion: "am", approval: {} },
      };
    }
    const res = await syncPendingTransactions();
    expect(res.failed).toBe(2);
    expect(fetchState.calls).toHaveLength(0);
    const store = await import("@/lib/offline/idb-store");
    const rows = await store.getPendingTransactions();
    for (const t of ["return", "approval_consume"]) {
      const row = rows.find((r) => r.id === `t${["return", "approval_consume"].indexOf(t)}`);
      expect(row?.held).toBe(true);
      expect(row?.lastError).toBe(`op_replay_pending:${t}`);
      expect(row?.attempts).toBeGreaterThan(0);
    }
    // held stubs are operator-visible queue state (attempts at MAX); the
    // result's deadLetters list is the pre-run snapshot — the store is the truth.
    expect(res.deadLetters).toEqual([]);
=======
  const typedPayload = (t: string): Record<string, unknown> =>
    t === "return"
      ? { originSaleId: "s", returnTotal: 1 }
      : t === "approval_consume"
        ? { approval: { exceptionCode: "discountOver" }, approvalMatrixVersion: "am" }
        : { draftTotals: {}, drawerCounted: {} };

  it("OFF-2: return/approval_consume replay through the typed engine (one POST each, removed on commit); z_close_draft keeps the structured hold until OFF-3", async () => {
    for (const [i, t] of ["return", "approval_consume", "z_close_draft"].entries()) {
      idb.rows[`t${i}`] = { ...baseEntry, id: `t${i}`, opType: t, opPayload: typedPayload(t) };
    }
    const res = await syncPendingTransactions();
    expect(res.synced).toBe(2);
    expect(res.failed).toBe(1); // z_close_draft hold
    expect(fetchState.calls).toHaveLength(2);
    expect(fetchState.calls.map((c) => c.body.opType).sort()).toEqual(["approval_consume", "return"]);
    const store = await import("@/lib/offline/idb-store");
    const rows = await store.getPendingTransactions();
    expect(rows).toHaveLength(1);
    expect(rows[0].id).toBe("t2");
    expect(rows[0].held).toBe(true);
    expect(rows[0].lastError).toBe("op_replay_pending:z_close_draft");
    expect(rows[0].attempts).toBeGreaterThan(0);
  });

  it("OFF-2: structured server refusals hold the legacy lane with the exact dead-letter reason (no retry loop)", async () => {
    idb.rows["t9"] = { ...baseEntry, id: "t9", opType: "return", opPayload: typedPayload("return") };
    globalThis.fetch = (async (_u: unknown, init?: { body?: string }) => {
      fetchState.calls.push({ url: "/api/offline-sync", body: JSON.parse(String(init?.body)) });
      return new Response(JSON.stringify({ error: "Return window elapsed", reason: "return_window", retriable: false }), { status: 409 });
    }) as unknown as typeof fetch;
    const res = await syncPendingTransactions();
    expect(res.synced).toBe(0);
    const store = await import("@/lib/offline/idb-store");
    const [row] = await store.getPendingTransactions();
    expect(row.held).toBe(true);
    expect(row.lastError).toBe("return_window");
    expect(fetchState.calls).toHaveLength(1); // one attempt per pass — never a loop
>>>>>>> e31c35a6 (off2: fixtures — typed-replay engine pins (one-shot, verbatim dead-letter reasons, R34-D6 scrub), OFF-2 dispatch re-anchor (return/approval_consume replay live, z_close hold intact), route replay fixtures (approval burn symmetry + matrix gate + idempotent op id; return window/manager-gate/cross-location/verbatim-total/idempotent off2ret))
  });

  // OFF-3 (t_0f3c3eee) re-anchor: the OFF-1 z_close_draft stub is replaced by
  // the real reconciliation handoff — the draft parks in the operator-review
  // state; the server Z stays the only close (ADR-0003 §Z-close).
  it("z_close_draft hands off to operator review — held once, attempts untouched, idempotent on re-run", async () => {
    idb.rows["z1"] = {
      ...baseEntry, id: "z1", opType: "z_close_draft",
      opPayload: { draftTotals: { gross: 10 }, drawerCounted: { cash: 10 } },
    };
    const res = await syncPendingTransactions();
    expect(res.failed).toBe(1);
    expect(fetchState.calls).toHaveLength(0);
    const store = await import("@/lib/offline/idb-store");
    let row = (await store.getPendingTransactions()).find((r) => r.id === "z1");
    expect(row?.held).toBe(true);
    expect(row?.lastError).toBe("z_draft_awaiting_review");
    const attemptsAfterFirst = row?.attempts;
    expect(attemptsAfterFirst).toBe(0);

    // reconnect-style re-run: the handoff re-writes nothing, counts nothing
    const res2 = await syncPendingTransactions();
    expect(res2.failed).toBe(0);
    row = (await store.getPendingTransactions()).find((r) => r.id === "z1");
    expect(row?.attempts).toBe(attemptsAfterFirst);
    expect(row?.lastError).toBe("z_draft_awaiting_review");
  });

  it("unknown op tags dead-letter with the exact structured reason, never coerced to sale", async () => {
    idb.rows["u1"] = { ...baseEntry, id: "u1", opType: "refund" };
    const res = await syncPendingTransactions();
    expect(res.failed).toBe(1);
    expect(fetchState.calls).toHaveLength(0);
    const store = await import("@/lib/offline/idb-store");
    const [row] = await store.getPendingTransactions();
    expect(row.lastError).toBe("unknown_op_type:refund");
    expect(row.held).toBe(true);
    expect(row.attempts).toBe(10);
  });
});

describe("OFF-1 reconciler typed hold (WEB-9 keyed lane)", () => {
  let reconcileOutbox: typeof import("@/lib/offline/outbox-reconciler").reconcileOutbox;

  beforeEach(async () => {
    for (const k of Object.keys(idb.rows)) delete idb.rows[k];
    checkoutState.calls = [];
    globalThis.fetch = (async () => new Response("{}", { status: 200 })) as unknown as typeof fetch;
    vi.resetModules();
    ({ reconcileOutbox } = await import("@/lib/offline/outbox-reconciler"));
  });

  it("keyed legacy sale replays through checkoutAction under its persisted key", async () => {
    idb.rows["k1"] = { ...baseEntry, id: "k1", idempotencyKey: "web6:o:c1" };
    const res = await reconcileOutbox();
    expect(res.committed).toBe(1);
    expect(res.confirmedTransactionIds).toEqual(["tx-1"]);
    expect(checkoutState.calls[0][3]).toBe("web6:o:c1");
    expect(idb.rows["k1"]).toBeUndefined();
  });

  it("OFF-2: keyed typed ops replay through the typed engine — never a sale-shaped commit", async () => {
    idb.rows["k2"] = { ...baseEntry, id: "k2", idempotencyKey: "web6:o:c2", opType: "return", opPayload: { originSaleId: "x", returnTotal: 3 } };
    const res = await reconcileOutbox();
    expect(res.committed).toBe(1);
    expect(res.confirmedTransactionIds).toEqual(["k2"]);
    expect(checkoutState.calls).toHaveLength(0); // sale engine untouched
    expect(idb.rows["k2"]).toBeUndefined();
  });

  it("OFF-2: keyed structured refusals hold with the exact reason; duplicate acks also resolve", async () => {
    idb.rows["k5"] = { ...baseEntry, id: "k5", idempotencyKey: "web6:o:c5", opType: "approval_consume", opPayload: { approval: {}, approvalMatrixVersion: "am" } };
    globalThis.fetch = (async () => new Response(JSON.stringify({ error: "matrix rotated", reason: "approval_matrix_changed", retriable: false }), { status: 409 })) as unknown as typeof fetch;
    const held = await reconcileOutbox();
    expect(held.held).toBe(1);
    expect(idb.rows["k5"].held).toBe(true);
    expect(idb.rows["k5"].lastError).toBe("approval_matrix_changed");
    globalThis.fetch = (async () => new Response(JSON.stringify({ duplicate: true }), { status: 200 })) as unknown as typeof fetch;
    const dup = await reconcileOutbox({ includeHeld: true });
    expect(dup.resolved).toBe(1);
    expect(idb.rows["k5"]).toBeUndefined();
  });

  it("keyed unknown tags hold with unknown_op_type", async () => {
    idb.rows["k3"] = { ...baseEntry, id: "k3", idempotencyKey: "web6:o:c3", opType: "refund" };
    const res = await reconcileOutbox();
    expect(res.held).toBe(1);
    expect(idb.rows["k3"].lastError).toBe("unknown_op_type:refund");
  });

  it("held typed ops are skipped by the idle pulse (includeHeld:false), retried once on explicit triggers", async () => {
    idb.rows["k4"] = { ...baseEntry, id: "k4", idempotencyKey: "web6:o:c4", opType: "z_close_draft", opPayload: {}, held: true, attempts: 1 };
    const idle = await reconcileOutbox({ includeHeld: false });
    expect(idle.skippedHeld).toBe(1);
    const explicit = await reconcileOutbox({ includeHeld: true });
    expect(explicit.held).toBe(1);
    expect(idb.rows["k4"].held).toBe(true);
  });
});

describe("OFF-1 route contract: offlineSyncSchema opType", () => {
  it("absent opType parses as the legacy sale body (byte-parity with pre-OFF-1 clients)", async () => {
    const { offlineSyncSchema } = await import("@/lib/validation/schemas");
    const body = { id: "01234567-89ab-4def-89ab-567890abcdef", cart: {}, tenders: [] };
    const v = offlineSyncSchema.safeParse(body);
    expect(v.success).toBe(true);
  });

  it("opType is a passthrough string — known-value enforcement (structured unknown_op_type 400) lives in the route", async () => {
    const { offlineSyncSchema } = await import("@/lib/validation/schemas");
    const { OP_TYPES } = await import("@/lib/offline/op-log");
    const body = { id: "01234567-89ab-4def-89ab-567890abcdef", cart: {}, tenders: [], opType: "anything" };
    expect(offlineSyncSchema.safeParse(body).success).toBe(true);
    // the route's known-set is exactly the contract union — single source of truth
    expect([...OP_TYPES]).toEqual(["sale", "no_sale", "return", "approval_consume", "z_close_draft"]);
  });
});
