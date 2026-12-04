/**
 * OFF-2 (t_c83bcb8d) — /api/offline-sync typed-replay branch fixtures.
 *
 * The route's replay branches are the single replay authority (ADR-0003):
 * every assertion here pins SERVER-side revalidation against a scripted
 * client — the client's claims are never trusted.
 *
 *   approval_consume — matrix-version gate (`approval_matrix_changed`),
 *     symmetric pending-row burn + same-tx audit (R49), idempotent burn by
 *     op id, live PIN/permission re-verification at replay.
 *   return — shared commit core: structured `return_window` refusal, live
 *     manager gate (R38 parity), cross-location rule, 404 on a vanished
 *     sale, verbatim-total happy path (refund rederived from the sale row).
 *
 * `stock_exhausted` is behaviorally pinned in the e2e offline-parity suite
 * (real inventory race) — see docs/evidence/off2-returns-approvals.md.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

const db = vi.hoisted(() => ({
  log: [] as Array<{ sql: string; values?: unknown[] }>,
  script: [] as Array<{ match: RegExp; rows?: unknown[]; throw?: { code: string; constraint: string } }>,
}));
const creds = vi.hoisted(() => ({ byPin: null as null | { employeeId: string } }));
const ctx = vi.hoisted(() => ({
  employeeId: "11111111-1111-4111-8111-111111111111",
  roleKey: "manager",
  locationIds: ["22222222-2222-4222-8222-222222222222"],
}));

const MANAGER_ID = "33333333-3333-4333-8333-333333333333";

vi.mock("@/lib/api/with-auth", () => ({
  withDualAuth: (_perm: unknown, handler: (req: unknown, c: unknown) => Promise<Response>) =>
    async (req: unknown) =>
      handler(req, {
        orgId: "org-1",
        registerSession: {
          employee: { id: ctx.employeeId, roleKey: ctx.roleKey, locationIds: ctx.locationIds },
          registerSession: { id: "sess-1" },
          location: { id: "loc-1" },
        },
      }),
}));

vi.mock("@/lib/supabase-rest", () => ({
  orgTx: async () => ({
    query: async (sql: string, values?: unknown[]) => {
      db.log.push({ sql, values });
      const hit = db.script.find((s) => s.match.test(sql));
      if (hit?.throw) {
        const e = new Error(`duplicate key value violates unique constraint "${hit.throw.constraint}"`) as Error & { code?: string; constraint?: string };
        e.code = hit.throw.code;
        e.constraint = hit.throw.constraint;
        throw e;
      }
      return { rows: hit?.rows ?? [], rowCount: hit?.rows?.length ?? 0 };
    },
    release: () => undefined,
  }),
}));

vi.mock("@/lib/config/register-config", () => ({
  readRegisterConfigWith: async () => ({ approvalThresholds: THRESHOLDS, loyalty: {} }),
}));

vi.mock("@/lib/persistence/postgres-store", () => ({
  pgInsertAuditEvent: async () => undefined,
  pgFindCredentialByPin: async () => creds.byPin,
}));
vi.mock("@/lib/cache/inventory-cache", () => ({ invalidateInventoryCache: async () => undefined }));
vi.mock("@/lib/persistence/postgres-read-store", () => ({ invalidateStoreCache: async () => undefined }));

import { defaultApprovalThresholds as THRESHOLDS } from "@/lib/config/thresholds";
import { approvalMatrixVersionOf } from "@/lib/config/approval-matrix-version";
import type { NextRequest } from "next/server";

const VERSION = approvalMatrixVersionOf(THRESHOLDS);

const post = async (body: unknown) => {
  const { POST } = await import("@/app/api/offline-sync/route");
  return POST({ json: async () => body } as NextRequest);
};

const resetDb = () => {
  db.log = [];
  db.script = [];
  creds.byPin = { employeeId: MANAGER_ID };
};

const saleRow = (daysOld: number, locationId: string | null, snapshot: unknown) => [
  {
    id: "tx-1",
    grand_total: "25.00",
    subtotal: "25.00",
    discount_total: "0",
    tax_total: "0",
    cart_snapshot: typeof snapshot === "string" ? snapshot : JSON.stringify(snapshot),
    location_id: locationId,
    created_at: new Date(Date.now() - daysOld * 86_400_000).toISOString(),
  },
];

const SALE_SNAPSHOT = { items: [{ productVariantId: "88888888-8888-4888-8888-888888888888", quantity: 2, unitPrice: 10 }] };

describe("POST /api/offline-sync — approval_consume replay", () => {
  beforeEach(() => {
    resetDb();
    ctx.roleKey = "manager";
    ctx.employeeId = "11111111-1111-4111-8111-111111111111";
  });

  const approvalOp = (over: Record<string, unknown> = {}) => ({
    opType: "approval_consume",
    id: "aaaaaaa1-0000-4000-8000-000000000001",
    timestamp: new Date().toISOString(),
    approvalMatrixVersion: VERSION,
    approval: { exceptionCode: "discount_threshold", triggerAmount: 12, pin: "4561", reasonCode: "mgr ok" },
    ...over,
  });

  it("happy path: burns the pending row symmetrically with the online path + same-tx R49 audit", async () => {
    db.script.push({ match: /FROM employees WHERE id/, rows: [{ id: MANAGER_ID, role_key: "manager", is_active: true }] });
    const res = await post(approvalOp());
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ success: true, duplicate: false, exceptionId: "aaaaaaa1-0000-4000-8000-000000000001" });
    const burn = db.log.find((l) => l.sql.includes("INSERT INTO register_session_exceptions"));
    expect(burn).toBeDefined();
    expect(burn?.values).toEqual([
      "aaaaaaa1-0000-4000-8000-000000000001", "sess-1", "discount_threshold", MANAGER_ID, 12,
    ]);
    const audit = db.log.find((l) => l.sql.includes("INSERT INTO audit_events"));
    expect(audit).toBeDefined();
    const payload = JSON.parse(String(audit?.values?.[5])) as Record<string, unknown>;
    expect(payload).toMatchObject({
      exception_code: "discount_threshold",
      approver_employee_id: MANAGER_ID,
      cashier_employee_id: "11111111-1111-4111-8111-111111111111",
      offline_replay: true,
      op_id: "aaaaaaa1-0000-4000-8000-000000000001",
      approval_matrix_version: VERSION,
    });
    expect(db.log.some((l) => l.sql.trim() === "COMMIT")).toBe(true);
  });

  it("matrix-version mismatch dead-letters approval_matrix_changed (never a silently stale threshold)", async () => {
    const res = await post(approvalOp({ approvalMatrixVersion: "stale-matrix" }));
    expect(res.status).toBe(409);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.reason).toBe("approval_matrix_changed");
    expect(body.retriable).toBe(false);
    expect(body.capturedVersion).toBe("stale-matrix");
    expect(body.currentVersion).toBe(VERSION);
    expect(db.log.some((l) => l.sql.includes("INSERT INTO register_session_exceptions"))).toBe(false);
  });

  it("replayed op id is idempotent: duplicate ack, no second burn (record-retry ≠ charge-retry)", async () => {
    db.script.push({ match: /FROM employees WHERE id/, rows: [{ id: MANAGER_ID, role_key: "manager", is_active: true }] });
    db.script.push({ match: /FROM register_session_exceptions WHERE id = \$1/, rows: [{ id: "aaaaaaa1-0000-4000-8000-000000000001" }] });
    const res = await post(approvalOp());
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.duplicate).toBe(true);
    expect(db.log.some((l) => l.sql.includes("INSERT INTO register_session_exceptions"))).toBe(false);
  });

  it("PIN re-verified live at replay: unknown PIN refuses 403 before any burn", async () => {
    creds.byPin = null;
    const res = await post(approvalOp());
    expect(res.status).toBe(403);
    expect(((await res.json()) as Record<string, unknown>).error).toMatch(/Invalid manager PIN/);
    expect(db.log.some((l) => l.sql.includes("INSERT INTO register_session_exceptions"))).toBe(false);
  });

  it("self-approval by a non-owner refuses (online parity)", async () => {
    ctx.employeeId = MANAGER_ID; // approver == cashier, role manager (not owner)
    db.script.push({ match: /FROM employees WHERE id/, rows: [{ id: MANAGER_ID, role_key: "manager", is_active: true }] });
    const res = await post(approvalOp());
    expect(res.status).toBe(403);
    expect(((await res.json()) as Record<string, unknown>).error).toMatch(/different manager/);
  });

  it("server re-verifies the trigger against the (version-equal) matrix — client claim cannot under-trigger", async () => {
    const res = await post(approvalOp({ approval: { exceptionCode: "discount_threshold", triggerAmount: 3, pin: "4561", reasonCode: "x" } }));
    expect(res.status).toBe(400);
    expect(((await res.json()) as Record<string, unknown>).error).toMatch(/does not exceed/);
  });
});

describe("POST /api/offline-sync — return replay (shared commit core)", () => {
  beforeEach(() => {
    resetDb();
    ctx.roleKey = "manager";
  });

  const returnOp = (over: Record<string, unknown> = {}) => ({
    opType: "return",
    id: "bbbbbbb1-0000-4000-8000-000000000001",
    timestamp: new Date().toISOString(),
    originSaleId: "99999999-9999-4999-8999-999999999999",
    returnTotal: 10,
    items: [{ variantId: "88888888-8888-4888-8888-888888888888", quantity: 1 }],
    refundMethod: "original_tender",
    ...over,
  });

  it("return window passed → structured dead-letter reason return_window", async () => {
    db.script.push({ match: /FROM transactions WHERE id = \$1 AND organization_id = \$2 AND status/, rows: saleRow(40, "loc-1", SALE_SNAPSHOT) });
    const res = await post(returnOp());
    expect(res.status).toBe(409);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.reason).toBe("return_window");
    expect(body.retriable).toBe(false);
  });

  it("vanished sale → 404, no partial books", async () => {
    const res = await post(returnOp());
    expect(res.status).toBe(404);
    expect(((await res.json()) as Record<string, unknown>).error).toMatch(/Transaction not found/);
    expect(db.log.some((l) => l.sql.includes("INSERT INTO returns"))).toBe(false);
  });

  it("cashier over-threshold return without a captured PIN refuses (R38 parity on the offline lane)", async () => {
    ctx.roleKey = "cashier";
    db.script.push({ match: /FROM transactions WHERE id = \$1 AND organization_id = \$2 AND status/, rows: saleRow(1, "loc-1", SALE_SNAPSHOT) });
    const res = await post(returnOp({ returnTotal: 45 })); // >= returnWithoutManagerOver (40)
    expect(res.status).toBe(403);
    expect(((await res.json()) as Record<string, unknown>).error).toMatch(/Manager must process/);
  });

  it("cashier cross-location return refuses; manager may cross (R31-H11 parity)", async () => {
    ctx.roleKey = "cashier";
    ctx.locationIds = ["22222222-2222-4222-8222-222222222222"];
    db.script.push({ match: /FROM transactions WHERE id = \$1 AND organization_id = \$2 AND status/, rows: saleRow(1, "loc-OTHER", SALE_SNAPSHOT) });
    const res = await post(returnOp({ returnTotal: 10 }));
    expect(res.status).toBe(403);
    expect(((await res.json()) as Record<string, unknown>).error).toMatch(/originating location/);
  });

  it("happy path: refund rederived from the sale (verbatim-total), restock + negative tender + audit in ONE tx", async () => {
    db.script.push(
      { match: /FROM transactions WHERE id = \$1 AND organization_id = \$2 AND status/, rows: saleRow(1, "loc-1", SALE_SNAPSHOT) },
      { match: /FROM return_lines rl/, rows: [] },
      { match: /cart_snapshot->>'originalTransactionId'/, rows: [] },
      { match: /FROM locations WHERE id/, rows: [{ name: "Main St" }] },
      { match: /FROM returns WHERE organization_id = \$1 AND return_number LIKE/, rows: [{ cnt: 3 }] },
      { match: /tt.tender_type, SUM\(tt.amount\)/, rows: [{ tender_type: "card", total: "25.00" }] },
      { match: /prior_refunds/, rows: [{ prior_refunds: "0" }] },
      { match: /cash_tendered/, rows: [{ cash_tendered: "25.00" }] },
      { match: /INSERT INTO returns \(/, rows: [{ id: "66666666-6666-4666-8666-666666666666" }] },
    );
    const res = await post(returnOp());
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.success).toBe(true);
    expect(body.refund_amount).toBe(10); // server-rederived: 1 × $10 paid unit — op claimed the same, a lying op gets the server number
    expect(body.return_id).toBeTruthy();
    // restock at the ORIGINAL sale's location, +1 unit
    const restock = db.log.find((l) => l.sql.includes("INSERT INTO inventory_levels"));
    expect(restock).toBeDefined();
    // unnest-array upsert shape: org, location, variant ids, qtys
    expect(restock?.values?.[0]).toBe("org-1");
    expect(restock?.values?.[1]).toBe("loc-1");
    expect(restock?.values?.[2]).toEqual(["88888888-8888-4888-8888-888888888888"]);
    expect(restock?.values?.[3]).toEqual([1]);
    // negative tender mirror of the original card tender
    const tender = db.log.find((l) => l.sql.includes("INSERT INTO transaction_tenders"));
    expect(tender).toBeDefined();
    // (tx, effectiveType, -refund, metadata) — literal gen_random_uuid id
    expect(tender?.values?.[0]).toBe("99999999-9999-4999-8999-999999999999");
    expect(tender?.values?.[1]).toBe("card");
    expect(Number(tender?.values?.[2])).toBe(-10);
    // the return ledger row + audit landed in the same uncommitted tx
    expect(db.log.some((l) => l.sql.includes("INSERT INTO returns "))).toBe(true);
    expect(db.log.some((l) => l.sql.includes("INSERT INTO return_lines"))).toBe(true);
    expect(db.log.some((l) => l.sql.includes("INSERT INTO audit_events"))).toBe(true);
    expect(db.log.some((l) => l.sql.trim() === "COMMIT")).toBe(true);
  });

  it("over-return (more units than remain) refuses without writing", async () => {
    db.script.push(
      { match: /FROM transactions WHERE id = \$1 AND organization_id = \$2 AND status/, rows: saleRow(1, "loc-1", SALE_SNAPSHOT) },
      { match: /FROM return_lines rl/, rows: [{ product_variant_id: "88888888-8888-4888-8888-888888888888", qty: 2 }] }, // both units already returned
    );
    const res = await post(returnOp());
    expect(res.status).toBe(400);
    expect(((await res.json()) as Record<string, unknown>).error).toMatch(/remain available to return/);
    expect(db.log.some((l) => l.sql.includes("INSERT INTO returns "))).toBe(false);
  });

  it("idempotent replay: off2ret:<opId> finds the prior return → _idempotent ack, no second refund", async () => {
    db.script.push(
      { match: /FROM transactions WHERE id = \$1 AND organization_id = \$2 AND status/, rows: saleRow(1, "loc-1", SALE_SNAPSHOT) },
      { match: /INSERT INTO returns \(/, throw: { code: "23505", constraint: "returns_idempotency_key_org_id_key" } },
      { match: /WHERE organization_id = \$1 AND idempotency_key = \$2/, rows: [{ id: "77777777-7777-4777-8777-777777777777", return_number: "RET-000004", refund_amount: "10.00" }] },
      { match: /prior_refunds/, rows: [{ prior_refunds: "0" }] },
      { match: /cash_tendered/, rows: [{ cash_tendered: "25.00" }] },
    );
    const res = await post(returnOp());
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body._idempotent).toBe(true);
    expect(body.return_id).toBe("77777777-7777-4777-8777-777777777777");
    // the retry path never reaches line-items/audit writes: ROLLBACK, then ack
    expect(db.log.some((l) => l.sql.includes("INSERT INTO return_lines"))).toBe(false);
    expect(db.log.some((l) => l.sql.trim() === "ROLLBACK")).toBe(true);
  });
});
