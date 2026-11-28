/**
 * WEB-9 (t_02cbceea) offline-sync parity suite — the two carried bugs from
 * the WEB-6 receipt deviations, red-before-green, plus the replay-idempotency
 * guard that keeps them fixed:
 *
 *   bug 1  offline-sync tender INSERT wrote FULL tender amounts instead of
 *          applied-net money — every replayed cash overpay broke the mig-058
 *          SUM(tender)=grand_total invariant and double-counted drawer change.
 *          Fix mirrors checkout-action.ts:828-866 verbatim (applied money,
 *          fully-consumed cash rows dropped, change_due on the last cash row's
 *          metadata, transactions.change_due column 0).
 *   bug 2  the gift-card debit UPDATE lacked the `$1::numeric` cast —
 *          42P08 "inconsistent types deduced for parameter $1" (numeric SET
 *          vs integer literal in the CASE) aborted the whole sync tx.
 *          Fix mirrors checkout-action.ts:1230.
 *
 * The suite talks to the route handler directly (`POST` from
 * src/app/api/offline-sync/route.ts) with `next/headers` cookies mocked to a
 * seeded register session — the same dual-auth path production takes, no
 * HTTP server needed. Fixtures are committed once (fixed UUIDs, ON CONFLICT
 * DO NOTHING) under org aaaa9009… — the WEB-9 parity org; per-test state is
 * the org-scoped transactions the route creates, cleaned in afterAll so the
 * suite reruns green against the shared sandbox database.
 *
 * Run: npx vitest run --config vitest.integration.config.ts src/__tests__/integration/web9-offline-parity.test.ts
 * (docker sandbox PG required — see docs/evidence/t_02cbceea.md)
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";

// Cookie jar for the mocked next/headers — bupos_r → the seeded auth session.
// vi.hoisted so it exists before ANY import (route → with-auth → session).
const jar = vi.hoisted(() => {
  process.env.USE_POSTGRES = "true";
  process.env.DATABASE_URL =
    process.env.DATABASE_URL ?? "postgresql://postgres:postgres@127.0.0.1:54329/bupos_test";
  const jar: Record<string, string> = {};
  return jar;
});

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (jar[name] ? { value: jar[name] } : undefined),
  }),
  headers: async () => ({ get: () => undefined }),
  draftMode: async () => ({ isEnabled: false }),
}));

// The integration vitest config has no react-server condition, so the real
// `server-only` marker package throws on import. Same no-op stub the unit
// config aliases (see vitest.config.ts resolve.alias).
vi.mock("server-only", () => ({}));

import { NextRequest } from "next/server";
import { Client } from "pg";

// ── fixture identity (WEB-9 parity org) ─────────────────────────────────────
const ORG = "aaaa9009-0000-4000-8000-00000000f001";
const LOC = "aaaa9009-0000-4000-8000-00000000f002";
const CASHIER = "aaaa9009-0000-4000-8000-00000000f003";
const PRODUCT = "aaaa9009-0000-4000-8000-00000000f004";
const CATEGORY = "aaaa9009-0000-4000-8000-00000000f005";
const VARIANT_A = "aaaa9009-0000-4000-8000-00000000f006";
const VARIANT_B = "aaaa9009-0000-4000-8000-00000000f007";
const GIFT_CARD = "aaaa9009-0000-4000-8000-00000000f008";
const AUTH_SESSION = "aaaa9009-0000-4000-8000-00000000f009";
const REGISTER_SESSION = "aaaa9009-0000-4000-8000-00000000f00a";
const SHIFT = "aaaa9009-0000-4000-8000-00000000f00b";
const INV_A = "aaaa9009-0000-4000-8000-00000001f006";
const INV_B = "aaaa9009-0000-4000-8000-00000001f007";

// Per-run transaction ids: transaction_tenders is APPEND-ONLY (WEB-8 G1
// no-DELETE trigger), so cascade-deleting past runs trips the trigger —
// instead every run mints fresh ids (stamp+seq in the last uuid group) and
// leaves the audit trail in place. Rerunnable without deleting history.
const RUN_STAMP = Date.now().toString(16).padStart(8, "0").slice(-8);
const mkTxId = (seq: string) => `aaaa9009-0000-4000-8000-${RUN_STAMP}${seq}`;

type RouteMod = typeof import("@/app/api/offline-sync/route");
let route: RouteMod | undefined;
let db: Client;

function post(body: unknown) {
  const req = new NextRequest("http://localhost:3111/api/offline-sync", {
    method: "POST",
    headers: { "content-type": "application/json", origin: "http://localhost:3111" },
    body: JSON.stringify(body),
  });
  const p = route!.POST(req);
  return p;
}

function cart(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    employeeId: CASHIER,
    registerSessionId: REGISTER_SESSION,
    items: [
      // unitPrice must equal the seeded variant price exactly — the route
      // re-prices server-side and rejects drift (SEC-AUDIT7).
      { productVariantId: VARIANT_A, quantity: 2, unitPrice: 10 },
    ],
    ...over,
  };
}

beforeAll(async () => {
  jar["bupos_r"] = AUTH_SESSION;
  route = await import("@/app/api/offline-sync/route");

  db = new Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();

  // ── self-cleaning: past runs leave their append-only audit rows in place
  // (transaction_tenders has a no-DELETE trigger, WEB-8 G1) — every run mints
  // fresh transaction ids and this reset pins the mutable gift-card balance.
  await db.query(`UPDATE gift_cards SET balance = 40.00, status = 'active' WHERE id = $1`, [GIFT_CARD]);

  // ── committed fixtures (idempotent) ─────────────────────────────────────
  await db.query(
    `INSERT INTO organizations (id, name, slug, legal_name, timezone, currency_code)
     VALUES ($1, 'WEB9 Parity Org', 'web9-parity', 'WEB9 Parity LLC', 'America/Los_Angeles', 'USD')
     ON CONFLICT (id) DO NOTHING`,
    [ORG],
  );
  await db.query(
    `INSERT INTO locations (id, organization_id, name, code, address1, city, region, postal_code, tax_rate)
     VALUES ($1, $2, 'WEB9 Flagship', 'W9', '9 Test Way', 'Testville', 'CA', '90000', 0)
     ON CONFLICT (id) DO NOTHING`,
    [LOC, ORG],
  );
  await db.query(
    `INSERT INTO employees (id, organization_id, role_key, first_name, last_name, display_name, email, pin_hint, is_active, location_ids)
     VALUES ($1, $2, 'cashier', 'Casey', 'Nine', 'Casey Nine', 'casey@web9.test', '', true, ARRAY[$3]::uuid[])
     ON CONFLICT (id) DO NOTHING`,
    [CASHIER, ORG, LOC],
  );
  await db.query(
    `INSERT INTO categories (id, organization_id, name, slug, sort_order)
     VALUES ($1, $2, 'WEB9', 'web9', 99) ON CONFLICT (id) DO NOTHING`,
    [CATEGORY, ORG],
  );
  await db.query(
    `INSERT INTO products (id, organization_id, category_id, name, slug, is_active)
     VALUES ($1, $2, $3, 'WEB9 Test Product', 'web9-test-product', true) ON CONFLICT (id) DO NOTHING`,
    [PRODUCT, ORG, CATEGORY],
  );
  for (const [id, invId, sku, name] of [
    [VARIANT_A, INV_A, "WEB9-VARIANT-A", "WEB9 Variant A"],
    [VARIANT_B, INV_B, "WEB9-VARIANT-B", "WEB9 Variant B"],
  ] as const) {
    await db.query(
      `INSERT INTO product_variants (id, organization_id, product_id, sku, name, price, is_active)
       VALUES ($1, $2, $3, $4, $5, 10.00, true) ON CONFLICT (id) DO NOTHING`,
      [id, ORG, PRODUCT, sku, name],
    );
    await db.query(
      `INSERT INTO inventory_levels (id, organization_id, location_id, product_variant_id, on_hand)
       VALUES ($1, $2, $3, $4, 500) ON CONFLICT (id) DO NOTHING`,
      [invId, ORG, LOC, id],
    );
  }
  await db.query(
    `INSERT INTO gift_cards (id, organization_id, code, balance, initial_balance, status, activated_at)
     VALUES ($1, $2, 'WEB9-GC-0001', 40.00, 40.00, 'active', now())
     ON CONFLICT (id) DO NOTHING`,
    [GIFT_CARD, ORG],
  );
  await db.query(
    `INSERT INTO sessions (id, organization_id, employee_id, location_id, scope, last_seen_at, expires_at)
     VALUES ($1, $2, $3, $4, 'register', now(), now() + interval '1 day')
     ON CONFLICT (id) DO NOTHING`,
    [AUTH_SESSION, ORG, CASHIER, LOC],
  );
  await db.query(
    `INSERT INTO register_sessions (id, auth_session_id, employee_id, location_id, status, started_at, organization_id, device_id)
     VALUES ($1, $2, $3, $4, 'active', now(), $5, NULL)
     ON CONFLICT (id) DO NOTHING`,
    [REGISTER_SESSION, AUTH_SESSION, CASHIER, LOC, ORG],
  );
  await db.query(
    `INSERT INTO shifts (id, location_id, employee_id, register_session_id, status, opened_at, opening_float, organization_id)
     VALUES ($1, $2, $3, $4, 'open', now(), 100.00, $5)
     ON CONFLICT (id) DO NOTHING`,
    [SHIFT, LOC, CASHIER, REGISTER_SESSION, ORG],
  );
  await db.query(`UPDATE register_sessions SET active_shift_id = $1 WHERE id = $2`, [SHIFT, REGISTER_SESSION]);
});

afterAll(async () => {
  try {
    // Append-only audit rows stay; only the mutable gift-card balance is
    // restored so the next run starts from the fixture state.
    if (db) {
      await db.query(`UPDATE gift_cards SET balance = 40.00, status = 'active' WHERE id = $1`, [GIFT_CARD]);
    }
  } catch {
    // best-effort: beforeAll re-pins the balance on the next run anyway
  } finally {
    const mod = (await import("@/lib/db")) as { pool?: { end: () => Promise<void> } };
    await mod.pool?.end().catch(() => {});
    if (db) await db.end();
  }
});

async function txRow(txId: string) {
  const r = await db.query(
    `SELECT id, grand_total::text AS grand_total, change_due::text AS change_due, status
       FROM transactions WHERE id = $1 AND organization_id = $2`,
    [txId, ORG],
  );
  return r.rows[0] ?? null;
}

async function tenderRows(txId: string) {
  const r = await db.query(
    `SELECT tender_type, amount::text AS amount, metadata
       FROM transaction_tenders WHERE transaction_id = $1 ORDER BY created_at, id`,
    [txId],
  );
  return r.rows as { tender_type: string; amount: string; metadata: Record<string, unknown> }[];
}

describe("WEB-9 offline-sync parity: carried bug 1 (applied-money tender rows)", () => {
  it("cash overpay: tender rows sum to grand_total, change_due column 0, change on metadata", async () => {
    const txId = mkTxId("a001");
    const res = await post({
      id: txId,
      registerSessionId: REGISTER_SESSION,
      cart: cart(),
      tenders: [{ type: "cash", amount: 50 }],
    });
    expect(res.status).toBe(200);

    const tx = await txRow(txId);
    expect(tx).not.toBeNull();
    expect(tx!.grand_total).toBe("20.00");
    // The WEB-6 convention: the column is 0 (net cash row already excludes
    // change); the drawer equation reads the change from tender metadata.
    expect(Number(tx!.change_due)).toBe(0);

    const rows = await tenderRows(txId);
    expect(rows).toHaveLength(1); // the 50 tender nets to 20 — one row
    expect(rows[0].tender_type).toBe("cash");
    expect(Number(rows[0].amount)).toBe(20);
    expect(rows[0].metadata.change_due).toBe("30.00");
    // mig-058 invariant, evaluated on the written rows
    const sum = rows.reduce((a, r) => a + Number(r.amount), 0);
    expect(sum).toBe(Number(tx!.grand_total));
  });

  it("exact cash: single row for the full amount, change_due metadata 0.00", async () => {
    const txId = mkTxId("a002");
    const res = await post({
      id: txId,
      registerSessionId: REGISTER_SESSION,
      cart: cart(),
      tenders: [{ type: "cash", amount: 20 }],
    });
    expect(res.status).toBe(200);
    const rows = await tenderRows(txId);
    expect(rows).toHaveLength(1);
    expect(Number(rows[0].amount)).toBe(20);
    expect(rows[0].metadata.change_due).toBe("0.00");
  });

  it("split cash+card with cash overpay: card keeps full amount, cash nets, sum exact", async () => {
    const txId = mkTxId("a003");
    const res = await post({
      id: txId,
      registerSessionId: REGISTER_SESSION,
      cart: cart(),
      tenders: [
        { type: "card", amount: 12 },
        { type: "cash", amount: 12 },
      ],
    });
    expect(res.status).toBe(200);
    const tx = await txRow(txId);
    expect(tx!.grand_total).toBe("20.00");
    const rows = await tenderRows(txId);
    expect(rows).toHaveLength(2);
    const card = rows.find((r) => r.tender_type === "card");
    const cash = rows.find((r) => r.tender_type === "cash");
    expect(Number(card!.amount)).toBe(12);
    expect(Number(cash!.amount)).toBe(8); // 12 tender − 4 change
    expect(cash!.metadata.change_due).toBe("4.00");
    const sum = rows.reduce((a, r) => a + Number(r.amount), 0);
    expect(sum).toBe(20);
  });

  it("idempotent re-post of the same offline id: no second tx, no second debit", async () => {
    const txId = mkTxId("a004");
    const body = {
      id: txId,
      registerSessionId: REGISTER_SESSION,
      cart: cart(),
      tenders: [{ type: "cash", amount: 20 }],
    };
    const first = await post(body);
    expect(first.status).toBe(200);
    const second = await post(body);
    expect(second.status).toBe(200);
    // Route contract: an already-synced replay short-circuits the write block
    // (`if (!isAlreadySynced)`) and returns success from the shared tail — the
    // guarantee under test is ONE tx / ONE tender row, not the flag.
    const secondBody = (await second.json()) as { success?: boolean };
    expect(secondBody.success).toBe(true);

    const count = await db.query(`SELECT count(*)::int n FROM transactions WHERE id = $1`, [txId]);
    expect(count.rows[0].n).toBe(1);
    const tenders = await db.query(
      `SELECT count(*)::int n FROM transaction_tenders WHERE transaction_id = $1`,
      [txId],
    );
    expect(tenders.rows[0].n).toBe(1);
  });
});

describe("WEB-9 offline-sync parity: carried bug 2 (gift-card debit 42P08)", () => {
  it("gift_card tender debits once, logs the redemption, keeps the metadata", async () => {
    const txId = mkTxId("b001");
    const before = await db.query(`SELECT balance::text b FROM gift_cards WHERE id = $1`, [GIFT_CARD]);
    const res = await post({
      id: txId,
      registerSessionId: REGISTER_SESSION,
      cart: cart(),
      tenders: [
        { type: "gift_card", amount: 12, metadata: { gift_card_id: GIFT_CARD } },
        { type: "cash", amount: 8 },
      ],
    });
    // Pre-fix this died with 42P08 inside the sync tx → 500. The cast fix
    // makes the whole redemption commit.
    expect(res.status).toBe(200);
    const after = await db.query(`SELECT balance::text b FROM gift_cards WHERE id = $1`, [GIFT_CARD]);
    expect(Number(after.rows[0].b)).toBe(Number(before.rows[0].b) - 12);

    const ledger = await db.query(
      `SELECT transaction_type, amount::text a, balance_after::text ba, reason
         FROM gift_card_transactions WHERE transaction_id = $1 ORDER BY created_at`,
      [txId],
    );
    expect(ledger.rows).toHaveLength(1);
    expect(ledger.rows[0].transaction_type).toBe("redemption");
    expect(Number(ledger.rows[0].a)).toBe(-12);
    expect(Number(ledger.rows[0].ba)).toBe(Number(after.rows[0].b));

    const rows = await tenderRows(txId);
    const gift = rows.find((r) => r.tender_type === "gift_card");
    expect(gift!.metadata.gift_card_id).toBe(GIFT_CARD);
  });

  it("replay of a synced gift sale does not double-debit the card", async () => {
    const txId = mkTxId("b002");
    const body = {
      id: txId,
      registerSessionId: REGISTER_SESSION,
      cart: cart(),
      tenders: [
        { type: "gift_card", amount: 5, metadata: { gift_card_id: GIFT_CARD } },
        { type: "cash", amount: 15 },
      ],
    };
    await post(body);
    const mid = await db.query(`SELECT balance::text b FROM gift_cards WHERE id = $1`, [GIFT_CARD]);
    await post(body); // reconciler retry / duplicate delivery
    const end = await db.query(`SELECT balance::text b FROM gift_cards WHERE id = $1`, [GIFT_CARD]);
    expect(Number(end.rows[0].b)).toBe(Number(mid.rows[0].b));
    const ledger = await db.query(
      `SELECT count(*)::int n FROM gift_card_transactions WHERE transaction_id = $1`,
      [txId],
    );
    expect(ledger.rows[0].n).toBe(1);
  });
});
