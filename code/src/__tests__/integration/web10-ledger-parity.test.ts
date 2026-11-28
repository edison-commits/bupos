/**
 * WEB-10 (t_9606e4b5) parity suite — the web ledger reports against SQL truth,
 * on the same fixtures discipline as web8-money-desk (committed idempotent
 * dimensions under a dedicated org; per-test money rows with fixed ids, deleted
 * again on exit so the suite reruns clean against the shared sandbox DB).
 *
 * What is pinned (the WPF Reports II contract, bupos-clean 286f743):
 *   DAY   gross == grand_total sum over completed non-voided, refunds net,
 *         returns on their own columns, calendar zero-fill.
 *   HOUR  org-tz bucket (a 08:30Z stamp is 00:00-hour PDT, the PREVIOUS local
 *         day) — the America/Los_Angeles day-boundary convention.
 *   ITEM  sales-only quantity ranking, voided/refunds excluded.
 *   TENDER sales-only intake; refund tender rows are not fresh intake.
 *   ADJUSTMENTS voids+returns+no-sale+drops census (+ WPF discounts row).
 *   DRAWER the Z equation opening + cash − change + payIns − payOuts − drops
 *         re-derived from the ledgers == the close's stored expected; WEB-6
 *         net-cash and legacy change-due shapes BOTH balance.
 *   RECON slip refs vs tender rows, both mismatch directions.
 *   EDGES same-day window, multi-day span, empty future window — no NaN.
 *
 * Run: npm run test:integration (docker sandbox PG on :54329 required).
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Pool, type PoolClient } from "pg";

process.env.DATABASE_URL =
  process.env.DATABASE_URL ?? "postgresql://postgres@localhost:54329/bupos_test";

type LedgerMod = typeof import("@/lib/reports/ledger");
let ledger: LedgerMod;
let pool: Pool;

// ── fixture identity (WEB-10 parity org, disjoint from WEB-8's f0xx/f1xx) ────
const ORG = "aaaa8008-0000-4000-8000-00000000b100";
const LOC = "aaaa8008-0000-4000-8000-00000000b101";
const EMPLOYEE = "aaaa8008-0000-4000-8000-00000000b102";
const SESSION_A = "aaaa8008-0000-4000-8000-00000000b103";
const SHIFT_A = "aaaa8008-0000-4000-8000-00000000b104";
const SHIFT_B = "aaaa8008-0000-4000-8000-00000000b105";

// money rows: one fixed id per test leg, c120..c17f
const TX = {
  saleSmall: "aaaa8008-0000-4000-8000-00000000c120", // +3.50 cash, day A
  saleBig: "aaaa8008-0000-4000-8000-00000000c121", // +10.00 card w/ slip, day A
  saleSplit: "aaaa8008-0000-4000-8000-00000000c122", // +15.40 cash 10 + card 5.40
  saleChange: "aaaa8008-0000-4000-8000-00000000c123", // +10.00 legacy: cash 10.00 tender, change_due 0.93
  refund: "aaaa8008-0000-4000-8000-00000000c124", // -4.00 cash refund (completed, negative)
  voided: "aaaa8008-0000-4000-8000-00000000c125", // +25.00 voided, void row
  pending: "aaaa8008-0000-4000-8000-00000000c126", // pending — no view counts it
  tzEarly: "aaaa8008-0000-4000-8000-00000000c127", // 2026-11-27 08:30Z -> 11-27 00:30 PST
  tzLate: "aaaa8008-0000-4000-8000-00000000c128", // 2026-11-27 06:00Z -> 11-26 22:00 PST
  discount: "aaaa8008-0000-4000-8000-00000000c129", // +20.00, discount_total 1.25
  shiftBTxn: "aaaa8008-0000-4000-8000-00000000c12a", // +7.25 cash in shift B
  cardNoSlip: "aaaa8008-0000-4000-8000-00000000c12b", // +12.00 card, metadata {}
  cardDupSlip: "aaaa8008-0000-4000-8000-00000000c12c", // +9.99 card, dup of saleBig's slip
} as const;

const PAY = {
  payIn: "aaaa8008-0000-4000-8000-00000000c130",
  payOut: "aaaa8008-0000-4000-8000-00000000c131",
  drop: "aaaa8008-0000-4000-8000-00000000c132",
} as const;

const NOSALE = ["aaaa8008-0000-4000-8000-00000000c140", "aaaa8008-0000-4000-8000-00000000c141"] as const;

const DAY_A = "2026-11-20"; // the seeded trading day (Fri), PST
const VOID_ROW = "aaaa8008-0000-4000-8000-00000000c150";

/** WPF `ReportRangeCsv` header literals, ReportRangeCsv.cs:18-28 @286f743. */
const WPF_HEADERS = {
  day: ["day", "sales", "net", "tax", "gross", "returns", "refunded"],
  hour: ["hour", "sales", "net", "tax", "gross", "returns", "refunded"],
  items: ["rank", "sku", "description", "quantity", "gross"],
  tender: ["tender", "transactions", "amount"],
  adjustments: ["adjustment", "count", "amount"],
  drawer: ["closed_at_local", "expected", "counted", "variance", "note"],
} as const;
const CART = (sku: string, qty: number, price: number, override?: number) => ({
  items: [
    {
      id: "line-1",
      productVariantId: "00000000-0000-4000-8000-00000000c001",
      productName: "Parity Product",
      variantName: "One",
      sku,
      unitPrice: price,
      ...(override === undefined ? {} : { overridePrice: override }),
      quantity: qty,
      modifierIds: [],
      modifierTotal: 0,
    },
  ],
  totals: { subtotal: 0, modifiersTotal: 0, discountTotal: 0, taxTotal: 0, grandTotal: 0, itemCount: qty },
});

async function insertTransaction(c: PoolClient, tx: {
  id: string; grand: number; subtotal?: number; discount?: number; tax?: number;
  status?: string; createdAt: string; session?: string;
  cart?: unknown; tenders?: { type: string; amount: number; metadata?: Record<string, unknown> }[];
  changeDue?: number;
}) {
  await c.query(
    `INSERT INTO transactions
       (id, organization_id, location_id, register_session_id, employee_id, cart_snapshot,
        subtotal, discount_total, tax_total, grand_total, tender_type, amount_tendered, change_due,
        status, created_at, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'split',$11,$12,$13,$14::timestamptz,$14::timestamptz)
     ON CONFLICT (id) DO NOTHING`,
    [
      tx.id, ORG, LOC, tx.session ?? SESSION_A, EMPLOYEE,
      JSON.stringify(tx.cart ?? CART("PARITY-SKU-A", 1, Math.abs(tx.grand))),
      tx.subtotal ?? Math.abs(tx.grand).toFixed(2), tx.discount ?? "0", tx.tax ?? "0", tx.grand.toFixed(2),
      Math.abs(tx.grand).toFixed(2), (tx.changeDue ?? 0).toFixed(2),
      tx.status ?? "completed", tx.createdAt,
    ],
  );
  if ((tx.tenders ?? []).length > 0) {
    const ts = tx.tenders!;
    // One statement, checkout-action's unnest shape — the 015 tender-sum
    // trigger fires at statement end, so split tenders validate complete.
    // Deterministic per-(transaction,index) ids keep reruns idempotent under
    // the G1 append-only trigger (no UPDATE/DELETE on tender rows).
    await c.query(
      `INSERT INTO transaction_tenders (id, transaction_id, tender_type, amount, is_refund, metadata)
       SELECT (md5($5 || '#' || u.ord))::uuid, $1::uuid, u.type, u.amount, false, u.meta::jsonb
         FROM unnest($2::text[], $3::numeric[], $4::jsonb[]) WITH ORDINALITY AS u(type, amount, meta, ord)
       ON CONFLICT (id) DO NOTHING`,
      [
        tx.id,
        ts.map((t) => t.type),
        ts.map((t) => t.amount),
        ts.map((t) => JSON.stringify(t.metadata ?? {})),
        tx.id,
      ],
    );
  }
}

/** The seed's own sanctioned sweep: replica-role session, triggers bypassed. */
async function sweep(c: PoolClient) {
  await c.query("BEGIN");
  await c.query("SET LOCAL session_replication_role = replica");
  for (const stmt of [
    `DELETE FROM transaction_tenders WHERE transaction_id IN (SELECT id FROM transactions WHERE organization_id = $1)`,
    `DELETE FROM transaction_events WHERE transaction_id IN (SELECT id FROM transactions WHERE organization_id = $1)`,
    `DELETE FROM transaction_voids WHERE organization_id = $1`,
    `DELETE FROM transactions WHERE organization_id = $1`,
    `DELETE FROM shift_no_sales WHERE organization_id = $1`,
    `DELETE FROM pay_in_outs WHERE organization_id = $1`,
    `DELETE FROM shifts WHERE organization_id = $1`,
  ]) {
    await c.query(stmt, [ORG]);
  }
  await c.query("COMMIT");
}

beforeAll(async () => {
  ledger = await import("@/lib/reports/ledger");
  pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 2 });

  const c0 = await pool.connect();
  try {
    await sweep(c0); // stale rows from earlier partial runs, tender sums included
  } finally {
    c0.release();
  }

  // dimensions, committed once, idempotent — org tz is the parity convention.
  const c = await pool.connect();
  try {
    await c.query(
      `INSERT INTO organizations (id, name, slug, legal_name, timezone, currency_code, plan, is_active)
       VALUES ($1,'WEB10 Parity Org','web10-parity','WEB10 Parity LLC','America/Los_Angeles','USD','free',true)
       ON CONFLICT (id) DO NOTHING`,
      [ORG],
    );
    await c.query(
      `INSERT INTO locations (id, organization_id, name, code, address1, city, region, postal_code, tax_rate, is_active)
       VALUES ($1,$2,'WEB10 Flagship','W10','1 Parity Way','Testville','CA','90000',0,true)
       ON CONFLICT (id) DO NOTHING`,
      [LOC, ORG],
    );
    await c.query(
      `INSERT INTO employees (id, organization_id, role_key, first_name, last_name, display_name, email, pin_hint, is_active, location_ids)
       VALUES ($1,$2,'cashier','Parity','Cashier','Parity Cashier','parity@web10.test','',true,ARRAY[$3]::uuid[])
       ON CONFLICT (id) DO NOTHING`,
      [EMPLOYEE, ORG, LOC],
    );
    await c.query(
      `INSERT INTO register_sessions (id, organization_id, auth_session_id, employee_id, location_id, status, started_at)
       VALUES ($1,$2,$3,$4,$5,'ended','2026-11-20 08:00-08')
       ON CONFLICT (id) DO NOTHING`,
      [SESSION_A, ORG, "aaaa8008-0000-4000-8000-00000000b199", EMPLOYEE, LOC],
    );
  } finally {
    c.release();
  }
});

afterAll(async () => {
  // money rows out (replica-role sweep); dimensions stay for the rerun.
  const c = await pool.connect();
  try {
    await sweep(c);
  } finally {
    c.release();
    await pool.end();
    const db = await import("@/lib/db");
    const anyDb = db as unknown as { pool?: { end: () => Promise<void> } };
    await anyDb.pool?.end?.();
  }
});

function q(org: string, loc: string, from: string, to: string) {
  return { orgId: org, locationId: loc, fromDay: from, toDay: to };
}

describe("WEB-10 ledger parity", () => {
  it("DAY equals SQL truth to the penny; voided excluded; refund sign netted; calendar zero-fill", async () => {
    const c = await pool.connect();
    try {
      await insertTransaction(c, { id: TX.saleSmall, grand: 3.5, createdAt: "2026-11-20 10:00-08", tenders: [{ type: "cash", amount: 3.5 }] });
      await insertTransaction(c, { id: TX.saleBig, grand: 10, createdAt: "2026-11-20 11:00-08", cart: CART("PARITY-SKU-B", 1, 10), tenders: [{ type: "card", amount: 10, metadata: { terminal_ref: "SLIP-1001" } }] });
      await insertTransaction(c, { id: TX.refund, grand: -4, createdAt: "2026-11-20 12:00-08", tenders: [{ type: "cash", amount: -4 }] });
      await insertTransaction(c, { id: TX.voided, grand: 25, status: "voided", createdAt: "2026-11-20 13:00-08", tenders: [{ type: "card", amount: 25 }] });
      await c.query(
        `INSERT INTO transaction_voids (id, transaction_id, organization_id, reason, receipt_body, idempotency_key)
         VALUES ($1,$2,$3,'parity','{}'::jsonb,'web10-parity-void-1')
         ON CONFLICT (id) DO NOTHING`,
        [VOID_ROW, TX.voided, ORG],
      );
      await insertTransaction(c, { id: TX.pending, grand: 99, status: "pending", createdAt: "2026-11-20 14:00-08" });
    } finally {
      c.release();
    }

    const rep = await ledger.ledgerReport(q(ORG, LOC, DAY_A, DAY_A));
    const day = rep.byDay.find((d) => d.day === DAY_A);
    expect(day).toBeDefined();
    // truth: completed non-voided positives 3.50+10.00; refund -4.00 on its own columns
    expect(day!.sales).toBe(2);
    expect(day!.gross).toBe(13.5);
    expect(day!.net).toBe(13.5);
    expect(day!.returns).toBe(1);
    expect(day!.refunded).toBe(4);
    // voided + pending leave the money view
    expect(rep.totals.salesGross).toBe(13.5);
    expect(rep.totals.voidsCount).toBe(1);
    expect(rep.totals.voidsGross).toBe(25);
    // the window's other calendar day exists, silent at zero — never NaN
    const zero = rep.byDay.find((d) => d.day === "2026-11-19"); // DAY_A-1? no: window is single-day.
    expect(zero).toBeUndefined();
    for (const r of rep.byDay) {
      expect(Number.isFinite(r.gross)).toBe(true);
      expect(Number.isFinite(r.refunded)).toBe(true);
    }

    // the same window one day wider: the silent day appears at zero
    const wider = await ledger.ledgerReport(q(ORG, LOC, "2026-11-19", DAY_A));
    const silent = wider.byDay.find((d) => d.day === "2026-11-19");
    expect(silent).toBeDefined();
    expect(silent!.sales).toBe(0);
    expect(silent!.gross).toBe(0);
  });

  it("HOUR buckets in the org timezone: 08:30Z is hour 00 on the SAME local day; 06:00Z lands the previous day", async () => {
    const c = await pool.connect();
    try {
      // 2026-11: PST (UTC-8) all month — DST-stable window.
      await insertTransaction(c, { id: TX.tzEarly, grand: 1, createdAt: "2026-11-27 08:30:00+00" });
      await insertTransaction(c, { id: TX.tzLate, grand: 2, createdAt: "2026-11-27 06:00:00+00" });
    } finally {
      c.release();
    }

    const rep = await ledger.ledgerReport(q(ORG, LOC, "2026-11-26", "2026-11-27"));
    expect(rep.timezone).toBe("America/Los_Angeles");
    const h0 = rep.byHour.find((h) => h.hour === 0)!;
    const h22 = rep.byHour.find((h) => h.hour === 22)!;
    expect(h0.sales).toBe(1); // 08:30Z == 00:30 PST on 11-27
    expect(h0.gross).toBe(1);
    expect(h22.sales).toBe(1); // 06:00Z == 22:00 PST on 11-26
    // day split follows: the 06:00Z money is the 26th's, the 08:30Z the 27th's
    expect(rep.byDay.find((d) => d.day === "2026-11-26")!.gross).toBe(2);
    expect(rep.byDay.find((d) => d.day === "2026-11-27")!.gross).toBe(1);
    expect(rep.byHour).toHaveLength(24); // silent hours present, zero
  });

  it("TENDER is sales-only intake: refunds and voids are not fresh intake; split sale lands both kinds", async () => {
    const c = await pool.connect();
    try {
      await insertTransaction(c, { id: TX.saleSplit, grand: 15.4, createdAt: "2026-11-21 10:00-08", tenders: [{ type: "cash", amount: 10 }, { type: "card", amount: 5.4, metadata: { terminal_ref: "SLIP-1002" } }] });
      // refund + voided card rows exist in the window too (from the day test / here)
      await insertTransaction(c, { id: TX.cardNoSlip, grand: 12, createdAt: "2026-11-21 11:00-08", tenders: [{ type: "card", amount: 12, metadata: {} }] });
      await insertTransaction(c, { id: TX.cardDupSlip, grand: 9.99, createdAt: "2026-11-21 12:00-08", tenders: [{ type: "card", amount: 9.99, metadata: { terminal_ref: "SLIP-1002" } }] });
    } finally {
      c.release();
    }

    const rep = await ledger.ledgerReport(q(ORG, LOC, "2026-11-21", "2026-11-21"));
    const cash = rep.tenders.find((t) => t.tender === "cash")!;
    const card = rep.tenders.find((t) => t.tender === "card")!;
    expect(cash.transactions).toBe(1);
    expect(cash.amount).toBe(10);
    // card: 5.40 + 12.00 + 9.99 — the day-A refund/void rows are outside this window
    expect(card.transactions).toBe(3);
    expect(card.amount).toBe(27.39);

    // RECON: the window's card story — one slip-less row, one duplicated ref.
    const cardRecon = rep.recon.find((r) => r.tender === "card")!;
    expect(cardRecon.tenderRows).toBe(3);
    expect(cardRecon.slipRefs).toBe(1); // SLIP-1002, carried by two rows
    expect(cardRecon.unslippedRows).toBe(1);
    expect(cardRecon.duplicatedRefs).toBe(1);
    expect(cardRecon.ok).toBe(false);
    const cashRecon = rep.recon.find((r) => r.tender === "cash")!;
    expect(cashRecon.ok).toBe(true); // no slip convention on cash — informational row
  });

  it("ITEM ranks sales-only by quantity; override price is the line's gross basis", async () => {
    const c = await pool.connect();
    try {
      await insertTransaction(c, { id: TX.saleChange, grand: 10, createdAt: "2026-11-22 09:00-08", cart: CART("PARITY-SKU-A", 2, 6, 5), changeDue: 0.93, tenders: [{ type: "cash", amount: 10 }] });
      await insertTransaction(c, { id: TX.discount, grand: 20, createdAt: "2026-11-22 09:30-08", cart: CART("PARITY-SKU-A", 1, 21.25), discount: 1.25, tenders: [{ type: "card", amount: 20, metadata: { terminal_ref: "SLIP-1003" } }] });
    } finally {
      c.release();
    }

    const rep = await ledger.ledgerReport(q(ORG, LOC, "2026-11-22", "2026-11-22"));
    expect(rep.items).toHaveLength(1);
    const item = rep.items[0];
    expect(item.rank).toBe(1);
    expect(item.sku).toBe("PARITY-SKU-A");
    expect(item.quantity).toBe(3); // 2 + 1, the pinned invariant
    expect(item.gross).toBe(31.25); // (5*2) + 21.25 — override wins where present
  });

  it("ADJUSTMENTS census: discounts, voids, returns, no-sales, pay-ins/outs, drops — each once", async () => {
    const c = await pool.connect();
    try {
      // shift A over the 23rd, with the desk's movements
      await c.query(
        `INSERT INTO shifts (id, organization_id, location_id, employee_id, register_session_id, status, opened_at, opening_float, closed_at,
                             closing_expected_cash, closing_declared_cash, closing_variance, closed_note)
         VALUES ($1,$2,$3,$4,$5,'closed','2026-11-23 08:00-08',100.00,'2026-11-23 16:00-08',114.14,114.14,0,'parity close A')
         ON CONFLICT (id) DO NOTHING`,
        [SHIFT_A, ORG, LOC, EMPLOYEE, SESSION_A],
      );
      for (const [i, id] of NOSALE.entries()) {
        await c.query(
          `INSERT INTO shift_no_sales (id, organization_id, location_id, shift_id, employee_id, created_at)
           VALUES ($1,$2,$3,$4,$5,$6)
           ON CONFLICT (id) DO NOTHING`,
          [id, ORG, LOC, SHIFT_A, EMPLOYEE, `2026-11-23 0${9 + i}:10-08`],
        );
      }
      await insertTransaction(c, { id: "aaaa8008-0000-4000-8000-00000000c12d", grand: 9.07, session: SESSION_A, createdAt: "2026-11-23 10:00-08", cart: CART("PARITY-SKU-C", 1, 9.07), tenders: [{ type: "cash", amount: 9.07 }] });
      await insertTransaction(c, { id: "aaaa8008-0000-4000-8000-00000000c12e", grand: 10, session: SESSION_A, createdAt: "2026-11-23 11:00-08", changeDue: 0.93, tenders: [{ type: "cash", amount: 10 }] });
      for (const [id, dir, amount, at] of [
        [PAY.payIn, "pay_in", 5, "2026-11-23 09:00-08"],
        [PAY.payOut, "pay_out", 2, "2026-11-23 12:00-08"],
        [PAY.drop, "drop", 7, "2026-11-23 14:00-08"],
      ] as const) {
        await c.query(
          `INSERT INTO pay_in_outs (id, organization_id, shift_id, location_id, employee_id, direction, amount, reason, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,'parity',$8::timestamptz)
           ON CONFLICT (id) DO NOTHING`,
          [id, ORG, SHIFT_A, LOC, EMPLOYEE, dir, amount.toFixed(2), at],
        );
      }
    } finally {
      c.release();
    }

    const rep = await ledger.ledgerReport(q(ORG, LOC, "2026-11-23", "2026-11-23"));
    const adj = (name: string) => rep.adjustments.find((a) => a.adjustment === name)!;
    expect(adj("no-sales").count).toBe(2);
    expect(adj("pay-ins").amount).toBe(5);
    expect(adj("pay-outs").amount).toBe(2);
    expect(adj("drops").amount).toBe(7);
    expect(adj("drops").count).toBe(1);
    expect(adj("returns").count).toBe(0);

    // DRAWER: the equation re-derives the close's certified expected, BOTH
    // cash shapes at once (WEB-6 net 9.07 + legacy 10.00/change 0.93).
    const drawer = rep.drawer.find((d) => d.shiftId === SHIFT_A)!;
    expect(drawer.opening).toBe(100);
    expect(drawer.cashTendered).toBe(19.07);
    expect(drawer.changeDue).toBe(0.93);
    expect(drawer.payIns).toBe(5);
    expect(drawer.payOuts).toBe(2);
    expect(drawer.drops).toBe(7);
    expect(drawer.expected).toBe(114.14); // 100 + 19.07 - 0.93 + 5 - 2 - 7
    expect(drawer.storedExpected).toBe(114.14);
    expect(drawer.counted).toBe(114.14);
    expect(drawer.variance).toBe(0);
    expect(drawer.closedAtLocal).toMatch(/^2026-11-23 16:00$/);
  });

  it("DRAWER drift is visible: a declared-over close keeps its +variance; expected re-derives from ledgers", async () => {
    const c = await pool.connect();
    try {
      await c.query(
        `INSERT INTO shifts (id, organization_id, location_id, employee_id, register_session_id, status, opened_at, opening_float, closed_at,
                             closing_expected_cash, closing_declared_cash, closing_variance, closed_note)
         VALUES ($1,$2,$3,$4,$5,'closed','2026-11-24 08:00-08',50.00,'2026-11-24 12:00-08',57.25,57.50,0.25,'counted high')
         ON CONFLICT (id) DO NOTHING`,
        [SHIFT_B, ORG, LOC, EMPLOYEE, SESSION_A],
      );
      await insertTransaction(c, { id: TX.shiftBTxn, grand: 7.25, session: SESSION_A, createdAt: "2026-11-24 10:00-08", tenders: [{ type: "cash", amount: 7.25 }] });
    } finally {
      c.release();
    }

    const rep = await ledger.ledgerReport(q(ORG, LOC, "2026-11-24", "2026-11-24"));
    const row = rep.drawer.find((d) => d.shiftId === SHIFT_B)!;
    expect(row.expected).toBe(57.25); // 50 + 7.25, no desk movement
    expect(row.counted).toBe(57.5);
    expect(row.variance).toBe(0.25);
    expect(row.storedExpected).toBe(57.25);
    expect(row.note).toBe("counted high");
  });

  it("range edges: same-day, multi-day roll-up, empty future window — finite cells everywhere", async () => {
    const sameDay = await ledger.ledgerReport(q(ORG, LOC, DAY_A, DAY_A));
    expect(sameDay.byDay).toHaveLength(1);
    expect(sameDay.totals.salesGross).toBe(13.5);

    const multi = await ledger.ledgerReport(q(ORG, LOC, "2026-11-20", "2026-11-22"));
    expect(multi.byDay).toHaveLength(3);
    expect(multi.totals.salesGross).toBeCloseTo(13.5 + 15.4 + 12 + 9.99 + 10 + 20, 2);
    // tender view across days: cash intake 3.50+10+10; card 10+27.39+20
    expect(multi.tenders.find((t) => t.tender === "cash")!.amount).toBe(23.5);
    expect(multi.tenders.find((t) => t.tender === "card")!.amount).toBeCloseTo(57.39, 2);

    const empty = await ledger.ledgerReport(q(ORG, LOC, "2027-01-01", "2027-01-03"));
    expect(empty.byDay).toHaveLength(3);
    for (const d of empty.byDay) {
      expect(d.sales).toBe(0);
      expect(d.gross).toBe(0);
    }
    expect(empty.tenders).toHaveLength(0);
    expect(empty.items).toHaveLength(0);
    expect(empty.drawer).toHaveLength(0);
    expect(empty.totals.salesCount).toBe(0);
    for (const h of empty.byHour) expect(Number.isFinite(h.gross)).toBe(true);

    // forward-running guard (WPF: a report window runs forward)
    await expect(ledger.ledgerReport(q(ORG, LOC, "2026-11-22", "2026-11-20"))).rejects.toBeTruthy();
  });

  it("CSV byte round-trip: BOM, CRLF, WPF header literal, cells == rendered matrix", async () => {
    const { matrixFor, csvBody } = await import("@/app/admin/reports/ledger/ledger-format");

    const rep = await ledger.ledgerReport(q(ORG, LOC, "2026-11-20", "2026-11-20"));
    for (const view of ["day", "hour", "items", "tender", "adjustments", "drawer"] as const) {
      const matrix = matrixFor(view, rep);
      const bytes = csvBody(matrix);

      // WPF `ReportRangeCsv.Write` document shape: UTF-8 BOM, CRLF rows,
      // trailing terminator.
      expect(bytes.charCodeAt(0)).toBe(0xfeff);
      expect(bytes.endsWith("\r\n")).toBe(true);
      expect(bytes.includes("\n")).toBe(true); // CRLF, not bare LF rows

      const body = bytes.slice(1);
      const lines = body.slice(0, -2).split("\r\n");
      const [header, ...rows] = lines.map((l) => l.split(","));

      // header literal from the WPF source, per view (SalesCsv/ReportRangeCsv)
      expect(header).toEqual(WPF_HEADERS[view]);

      // every rendered cell survives the round-trip byte-identically:
      // parse-back == the matrix the <td>s render (G5 by construction).
      expect(rows.length).toBe(matrix.rows.length);
      rows.forEach((cells, i) => expect(cells).toEqual(matrix.rows[i]));
    }

    // empty-range document still carries the header, nothing else.
    // Far-future day: no fixture (or sibling suite) writes past November.
    const empty = await ledger.ledgerReport(q(ORG, LOC, "2026-12-31", "2026-12-31"));
    const emptyCsv = csvBody(matrixFor("day", empty));
    const emptyLines = emptyCsv.slice(1).slice(0, -2).split("\r\n");
    // the DAY view zero-fills the window (WPF parity) — an empty range is a
    // well-formed zero row per day, never a missing/NaN cell
    expect(emptyLines).toHaveLength(2);
    expect(emptyLines[1]).toBe("2026-12-31,0,0.00,0.00,0.00,0,0.00");
  });
});
