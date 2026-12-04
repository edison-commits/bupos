/**
 * OFF-2 (t_c83bcb8d) — typed-replay engine pins.
 *
 * The engine performs exactly ONE replay attempt per call (record-retry ≠
 * charge-retry: it never loops, never mutates the entry — callers own attempt
 * accounting). Server bodies are classified:
 *
 *   2xx + {duplicate:true}  → duplicate (crash-between-commit-and-remove is
 *                             idempotent by op id — replay lands here)
 *   2xx                     → committed
 *   non-2xx + structured {reason, retriable:false} → held, reason VERBATIM
 *                             (the dead-letter contract:
 *                             approval_matrix_changed / stock_exhausted /
 *                             return_window / unknown_op_type:<t>)
 *   anything else           → retryable, server text scrubed (R34-D6)
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

const state = vi.hoisted(() => ({ calls: [] as Array<{ body: Record<string, unknown> }> }));

const baseEntry = {
  id: "op-1",
  opType: "approval_consume",
  opPayload: { approval: { exceptionCode: "discountOver", triggerAmount: 12, pin: "1234", reasonCode: "r" }, approvalMatrixVersion: "am1" },
  cart: { items: [] },
  totals: { grandTotal: 10 },
  approvedExceptions: [],
  tenders: [],
  timestamp: "2026-12-04T00:00:00.000Z",
  employeeName: "A",
  attempts: 0,
} as unknown as import("@/lib/offline/idb-store").PendingTransaction;

describe("replayTypedOp", () => {
  let replayTypedOp: typeof import("@/lib/offline/typed-replay").replayTypedOp;

  const mockFetchOnce = (status: number, body: unknown) => {
    globalThis.fetch = (async (_url: unknown, init?: { body?: string }) => {
      state.calls.push({ body: JSON.parse(String(init?.body)) });
      return new Response(JSON.stringify(body), { status });
    }) as unknown as typeof fetch;
  };

  beforeEach(async () => {
    state.calls = [];
    vi.resetModules();
    ({ replayTypedOp } = await import("@/lib/offline/typed-replay"));
  });

  it("commits: one POST carrying the op-log serialization (opType + opPayload + provenance)", async () => {
    mockFetchOnce(200, { ok: true });
    const out = await replayTypedOp({ ...baseEntry });
    expect(out).toEqual({ kind: "committed" });
    expect(state.calls).toHaveLength(1);
    expect(state.calls[0].body).toMatchObject({ opType: "approval_consume", approvalMatrixVersion: "am1" });
  });

  it("duplicate: the server's {duplicate:true} ack removes-without-recommit (idempotent by op id)", async () => {
    mockFetchOnce(200, { duplicate: true, success: true });
    const out = await replayTypedOp({ ...baseEntry });
    expect(out).toEqual({ kind: "duplicate" });
  });

  it("held: structured non-retryable refusals keep the exact dead-letter reason verbatim", async () => {
    for (const reason of ["approval_matrix_changed", "stock_exhausted", "return_window"]) {
      state.calls = [];
      mockFetchOnce(409, { error: `refusal:${reason}`, reason, retriable: false });
      const out = await replayTypedOp({ ...baseEntry, id: `op-${reason}` });
      expect(out).toEqual({ kind: "held", reason });
    }
    const { DEAD_LETTER_REASONS } = await import("@/lib/offline/op-log");
    // the exact-string contract the route + UI both speak
    expect(DEAD_LETTER_REASONS.approvalMatrixChanged).toBe("approval_matrix_changed");
    expect(DEAD_LETTER_REASONS.stockExhausted).toBe("stock_exhausted");
    expect(DEAD_LETTER_REASONS.returnWindow).toBe("return_window");
  });

  it("retryable failures scrub server text (R34-D6) and never surface as held", async () => {
    mockFetchOnce(500, { error: "pg error DETAIL: Key (employee_id)=(3dbe1b5e-1111-4111-8111-111111111111) is not present in table employees. cash@x.co +1 (555) 123-4567" });
    const out = await replayTypedOp({ ...baseEntry });
    expect(out.kind).toBe("retry");
    if (out.kind === "retry") {
      // DETAIL trailer (and everything after it) is scrubbed
      expect(out.error).not.toMatch(/DETAIL:/);
      expect(out.error.length).toBeLessThanOrEqual(200);
    }
    // no DETAIL: keys/emails/phones still scrub in place
    mockFetchOnce(500, { error: "dup cash@x.co Key (a)=(b) +1 (555) 123-4567 tail" });
    const out2 = await replayTypedOp({ ...baseEntry, id: "op-2" });
    if (out2.kind === "retry") {
      expect(out2.error).toContain("[email]");
      expect(out2.error).toContain("Key (…)=(…)");
      expect(out2.error).toContain("[phone]");
    } else throw new Error("expected retry");
  });

  it("network failure is a retry (caller's attempt accounting), not a hold", async () => {
    globalThis.fetch = (async () => {
      throw new TypeError("Failed to fetch");
    }) as unknown as typeof fetch;
    const out = await replayTypedOp({ ...baseEntry });
    expect(out).toEqual({ kind: "retry", error: "Network error" });
  });

  it("held: a locally-unknown op shape never reaches the wire (serialize gate)", async () => {
    const out = await replayTypedOp({ ...baseEntry, opType: "refund" } as never);
    expect(out.kind).toBe("held");
    expect((out as { reason: string }).reason).toBe("unknown_op_type:refund");
    expect(state.calls).toHaveLength(0);
  });
});
