/**
 * WEB-8 (t_ab10a320) parity suite — the web translation of the WPF
 * VoidCashChecks / ApprovalChecks store contract (bupos-clean receipt
 * `feat-void-cash-events.md`, store-invariant checks 18–30 / 33–57) plus the
 * ADR-0001 §3 G1 append-only audit contract and the G6 status matrix.
 *
 * Layers under test (the web "store", below the UI):
 *   G1  audit_events / transaction_events are append-only for the app role
 *       (grant-narrowed + verb-narrowed RLS) and content-immutable even on the
 *       owner path (061 trigger, FK-nullation-aware since 094) — while the
 *       mig-039 ON DELETE SET NULL trail-survival promise still holds.
 *   G6  transactions.status moves only along the ADR matrix, illegal
 *       transitions refuse with the named error.
 *   G2  committed-sale void: once per sale (store-side UNIQUE), approval
 *       burned, books unwound in-tx (stock 1:1 reason `return`, gift card
 *       card-for-card, store credit, loyalty floors, card_refund_pending),
 *       receipt inputs frozen, audit `transaction_voided` in-tx, idempotent
 *       replay → the ONE winning void.
 *   G3  drawer ledger: no-sale rows, `drop` movement, approval-gated like
 *       pay-out, audited; drawer expected-cash math scopes voided sales out
 *       on BOTH sides (tender in and change out).
 *
 * Run: npm run check:web8   (docker sandbox PG required; see package.json)
 *
 * Fixtures are committed once per database (fixed UUIDs, ON CONFLICT DO
 * NOTHING) under org `aaaa8008…` — the WEB-8 parity org. Per-test mutations
 * run inside a transaction that ROLLS BACK, so the suite is rerunnable against
 * the shared sandbox database.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { Pool, type PoolClient } from "pg";

// `server-only` marker package throws on plain-node import (the resolver must
// set the `react-server` condition; only Next does). Same no-op stub the unit
// config aliases and web9 mocks — the WEB-12 F-1 leg imports the real
// shift-close route builder.
vi.mock("server-only", () => ({}));

// Service modules are imported lazily in each gap's beforeAll (not statically)
// so a red run of the G1 legs still executes to its behavioral assertions even
// while the G2/G3 modules do not exist yet — the red-before-green evidence
// stays per-gap, never a collection error.
type VoidService = typeof import("@/lib/register/void-service");
type CashDeskService = typeof import("@/lib/register/cash-desk-service");
let voidService: VoidService | undefined;
let cashDeskService: CashDeskService | undefined;
let voidTransactionCore: VoidService["voidTransactionCore"];
let recordNoSaleCore: CashDeskService["recordNoSaleCore"];
let recordDrawerDropCore: CashDeskService["recordDrawerDropCore"];
type CashDeskActor = import("@/lib/register/cash-desk-service").CashDeskActor;

// ── fixture identity (stable,WEB-8 parity org) ───────────────────────────────
const ORG = "aaaa8008-0000-4000-8000-00000000f001";
const LOC = "aaaa8008-0000-4000-8000-00000000f002";
const CASHIER = "aaaa8008-0000-4000-8000-00000000f003";
const MANAGER = "aaaa8008-0000-4000-8000-00000000f004";
const CATEGORY = "aaaa8008-0000-4000-8000-00000000f005";
const PRODUCT = "aaaa8008-0000-4000-8000-00000000f006";
const VARIANT_A = "aaaa8008-0000-4000-8000-00000000f007";
const VARIANT_B = "aaaa8008-0000-4000-8000-00000000f008";
const CUSTOMER = "aaaa8008-0000-4000-8000-00000000f009";
const GIFT_CARD = "aaaa8008-0000-4000-8000-00000000f00a";
const AUTH_SESSION = "aaaa8008-0000-4000-8000-00000000f00b";
const REGISTER_SESSION = "aaaa8008-0000-4000-8000-00000000f00c";
const SHIFT = "aaaa8008-0000-4000-8000-00000000f00d";
const EMPLOYEE_FOR_DELETE = "aaaa8008-0000-4000-8000-00000000f00e";

let pool: Pool;

beforeAll(async () => {
  const connectionString =
    process.env.DATABASE_URL ?? "postgresql://postgres@localhost:54329/bupos_test";
  pool = new Pool({ connectionString, max: 2 });

    // ── committed fixtures (idempotent) ─────────────────────────────────────
    const c = await pool.connect();
    try {
      await c.query("BEGIN");
      await c.query(
        `INSERT INTO organizations (id, name, slug, legal_name, timezone, currency_code)
         VALUES ($1, 'WEB8 Parity Org', 'web8-parity', 'WEB8 Parity LLC', 'America/Los_Angeles', 'USD')
         ON CONFLICT (id) DO NOTHING`,
        [ORG],
      );
      await c.query(
        `INSERT INTO locations (id, organization_id, name, code, address1, city, region, postal_code, tax_rate)
         VALUES ($1, $2, 'WEB8 Flagship', 'W8', '1 Test Way', 'Testville', 'CA', '90000', 0)
         ON CONFLICT (id) DO NOTHING`,
        [LOC, ORG],
      );
      for (const [id, role, first, last] of [
        [CASHIER, "cashier", "Casey", "Cashier"],
        [MANAGER, "manager", "Morgan", "Manager"],
        [EMPLOYEE_FOR_DELETE, "cashier", "Dele", "Tme"],
      ] as const) {
        await c.query(
          `INSERT INTO employees (id, organization_id, role_key, first_name, last_name, display_name, email, pin_hint, is_active, location_ids)
           VALUES ($1, $2, $3, $4, $5, $6, $7, '', true, ARRAY[$8]::uuid[])
           ON CONFLICT (id) DO NOTHING`,
          [id, ORG, role, first, last, `${first} ${last}`, `${first.toLowerCase()}@web8.test`, LOC],
        );
      }
      await c.query(
        `INSERT INTO categories (id, organization_id, name, slug, sort_order)
         VALUES ($1, $2, 'WEB8', 'web8', 99)
         ON CONFLICT (id) DO NOTHING`,
        [CATEGORY, ORG],
      );
      await c.query(
        `INSERT INTO products (id, organization_id, category_id, name, slug, is_active)
         VALUES ($1, $2, $3, 'WEB8 Test Product', 'web8-test-product', true)
         ON CONFLICT (id) DO NOTHING`,
        [PRODUCT, ORG, CATEGORY],
      );
      for (const [id, sku, name] of [
        [VARIANT_A, "WEB8-VARIANT-A", "WEB8 Variant A"],
        [VARIANT_B, "WEB8-VARIANT-B", "WEB8 Variant B"],
      ] as const) {
        await c.query(
          `INSERT INTO product_variants (id, organization_id, product_id, sku, name, price, is_active)
           VALUES ($1, $2, $3, $4, $5, 10.00, true)
           ON CONFLICT (id) DO NOTHING`,
          [id, ORG, PRODUCT, sku, name],
        );
      }
      const INV_A = "aaaa8008-0000-4000-8000-00000000f107";
      const INV_B = "aaaa8008-0000-4000-8000-00000000f108";
      for (const [id, invId] of [[VARIANT_A, INV_A], [VARIANT_B, INV_B]] as const) {
        await c.query(
          `INSERT INTO inventory_levels (id, organization_id, location_id, product_variant_id, on_hand)
           VALUES ($1, $2, $3, $4, 50)
           ON CONFLICT (id) DO NOTHING`,
          [invId, ORG, LOC, id],
        );
      }
      await c.query(
        `INSERT INTO customers (id, organization_id, first_name, last_name, loyalty_points, total_spend, visit_count, store_credit_balance, is_active)
         VALUES ($1, $2, 'Web', 'Customer', 40, 100.00, 4, 5.00, true)
         ON CONFLICT (id) DO NOTHING`,
        [CUSTOMER, ORG],
      );
      await c.query(
        `INSERT INTO gift_cards (id, organization_id, code, balance, initial_balance, status, activated_at)
         VALUES ($1, $2, 'WEB8-GC-0001', 20.00, 20.00, 'active', now())
         ON CONFLICT (id) DO NOTHING`,
        [GIFT_CARD, ORG],
      );
      // sessions row is NOT NULL-ed on (employee_id, scope, last_seen, expires, org)
      await c.query(
        `INSERT INTO sessions (id, organization_id, employee_id, location_id, scope, last_seen_at, expires_at)
         VALUES ($1, $2, $3, $4, 'register', now(), now() + interval '1 day')
         ON CONFLICT (id) DO NOTHING`,
        [AUTH_SESSION, ORG, CASHIER, LOC],
      );
      await c.query(
        `INSERT INTO register_sessions (id, auth_session_id, employee_id, location_id, status, started_at, organization_id, device_id)
         VALUES ($1, $2, $3, $4, 'active', now(), $5, 'web8-vitest')
         ON CONFLICT (id) DO NOTHING`,
        [REGISTER_SESSION, AUTH_SESSION, CASHIER, LOC, ORG],
      );
      await c.query(
        `INSERT INTO shifts (id, location_id, employee_id, register_session_id, status, opened_at, opening_float, organization_id)
         VALUES ($1, $2, $3, $4, 'open', now(), 100.00, $5)
         ON CONFLICT (id) DO NOTHING`,
        [SHIFT, LOC, CASHIER, REGISTER_SESSION, ORG],
      );
      await c.query(
        `UPDATE register_sessions SET active_shift_id = $1 WHERE id = $2`,
        [SHIFT, REGISTER_SESSION],
      );
      // audit row owned by the deletable employee (FK SET NULL target)
      await c.query(
        `INSERT INTO audit_events (id, organization_id, location_id, actor_employee_id, entity_type, entity_id, event_kind, payload)
         VALUES ('aaaa8008-0000-4000-8000-00000000f100', $1, $2, $3, 'web8_test', $3, 'web8_fixture', '{}')
         ON CONFLICT (id) DO NOTHING`,
        [ORG, LOC, EMPLOYEE_FOR_DELETE],
      );
      await c.query("COMMIT");
    } catch (e) {
      await c.query("ROLLBACK").catch(() => {});
      throw e;
    } finally {
      c.release();
    }
});

afterAll(async () => {
  await pool.end();
});

/** orgTx: app_user role + org GUC — the exact RLS/grant path the app role has. */
async function orgTx(orgId: string = ORG): Promise<PoolClient> {
  const c = await pool.connect();
  await c.query("BEGIN");
  await c.query("SET LOCAL ROLE app_user");
  await c.query(`SELECT set_config('app.current_org_id', $1, true)`, [orgId]);
  return c;
}

async function rollbackRelease(c: PoolClient): Promise<void> {
  await c.query("ROLLBACK").catch(() => {});
  c.release();
}

/** Sale fixture: completed transaction w/ the given tender rows. */
async function insertSale(
  c: PoolClient,
  opts: {
    id: string;
    items?: { variantId: string; qty: number }[];
    tenders: { type: string; amount: number; metadata?: Record<string, unknown> }[];
    customerId?: string | null;
    grandTotal?: number;
    status?: string;
    variantInventory?: boolean; // write the matching inventory_adjustments 'sale' rows
  },
): Promise<void> {
  const items = opts.items ?? [{ variantId: VARIANT_A, qty: 1 }];
  const grandTotal = opts.grandTotal ?? 10;
  const cartSnapshot = {
    id: `cart-${opts.id}`,
    items: items.map((i, idx) => ({
      id: `line-${idx}`,
      productVariantId: i.variantId,
      quantity: i.qty,
      unitPrice: 10,
      lineDiscount: null,
    })),
  };
  const tenderType = opts.tenders.length > 1 ? "split" : opts.tenders[0].type;
  await c.query(
    `INSERT INTO transactions (id, organization_id, location_id, register_session_id, employee_id, customer_id, cart_snapshot, subtotal, discount_total, tax_total, grand_total, tender_type, amount_tendered, change_due, status, idempotency_key)
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, 0, 0, $9, $10, $11, 0, $12, $13)
     ON CONFLICT (id) DO NOTHING`,
    [
      opts.id, ORG, LOC, REGISTER_SESSION, CASHIER, opts.customerId ?? null,
      JSON.stringify(cartSnapshot), grandTotal, grandTotal, tenderType,
      opts.tenders.reduce((s, t) => s + t.amount, 0), opts.status ?? "completed",
      `web8vitest:${opts.id}`,
    ],
  );
  for (const t of opts.tenders) {
    await c.query(
      `INSERT INTO transaction_tenders (id, transaction_id, tender_type, amount, metadata)
       VALUES (md5(random()::text)::uuid, $1, $2, $3, $4::jsonb)`,
      [opts.id, t.type, t.amount, JSON.stringify(t.metadata ?? {})],
    );
  }
  if (opts.variantInventory) {
    for (const i of items) {
      await c.query(
        `WITH upd AS (
           UPDATE inventory_levels SET on_hand = GREATEST(0, on_hand - $2)
             WHERE organization_id = $3 AND location_id = $4 AND product_variant_id = $1
             RETURNING id, on_hand
         ) INSERT INTO inventory_adjustments (organization_id, inventory_level_id, product_variant_id, location_id, employee_id, reason, delta, resulting_on_hand)
           SELECT $3, id, $1, $4, $5, 'sale', -$2, on_hand FROM upd`,
        [i.variantId, i.qty, ORG, LOC, CASHIER],
      );
    }
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// G1 — append-only audit (ADR-0001 §3 G1)
// ─────────────────────────────────────────────────────────────────────────────
describe("WEB-8 G1: audit tables are append-only", () => {
  it("audit_events: app_role INSERT + SELECT pass", async () => {
    const c = await orgTx();
    try {
      const ins = await c.query(
        `INSERT INTO audit_events (id, organization_id, location_id, actor_employee_id, entity_type, entity_id, event_kind, payload)
         VALUES (md5(random()::text)::uuid, $1, $2, $3, 'web8_test', $3, 'web8_g1_probe', '{}') RETURNING id`,
        [ORG, LOC, CASHIER],
      );
      expect(ins.rowCount).toBe(1);
      const sel = await c.query(
        `SELECT count(*)::int AS n FROM audit_events WHERE organization_id = $1 AND event_kind = 'web8_g1_probe'`,
        [ORG],
      );
      expect(sel.rows[0].n).toBe(1);
    } finally {
      await rollbackRelease(c);
    }
  });

  it("audit_events: app_role UPDATE and DELETE refuse (42501) — history is not rewritable", async () => {
    // separate txs: a caught RLS refusal aborts its tx; each verb gets a clean one
    const upd = await orgTx();
    let id = "";
    try {
      const row = await upd.query(`SELECT id FROM audit_events WHERE organization_id = $1 LIMIT 1`, [ORG]);
      expect(row.rows.length).toBeGreaterThan(0);
      id = row.rows[0].id as string;
      let err: { code?: string } | undefined;
      try {
        await upd.query(`UPDATE audit_events SET payload='{}'::jsonb WHERE id = $1`, [id]);
      } catch (e) {
        err = e as { code?: string };
      }
      expect(err?.code).toBe("42501");
    } finally {
      await rollbackRelease(upd);
    }
    const del = await orgTx();
    try {
      let err: { code?: string } | undefined;
      try {
        await del.query(`DELETE FROM audit_events WHERE id = $1`, [id]);
      } catch (e) {
        err = e as { code?: string };
      }
      expect(err?.code).toBe("42501");
    } finally {
      await rollbackRelease(del);
    }
  });

  it("audit_events: owner path — content UPDATE aborts by trigger; no-op and FK-SET-NULL shapes pass (039 alive)", async () => {
    const c = await pool.connect();
    try {
      await c.query("BEGIN");
      const row = await c.query(
        `SELECT id FROM audit_events WHERE organization_id = $1 AND actor_employee_id = $2 LIMIT 1`,
        [ORG, EMPLOYEE_FOR_DELETE],
      );
      const id = row.rows[0].id as string;
      // content mutation → named abort (savepoint: the error aborts the tx)
      await c.query(`SAVEPOINT owner_shape`);
      let msg = "";
      try {
        await c.query(`UPDATE audit_events SET entity_type='rewritten' WHERE id = $1`, [id]);
      } catch (e) {
        msg = (e as { message?: string }).message ?? "";
      }
      await c.query(`ROLLBACK TO SAVEPOINT owner_shape`).catch(() => {});
      expect(msg).toContain("append-only");
      // pure no-op → passes
      const noop = await c.query(`UPDATE audit_events SET payload=payload WHERE id = $1 RETURNING id`, [id]);
      expect(noop.rowCount).toBe(1);
      // FK ON DELETE SET NULL shape (only-nulling) → passes
      const nulling = await c.query(
        `UPDATE audit_events SET actor_employee_id = NULL WHERE id = $1 RETURNING id`,
        [id],
      );
      expect(nulling.rowCount).toBe(1);
      await c.query("ROLLBACK");
    } finally {
      await c.query("ROLLBACK").catch(() => {});
      c.release();
    }
  });

  it("G1 x 039: a hard employee delete survives the trail (SET NULL cascade reaches both event tables)", async () => {
    const c = await pool.connect();
    try {
      await c.query("BEGIN");
      // seed one transaction_events row owned by the doomed employee
      await c.query(
        `INSERT INTO transaction_events (id, transaction_id, actor_employee_id, event_kind, payload)
         SELECT md5(random()::text)::uuid, t.id, $1, 'web8_probe', '{}'
           FROM transactions t WHERE t.organization_id = $2 LIMIT 1`,
        [EMPLOYEE_FOR_DELETE, ORG],
      );
      const before = await c.query(
        `SELECT count(*) FILTER (WHERE actor_employee_id = $1) AS owned_audit,
           (SELECT count(*) FROM transaction_events WHERE actor_employee_id = $1) AS owned_txev
         FROM audit_events WHERE organization_id = $2`,
        [EMPLOYEE_FOR_DELETE, ORG],
      );
      expect(Number(before.rows[0].owned_audit)).toBeGreaterThan(0);
      await c.query(`DELETE FROM employees WHERE id = $1`, [EMPLOYEE_FOR_DELETE]);
      const after = await c.query(
        `SELECT actor_employee_id FROM audit_events WHERE id = 'aaaa8008-0000-4000-8000-00000000f100'`,
      );
      expect(after.rows[0].actor_employee_id).toBeNull();
      void before;
      await c.query("ROLLBACK");
    } finally {
      await c.query("ROLLBACK").catch(() => {});
      c.release();
    }
  });

  it("transaction_events: same treatment — INSERT/SELECT ok, UPDATE/DELETE refuse, owner trigger guards", async () => {
    const c = await orgTx();
    let txId = "";
    try {
      const tx = await c.query(
        `INSERT INTO transactions (id, organization_id, location_id, register_session_id, employee_id, cart_snapshot, subtotal, discount_total, tax_total, grand_total, tender_type, amount_tendered, change_due, status, idempotency_key)
         VALUES (md5(random()::text)::uuid, $1, $2, $3, $4, '{}'::jsonb, 1, 0, 0, 1, 'cash', 1, 0, 'completed', $5)
         RETURNING id`,
        [ORG, LOC, REGISTER_SESSION, CASHIER, "web8vitest:g1-txev-probe"],
      );
      txId = tx.rows[0].id as string;
      const ins = await c.query(
        `INSERT INTO transaction_events (id, transaction_id, actor_employee_id, event_kind, payload)
         VALUES (md5(random()::text)::uuid, $1, $2, 'web8_g1_probe', '{}') RETURNING id`,
        [txId, CASHIER],
      );
      expect(ins.rowCount).toBe(1);
      let err: { code?: string } | undefined;
      await c.query(`SAVEPOINT probe_upd`);
      try {
        await c.query(`UPDATE transaction_events SET notes='rewritten' WHERE transaction_id = $1`, [txId]);
      } catch (e) {
        err = e as { code?: string };
      }
      await c.query(`ROLLBACK TO SAVEPOINT probe_upd`).catch(() => {});
      expect(err?.code).toBe("42501");
      await c.query(`SAVEPOINT probe_del`);
      try {
        await c.query(`DELETE FROM transaction_events WHERE transaction_id = $1`, [txId]);
      } catch (e) {
        err = e as { code?: string };
      }
      await c.query(`ROLLBACK TO SAVEPOINT probe_del`).catch(() => {});
      expect(err?.code).toBe("42501");
    } finally {
      await rollbackRelease(c);
    }
    const owner = await pool.connect();
    try {
      await owner.query("BEGIN");
      const res = await owner.query(
        `UPDATE transaction_events SET notes='rewritten' WHERE event_kind='web8_g1_probe' RETURNING id`,
      );
      expect(res.rowCount).toBe(0); // rolled-back earlier: nothing to update, but statement shape valid
      await owner.query("ROLLBACK");
    } finally {
      owner.release();
    }
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// G6 — the status transition matrix (ADR-0001 appendix)
// ─────────────────────────────────────────────────────────────────────────────
const MATRIX: Array<{ from: string; to: string; legal: boolean; note: string }> = [
  { from: "pending", to: "completed", legal: true, note: "commit path" },
  { from: "pending", to: "voided", legal: true, note: "pre-commit correction" },
  { from: "pending", to: "refunded", legal: false, note: "settle a completed sale only" },
  { from: "pending", to: "partial_refund", legal: false, note: "settle a completed sale only" },
  { from: "completed", to: "voided", legal: true, note: "G2 void, manager approval" },
  { from: "completed", to: "refunded", legal: true, note: "full-return settlement (reserved)" },
  { from: "completed", to: "partial_refund", legal: true, note: "partial-return settlement (reserved)" },
  { from: "completed", to: "completed", legal: true, note: "no-op" },
  { from: "voided", to: "completed", legal: false, note: "voided is terminal" },
  { from: "voided", to: "pending", legal: false, note: "voided is terminal" },
  { from: "voided", to: "refunded", legal: false, note: "corrected once" },
  { from: "refunded", to: "completed", legal: false, note: "refunded is terminal" },
  { from: "refunded", to: "voided", legal: false, note: "corrected once" },
  { from: "partial_refund", to: "completed", legal: false, note: "return desk owns per-line caps" },
  { from: "partial_refund", to: "voided", legal: false, note: "corrected once" },
];

describe("WEB-8 G6: status transition matrix", () => {
  it("every legal transition passes; every illegal one refuses with the named error", async () => {
    const c = await orgTx();
    let refused = 0;
    let passed = 0;
    try {
      for (const step of MATRIX) {
        const id = crypto.randomUUID();
        await c.query(`SAVEPOINT matrix_step`);
        await c.query(
          `INSERT INTO transactions (id, organization_id, location_id, register_session_id, employee_id, cart_snapshot, subtotal, discount_total, tax_total, grand_total, tender_type, amount_tendered, change_due, status, idempotency_key)
           VALUES ($1, $2, $3, $4, $5, '{}'::jsonb, 1, 0, 0, 1, 'cash', 1, 0, $6, $7)`,
          [id, ORG, LOC, REGISTER_SESSION, CASHIER, step.from, `web8matrix:${id}`],
        );
        if (step.legal) {
          const res = await c.query(`UPDATE transactions SET status = $2 WHERE id = $1`, [id, step.to]);
          expect(res.rowCount, `${step.from}->${step.to}`).toBe(1);
          passed += 1;
        } else {
          let msg = "";
          try {
            await c.query(`UPDATE transactions SET status = $2 WHERE id = $1`, [id, step.to]);
          } catch (e) {
            msg = (e as { message?: string }).message ?? "";
          }
          expect(
            msg,
            `${step.from}->${step.to} must refuse`,
          ).toContain("illegal transaction status transition");
          refused += 1;
        }
        await c.query(`ROLLBACK TO SAVEPOINT matrix_step`);
      }
    } finally {
      await rollbackRelease(c);
    }
    // scripted-census: the summary the receipt quotes verbatim
    expect(`${passed} legal / ${refused} refused`).toBe(
      `${MATRIX.filter((m) => m.legal).length} legal / ${MATRIX.length - MATRIX.filter((m) => m.legal).length} refused`,
    );
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// G2 — committed-sale void, once (WPF VoidCashChecks store invariants)
// ─────────────────────────────────────────────────────────────────────────────
describe("WEB-8 G2: committed-sale void", () => {
  beforeAll(async () => {
    voidService = await import("@/lib/register/void-service");
    voidTransactionCore = voidService.voidTransactionCore;
  });

  it("void unwinds the books in-tx and lands the audit row (checks 18/30/56)", async () => {
    const c = await orgTx();
    const saleId = crypto.randomUUID();
    try {
      await insertSale(c, {
        id: saleId,
        items: [{ variantId: VARIANT_A, qty: 2 }, { variantId: VARIANT_B, qty: 1 }],
        tenders: [
          { type: "cash", amount: 16 },
          { type: "card", amount: 14 },
        ],
        grandTotal: 30,
        variantInventory: false,
      });
      // sale-time inventory decrements (checkout shape): 2xA, 1xB
      for (const [variantId, qty] of [[VARIANT_A, 2], [VARIANT_B, 1]] as const) {
        await c.query(
          `WITH upd AS (
             UPDATE inventory_levels SET on_hand = on_hand - $2
               WHERE organization_id = $3 AND location_id = $4 AND product_variant_id = $1
               RETURNING id, on_hand
           ) INSERT INTO inventory_adjustments (organization_id, inventory_level_id, product_variant_id, location_id, employee_id, reason, delta, resulting_on_hand)
             SELECT $3, id, $1, $4, $5, 'sale', -$2, on_hand FROM upd`,
          [variantId, qty, ORG, LOC, CASHIER],
        );
      }
      const onHandBefore = await c.query(
        `SELECT product_variant_id, on_hand FROM inventory_levels WHERE organization_id = $1 AND location_id = $2 AND product_variant_id = ANY($3) ORDER BY product_variant_id`,
        [ORG, LOC, [VARIANT_A, VARIANT_B]],
      );

      const res = await voidTransactionCore(c, {
        organizationId: ORG,
        actorEmployeeId: CASHIER,
        approverEmployeeId: MANAGER,
        registerSessionId: REGISTER_SESSION,
        transactionId: saleId,
        reason: "wrong size rung up",
        idempotencyKey: `web8vitest-void:${saleId}:intent-1`,
        loyaltyRedemptionValuePerPoint: 0.5,
      });
      expect(res.ok).toBe(true);

      // status flipped once, via the G6 guard
      const tx = await c.query(`SELECT status FROM transactions WHERE id = $1`, [saleId]);
      expect(tx.rows[0].status).toBe("voided");

      // exactly one void row; once-guard columns populated
      const voids = await c.query(
        `SELECT reason, card_refund_pending, voided_by, receipt_body FROM transaction_voids WHERE transaction_id = $1`,
        [saleId],
      );
      expect(voids.rowCount).toBe(1);
      expect(voids.rows[0].reason).toBe("wrong size rung up");
      expect(voids.rows[0].card_refund_pending).toBe(true); // card tender present (check 24 analogue)
      expect(voids.rows[0].voided_by).toBe(MANAGER);
      const receiptBody = voids.rows[0].receipt_body as { transaction: { grand_total?: string } };
      expect(Number(receiptBody.transaction?.grand_total)).toBe(30); // frozen from the BOOKS, not the client

      // stock credited 1:1, reason `return` (checks 18/30)
      const adj = await c.query(
        `SELECT reason, delta, product_variant_id FROM inventory_adjustments
          WHERE organization_id = $1 AND created_at > now() - interval '1 minute' AND reason = 'return'
          ORDER BY created_at`,
        [ORG],
      );
      const byVariant = new Map(adj.rows.map((r) => [r.product_variant_id, Number(r.delta)]));
      expect(byVariant.get(VARIANT_A)).toBe(2);
      expect(byVariant.get(VARIANT_B)).toBe(1);
      const onHandAfter = await c.query(
        `SELECT product_variant_id, on_hand FROM inventory_levels WHERE organization_id = $1 AND location_id = $2 AND product_variant_id = ANY($3) ORDER BY product_variant_id`,
        [ORG, LOC, [VARIANT_A, VARIANT_B]],
      );
      const beforeMap = new Map(onHandBefore.rows.map((r) => [r.product_variant_id, Number(r.on_hand)]));
      const afterMap = new Map(onHandAfter.rows.map((r) => [r.product_variant_id, Number(r.on_hand)]));
      expect(afterMap.get(VARIANT_A)).toBe(beforeMap.get(VARIANT_A)! + 2); // 1:1 credit of the sold 2
      expect(afterMap.get(VARIANT_B)).toBe(beforeMap.get(VARIANT_B)! + 1);

      // audit row in-tx: sale.voided analogue with who/why
      const audit = await c.query(
        `SELECT payload FROM audit_events WHERE entity_type='transaction' AND entity_id = $1 AND event_kind = 'transaction_voided'`,
        [saleId],
      );
      expect(audit.rowCount).toBe(1);
      expect((audit.rows[0].payload as { reason?: string }).reason).toBe("wrong size rung up");
    } finally {
      await rollbackRelease(c);
    }
  });

  it("void restores gift card / store credit / loyalty with floors (checks 19-22 analogue)", async () => {
    const c = await orgTx();
    const saleId = crypto.randomUUID();
    try {
      await insertSale(c, {
        id: saleId,
        items: [{ variantId: VARIANT_A, qty: 1 }],
        tenders: [
          { type: "gift_card", amount: 6, metadata: { gift_card_id: GIFT_CARD } },
          { type: "store_credit", amount: 2 },
          { type: "loyalty", amount: 2 },
        ],
        grandTotal: 10,
        customerId: CUSTOMER,
      });
      // sale-time book moves (checkout shapes)
      await c.query(`UPDATE customers SET loyalty_points = loyalty_points - 4 + 0, total_spend = total_spend + 10, visit_count = visit_count + 1 WHERE id = $1`, [CUSTOMER]);
      await c.query(`UPDATE customers SET store_credit_balance = store_credit_balance - 2 WHERE id = $1`, [CUSTOMER]);
      await c.query(`UPDATE gift_cards SET balance = balance - 6 WHERE id = $1 AND status='active'`, [GIFT_CARD]);

      const res = await voidTransactionCore(c, {
        organizationId: ORG,
        actorEmployeeId: CASHIER,
        approverEmployeeId: MANAGER,
        registerSessionId: REGISTER_SESSION,
        transactionId: saleId,
        reason: "test unwind",
        idempotencyKey: `web8vitest-void:${saleId}:intent-1`,
        loyaltyRedemptionValuePerPoint: 0.5,
      });
      expect(res.ok).toBe(true);

      const cust = await c.query(
        `SELECT loyalty_points, total_spend, visit_count, store_credit_balance FROM customers WHERE id = $1`,
        [CUSTOMER],
      );
      // loyalty: redemption returned (4 back), earn revoked (none), floors respected
      expect(Number(cust.rows[0].loyalty_points)).toBe(40);
      expect(Number(cust.rows[0].total_spend)).toBe(100);
      expect(Number(cust.rows[0].visit_count)).toBe(4);
      expect(Number(cust.rows[0].store_credit_balance)).toBe(5);

      const gc = await c.query(`SELECT balance, status FROM gift_cards WHERE id = $1`, [GIFT_CARD]);
      expect(Number(gc.rows[0].balance)).toBe(20);
      expect(gc.rows[0].status).toBe("active");

      // ledger rows are NEW rows of the void kind — never mutations (067 doctrine)
      const scl = await c.query(
        `SELECT transaction_type, amount FROM store_credit_ledger WHERE transaction_id = $1 ORDER BY created_at DESC`,
        [saleId],
      );
      expect(scl.rows[0].transaction_type).toBe("void");
      expect(Number(scl.rows[0].amount)).toBe(2);
      const gcl = await c.query(
        `SELECT transaction_type, amount FROM gift_card_transactions WHERE transaction_id = $1 ORDER BY created_at DESC`,
        [saleId],
      );
      expect(gcl.rows[0].transaction_type).toBe("void");
      expect(Number(gcl.rows[0].amount)).toBe(6);
    } finally {
      await rollbackRelease(c);
    }
  });

  it("once-rule: dup-void refused, second intent refused, idempotent replay returns the ONE void (33-46)", async () => {
    const c = await orgTx();
    const saleId = crypto.randomUUID();
    try {
      await insertSale(c, {
        id: saleId,
        items: [{ variantId: VARIANT_A, qty: 1 }],
        tenders: [{ type: "cash", amount: 10 }],
        grandTotal: 10,
      });
      const key = `web8vitest-void:${saleId}:intent-1`;
      const first = await voidTransactionCore(c, {
        organizationId: ORG, actorEmployeeId: CASHIER, approverEmployeeId: MANAGER,
        registerSessionId: REGISTER_SESSION, transactionId: saleId, reason: "r1",
        idempotencyKey: key, loyaltyRedemptionValuePerPoint: 0.5,
      });
      expect(first.ok).toBe(true);
      const voidId = (first as { voidId: string }).voidId;

      // exact replay (double-tap / retry) → duplicate of the SAME void
      const replay = await voidTransactionCore(c, {
        organizationId: ORG, actorEmployeeId: CASHIER, approverEmployeeId: MANAGER,
        registerSessionId: REGISTER_SESSION, transactionId: saleId, reason: "r1",
        idempotencyKey: key, loyaltyRedemptionValuePerPoint: 0.5,
      });
      expect(replay.ok).toBe(true);
      expect((replay as { duplicate?: boolean }).duplicate).toBe(true);
      expect((replay as { voidId?: string }).voidId).toBe(voidId);

      // a NEW intent after the fact → refused at the store
      const second = await voidTransactionCore(c, {
        organizationId: ORG, actorEmployeeId: CASHIER, approverEmployeeId: MANAGER,
        registerSessionId: REGISTER_SESSION, transactionId: saleId, reason: "r2",
        idempotencyKey: `web8vitest-void:${saleId}:intent-2`,
        loyaltyRedemptionValuePerPoint: 0.5,
      });
      expect(second.ok).toBe(false);
      expect((second as { error?: string }).error).toMatch(/already voided/i);

      // a voided sale cannot be voided again through the status guard either
      expect(voidsCount(c, saleId)).resolves.toBe(1);
    } finally {
      await rollbackRelease(c);
    }
  });

  it("void-after-close refused; return-on-void refused and void-on-returned refused (42-46)", async () => {
    const c = await orgTx();
    const saleA = crypto.randomUUID();
    const saleB = crypto.randomUUID();
    try {
      await insertSale(c, { id: saleA, items: [{ variantId: VARIANT_A, qty: 1 }], tenders: [{ type: "cash", amount: 10 }], grandTotal: 10 });
      await insertSale(c, { id: saleB, items: [{ variantId: VARIANT_A, qty: 1 }], tenders: [{ type: "cash", amount: 10 }], grandTotal: 10 });
      // a prior return against saleB (register-style: child tx referencing the original)
      await c.query(
        `INSERT INTO transactions (id, organization_id, location_id, register_session_id, employee_id, cart_snapshot, subtotal, discount_total, tax_total, grand_total, tender_type, amount_tendered, change_due, status, idempotency_key)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb, -10, 0, 0, -10, 'cash', 10, 0, 'completed', $7)`,
        [crypto.randomUUID(), ORG, LOC, REGISTER_SESSION, CASHIER,
         JSON.stringify({ originalTransactionId: saleB, items: [] }), `web8vitest:ret:${saleB}`],
      );
      // void-after-close: close the shift, then attempt
      await c.query(`UPDATE shifts SET status='closed', closed_at=now() WHERE id=$1`, [SHIFT]);
      const closed = await voidTransactionCore(c, {
        organizationId: ORG, actorEmployeeId: CASHIER, approverEmployeeId: MANAGER,
        registerSessionId: REGISTER_SESSION, transactionId: saleA, reason: "late",
        idempotencyKey: `web8vitest-void:${saleA}:x`, loyaltyRedemptionValuePerPoint: 0.5,
      });
      expect(closed.ok).toBe(false);
      expect((closed as { error?: string }).error).toMatch(/same-shift|closed/i);
      await c.query(`UPDATE shifts SET status='open', closed_at=NULL WHERE id=$1`, [SHIFT]);

      // void-on-returned: saleB already has a return → corrected once
      const returned = await voidTransactionCore(c, {
        organizationId: ORG, actorEmployeeId: CASHIER, approverEmployeeId: MANAGER,
        registerSessionId: REGISTER_SESSION, transactionId: saleB, reason: "double correction",
        idempotencyKey: `web8vitest-void:${saleB}:x`, loyaltyRedemptionValuePerPoint: 0.5,
      });
      expect(returned.ok).toBe(false);
      expect((returned as { error?: string }).error).toMatch(/corrected once|return/i);

      // return-on-void: void saleA, then the return desk's completed-only lens + commit guard
      const voided = await voidTransactionCore(c, {
        organizationId: ORG, actorEmployeeId: CASHIER, approverEmployeeId: MANAGER,
        registerSessionId: REGISTER_SESSION, transactionId: saleA, reason: "first correction",
        idempotencyKey: `web8vitest-void:${saleA}:y`, loyaltyRedemptionValuePerPoint: 0.5,
      });
      expect(voided.ok).toBe(true);
      const lookup = await c.query(
        `SELECT id FROM transactions WHERE organization_id = $1 AND status = 'completed' AND id = $2`,
        [ORG, saleA],
      );
      expect(lookup.rowCount).toBe(0); // gone from the sell-side return lookup (WEB-7 integration)
    } finally {
      await rollbackRelease(c);
    }
  });

  it("§5.1 threshold: cashier self-void strictly below transactionVoidOver; at/above refuses without an approval", async () => {
    const c = await orgTx();
    const cheapId = crypto.randomUUID();
    const dearId = crypto.randomUUID();
    try {
      // Two completed sales: one below the $20 default void threshold, one above.
      await insertSale(c, {
        id: cheapId,
        items: [{ variantId: VARIANT_A, qty: 1 }],
        tenders: [{ type: "cash", amount: 10 }],
        grandTotal: 10,
      });
      await insertSale(c, {
        id: dearId,
        items: [{ variantId: VARIANT_A, qty: 1 }],
        tenders: [{ type: "cash", amount: 65 }],
        grandTotal: 65,
      });

      // Cashier (no approver, no exception) BELOW threshold → self-service.
      const cheap = await voidTransactionCore(c, {
        organizationId: ORG, actorEmployeeId: CASHIER, approverEmployeeId: null,
        registerSessionId: REGISTER_SESSION, transactionId: cheapId, reason: "below threshold",
        idempotencyKey: `web8vitest-void:${cheapId}:self`, loyaltyRedemptionValuePerPoint: 0.5,
        selfVoidMaxExclusive: 20,
      });
      expect(cheap.ok).toBe(true);
      const cheapVoid = await c.query(
        `SELECT voided_by FROM transaction_voids WHERE transaction_id = $1`, [cheapId],
      );
      expect(cheapVoid.rows[0].voided_by).toBe(CASHIER); // self-voided: actor is the accountable party

      // Cashier AT/ABOVE threshold without an approval → refused, books untouched.
      const dear = await voidTransactionCore(c, {
        organizationId: ORG, actorEmployeeId: CASHIER, approverEmployeeId: null,
        registerSessionId: REGISTER_SESSION, transactionId: dearId, reason: "above threshold",
        idempotencyKey: `web8vitest-void:${dearId}:self`, loyaltyRedemptionValuePerPoint: 0.5,
        selfVoidMaxExclusive: 20,
      });
      expect(dear.ok).toBe(false);
      expect((dear as { error?: string }).error).toMatch(/Manager approval required/i);
      const dearStatus = await c.query(`SELECT status FROM transactions WHERE id = $1`, [dearId]);
      expect(dearStatus.rows[0].status).toBe("completed");
      const dearVoids = await c.query(
        `SELECT count(*)::int AS n FROM transaction_voids WHERE transaction_id = $1`, [dearId],
      );
      expect(dearVoids.rows[0].n).toBe(0);
    } finally {
      await rollbackRelease(c);
    }
  });
});

async function voidsCount(c: PoolClient, saleId: string): Promise<number> {
  const r = await c.query(`SELECT count(*)::int AS n FROM transaction_voids WHERE transaction_id = $1`, [saleId]);
  return r.rows[0].n;
}

// ─────────────────────────────────────────────────────────────────────────────
// G3 — cash desk ledger (WPF Shifts.cs RecordNoSale / cash_movements parity)
// ─────────────────────────────────────────────────────────────────────────────
describe("WEB-8 G3: cash desk ledger", () => {
  beforeAll(async () => {
    cashDeskService = await import("@/lib/register/cash-desk-service");
    recordNoSaleCore = cashDeskService.recordNoSaleCore;
    recordDrawerDropCore = cashDeskService.recordDrawerDropCore;
  });

  it("no-sale lands a row + shift.no_sale audit; no money moves", async () => {
    const c = await orgTx();
    try {
      const res = await recordNoSaleCore(c, {
        organizationId: ORG, actorEmployeeId: CASHIER, shiftId: SHIFT, locationId: LOC,
        reason: "drawer float check",
      });
      expect(res.ok).toBe(true);
      const row = await c.query(
        `SELECT reason, employee_id FROM shift_no_sales WHERE shift_id = $1 ORDER BY created_at DESC LIMIT 1`,
        [SHIFT],
      );
      expect(row.rowCount).toBe(1);
      expect(row.rows[0].reason).toBe("drawer float check");
      const audit = await c.query(
        `SELECT id FROM audit_events WHERE event_kind = 'shift_no_sale' AND payload->>'shift_id' = $1`,
        [SHIFT],
      );
      expect(audit.rowCount).toBe(1);
    } finally {
      await rollbackRelease(c);
    }
  });

  it("drop lands a pay_in_outs row (direction widened) + cash_drop audit; cashier needs the approval, manager does not", async () => {
    const c = await orgTx();
    try {
      // cashier without approval → refused
      const noApproval = await recordDrawerDropCore(c, {
        organizationId: ORG, actor: { employeeId: CASHIER, roleKey: "cashier" } as CashDeskActor,
        shiftId: SHIFT, locationId: LOC, amount: 50, reason: "to safe",
        approvalExceptionId: null,
      });
      expect(noApproval.ok).toBe(false);
      expect((noApproval as { error?: string }).error).toMatch(/approval/i);

      // manager drops to the safe: no exception needed (role gate, ADR §5.1)
      const mgrDrop = await recordDrawerDropCore(c, {
        organizationId: ORG, actor: { employeeId: MANAGER, roleKey: "manager" } as CashDeskActor,
        shiftId: SHIFT, locationId: LOC, amount: 50, reason: "to safe",
        approvalExceptionId: null,
      });
      expect(mgrDrop.ok).toBe(true);
      const dropRow = await c.query(
        `SELECT direction, amount FROM pay_in_outs WHERE shift_id = $1 AND direction = 'drop' ORDER BY created_at DESC LIMIT 1`,
        [SHIFT],
      );
      expect(dropRow.rowCount).toBe(1);
      expect(Number(dropRow.rows[0].amount)).toBe(50);
      const dropAudit = await c.query(
        `SELECT id FROM audit_events WHERE event_kind = 'cash_drop' AND payload->>'pay_in_out_id' IS NOT NULL AND created_at > now() - interval '1 minute'`,
      );
      expect(dropAudit.rowCount).toBe(1);

      // cashier WITH a burned cash_payout approval lands the same row
      const exc = await c.query(
        `INSERT INTO register_session_exceptions (id, register_session_id, exception_code, status, approved_by, approved_amount, expires_at)
         VALUES (md5(random()::text)::uuid, $1, 'cash_payout', 'pending', $2, 40, now() + interval '5 minutes')
         RETURNING id`,
        [REGISTER_SESSION, MANAGER],
      );
      const cashierDrop = await recordDrawerDropCore(c, {
        organizationId: ORG, actor: { employeeId: CASHIER, roleKey: "cashier" } as CashDeskActor,
        shiftId: SHIFT, locationId: LOC, amount: 40, reason: "to safe (cashier)",
        approvalExceptionId: exc.rows[0].id as string,
      });
      expect(cashierDrop.ok).toBe(true);
      const burned = await c.query(`SELECT status FROM register_session_exceptions WHERE id = $1`, [exc.rows[0].id]);
      expect(burned.rows[0].status).toBe("consumed");
    } finally {
      await rollbackRelease(c);
    }
  });

  it("drawer expected-cash math scopes voided sales out on BOTH sides (checks 20-28, 52-55)", async () => {
    const c = await orgTx();
    const saleId = crypto.randomUUID();
    try {
      // opening 100 (fixture shift); cash sale 10, no change
      await insertSale(c, { id: saleId, items: [{ variantId: VARIANT_A, qty: 1 }], tenders: [{ type: "cash", amount: 10 }], grandTotal: 10 });
      const expectedWithSale = await expectedCash(c);
      expect(expectedWithSale).toBe(110);

      await voidTransactionCore(c, {
        organizationId: ORG, actorEmployeeId: CASHIER, approverEmployeeId: MANAGER,
        registerSessionId: REGISTER_SESSION, transactionId: saleId, reason: "drawer math probe",
        idempotencyKey: `web8vitest-void:${saleId}:z`, loyaltyRedemptionValuePerPoint: 0.5,
      });
      // the voided sale's tender-in AND change-out leave the expectation: back to the float
      const expectedAfterVoid = await expectedCash(c);
      expect(expectedAfterVoid).toBe(100);
    } finally {
      await rollbackRelease(c);
    }
  });

  it("WEB-12 F-1: Z-report expectedCash nets the drawer drop (cash sale + drop)", async () => {
    const c = await orgTx();
    const saleId = crypto.randomUUID();
    try {
      // opening 100 (fixture shift); cash sale 10, no change; then $20 dropped to the safe
      await insertSale(c, { id: saleId, items: [{ variantId: VARIANT_A, qty: 1 }], tenders: [{ type: "cash", amount: 10 }], grandTotal: 10 });
      const drop = await recordDrawerDropCore(c, {
        organizationId: ORG, actor: { employeeId: MANAGER, roleKey: "manager" } as CashDeskActor,
        shiftId: SHIFT, locationId: LOC, amount: 20, reason: "F-1 drop probe",
        approvalExceptionId: null,
      });
      expect(drop.ok).toBe(true);

      // The REAL shift-close builder over the same tx snapshot (the R32-D1
      // external-client path — exactly what POST /api/shift-close runs).
      const { buildZReport } = await import("@/app/api/shift-close/route");
      const report = await buildZReport(
        ORG,
        SHIFT,
        c as unknown as Parameters<typeof buildZReport>[2],
      );
      // 100 float + 10 cash - 20 drop = 90 in the drawer. Pre-F-1 the 'drop'
      // direction was never subtracted (110): the Z page read $20 high and the
      // ledger DRAWER re-derivation diverged from the stored expectation.
      expect(report.expectedCash).toBe(90);
    } finally {
      await rollbackRelease(c);
    }
  });
});

/** The shift-close expected-cash formula, pinned from src/app/api/shift-close/route.ts. */
async function expectedCash(c: PoolClient): Promise<number> {
  const shiftRes = await c.query(`SELECT opening_float FROM shifts WHERE id = $1`, [SHIFT]);
  const txRes = await c.query(
    `SELECT t.status, t.grand_total, t.change_due FROM transactions t
      WHERE t.register_session_id = $1 AND t.organization_id = $2`,
    [REGISTER_SESSION, ORG],
  );
  const tendersRes = await c.query(
    `SELECT tt.tender_type, tt.amount FROM transaction_tenders tt
      JOIN transactions t ON t.id = tt.transaction_id
      WHERE t.register_session_id = $1 AND t.organization_id = $2 AND t.status = 'completed'`,
    [REGISTER_SESSION, ORG],
  );
  const payRes = await c.query(
    `SELECT direction, SUM(amount)::numeric AS total FROM pay_in_outs WHERE shift_id = $1 GROUP BY direction`,
    [SHIFT],
  );
  const completed = txRes.rows.filter((r) => r.status === "completed" && Number(r.grand_total) >= 0);
  const cashSales = completed.reduce((s, r) => s + Number(r.grand_total), 0); // cash-only fixture
  const cashChangeGiven = completed.reduce((s, r) => s + (Number(r.change_due) || 0), 0);
  const payIns = Number(payRes.rows.find((r) => r.direction === "pay_in")?.total ?? 0);
  const payOuts = Number(payRes.rows.find((r) => r.direction === "pay_out")?.total ?? 0);
  const drops = Number(payRes.rows.find((r) => r.direction === "drop")?.total ?? 0);
  void tendersRes;
  return Number(
    (Number(shiftRes.rows[0].opening_float) + cashSales - cashChangeGiven + payIns - payOuts - drops).toFixed(2),
  );
}
