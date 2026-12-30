/**
 * WEB-10 (t_9606e4b5) — back-office ledger reports: the WPF Sales Summary
 * range reports (REP 2/3, bupos-clean `Sales.cs` + `ReportRangeCsv.cs`,
 * commit 286f743) translated to the web store, plus the drawer
 * reconciliation the Z-close certifies.
 *
 * The parity contract — every predicate here is copied, not invented:
 *
 *   Window      half-open [from, to) of org-TZ calendar days (`buildOrgDayRange`);
 *               day/hour buckets stamp with `AT TIME ZONE org.timezone` — the
 *               WPF `dayOffset` fixed-offset rule, DST-safe on the web.
 *   Population  the R83-DB-H2 sign split: `status='completed' AND
 *               grand_total >= 0` is a sale, `< 0` a register refund. Voided
 *               sales leave every money view (WPF `NOT EXISTS sale_voids` ->
 *               web `NOT EXISTS transaction_voids`), and stand once in the
 *               adjustments census — WPF's "one population, two surfaces,
 *               one truth" (`DiscountVoidSummary`, predicate for predicate).
 *   DAY / HOUR  sales {count, net=subtotal, tax, gross=total}; returns kept
 *               apart {count, refunded=|total|}. Every calendar day the window
 *               covers is listed, silent ones at zero; hours list 0..23 always
 *               (the WPF `SalesByDay` / `SalesByHour` zero-fill).
 *   ITEM        sales-only ranking (a return never ranks an item as sold),
 *               quantity DESC then sku ASC — the WPF `ItemTotalsPage` order.
 *               Gross is the line extension `(overridePrice ?? unitPrice) x
 *               quantity` from the cart snapshot — the population the receipt
 *               prints; modifier/line-discount pennies are not part of the
 *               ranking gross (the pinned parity invariant is the quantity).
 *   TENDER      money taken through one tender kind, SALES ONLY — a refund
 *               returns against the original tender and is not fresh intake
 *               (WPF `DayTenderTotal`). Rows ordered amount DESC.
 *   ADJUSTMENTS discounts + voided sales (the WPF `Adjustments` rows) plus the
 *               web desk census the WPF store carried as movements: returns,
 *               no-sale opens (`shift_no_sales`), pay-ins / pay-outs / drops
 *               (`pay_in_outs` — WEB-8 G3: a drop is cash OUT).
 *   DRAWER      per CLOSED shift whose `closed_at` falls in the window, the
 *               equation the close certifies — the Z scope (`buildZReport`:
 *               transactions via register-session continuity inside
 *               [opened_at, closed_at]) and the WEB-8 composition
 *               (`shift-report` route: opening + cash - change + payIns -
 *               payOuts - drops; register cash tenders store NET of change per
 *               the WEB-6 convention, so the change term vanishes on the
 *               register path and the legacy change-due shape still balances).
 *               Counted / variance / note are the stored Z columns; expected is
 *               RE-DERIVED from the ledger rows so a drift against the stored
 *               `closing_expected_cash` shows, never smooths over.
 *   RECON       the runbook section-6 tie-out surfaced on the Z (ADR-0002):
 *               slip refs captured in tender `metadata.terminal_ref` vs tender
 *               rows — per tender kind, both mismatch directions listed
 *               (slip-less tenders; a ref shared by several rows, the
 *               tender-less-slip direction at 1:1 granularity).
 *
 * Read-only: orgQuery with an explicit organization gate on every statement
 * (house pool-filter rule). No aggregate tables — sandbox-scale scans ride the
 * existing indexes (transactions organization/location/status/created_at,
 * transaction_tenders transaction_id, transaction_voids organization_id,
 * pay_in_outs / shift_no_sales location+created_at); plans are recorded in the
 * card receipt.
 */

import { MONEY_TENDER_SQL } from "@/lib/register/deposit-tender";
import { locationLabel, type LocationName } from "@/lib/locations/location-label";
import { orgQuery } from "@/lib/supabase-rest";
import { buildOrgDayRange, getOrgToday } from "@/lib/reports/day-range";

/** One DAY-view row: the WPF `SalesDayRow` columns, web-named. */
export interface LedgerDayRow {
  day: string; // YYYY-MM-DD in the org timezone
  sales: number;
  net: number;
  tax: number;
  gross: number;
  returns: number;
  refunded: number;
}

/** One HOUR-view row: hour-of-day 0..23 in the org timezone, whole-range totals. */
export interface LedgerHourRow {
  hour: number;
  sales: number;
  net: number;
  tax: number;
  gross: number;
  returns: number;
  refunded: number;
}

/** One ITEM-view row: the WPF `TopItemTotal` shape, quantity-ranked. */
export interface LedgerItemRow {
  rank: number;
  sku: string;
  description: string;
  quantity: number;
  gross: number;
}

/** One TENDER-view row: the WPF `DayTenderTotal` shape (sales-only intake). */
export interface LedgerTenderRow {
  tender: string;
  transactions: number;
  amount: number;
}

/** One ADJUSTMENTS row: the WPF pair plus the web cash-desk counters. */
export interface LedgerAdjustmentRow {
  adjustment: string;
  count: number;
  amount: number;
}

/** The window's headline totals — the range pair every view hangs from. */
export interface LedgerWindowTotals {
  salesCount: number;
  salesNet: number;
  salesTax: number;
  salesGross: number;
  returnsCount: number;
  returnsGross: number;
  voidsCount: number;
  voidsGross: number;
}

/** One DRAWER row: the Z's stored verdicts plus the re-derived ledger equation. */
export interface LedgerDrawerRow {
  shiftId: string;
  closedAtLocal: string; // YYYY-MM-DD HH:MM in the org tz — the WPF drawer stamp
  opening: number;
  cashTendered: number;
  changeDue: number;
  payIns: number;
  payOuts: number;
  drops: number;
  expected: number; // re-derived from the ledger rows
  storedExpected: number | null; // closing_expected_cash — what the Z certified
  counted: number | null; // closing_declared_cash
  variance: number | null; // closing_variance
  note: string | null;
}

/** One RECON row: slip refs vs tender rows for one tender kind. */
export interface LedgerReconRow {
  tender: string;
  tenderRows: number;
  slipRefs: number;
  unslippedRows: number;
  duplicatedRefs: number;
  ok: boolean;
}

export interface LedgerReport {
  timezone: string;
  fromTs: string;
  toTs: string;
  fromDay: string;
  toDay: string;
  locationId: string;
  totals: LedgerWindowTotals;
  byDay: LedgerDayRow[];
  byHour: LedgerHourRow[];
  items: LedgerItemRow[];
  tenders: LedgerTenderRow[];
  adjustments: LedgerAdjustmentRow[];
  drawer: LedgerDrawerRow[];
  recon: LedgerReconRow[];
}

export interface LedgerLocation {
  id: string;
  name: string;
}

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

function num(value: unknown): number {
  if (value === null || value === undefined) return 0;
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : 0;
}

/** Money to the penny, away from float dust — the Z rounds the same way. */
function round2(n: number): number {
  return Number(n.toFixed(2));
}

export async function ledgerLocations(orgId: string): Promise<LedgerLocation[]> {
  const { rows } = await orgQuery(
    orgId,
    `SELECT id, name, city, code FROM locations WHERE organization_id = $1 AND is_active = true ORDER BY name`,
    [orgId],
  );
  return rows.map((r: Record<string, unknown>) => ({ id: String(r.id), name: locationLabel(r as unknown as LocationName) }));
}

/** The org's today, in the org's own timezone — the picker's default end day. */
export function ledgerOrgToday(orgId: string): Promise<string> {
  return getOrgToday(orgId);
}

export interface LedgerQuery {
  orgId: string;
  locationId: string;
  fromDay: string;
  toDay: string;
}

/** Resolve + validate the window: org-TZ bounds; forward-running (WPF's rule). */
export async function ledgerWindow(q: LedgerQuery): Promise<{ fromTs: string; toTs: string; timezone: string }> {
  if (!DAY_RE.test(q.fromDay) || !DAY_RE.test(q.toDay)) {
    throw new Error("A report range takes YYYY-MM-DD days.");
  }
  if (q.toDay < q.fromDay) {
    throw new Error("A report window runs forward.");
  }
  const { fromTs, toTs } = await buildOrgDayRange(q.orgId, q.fromDay, q.toDay);
  const { rows } = await orgQuery(q.orgId, `SELECT timezone FROM organizations WHERE id = $1`, [q.orgId]);
  const timezone = (rows[0]?.timezone as string | null) ?? "UTC";
  return { fromTs, toTs, timezone };
}

// ── shared population predicates ─────────────────────────────────────────────
// $1 org · $2 location · $3 from · $4 to. Spelled once so every view states
// the same rule (WPF: one population, two surfaces, one truth).

const TX_WINDOW = `t.organization_id = $1
    AND t.location_id = $2
    AND t.created_at >= $3::timestamptz
    AND t.created_at < $4::timestamptz
    AND t.status = 'completed'`;

const NOT_VOIDED = `AND NOT EXISTS
      (SELECT 1 FROM transaction_voids v
        WHERE v.transaction_id = t.id AND v.organization_id = $1)`;

const DAYNET_SQL = `
  SELECT to_char(t.created_at AT TIME ZONE COALESCE((SELECT timezone FROM organizations WHERE id = $1), 'UTC'), 'YYYY-MM-DD') AS day,
         COUNT(*) FILTER (WHERE t.grand_total >= 0)::int AS sales,
         COALESCE(SUM(t.subtotal)    FILTER (WHERE t.grand_total >= 0), 0)::float8 AS net,
         COALESCE(SUM(t.tax_total)   FILTER (WHERE t.grand_total >= 0), 0)::float8 AS tax,
         COALESCE(SUM(t.grand_total) FILTER (WHERE t.grand_total >= 0), 0)::float8 AS gross,
         COUNT(*) FILTER (WHERE t.grand_total < 0)::int AS rets,
         COALESCE(SUM(ABS(t.grand_total)) FILTER (WHERE t.grand_total < 0), 0)::float8 AS refunded
    FROM transactions t
   WHERE ${TX_WINDOW}
     ${NOT_VOIDED}
GROUP BY 1 ORDER BY 1`;

const HOURNET_SQL = `
  SELECT EXTRACT(HOUR FROM t.created_at AT TIME ZONE COALESCE((SELECT timezone FROM organizations WHERE id = $1), 'UTC'))::int AS hour,
         COUNT(*) FILTER (WHERE t.grand_total >= 0)::int AS sales,
         COALESCE(SUM(t.subtotal)    FILTER (WHERE t.grand_total >= 0), 0)::float8 AS net,
         COALESCE(SUM(t.tax_total)   FILTER (WHERE t.grand_total >= 0), 0)::float8 AS tax,
         COALESCE(SUM(t.grand_total) FILTER (WHERE t.grand_total >= 0), 0)::float8 AS gross,
         COUNT(*) FILTER (WHERE t.grand_total < 0)::int AS rets,
         COALESCE(SUM(ABS(t.grand_total)) FILTER (WHERE t.grand_total < 0), 0)::float8 AS refunded
    FROM transactions t
   WHERE ${TX_WINDOW}
     ${NOT_VOIDED}
GROUP BY 1 ORDER BY 1`;

const ITEMS_SQL = `
  WITH lines AS (
    SELECT i.item
      FROM transactions t
     CROSS JOIN LATERAL jsonb_array_elements(t.cart_snapshot -> 'items') AS i(item)
     WHERE ${TX_WINDOW}
       ${NOT_VOIDED}
  )
  SELECT item ->> 'sku' AS sku,
         MIN(COALESCE(item ->> 'productName', item ->> 'name', '')) AS description,
         SUM(COALESCE(NULLIF(item ->> 'quantity', ''), '1')::numeric)::float8 AS quantity,
         SUM(COALESCE(NULLIF(item ->> 'overridePrice', ''), NULLIF(item ->> 'unitPrice', ''), '0')::numeric
             * COALESCE(NULLIF(item ->> 'quantity', ''), '1')::numeric)::float8 AS gross
    FROM lines
   WHERE item ->> 'sku' IS NOT NULL
GROUP BY item ->> 'sku'
ORDER BY 3 DESC, 1 ASC`;

const TENDERS_SQL = `
  SELECT tt.tender_type AS tender,
         COUNT(*)::int AS transactions,
         COALESCE(SUM(tt.amount), 0)::float8 AS amount
    FROM transaction_tenders tt
    JOIN transactions t ON t.id = tt.transaction_id AND t.organization_id = $1
   WHERE ${TX_WINDOW}
     ${NOT_VOIDED}
     AND t.grand_total >= 0
     AND tt.amount > 0
     AND ${MONEY_TENDER_SQL}
GROUP BY tt.tender_type
ORDER BY 3 DESC, 1 ASC`;

const ADJUSTMENTS_SQL = `
  SELECT 'discounts' AS kind, COUNT(*)::int AS count, COALESCE(SUM(t.discount_total), 0)::float8 AS amount
    FROM transactions t
   WHERE ${TX_WINDOW}
     ${NOT_VOIDED}
     AND t.grand_total >= 0
     AND t.discount_total > 0
  UNION ALL
  SELECT 'voided sales', COUNT(*)::int, COALESCE(SUM(t.grand_total), 0)::float8
    FROM transaction_voids dv
    JOIN transactions t ON t.id = dv.transaction_id AND t.organization_id = $1
   WHERE t.organization_id = $1
     AND t.location_id = $2
     AND t.created_at >= $3::timestamptz
     AND t.created_at < $4::timestamptz
  UNION ALL
  SELECT 'returns', COUNT(*)::int, COALESCE(SUM(ABS(t.grand_total)), 0)::float8
    FROM transactions t
   WHERE ${TX_WINDOW} AND t.grand_total < 0
  UNION ALL
  SELECT 'no-sales', COUNT(*)::int, 0::float8
    FROM shift_no_sales sns
   WHERE sns.organization_id = $1 AND sns.location_id = $2
     AND sns.created_at >= $3::timestamptz AND sns.created_at < $4::timestamptz
  UNION ALL
  SELECT 'pay-ins', COUNT(*)::int, COALESCE(SUM(p.amount), 0)::float8
    FROM pay_in_outs p
   WHERE p.organization_id = $1 AND p.location_id = $2 AND p.direction = 'pay_in'
     AND p.created_at >= $3::timestamptz AND p.created_at < $4::timestamptz
  UNION ALL
  SELECT 'pay-outs', COUNT(*)::int, COALESCE(SUM(p.amount), 0)::float8
    FROM pay_in_outs p
   WHERE p.organization_id = $1 AND p.location_id = $2 AND p.direction = 'pay_out'
     AND p.created_at >= $3::timestamptz AND p.created_at < $4::timestamptz
  UNION ALL
  SELECT 'drops', COUNT(*)::int, COALESCE(SUM(p.amount), 0)::float8
    FROM pay_in_outs p
   WHERE p.organization_id = $1 AND p.location_id = $2 AND p.direction = 'drop'
     AND p.created_at >= $3::timestamptz AND p.created_at < $4::timestamptz
  ORDER BY 1`;

// The Z scope, per CLOSED shift in the window: the shift's transactions ride
// the register-session continuity inside [opened_at, closed_at] exactly as
// `buildZReport` scopes them; cash and change aggregate per shift in one pass.
const DRAWER_SHIFTS_SQL = `
  SELECT s.id AS shift_id,
         to_char(s.closed_at AT TIME ZONE COALESCE((SELECT timezone FROM organizations WHERE id = $1), 'UTC'), 'YYYY-MM-DD HH24:MI') AS closed_at_local,
         s.opening_float::float8 AS opening,
         s.closing_expected_cash::float8 AS stored_expected,
         s.closing_declared_cash::float8 AS counted,
         s.closing_variance::float8 AS variance,
         s.closed_note
    FROM shifts s
   WHERE s.organization_id = $1
     AND s.location_id = $2
     AND s.status = 'closed'
     AND s.closed_at >= $3::timestamptz AND s.closed_at < $4::timestamptz
ORDER BY s.closed_at`;

const DRAWER_TXN_SQL = `
  SELECT w.id AS shift_id,
         COALESCE(SUM(tt.amount) FILTER (WHERE tt.tender_type = 'cash'), 0)::float8 AS cash_tendered,
         COALESCE(SUM(t.change_due) FILTER (WHERE t.grand_total >= 0), 0)::float8 AS change_due
    FROM shifts w
    JOIN transactions t ON t.register_session_id = w.register_session_id
       AND t.organization_id = $1
      AND t.created_at >= w.opened_at
      AND (w.closed_at IS NULL OR t.created_at <= w.closed_at)
      AND t.status = 'completed'
    LEFT JOIN transaction_tenders tt ON tt.transaction_id = t.id
   WHERE w.organization_id = $1
     AND w.location_id = $2
     AND w.status = 'closed'
     AND w.closed_at >= $3::timestamptz AND w.closed_at < $4::timestamptz
GROUP BY w.id`;

const DRAWER_PAY_SQL = `
  SELECT w.id AS shift_id,
         COALESCE(SUM(p.amount) FILTER (WHERE p.direction = 'pay_in'), 0)::float8 AS pay_ins,
         COALESCE(SUM(p.amount) FILTER (WHERE p.direction = 'pay_out'), 0)::float8 AS pay_outs,
         COALESCE(SUM(p.amount) FILTER (WHERE p.direction = 'drop'), 0)::float8 AS drops
    FROM shifts w
    JOIN pay_in_outs p ON p.shift_id = w.id AND p.organization_id = $1
   WHERE w.organization_id = $1
     AND w.location_id = $2
     AND w.status = 'closed'
     AND w.closed_at >= $3::timestamptz AND w.closed_at < $4::timestamptz
GROUP BY w.id`;

const RECON_SQL = `
  SELECT tt.tender_type AS tender,
         COUNT(*)::int AS tender_rows,
         COUNT(*) FILTER (WHERE COALESCE(NULLIF(tt.metadata ->> 'terminal_ref', ''), NULL) IS NULL)::int AS unslipped,
         COUNT(DISTINCT tt.metadata ->> 'terminal_ref')
           FILTER (WHERE COALESCE(NULLIF(tt.metadata ->> 'terminal_ref', ''), NULL) IS NOT NULL)::int AS refs,
         COUNT(*) FILTER (WHERE COALESCE(NULLIF(tt.metadata ->> 'terminal_ref', ''), NULL) IS NOT NULL)::int AS refed_rows
    FROM transaction_tenders tt
    JOIN transactions t ON t.id = tt.transaction_id AND t.organization_id = $1
   WHERE ${TX_WINDOW}
     ${NOT_VOIDED}
     AND t.grand_total >= 0
     AND ${MONEY_TENDER_SQL}
GROUP BY tt.tender_type
ORDER BY 1`;

/** Calendar days from..to inclusive, YYYY-MM-DD each — the zero-fill spine. */
function daySpine(fromDay: string, toDay: string): string[] {
  const days: string[] = [];
  const [y, m, d] = fromDay.split("-").map(Number);
  const [ey, em, ed] = toDay.split("-").map(Number);
  const cur = Date.UTC(y, m - 1, d);
  const end = Date.UTC(ey, em - 1, ed);
  for (let t = cur; t <= end && days.length < 400; t += 86_400_000) {
    days.push(new Date(t).toISOString().slice(0, 10));
  }
  return days;
}

/**
 * The whole ledger for one window — every view from the same predicates.
 * Independent aggregates run together; each statement carries the org gate and
 * parameter-bounded window (index-friendly, injection-safe).
 */
export async function ledgerReport(q: LedgerQuery): Promise<LedgerReport> {
  const { fromTs, toTs, timezone } = await ledgerWindow(q);
  const windowArgs = [q.orgId, q.locationId, fromTs, toTs] as const;

  const [dayRes, hourRes, itemRes, tenderRes, adjRes, shiftRes, txnRes, payRes, reconRes] = await Promise.all([
    orgQuery(q.orgId, DAYNET_SQL, [...windowArgs]),
    orgQuery(q.orgId, HOURNET_SQL, [...windowArgs]),
    orgQuery(q.orgId, ITEMS_SQL, [...windowArgs]),
    orgQuery(q.orgId, TENDERS_SQL, [...windowArgs]),
    orgQuery(q.orgId, ADJUSTMENTS_SQL, [...windowArgs]),
    orgQuery(q.orgId, DRAWER_SHIFTS_SQL, [...windowArgs]),
    orgQuery(q.orgId, DRAWER_TXN_SQL, [...windowArgs]),
    orgQuery(q.orgId, DRAWER_PAY_SQL, [...windowArgs]),
    orgQuery(q.orgId, RECON_SQL, [...windowArgs]),
  ]);
  type Row = Record<string, unknown>;

  // ── DAY: bucket rows + zero-fill the calendar spine ───────────────────────
  const dayByDay = new Map<string, Row>();
  for (const r of dayRes.rows as Row[]) dayByDay.set(String(r.day), r);
  const byDay: LedgerDayRow[] = daySpine(q.fromDay, q.toDay).map((day) => {
    const r = dayByDay.get(day);
    return {
      day,
      sales: r ? num(r.sales) : 0,
      net: r ? round2(num(r.net)) : 0,
      tax: r ? round2(num(r.tax)) : 0,
      gross: r ? round2(num(r.gross)) : 0,
      returns: r ? num(r.rets) : 0,
      refunded: r ? round2(num(r.refunded)) : 0,
    };
  });

  // ── HOUR: all 24 buckets, silent ones zero (WPF shape) ────────────────────
  const hourByHour = new Map<number, Row>();
  for (const r of hourRes.rows as Row[]) hourByHour.set(num(r.hour), r);
  const byHour: LedgerHourRow[] = Array.from({ length: 24 }, (_, hour) => {
    const r = hourByHour.get(hour);
    return {
      hour,
      sales: r ? num(r.sales) : 0,
      net: r ? round2(num(r.net)) : 0,
      tax: r ? round2(num(r.tax)) : 0,
      gross: r ? round2(num(r.gross)) : 0,
      returns: r ? num(r.rets) : 0,
      refunded: r ? round2(num(r.refunded)) : 0,
    };
  });

  // ── ITEM: rank assigned after the SQL ordering ────────────────────────────
  const items: LedgerItemRow[] = (itemRes.rows as Row[]).map((r, i) => ({
    rank: i + 1,
    sku: String(r.sku ?? ""),
    description: String(r.description ?? ""),
    quantity: round2(num(r.quantity)),
    gross: round2(num(r.gross)),
  }));

  const tenders: LedgerTenderRow[] = (tenderRes.rows as Row[]).map((r) => ({
    tender: String(r.tender ?? "unknown"),
    transactions: num(r.transactions),
    amount: round2(num(r.amount)),
  }));

  const adjustments: LedgerAdjustmentRow[] = (adjRes.rows as Row[]).map((r) => ({
    adjustment: String(r.kind ?? ""),
    count: num(r.count),
    amount: round2(num(r.amount)),
  }));

  // ── DRAWER: re-derive the equation per shift from the ledger rows ─────────
  const cashByShift = new Map<string, Row>();
  for (const r of txnRes.rows as Row[]) cashByShift.set(String(r.shift_id), r);
  const payByShift = new Map<string, Row>();
  for (const r of payRes.rows as Row[]) payByShift.set(String(r.shift_id), r);

  const drawer: LedgerDrawerRow[] = (shiftRes.rows as Row[]).map((r) => {
    const shiftId = String(r.shift_id);
    const tx = cashByShift.get(shiftId);
    const pay = payByShift.get(shiftId);
    const opening = round2(num(r.opening));
    const cashTendered = round2(num(tx?.cash_tendered));
    const changeDue = round2(num(tx?.change_due));
    const payIns = round2(num(pay?.pay_ins));
    const payOuts = round2(num(pay?.pay_outs));
    const drops = round2(num(pay?.drops));
    const expected = round2(opening + cashTendered - changeDue + payIns - payOuts - drops);
    return {
      shiftId,
      closedAtLocal: String(r.closed_at_local ?? ""),
      opening,
      cashTendered,
      changeDue,
      payIns,
      payOuts,
      drops,
      expected,
      storedExpected:
        r.stored_expected === null || r.stored_expected === undefined ? null : round2(num(r.stored_expected)),
      counted: r.counted === null || r.counted === undefined ? null : round2(num(r.counted)),
      variance: r.variance === null || r.variance === undefined ? null : round2(num(r.variance)),
      note: (r.closed_note as string | null) ?? null,
    };
  });

  // ── RECON: both mismatch directions, per tender kind ──────────────────────
  const recon: LedgerReconRow[] = (reconRes.rows as Row[]).map((r) => {
    const tenderRows = num(r.tender_rows);
    const refs = num(r.refs);
    const unslipped = num(r.unslipped);
    const refedRows = num(r.refed_rows);
    const duplicated = refedRows - refs; // rows sharing an already-counted ref
    return {
      tender: String(r.tender ?? "unknown"),
      tenderRows,
      slipRefs: refs,
      unslippedRows: unslipped,
      duplicatedRefs: duplicated,
      // ADR-0002 §6: the slip tie-out is the card terminal's convention
      // (terminal_ref is written by the card path only — payment-pad). Other
      // kinds are slip-less by design; their ok is vacuous.
      ok:
        r.tender === "card"
          ? unslipped === 0 && duplicated === 0 && refs === tenderRows
          : true,
    };
  });

  // ── headline totals from the DAY rows (one population, one sum) ───────────
  const totals: LedgerWindowTotals = {
    salesCount: byDay.reduce((s, r) => s + r.sales, 0),
    salesNet: round2(byDay.reduce((s, r) => s + r.net, 0)),
    salesTax: round2(byDay.reduce((s, r) => s + r.tax, 0)),
    salesGross: round2(byDay.reduce((s, r) => s + r.gross, 0)),
    returnsCount: byDay.reduce((s, r) => s + r.returns, 0),
    returnsGross: round2(byDay.reduce((s, r) => s + r.refunded, 0)),
    voidsCount: adjustments.find((a) => a.adjustment === "voided sales")?.count ?? 0,
    voidsGross: adjustments.find((a) => a.adjustment === "voided sales")?.amount ?? 0,
  };

  return {
    timezone,
    fromTs,
    toTs,
    fromDay: q.fromDay,
    toDay: q.toDay,
    locationId: q.locationId,
    totals,
    byDay,
    byHour,
    items,
    tenders,
    adjustments,
    drawer,
    recon,
  };
}
