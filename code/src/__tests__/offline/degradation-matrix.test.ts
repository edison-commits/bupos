/**
 * OFF-5 (t_6c9aa2a8) — the enforced offline degradation matrix.
 *
 * ADR-0003 / PHASE-PLAN OFF-5: every register surface states its offline
 * behavior in ONE table — works-on-oplog / degraded-read-only /
 * hard-blocked-with-operator-reason — and the table is ENFORCED, not
 * documentation: hard-blocked rows carry the exact operator reason string
 * the blocking UI renders; graceful degradations pin their fallback here.
 * The storage-honesty probe governs entry: with the substrate unverified,
 * no surface may promise the queue (WEB-9: no durable queue => no offline
 * promises) — oplog surfaces BLOCK, read-only surfaces degrade loudly.
 *
 * Non-negotiables pinned at this level:
 *   - record-retry != charge-retry (source-pin on the replay lane);
 *   - dead-letter rows resolve by OPERATOR action only;
 *   - no local ledger of record (the matrix never declares one).
 */
import { describe, it, expect } from "vitest";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";

import {
  DEGRADATION_MATRIX,
  OFFLINE_SURFACE_MODES,
  OFFLINE_BLOCK_REASONS,
  evaluateOfflineSurface,
  type SurfaceId,
} from "@/lib/offline/degradation-matrix";
import { DEAD_LETTER_REASONS, DEAD_LETTER_RESOLUTIONS } from "@/lib/offline/op-log";

/** Every register surface, per the OFF-5 card. Pinned exactly — a surface added to the app joins the matrix or this fails. */
const REQUIRED_SURFACES: SurfaceId[] = [
  "sale",
  "no_sale",
  "cart_void_unsent",
  "return",
  "return_no_receipt",
  "special_orders",
  "approval_consume",
  "manager_override",
  "z_close",
  "cart_drafts",
  "customer_display",
  "price_read",
  "stock_read",
  "customer_attach",
  "customer_edit",
  "receipt_reprint",
  "receipt_email",
  "session_open",
  "session_close",
  "backoffice_edits",
  "dead_letter_resolution",
  "promo_code",
  "layaway",
  "gift_card_sale",
  "balance_tender",
];

const src = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");

describe("OFF-5 degradation matrix — the contract is total", () => {
  it("declares every register surface, exactly once, with mode + basis + enforcement", () => {
    for (const s of REQUIRED_SURFACES) {
      const row = DEGRADATION_MATRIX[s];
      expect(row, `surface ${s} missing from DEGRADATION_MATRIX`).toBeTruthy();
      expect(OFFLINE_SURFACE_MODES).toContain(row.mode);
      expect(row.label.length).toBeGreaterThan(0);
      // provenance: ADR/plan cite and the file that enforces the row
      expect(row.basis).toMatch(/ADR-000[23]|OFF-\d|WEB-\d/);
      expect(row.enforcement).toMatch(/^src\//);
      expect(existsSync(join(process.cwd(), row.enforcement)), `enforcement file missing: ${row.enforcement}`).toBe(true);
    }
    expect(Object.keys(DEGRADATION_MATRIX).sort()).toEqual([...REQUIRED_SURFACES].sort());
  });

  it("every hard-blocked row ships a non-empty operator reason; oplog/degraded rows name their fallback", () => {
    for (const [s, row] of Object.entries(DEGRADATION_MATRIX)) {
      if (row.mode === "hard_blocked") {
        expect(row.blockedReason?.length ?? 0, `${s} hard-block needs an operator reason`).toBeGreaterThan(15);
      }
      if (row.mode === "degraded_readonly") {
        expect(row.degradedNote?.length ?? 0, `${s} degraded row must name its fallback`).toBeGreaterThan(10);
      }
    }
    // spot-pins: the exact strings the blocking UI renders
    expect(DEGRADATION_MATRIX.session_open.blockedReason).toBe(OFFLINE_BLOCK_REASONS.sessionOpen);
    expect(DEGRADATION_MATRIX.session_close.blockedReason).toBe(OFFLINE_BLOCK_REASONS.sessionClose);
    expect(DEGRADATION_MATRIX.receipt_email.blockedReason).toBe(OFFLINE_BLOCK_REASONS.emailReceipt);
  });

  it("the canonical surfaces carry the ADR-0003 modes", () => {
    // oplog: works fully offline via the typed queue
    for (const s of ["sale", "no_sale", "cart_void_unsent", "return", "approval_consume", "manager_override", "z_close", "promo_code"] as const) {
      expect(DEGRADATION_MATRIX[s].mode).toBe("oplog");
    }
    // device-local, no server round trip, no queue
    for (const s of ["cart_drafts", "customer_display", "dead_letter_resolution"] as const) {
      expect(DEGRADATION_MATRIX[s].mode).toBe("local");
    }
    // degraded read-only on cached projections
    for (const s of ["price_read", "stock_read", "customer_attach", "receipt_reprint"] as const) {
      expect(DEGRADATION_MATRIX[s].mode).toBe("degraded_readonly");
    }
    // hard-blocked with operator reason
    for (const s of ["receipt_email", "session_open", "session_close", "backoffice_edits", "layaway", "gift_card_sale", "balance_tender", "customer_edit"] as const) {
      expect(DEGRADATION_MATRIX[s].mode).toBe("hard_blocked");
    }
  });
});

describe("OFF-5 evaluateOfflineSurface — the enforced gate truth table", () => {
  it("link up: everything allowed, online passthrough, no reason", () => {
    for (const s of REQUIRED_SURFACES) {
      const g = evaluateOfflineSurface(s, { linkUp: true, substrateOk: true });
      expect(g.allowed).toBe(true);
      expect(g.mode).toBe("online");
      expect(g.reason).toBeNull();
    }
  });

  it("link down + verified substrate: matrix mode holds; hard-blocks carry the exact reason", () => {
    const g = evaluateOfflineSurface("session_open", { linkUp: false, substrateOk: true });
    expect(g.allowed).toBe(false);
    expect(g.mode).toBe("hard_blocked");
    expect(g.reason).toBe(OFFLINE_BLOCK_REASONS.sessionOpen);

    const r = evaluateOfflineSurface("return", { linkUp: false, substrateOk: true });
    expect(r.allowed).toBe(true);
    expect(r.mode).toBe("oplog");
    expect(r.reason).toBeNull();

    const p = evaluateOfflineSurface("price_read", { linkUp: false, substrateOk: true });
    expect(p.allowed).toBe(true);
    expect(p.mode).toBe("degraded_readonly");
  });

  it("storage honesty governs entry: substrate unverified => oplog surfaces BLOCK (no durable queue, no promise), reads degrade with a loud advisory — never silent", () => {
    for (const s of REQUIRED_SURFACES) {
      const row = DEGRADATION_MATRIX[s];
      const g = evaluateOfflineSurface(s, { linkUp: false, substrateOk: false });
      if (row.mode === "oplog") {
        expect(g.allowed, `${s} must not promise the queue without the substrate`).toBe(false);
        expect(g.reason).toBe(OFFLINE_BLOCK_REASONS.substrateDown);
        expect(g.mode).toBe("hard_blocked");
      } else if (row.mode === "hard_blocked") {
        expect(g.reason).toBe(row.blockedReason);
      } else {
        // local / degraded: allowed, but the advisory reason is the banner contract
        expect(g.allowed).toBe(true);
        expect(g.reason, `${s} degrades loudly, never silently`).toBe(OFFLINE_BLOCK_REASONS.substrateAdvisory);
      }
    }
  });
});

describe("OFF-5 wiring — the gate is mounted on the surfaces it contracts", () => {
  it("hard-blocked surfaces render OfflineSurfaceGate; the degraded reprint surface consultes the gate", () => {
    expect(src("src/components/register/store-clock-in.tsx")).toMatch(/OfflineSurfaceGate\s+surface="session_open"/);
    expect(src("src/components/register/shift-close-modal.tsx")).toMatch(/OfflineSurfaceGate\s+surface="session_close"/);
    expect(src("src/components/register/email-receipt-button.tsx")).toMatch(/OfflineSurfaceGate\s+surface="receipt_email"/);
    expect(src("src/components/register/receipt-view.tsx")).toMatch(/useOfflineGate\("receipt_reprint"\)|OfflineSurfaceGate\s+surface="receipt_reprint"/);
    // The live sell screen renders these two (the pair above belongs to the older register).
    expect(src("src/components/register/receipt-email-form.tsx")).toMatch(/evaluateOfflineSurface\("receipt_email"/);
    expect(src("src/components/register/reprint-panel.tsx")).toMatch(/DEGRADATION_MATRIX\.receipt_reprint\.degradedNote/);
  });
});

describe("OFF-5 non-negotiables, pinned in source", () => {
  it("record-retry != charge-retry is restated at every replay lane the matrix routes through", () => {
    // ADR-0003 §Replay: the distinction is restated in code comments at each branch.
    expect(src("src/app/api/offline-sync/route.ts")).toMatch(/record-retry [!=≠] charge-retry/);
    expect(src("src/lib/offline/sync-service.ts")).toMatch(/record-retry [!=≠] charge-retry/);
    expect(src("src/lib/offline/outbox-reconciler.ts")).toMatch(/record-retry [!=≠] charge-retry/);
  });

  it("money never auto-retries: the sync engine performs one attempt per drive", () => {
    expect(src("src/lib/offline/sync-service.ts")).toMatch(/one attempt|single attempt|no money path/);
  });

  it("dead-letter rows resolve by operator action only — every reason has an operator-facing resolution", () => {
    for (const key of Object.values(DEAD_LETTER_REASONS)) {
      expect(DEAD_LETTER_RESOLUTIONS[key], `dead-letter ${key} lacks the operator resolution UI copy`).toBeTruthy();
    }
  });

  it("no local ledger of record: the matrix never declares a books-of-record surface", () => {
    const matrixSrc = src("src/lib/offline/degradation-matrix.ts");
    expect(matrixSrc).toMatch(/no local ledger|single writer|server stays/);
    expect(matrixSrc).not.toMatch(/ledger of record:\s*"local/);
  });
});
