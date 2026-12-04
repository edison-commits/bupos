/**
 * WEB-9 (t_02cbceea) outbox reconciler + queue-partition unit suite.
 *
 * The reconciler is the ADR-0002 replay engine; these pins verify its
 * operator-facing contract without a browser or a DB (the end-to-end
 * cut-window legs live in e2e-web9/, the server parity in the integration
 * suite):
 *
 *   - FIFO drain, WEB-9-keyed entries only; legacy (keyless) rows are
 *     counted and left for sync-service — one queue, one engine per shape.
 *   - committed (fresh transaction id) vs resolved (duplicate winner) both
 *     remove the entry; the confirmed id lands in the result.
 *   - Server refusals (checkout-action NEXT_REDIRECT digests) hold the entry
 *     on the FIRST failure with the decoded, operator-readable reason.
 *   - Network-shaped failures count attempts; the entry is held as a poison
 *     letter after POISON_ATTEMPTS consecutive failures — never dropped.
 *   - includeHeld=false (idle pulse) skips held entries; includeHeld=true
 *     (explicit triggers) retries them once.
 *   - single-flight: concurrent triggers coalesce into one running pass.
 *
 * Run: npm test -- web9-outbox
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

// ── mocks (hoisted) ──────────────────────────────────────────────────────────
const idb = vi.hoisted(() => {
  const rows: Record<string, Record<string, unknown>> = {};
  const calls = { saves: 0, removes: 0 };
  return { rows, calls };
});

vi.mock("@/lib/offline/idb-store", () => {
  type Row = Record<string, unknown>;
  const clone = (r: Row): Row => JSON.parse(JSON.stringify(r));
  return {
    getPendingTransactions: async () => Object.values(idb.rows).map(clone),
    savePendingTransaction: async (entry: Row & { id: string }) => {
      idb.calls.saves++;
      idb.rows[String(entry.id)] = clone(entry);
    },
    removePendingTransaction: async (id: string) => {
      idb.calls.removes++;
      delete idb.rows[id];
    },
    releaseHeldEntry: async (id: string) => {
      const row = idb.rows[id];
      if (row) row.held = false;
    },
    // OFF-2 projection-cache exports (no-op state): the ack-time receipt
    // cache write resolves against the mocked store
    saveCachedReceipt: async () => undefined,
    getCachedReceipt: async () => null,
    getCachedReceipts: async () => [],
    clearCachedReceipts: async () => undefined,
    saveApprovalMatrixCache: async () => undefined,
    getApprovalMatrixCache: async () => null,
    // type-only export; the reconciler imports the type statically
  };
});

const checkout = vi.hoisted(() => ({
  impl: ((..._a: unknown[]) => ({ transactionId: "tx-default" })) as (...a: unknown[]) => unknown,
}));
vi.mock("@/app/register/checkout-action", () => ({
  checkoutAction: (...args: unknown[]) => Promise.resolve(checkout.impl(...args)),
}));

import {
  reconcileOutbox,
  refusalReasonFromError,
  POISON_ATTEMPTS,
  isReconcileInFlight,
} from "@/lib/offline/outbox-reconciler";
import { savePendingTransaction } from "@/lib/offline/idb-store";

// ── fixtures ─────────────────────────────────────────────────────────────────
function entry(over: Record<string, unknown> = {}): Record<string, unknown> & { id: string } {
  return {
    id: `offline-${Math.random().toString(36).slice(2, 8)}`,
    cart: { items: [], locationId: "loc", employeeId: "emp", registerSessionId: "rs" },
    tenders: [{ type: "cash", amount: 10 }],
    approvedExceptions: [],
    totals: { grandTotal: 10 },
    timestamp: new Date().toISOString(),
    employeeName: "Casey",
    attempts: 0,
    ...over,
  };
}

async function seed(... entries: (Record<string, unknown> & { id: string })[]) {
  for (const e of entries) await savePendingTransaction(e as never);
}

beforeEach(async () => {
  for (const k of Object.keys(idb.rows)) delete idb.rows[k];
  idb.calls.saves = 0;
  idb.calls.removes = 0;
  let n = 0;
  checkout.impl = () => ({ transactionId: `tx-${++n}` }) as unknown;
});

describe("WEB-9 reconciler: queue partition + drain", () => {
  it("drains keyed entries FIFO and leaves legacy (keyless) rows for sync-service", async () => {
    const older = entry({ idempotencyKey: "web6:org:cart-a", timestamp: "2026-01-01T10:00:00Z" });
    const newer = entry({ idempotencyKey: "web6:org:cart-b", timestamp: "2026-01-01T11:00:00Z" });
    const legacy = entry({ timestamp: "2026-01-01T09:00:00Z" }); // no key
    await seed(newer, older, legacy);

    const seen: string[] = [];
    let n = 0;
    checkout.impl = (...args: unknown[]) => {
      seen.push(args[3] as string);
      return { transactionId: `tx-${++n}` } as unknown;
    };
    const res = await reconcileOutbox();
    expect(seen).toEqual(["web6:org:cart-a", "web6:org:cart-b"]); // FIFO by capture time
    expect(res.committed).toBe(2);
    expect(res.legacy).toBe(1);
    expect(Object.keys(idb.rows)).toEqual([legacy.id]); // only the legacy row remains
    expect(res.confirmedTransactionIds).toEqual(["tx-1", "tx-2"]);
  });

  it("resolves a duplicate winner (non-transaction shape) and still removes the entry", async () => {
    await seed(entry({ idempotencyKey: "web6:org:cart-dup" }));
    checkout.impl = () => ({ duplicate: true, transaction: { id: "winner-tx" } }) as unknown;
    const res = await reconcileOutbox();
    expect(res.resolved).toBe(1);
    expect(res.committed).toBe(0);
    expect(idb.rows["web6:org:cart-dup"] === undefined || Object.keys(idb.rows).length === 0).toBe(true);
  });
});

describe("WEB-9 reconciler: failure classification", () => {
  it("holds on the FIRST redirect refusal with the decoded reason (ADR-0002 loud refusal)", async () => {
    await seed(entry({ idempotencyKey: "web6:org:cart-ref" }));
    checkout.impl = () => {
      const e = new Error("redirect");
      (e as Error & { digest?: string }).digest =
        "NEXT_REDIRECT;replace;/register?error=Stock%20gone%20for%20WEB9-VARIANT-A;308;/";
      throw e;
    };
    const res = await reconcileOutbox();
    expect(res.held).toBe(1);
    expect(res.failed).toBe(0);
    const row = Object.values(idb.rows)[0] as { held?: boolean; attempts: number; lastError?: string };
    expect(row.held).toBe(true);
    expect(row.attempts).toBe(1);
    expect(row.lastError).toBe("Stock gone for WEB9-VARIANT-A");
  });

  it("counts network failures; holds as a poison letter at POISON_ATTEMPTS, never drops", async () => {
    const e = entry({ idempotencyKey: "web6:org:cart-net" });
    await seed(e);
    checkout.impl = () => {
      throw new TypeError("Failed to fetch");
    };
    const first = await reconcileOutbox();
    expect(first.held).toBe(0);
    expect(first.failed).toBe(1);

    // release + two more failed passes → the third holds
    const row1 = Object.values(idb.rows)[0] as { held?: boolean };
    row1.held = false;
    const second = await reconcileOutbox();
    expect(second.failed).toBe(1);
    const row2 = Object.values(idb.rows)[0] as { held?: boolean; attempts: number };
    row2.held = false;
    const third = await reconcileOutbox();
    expect(third.held).toBe(1);
    const final = Object.values(idb.rows)[0] as { held?: boolean; attempts: number; lastError?: string };
    expect(final.attempts).toBe(POISON_ATTEMPTS);
    expect(final.held).toBe(true);
    expect(final.lastError).toContain("Failed to fetch");
    expect(Object.keys(idb.rows)).toHaveLength(1); // never silently dropped
  });

  it("scrubs PII out of persisted error text (R34-D6)", () => {
    const { reason } = refusalReasonFromError(
      new Error("contact jane.doe@example.com or +1 (555) 123-4567 DETAIL: at line 3"),
    );
    expect(reason).toContain("[email]");
    expect(reason).toContain("[phone]");
    expect(reason).not.toContain("DETAIL:");
    expect(reason.length).toBeLessThanOrEqual(200);
  });

  it("idle pulse (includeHeld:false) skips held entries; explicit triggers retry them", async () => {
    await seed(
      entry({ idempotencyKey: "web6:org:held", held: true, attempts: 3, lastError: "x" }),
      entry({ idempotencyKey: "web6:org:live" }),
    );
    let calls = 0;
    checkout.impl = () => {
      calls++;
      return { transactionId: "tx" } as unknown;
    };
    const pulse = await reconcileOutbox({ includeHeld: false });
    expect(pulse.skippedHeld).toBe(1);
    expect(calls).toBe(1);
    const explicit = await reconcileOutbox({ includeHeld: true });
    expect(explicit.skippedHeld).toBe(0);
    expect(calls).toBe(2);
  });
});

describe("WEB-9 reconciler: single-flight", () => {
  it("concurrent triggers coalesce into one running pass", async () => {
    await seed(entry({ idempotencyKey: "web6:org:sf" }));
    let resolves = 0;
    checkout.impl = () => {
      return new Promise((resolve) => {
        setTimeout(() => resolve({ transactionId: `tx-${++resolves}` }), 5);
      }) as unknown;
    };
    expect(isReconcileInFlight()).toBe(false);
    const a = reconcileOutbox();
    expect(isReconcileInFlight()).toBe(true);
    const b = reconcileOutbox();
    const [ra, rb] = await Promise.all([a, b]);
    expect(ra).toBe(rb); // the same run, not a second pass
    expect(resolves).toBe(1);
    expect(isReconcileInFlight()).toBe(false);
  });
});
