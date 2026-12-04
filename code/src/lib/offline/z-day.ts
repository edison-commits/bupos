/**
 * OFF-3 (t_0f3c3eee) — day-so-far projection + Z reconciliation arithmetic
 * (ADR-0003 §Z-close).
 *
 * The register NEVER becomes a books-of-record (ADR-0003: no local ledger).
 * Everything here is a display/cache-only projection with two honest inputs:
 *
 *   - the server-acked baseline: the Z lines the server reported the last
 *     time the register was online and asked (`dayBaseline`, version-stamped
 *     with its capture instant — stale is visible, never silent); and
 *   - the op-log delta since that baseline: ops the server has acked since
 *     (the durable `ackedOps` census rows, written in the SAME idempotent
 *     breath that drains them from the queue) plus ops still pending.
 *
 *   day projection  =  baseline  +  acked-since-baseline  +  pending
 *
 * The fold is order-insensitive by construction: contributions are a
 * commutative monoid (cents-exact integer accumulators), so injected
 * orderings/shuffles/partition moves between acked and pending can never
 * change the total — the property the OFF-3 acceptance pins in tests.
 * The server Z (WEB-10 tie-out query) remains the only truth the day
 * closes against; a draft computed from this module is a DRAFT, never a
 * close.
 */

import type { TenderType } from "@/lib/domain/types";
import { opTypeOf } from "./op-log";

/**
 * Money compares at cent granularity; floats never compare directly. The
 * tolerance is float-dust grace only: `toCents` rounding absorbs sub-cent
 * shadows, and any drift that survives cent rounding (a whole cent or
 * more) is a real ledger discrepancy and blocks.
 */
export const Z_RECON_TOLERANCE = 0.005;

export const toCents = (n: number): number => Math.round(n * 100);
export const fromCents = (c: number): number => c / 100;

/** The money-shaped view of ONE op — the only facts the projection may know. */
export interface OpContribution {
  /** Completed sale-shaped transactions (sales; no-sales are counts-only). */
  salesCount: number;
  noSaleCount: number;
  returnCount: number;
  /** Sum of sale grand totals (server may re-price at replay — recon catches drift). */
  grossCents: number;
  /** Sum |return totals| — refunds leave the drawer per tender at replay. */
  refundedCents: number;
  /** Per-tender-kind intake from captured tender lines (sales only; net of change, WEB-6). */
  tenderCents: Partial<Record<TenderType, number>>;
  /** Ops the projection can read but not attribute — always counted, never dropped. */
  unknownCount: number;
}

export const EMPTY_CONTRIBUTION: OpContribution = {
  salesCount: 0,
  noSaleCount: 0,
  returnCount: 0,
  grossCents: 0,
  refundedCents: 0,
  tenderCents: {},
  unknownCount: 0,
};

/** Commutative, associative fold axis — the identity property's algebra. */
export function addContributions(a: OpContribution, b: OpContribution): OpContribution {
  const tenders: Partial<Record<TenderType, number>> = { ...a.tenderCents };
  for (const [k, v] of Object.entries(b.tenderCents)) {
    const key = k as TenderType;
    tenders[key] = (tenders[key] ?? 0) + (v ?? 0);
  }
  return {
    salesCount: a.salesCount + b.salesCount,
    noSaleCount: a.noSaleCount + b.noSaleCount,
    returnCount: a.returnCount + b.returnCount,
    grossCents: a.grossCents + b.grossCents,
    refundedCents: a.refundedCents + b.refundedCents,
    tenderCents: tenders,
    unknownCount: a.unknownCount + b.unknownCount,
  };
}

export function foldContributions(list: readonly OpContribution[]): OpContribution {
  return list.reduce((acc, c) => addContributions(acc, c), { ...EMPTY_CONTRIBUTION, tenderCents: {} });
}

/**
 * The contribution of a single stored op (pending or acked). The legacy
 * sale shape (cart/tenders/totals) and the typed-op shape (opPayload) are
 * both read here; an unknown tag still yields a counted, money-less row so
 * a census can never silently lose it.
 */
export function contributionOf(entry: {
  opType?: unknown;
  tenders?: unknown;
  totals?: unknown;
  opPayload?: Record<string, unknown> | null;
}): OpContribution {
  const t = opTypeOf(entry);
  if (t === null) return { ...EMPTY_CONTRIBUTION, unknownCount: 1 };

  if (t === "sale") {
    const totals = (entry.totals ?? null) as { grandTotal?: unknown } | null;
    const grand =
      typeof totals?.grandTotal === "number" && Number.isFinite(totals.grandTotal)
        ? toCents(totals.grandTotal)
        : 0;
    const tenderCents: Partial<Record<TenderType, number>> = {};
    const lines = Array.isArray(entry.tenders) ? (entry.tenders as { type?: unknown; amount?: unknown }[]) : [];
    for (const line of lines) {
      if (typeof line?.type !== "string") continue;
      if (typeof line?.amount !== "number" || !Number.isFinite(line.amount)) continue;
      const key = line.type as TenderType;
      tenderCents[key] = (tenderCents[key] ?? 0) + toCents(line.amount);
    }
    return { ...EMPTY_CONTRIBUTION, salesCount: 1, grossCents: grand, tenderCents };
  }

  if (t === "no_sale") return { ...EMPTY_CONTRIBUTION, noSaleCount: 1 };

  if (t === "return") {
    const raw = entry.opPayload?.returnTotal;
    const refunded = typeof raw === "number" && Number.isFinite(raw) ? toCents(Math.abs(raw)) : 0;
    // Tender attribution is optional capture metadata (OFF-2's return payload
    // carries `tenderKind` when the refund tender is known at entry). Without
    // it the refund stays on the refunded line only — the recon tender row
    // then shows the outflow as a visible diff, never a silent absorb.
    const kind = entry.opPayload?.tenderKind;
    const tenderCents: Partial<Record<TenderType, number>> =
      typeof kind === "string" ? { [kind as TenderType]: -refunded } : {};
    return { ...EMPTY_CONTRIBUTION, returnCount: 1, refundedCents: refunded, tenderCents };
  }

  // approval_consume / z_close_draft: operator events, no money lines.
  return { ...EMPTY_CONTRIBUTION };
}

/** The day-so-far projection: baseline Z lines + acked-since + pending deltas. */
export interface DayProjection {
  basis: {
    /** ISO instant of the server baseline the delta is relative to. */
    baselineCapturedAt: string | null;
    ackedSinceCount: number;
    pendingCount: number;
  };
  /** The op-log delta alone (acked-since + pending). */
  delta: OpContribution;
  /** The FULL day-so-far claim: baseline lines (when present) + delta — what the recon ties against the live Z. */
  totals: OpContribution;
}

/** Lift server Z lines into the contribution monoid (the baseline's share of the day). */
export function contributionFromServerZ(lines: ServerZLines): OpContribution {
  const tenderCents: Partial<Record<TenderType, number>> = {};
  for (const t of lines.tenders ?? []) {
    if (typeof t.type !== "string" || typeof t.total !== "number" || !Number.isFinite(t.total)) continue;
    tenderCents[t.type as TenderType] = (tenderCents[t.type as TenderType] ?? 0) + toCents(t.total);
  }
  return {
    salesCount: typeof lines.transactionCount === "number" ? lines.transactionCount : 0,
    noSaleCount: 0,
    returnCount: 0,
    grossCents: typeof lines.gross === "number" ? toCents(lines.gross) : 0,
    refundedCents: typeof lines.refunded === "number" ? toCents(lines.refunded) : 0,
    tenderCents,
    unknownCount: 0,
  };
}

export interface DayBaseline {
  capturedAt: string;
  /** The server Z lines as the server reported them at capture (WEB-10 shape, subset the projection consumes). */
  lines: ServerZLines;
}

/** The subset of the server Z (WEB-10 `buildZReport`) the projection/recon consumes. */
export interface ServerZLines {
  transactionCount: number;
  gross: number;
  refunded: number;
  tenders: { type: string; count: number; total: number }[];
}

export function projectDay(input: {
  baseline: DayBaseline | null;
  ackedSince: readonly OpContribution[];
  pending: readonly OpContribution[];
}): DayProjection {
  const delta = foldContributions([...input.ackedSince, ...input.pending]);
  // The day claim = the server's own lines at capture + everything the
  // register op-log deltas since (acked-since + pending). With no baseline
  // the delta IS the whole observable day.
  const totals = input.baseline
    ? addContributions(contributionFromServerZ(input.baseline.lines), delta)
    : delta;
  return {
    basis: {
      baselineCapturedAt: input.baseline?.capturedAt ?? null,
      ackedSinceCount: input.ackedSince.length,
      pendingCount: input.pending.length,
    },
    delta,
    totals,
  };
}

/** One reconciliation row — the Z line vs the register's claim, one direction. */
export interface ZReconRow {
  label: string;
    /** Register claim (baseline delta), in dollars. */
  projected: number | null;
  /** Server Z line, in dollars. `null` = the side has no such line. */
  server: number | null;
  diff: number;
  blocking: boolean;
}

export interface ZReconResult {
  ok: boolean;
  rows: ZReconRow[];
  blockingCount: number;
}

/** Count lines tie at exact equality (a transaction exists or it does not). */
const countRow = (label: string, projected: number, server: number): ZReconRow => ({
  label,
  projected,
  server,
  diff: projected - server,
  blocking: projected !== server,
});

const row = (label: string, projectedC: number | null, serverC: number | null): ZReconRow => {
  const p = projectedC === null ? null : fromCents(projectedC);
  const s = serverC === null ? null : fromCents(serverC);
  const diffC = (projectedC ?? 0) - (serverC ?? 0);
  return {
    label,
    projected: p,
    server: s,
    diff: fromCents(diffC),
    blocking: Math.abs(diffC) > 0,
  };
};

/**
 * Z tie-out, BOTH directions (ADR-0003 §Z-close, WEB-10 semantics extended):
 *   (1) register → server: every money line the register claims
 *       (acked+pending delta) must be present in the server Z;
 *   (2) server → register: every money line the server Z carries must be
 *       claimable from the register's delta — a line the register cannot
 *       source (a bypass-path sale on another surface, a desk pay-in, a
 *       second register) is listed, not absorbed silently.
 * Count lines tie at 1-unit tolerance-free equality; money lines at
 * `Z_RECON_TOLERANCE`. `blocking` rows are the ones that gate the server
 * close.
 */
export function reconcileAgainstServerZ(input: {
  projection: DayProjection;
  serverZ: ServerZLines;
}): ZReconResult {
  const { totals } = input.projection;
  const z = input.serverZ;
  const rows: ZReconRow[] = [];

  rows.push(countRow("transactions", totals.salesCount, z.transactionCount));
  rows.push(row("gross sales", totals.grossCents, toCents(z.gross)));
  rows.push(row("refunded", totals.refundedCents, toCents(z.refunded)));

  // Tender lines, both directions over the union of kinds.
  const serverTenderTotals = new Map<string, number>();
  for (const t of z.tenders ?? []) {
    serverTenderTotals.set(t.type, (serverTenderTotals.get(t.type) ?? 0) + toCents(t.total));
  }
  const kinds = new Set<string>([...Object.keys(totals.tenderCents), ...serverTenderTotals.keys()]);
    for (const kind of [...kinds].sort()) {
    const p = totals.tenderCents[kind as TenderType] ?? null;
    const s = serverTenderTotals.get(kind) ?? null;
    const r = row(`tender:${kind}`, p, s);
    // A kind only the server has is direction-2 evidence (untracked intake);
    // a kind only the register has is direction-1 (claimed, not on the Z).
    rows.push(r);
  }

  const blockingCount = rows.filter((r) => r.blocking).length;
  return { ok: blockingCount === 0, rows, blockingCount };
}
