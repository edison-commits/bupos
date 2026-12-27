"use server";

/**
 * WEB-7 (t_77b2cd65): the once-guarded return / exchange commit.
 *
 * Ports the lane's return heritage onto the web till:
 * - the 0.5.0 repeated-full-returns lesson (bupos-clean 533e54d): a stale
 *   client view (or a second confirm) must never record a second refund —
 *   the cumulative returned qty is re-checked HERE, server-side, inside the
 *   advisory lock, on every commit. Client remaining-counts are display
 *   convenience; the DB tally is truth.
 * - the WEB-6 idempotency pattern: per-return-intent key
 *   `web7:<org>:<origTx>:<intentId>` (+ `:sale` on the exchange leg), early
 *   winner read right after the lock, `ON CONFLICT … DO NOTHING` insert,
 *   winner read-back on the race path. A retry / double-tap / replayed
 *   action returns the SAME committed result.
 * - London's standing payments rule: refunds go per ORIGINAL tender, in the
 *   sale's tender proportions (largest-remainder on cents):
 *   cash sale → cash refund; credit(card) → credit-refund RECORD (external
 *   terminal, fact-of-refund, no integration); gift card → gift credit on
 *   the SAME card; mixed → mixed. NO cash-for-credit cross refunds: every
 *   refund cent lands on the tender type it came in on.
 * - exchange = return + new sale in ONE db transaction under ONE intent key:
 *   the return leg ALWAYS refunds the full returned value per original
 *   tender; the sale leg is tendered by the returned-value credit (booked as
 *   a `store_credit`-type row flagged `exchange_credit` — no customer ledger
 *   touch; the value cancels against the refund inside the same commit) plus
 *   the cashier-captured difference. Balanced (credit == sale total) → no
 *   difference tender rows beyond the credit. WEB-6 cash rules apply to the
 *   difference (applied cash net of change; change on the last cash row's
 *   metadata; transactions.change_due = 0).
 * - restock mirrors the sale's inventory shape inverted: inventory_levels up
 *   + inventory_adjustments rows reason 'return' (the sale wrote 'sale'), at
 *   the ORIGINAL sale's location, org-scoped, in-tx.
 * - audit per ADR-0001: every step lands in-tx audit/event rows naming the
 *   actor and the reason.
 *
 * Legacy register (`return-action.ts`) and admin (`/api/returns*`) returns
 * serialize against this commit through the SAME advisory-lock key family
 * (`return:<originalTransactionId>`).
 */

import { settledTenderType } from "@/lib/register/deposit-tender";
import { randomUUID } from "@/lib/uuid";
import { revalidatePath } from "next/cache";
import { requireRegisterPermission } from "@/lib/authz";
import { orgTx } from "@/lib/supabase-rest";
import type { Cart, CartLineItem } from "@/lib/cart/types";
import { computeTotals } from "@/lib/cart/cart";
import { invalidateInventoryCache } from "@/lib/cache/inventory-cache";
import { formatCurrency } from "@/lib/format";
import { saleNumberOf } from "./return-shared";

const isPg = () => !!process.env.USE_POSTGRES;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Refund tender types this commit can settle (v1 matrix; see header). */
const REFUNDABLE_TENDERS = new Set(["cash", "card", "gift_card", "store_credit"]);

export interface ReturnCommitItem {
  productVariantId: string;
  bundleId?: string;
  promoCodeId?: string;
  quantity: number;
}

export interface ReturnCommitDifferenceTender {
  type: "cash" | "card";
  amount: number;
  metadata?: Record<string, string>;
}

export interface ReturnCommitInput {
  originalTransactionId: string;
  /** Minted once per return session client-side; stable across reload/retry. */
  intentId: string;
  items: ReturnCommitItem[];
  /** Required why (ADR-0001 audit rule: every money event names its reason). */
  reason: string;
  note?: string;
  /** Presence switches the commit to an exchange: these are the NEW sale lines. */
  exchangeItems?: Pick<
    CartLineItem,
    "productVariantId" | "productName" | "variantName" | "sku" | "unitPrice" | "overridePrice" | "quantity" | "modifierIds" | "modifierTotal" | "lineDiscount" | "bundleId" | "bundleComponents" | "promoCodeId"
  >[];
  /** Difference payment when the exchange sale costs more than the credit. */
  differenceTenders?: ReturnCommitDifferenceTender[];
}

export interface ReturnCommitTenderRow {
  type: string;
  /** Positive = money out on this refund leg (sign convention lives in the rows). */
  amount: number;
}

export type ReturnCommitResult =
  | {
      ok: true;
      duplicate: boolean;
      returnTransactionId: string;
      returnSaleNumber: string;
      /** Total refunded (value incl. tax), positive. */
      refundTotal: number;
      /** The subtotal / tax halves of refundTotal (receipt rendering), positive. */
      refundSubtotal: number;
      refundTax: number;
      /** The ORIGINAL sale's number — the receipt's "against sale" reference. */
      originalSaleNumber: string;
      refundTenders: ReturnCommitTenderRow[];
      exchange?: {
        saleTransactionId: string;
        saleNumber: string;
        saleTotal: number;
        saleTenders: { type: string; amount: number }[];
        /** Credit applied to the sale from the return (store_credit row). */
        creditApplied: number;
        /** Cash handed back on the difference, if any (WEB-6 metadata rule). */
        changeDue: number;
        /** saleTotal − creditApplied: the out-of-pocket difference. */
        differenceDue: number;
      };
    }
  | { ok: false; error: string };

interface WinnerRow {
  id: string;
  grand_total: string | number;
  subtotal: string | number;
  tax_total: string | number;
  original_transaction_id: string | null;
}

interface LockedClient {
  query: (text: string, values?: unknown[]) => Promise<{ rows: unknown[]; rowCount?: number | null }>;
}

interface WinnerState {
  returnTx: WinnerRow;
  returnTenders: { type: string; amount: string }[];
  saleTx: WinnerRow | null;
  saleTenders: { type: string; amount: string; metadata: Record<string, string> | null }[];
}

function duplicateResult(w: WinnerState): ReturnCommitResult {
  const refundTotal = Math.abs(Number(w.returnTx.grand_total) || 0);
  const refundSubtotal = Math.abs(Number(w.returnTx.subtotal) || 0);
  const refundTax = Math.abs(Number(w.returnTx.tax_total) || 0);
  const originalSaleNumber = w.returnTx.original_transaction_id
    ? saleNumberOf(w.returnTx.original_transaction_id)
    : "";
  let exchange: Extract<ReturnCommitResult, { ok: true }>["exchange"];
  if (w.saleTx) {
    const saleTotal = Number(w.saleTx.grand_total) || 0;
    const creditRow = w.saleTenders.find((r) => r.metadata?.exchange_credit === "true");
    const changeRow = w.saleTenders.find((r) => r.type === "cash" && r.metadata?.change_due);
    const creditApplied = creditRow ? Number(creditRow.amount) : Math.min(refundTotal, saleTotal);
    exchange = {
      saleTransactionId: w.saleTx.id,
      saleNumber: saleNumberOf(w.saleTx.id),
      saleTotal,
      saleTenders: w.saleTenders.map((r) => ({ type: r.type, amount: Number(r.amount) })),
      creditApplied,
      changeDue: changeRow ? Number(changeRow.metadata?.change_due ?? 0) : 0,
      differenceDue: Number((saleTotal - creditApplied).toFixed(2)),
    };
  }
  return {
    ok: true,
    duplicate: true,
    returnTransactionId: w.returnTx.id,
    returnSaleNumber: saleNumberOf(w.returnTx.id),
    refundTotal,
    refundSubtotal,
    refundTax,
    originalSaleNumber,
    refundTenders: w.returnTenders.map((r) => ({ type: r.type, amount: Math.abs(Number(r.amount)) })),
    ...(exchange ? { exchange } : {}),
  };
}

async function readIdempotentWinner(
  client: LockedClient,
  organizationId: string,
  key: string,
): Promise<WinnerState | null> {
  const { rows } = await client.query(
    `SELECT id, grand_total, subtotal, tax_total,
            cart_snapshot->>'originalTransactionId' AS original_transaction_id
       FROM transactions
      WHERE organization_id = $1 AND idempotency_key = $2 LIMIT 1`,
    [organizationId, key],
  );
  if (rows.length === 0) return null;
  const returnTx = rows[0] as WinnerRow;
  const { rows: rTenders } = await client.query(
    // check-pool-org-filter: scoped-by-org-filtered-transaction-id — returnTx.id
    // came from the org-scoped transactions SELECT above; transaction_tenders
    // keys on transaction_id alone (no organization_id column).
    `SELECT tender_type, amount FROM transaction_tenders
      WHERE transaction_id = $1 ORDER BY created_at ASC, id ASC`,
    [returnTx.id],
  );
  const { rows: saleRows } = await client.query(
    `SELECT id, grand_total FROM transactions
      WHERE organization_id = $1 AND idempotency_key = $2 LIMIT 1`,
    [organizationId, `${key}:sale`],
  );
  let saleTx: WinnerRow | null = null;
  let saleTenders: WinnerState["saleTenders"] = [];
  if (saleRows.length > 0) {
    saleTx = saleRows[0] as WinnerRow;
    const { rows: sT } = await client.query(
      // check-pool-org-filter: scoped-by-org-filtered-transaction-id — saleTx.id
      // came from the org-scoped transactions SELECT above; transaction_tenders
      // keys on transaction_id alone (no organization_id column).
      `SELECT tender_type, amount, metadata FROM transaction_tenders
        WHERE transaction_id = $1 ORDER BY created_at ASC, id ASC`,
      [saleTx.id],
    );
    saleTenders = sT as WinnerState["saleTenders"];
  }
  return {
    returnTx,
    returnTenders: rTenders as WinnerState["returnTenders"],
    saleTx,
    saleTenders,
  };
}

/** Largest-remainder split of `totalCents` across weights — the tail takes a computed remainder, never the whole rest (0.6.1 med-6 shape). */
function splitByWeights(totalCents: number, weights: number[]): number[] {
  const w = weights.map((x) => Math.max(0, x));
  const sum = w.reduce((s, x) => s + x, 0);
  if (w.length === 0) return [];
  if (sum <= 0) return w.map((_, i) => (i === w.length - 1 ? totalCents : 0));
  const raw = w.map((x) => (x / sum) * totalCents);
  const base = raw.map((x) => Math.floor(x + 1e-9));
  let left = totalCents - base.reduce((s, x) => s + x, 0);
  const order = raw
    .map((x, i) => ({ i, frac: x - Math.floor(x + 1e-9) }))
    .sort((a, b) => b.frac - a.frac || a.i - b.i);
    for (const { i } of order) {
    if (left <= 0) break;
    base[i] += 1;
    left -= 1;
  }
  return base;
}

export async function commitReturnAction(input: ReturnCommitInput): Promise<ReturnCommitResult> {
  const context = await requireRegisterPermission("register.open");
  const organizationId = context.employee.organizationId;

  if (!isPg()) {
    return { ok: false, error: "The return desk requires the SQL store (USE_POSTGRES)." };
  }
  if (!input || !UUID_RE.test(String(input.originalTransactionId ?? ""))) {
    return { ok: false, error: "Original sale reference is missing or malformed." };
  }
  if (!UUID_RE.test(String(input.intentId ?? ""))) {
    return { ok: false, error: "Return intent reference is missing or malformed." };
  }
  const items = Array.isArray(input.items) ? input.items : [];
  if (items.length === 0) return { ok: false, error: "No items selected for return." };
  if (items.length > 50) return { ok: false, error: "Too many return lines." };
  for (const it of items) {
    const q = Number(it.quantity);
    if (!Number.isInteger(q) || q <= 0 || q > 999) {
      return { ok: false, error: "Invalid return quantity." };
    }
    for (const id of [it.productVariantId, it.bundleId, it.promoCodeId]) {
      if (id !== undefined && !UUID_RE.test(String(id))) {
        return { ok: false, error: "Return line reference is malformed." };
      }
    }
  }
  const reason = String(input.reason ?? "").trim();
  if (!reason || reason.length > 200) {
    return { ok: false, error: "A reason is required (1–200 characters)." };
  }
  const note = String(input.note ?? "").trim().slice(0, 500);
  const exchangeItems = Array.isArray(input.exchangeItems) ? input.exchangeItems : [];
  if (exchangeItems.length > 50) return { ok: false, error: "Too many exchange lines." };
  const diffTenders = Array.isArray(input.differenceTenders) ? input.differenceTenders : [];
  for (const t of diffTenders) {
    if (t.type !== "cash" && t.type !== "card") {
      return { ok: false, error: "Difference tenders support cash and card only." };
    }
    const a = Number(t.amount);
    if (!Number.isFinite(a) || a <= 0 || a > 1_000_000) {
      return { ok: false, error: "Invalid difference tender amount." };
    }
  }

  const isManager = context.employee.roleKey === "manager" || context.employee.roleKey === "owner";
  const idempotencyKey = `web7:${organizationId}:${input.originalTransactionId}:${input.intentId}`;
  const returnTxId = randomUUID();
  const saleTxId = exchangeItems.length > 0 ? randomUUID() : null;

  const client = await orgTx(organizationId);
  // Result-plane values (filled along the way; the tx commits them all).
  let refundSubtotalR = 0;
  let refundTax = 0;
  let refundGrand = 0;
  let refundPlan: { type: string; amount: number; giftCardId?: string }[] = [];
  let creditApplied = 0;
  let differenceDue = 0;
  let changeDue = 0;
  let saleTotals: ReturnType<typeof computeTotals> | null = null;
  // The sale leg's APPLIED tender rows (credit + net cash/card) for the result.
  let exchangeSaleTenders: { type: string; amount: number }[] = [];

  try {
    // Serialize every return path for this sale (register legacy, admin, this
    // desk) on one advisory key — the once-guard reads below are post-lock.
    await client.query(
      `SELECT pg_advisory_xact_lock((('x' || substr(md5($1), 1, 16))::bit(64)::bigint))`,
      [`return:${input.originalTransactionId}`],
    );
    // Serialize against shift close / session ops (checkout/return-action shape).
    await client.query(
      `SELECT id FROM register_sessions WHERE id = $1 AND organization_id = $2 FOR UPDATE`,
      [context.registerSession.id, organizationId],
    );

    // WEB-6 pattern: a replay / double-tap is answered by the winner read
    // BEFORE any validation — a retry of a committed return can never be
    // refused (or re-return goods already refunded) because the world moved.
    const replay = await readIdempotentWinner(client, organizationId, idempotencyKey);
    if (replay) {
      await client.query("ROLLBACK").catch(() => {});
      return duplicateResult(replay);
    }

    const [origRes, priorTxRes, priorTableRes] = await Promise.all([
      client.query(
        `SELECT cart_snapshot, subtotal, discount_total, tax_total, location_id
           FROM transactions
          WHERE id = $1 AND organization_id = $2 AND status = 'completed'`,
        [input.originalTransactionId, organizationId],
      ),
      client.query(
        `SELECT cart_snapshot FROM transactions
          WHERE organization_id = $1 AND status = 'completed'
            AND cart_snapshot->>'originalTransactionId' = $2`,
        [organizationId, input.originalTransactionId],
      ),
      client.query(
        `SELECT rl.product_variant_id, rl.quantity
           FROM return_lines rl
           JOIN returns r ON r.id = rl.return_id
          WHERE r.organization_id = $1 AND r.transaction_id = $2
            AND r.status IN ('pending', 'completed')`,
        [organizationId, input.originalTransactionId],
      ),
    ]);
    if (origRes.rows.length === 0) {
      return { ok: false, error: "Original sale not found (or not completed)." };
    }
    const origRow = origRes.rows[0] as {
      cart_snapshot: unknown;
      subtotal: string | number;
      discount_total: string | number;
      tax_total: string | number;
      location_id: string;
    };
    const origLocationId = origRow.location_id as string;

    // Cross-location returns follow the legacy register rule (manager only).
    if (origLocationId !== context.location.id && !isManager) {
      return {
        ok: false,
        error: "This sale was made at a different location. Return it there or ask a manager.",
      };
    }

    const origSnapshot =
      typeof origRow.cart_snapshot === "string" ? JSON.parse(origRow.cart_snapshot) : origRow.cart_snapshot;
    const origItems = ((origSnapshot as { items?: unknown })?.items ?? []) as Array<{
      productVariantId: string;
      productName?: string;
      variantName?: string;
      sku?: string;
      unitPrice: number;
      overridePrice?: number;
      quantity: number;
      modifierTotal?: number;
      bundleId?: string;
      bundleComponents?: { productVariantId: string; quantity: number }[];
      promoCodeId?: string;
    }>;

    // ── ONCE-GUARD tally — two sources, post-lock (the 0.5.0 lesson) ────────
    const returnedByVariant: Record<string, number> = {};
    const returnedByBundle: Record<string, number> = {};
    const returnedByPromo: Record<string, number> = {};
    const tally = (kind: "variant" | "bundle" | "promo", id: string, qty: number) => {
      const map = kind === "bundle" ? returnedByBundle : kind === "promo" ? returnedByPromo : returnedByVariant;
      map[id] = (map[id] ?? 0) + qty;
    };
    for (const r of priorTxRes.rows as { cart_snapshot: unknown }[]) {
      const snap = typeof r.cart_snapshot === "string" ? JSON.parse(r.cart_snapshot) : r.cart_snapshot;
      const prior = ((snap as { items?: unknown })?.items ?? []) as Array<{
        productVariantId: string;
        quantity: number;
        bundleId?: string;
        promoCodeId?: string;
      }>;
      for (const it of prior) {
        const qty = Number(it.quantity) || 0;
        if (it.bundleId) tally("bundle", it.bundleId, qty);
        else if (it.promoCodeId) tally("promo", it.promoCodeId, qty);
        else tally("variant", it.productVariantId, qty);
      }
    }
    // Admin `returns`-table rows carry no bundle/promo signal — count them in
    // ALL THREE maps, exactly like return-action.ts (display/commit parity).
    for (const r of priorTableRes.rows as { product_variant_id: string; quantity: number }[]) {
      const qty = Number(r.quantity) || 0;
      returnedByVariant[r.product_variant_id] = (returnedByVariant[r.product_variant_id] ?? 0) + qty;
      returnedByBundle[r.product_variant_id] = (returnedByBundle[r.product_variant_id] ?? 0) + qty;
      returnedByPromo[r.product_variant_id] = (returnedByPromo[r.product_variant_id] ?? 0) + qty;
    }

    // ── Per-line once-guard + refund math (legacy-parity) ───────────────────
    const origSubtotal = Number(origRow.subtotal) || 0;
    const origDiscountTotal = Number(origRow.discount_total) || 0;
    const origTaxTotal = Number(origRow.tax_total) || 0;
    const origModifiersTotal = origItems.reduce(
      (s, it) => s + (Number(it.quantity) || 0) * (Number(it.modifierTotal ?? 0) || 0),
      0,
    );
    const origTaxableBase = origSubtotal + origModifiersTotal;
    let origTaxRate: number;
    let origDiscountFactor = 1;
    if (origTaxableBase > 0) {
      const rawRate = origTaxTotal / origTaxableBase;
      origTaxRate = Number(Math.min(0.5, Math.max(0, rawRate)).toFixed(6));
      origDiscountFactor = Math.min(1, Math.max(0, 1 - origDiscountTotal / origTaxableBase));
    } else {
      origTaxRate = 0;
    }

    let refundSubtotal = 0;
    const returnSnapshotItems: Record<string, unknown>[] = [];
    for (const item of items) {
      let origLine;
      if (item.bundleId) {
        origLine = origItems.find((o) => o.bundleId === item.bundleId);
        if (!origLine) return { ok: false, error: "Bundle line was not in the original sale." };
      } else if (item.promoCodeId) {
        origLine = origItems.find(
          (o) =>
            o.promoCodeId === item.promoCodeId &&
            o.productVariantId === item.productVariantId &&
            o.overridePrice === 0,
        );
        if (!origLine) return { ok: false, error: "Free-item line was not in the original sale." };
      } else {
        origLine = origItems.find((o) => o.productVariantId === item.productVariantId && !o.bundleId && !o.promoCodeId);
        if (!origLine) return { ok: false, error: "Item was not in the original sale." };
      }
      const name = String(origLine.productName ?? origLine.sku ?? "item");
      const alreadyReturned = item.bundleId
        ? returnedByBundle[item.bundleId] ?? 0
        : item.promoCodeId
          ? returnedByPromo[item.promoCodeId] ?? 0
          : returnedByVariant[item.productVariantId] ?? 0;
      const remaining = Number(origLine.quantity) - alreadyReturned;
      if (item.quantity > remaining) {
        // The exact-remaining refusal the card pins (acceptance 1).
        return {
          ok: false,
          error: `Only ${Math.max(0, remaining)} of ${name} remain available to return`,
        };
      }
      // Accumulate INTO the tally so repeated lines in one payload (or the
      // same variant on two lines) cannot slip past the cap in aggregate.
      if (item.bundleId) tally("bundle", item.bundleId, item.quantity);
      else if (item.promoCodeId) tally("promo", item.promoCodeId, item.quantity);
      else tally("variant", item.productVariantId, item.quantity);

      const unit = Number(origLine.unitPrice) || 0;
      const lineModifier = Number(origLine.modifierTotal ?? 0) || 0;
      const isFreeLine = item.promoCodeId
        ? true
        : Number(origLine.overridePrice ?? unit) === 0;
      if (!isFreeLine) {
        // A changed price refunds what was paid, not the shelf price.
        const paidUnit = Number(origLine.overridePrice ?? unit);
        refundSubtotal += (paidUnit + lineModifier) * item.quantity * origDiscountFactor;
      }
      returnSnapshotItems.push({
        productVariantId: item.bundleId ?? item.productVariantId,
        productName: name,
        variantName: String(origLine.variantName ?? (item.bundleId ? "Bundle" : "")),
        sku: String(origLine.sku ?? ""),
        unitPrice: unit,
        quantity: item.quantity,
        ...(item.bundleId ? { bundleId: item.bundleId } : {}),
        ...(item.bundleId && origLine.bundleComponents ? { bundleComponents: origLine.bundleComponents } : {}),
        ...(item.promoCodeId
          ? { promoCodeId: item.promoCodeId, overridePrice: 0 }
          : origLine.overridePrice !== undefined
            ? { overridePrice: Number(origLine.overridePrice) }
            : {}),
      });
    }

    refundSubtotalR = Number(refundSubtotal.toFixed(2));
    refundTax = Number((refundSubtotalR * origTaxRate).toFixed(2));
    refundGrand = Number((refundSubtotalR + refundTax).toFixed(2));

    // ── Refund split per ORIGINAL tender ────────────────────────────────────
    const { rows: origTenderRows } = await client.query(
      // check-pool-org-filter: scoped-by-org-filtered-transaction-id — the sale
      // (input.originalTransactionId) was verified in-org by the ownership
      // SELECT above; transaction_tenders keys on transaction_id alone.
      `SELECT tender_type, amount, metadata FROM transaction_tenders
        WHERE transaction_id = $1 ORDER BY created_at ASC, id ASC`,
      [input.originalTransactionId],
    );
    // A picked-up layaway refunds the way its payments were made.
    const tenderRows = (origTenderRows as {
      tender_type: string;
      amount: string | number;
      metadata: Record<string, string> | null;
    }[]).map((r) => ({ ...r, tender_type: settledTenderType(r.tender_type, r.metadata) }));
    if (tenderRows.some((r) => r.tender_type === "loyalty" && Number(r.amount) > 0) && refundGrand > 0) {
      return { ok: false, error: "Loyalty-tendered sales cannot be refunded from the desk yet." };
    }
    const positiveTenders = tenderRows.filter((r) => Number(r.amount) > 0 && r.tender_type !== "loyalty");
    const positiveTotalCents = positiveTenders.reduce((s, r) => s + Math.round(Number(r.amount) * 100), 0);
    if (positiveTotalCents <= 0 && refundGrand > 0) {
      return { ok: false, error: "Original sale has no refundable tenders." };
    }
    const sharesCents = splitByWeights(
      Math.round(refundGrand * 100),
      positiveTenders.map((r) => Math.round(Number(r.amount) * 100)),
    );
    refundPlan = [];
    for (let i = 0; i < positiveTenders.length; i++) {
      const cents = sharesCents[i] ?? 0;
      if (cents <= 0) continue;
      const t = positiveTenders[i];
      if (!REFUNDABLE_TENDERS.has(t.tender_type)) {
        return { ok: false, error: `Refunds to ${t.tender_type} are not supported on the desk yet.` };
      }
      const plan: { type: string; amount: number; giftCardId?: string } = {
        type: t.tender_type,
        amount: Number((cents / 100).toFixed(2)),
      };
      if (t.tender_type === "gift_card") {
        const giftId = t.metadata?.gift_card_id;
        if (!giftId || !UUID_RE.test(giftId)) {
          return {
            ok: false,
            error: "The original gift card reference is missing; the refund cannot credit the card.",
          };
        }
        plan.giftCardId = giftId;
      }
      refundPlan.push(plan);
    }
    if (refundPlan.some((p) => p.type === "cash")) {
      const { rows: shiftLock } = await client.query(
        `SELECT id FROM shifts
          WHERE organization_id = $1 AND location_id = $2 AND status = 'open'
          ORDER BY opened_at DESC LIMIT 1
          FOR UPDATE SKIP LOCKED`,
        [organizationId, context.location.id],
      );
      if (shiftLock.length === 0) {
        return {
          ok: false,
          error: "Cash refund requires an open shift at this location (or the shift is closing — retry).",
        };
      }
    }

    // ── Exchange sale-side validation (server-priced, DB-checked) ───────────
    let saleItems: CartLineItem[] | null = null;
    if (saleTxId) {
      if (exchangeItems.length === 0) {
        return { ok: false, error: "Exchange selected without new items." };
      }
      const regular = exchangeItems.filter((i) => !i.bundleId && !i.promoCodeId);
      const bundles = exchangeItems.filter((i) => i.bundleId);
      if (exchangeItems.some((i) => i.promoCodeId)) {
        return { ok: false, error: "Promo lines cannot be exchanged in this version; remove them from the sale." };
      }
      if (exchangeItems.some((i) => i.lineDiscount !== undefined)) {
        return { ok: false, error: "Discounted lines cannot be exchanged in this version; clear line discounts first." };
      }
      const variantIds = Array.from(new Set(regular.map((i) => i.productVariantId)));
      const bundleIds = bundles.map((i) => i.bundleId!);
      const modifierIds = Array.from(
        new Set(exchangeItems.flatMap((i) => (Array.isArray(i.modifierIds) ? i.modifierIds : []) as string[])),
      );
      const [variantRes, bundleRes, bundleItemRes, modifierRes] = await Promise.all([
        variantIds.length > 0
          ? client.query(
              `SELECT id, price, is_active FROM product_variants
                WHERE id = ANY($1::uuid[]) AND organization_id = $2`,
              [variantIds, organizationId],
            )
          : Promise.resolve({ rows: [] as unknown[] }),
        bundleIds.length > 0
          ? client.query(
              `SELECT id, bundle_price, is_active FROM product_bundles
                WHERE id = ANY($1::uuid[]) AND organization_id = $2`,
              [bundleIds, organizationId],
            )
          : Promise.resolve({ rows: [] as unknown[] }),
        bundleIds.length > 0
          ? client.query(
              `SELECT bi.bundle_id, bi.product_variant_id, bi.quantity
                 FROM bundle_items bi
                 JOIN product_bundles pb ON pb.id = bi.bundle_id
                WHERE bi.bundle_id = ANY($1::uuid[]) AND pb.organization_id = $2`,
              [bundleIds, organizationId],
            )
          : Promise.resolve({ rows: [] as unknown[] }),
        modifierIds.length > 0
          ? client.query(
              `SELECT id, price FROM modifiers WHERE id = ANY($1::uuid[]) AND organization_id = $2`,
              [modifierIds, organizationId],
            )
          : Promise.resolve({ rows: [] as unknown[] }),
      ]);
      const priceByVariant = new Map<string, { price: number; active: boolean }>();
      for (const r of variantRes.rows as { id: string; price: string; is_active: boolean }[]) {
        priceByVariant.set(r.id, { price: Number(r.price), active: r.is_active });
      }
      const bundleById = new Map<string, { price: number; active: boolean }>();
      for (const r of bundleRes.rows as { id: string; bundle_price: string; is_active: boolean }[]) {
        bundleById.set(r.id, { price: Number(r.bundle_price), active: r.is_active });
      }
      const componentsByBundle = new Map<string, { productVariantId: string; quantity: number }[]>();
      for (const r of bundleItemRes.rows as { bundle_id: string; product_variant_id: string; quantity: number }[]) {
        const arr = componentsByBundle.get(r.bundle_id) ?? [];
        arr.push({ productVariantId: r.product_variant_id, quantity: Number(r.quantity) });
        componentsByBundle.set(r.bundle_id, arr);
      }
      const priceByModifier = new Map<string, number>();
      for (const r of modifierRes.rows as { id: string; price: string }[]) {
        priceByModifier.set(r.id, Number(r.price) || 0);
      }

      saleItems = exchangeItems.map((it) => {
        const mods = (Array.isArray(it.modifierIds) ? it.modifierIds : []) as string[];
        const modifierTotal = Number(mods.reduce((s, id) => s + (priceByModifier.get(id) ?? 0), 0).toFixed(2));
        const lineId = randomUUID();
        if (it.bundleId) {
          const db = bundleById.get(it.bundleId);
          if (!db) throw new Error("Exchange bundle is unknown.");
          if (!db.active) throw new Error("Exchange bundle is not available.");
          const eff = it.overridePrice ?? it.unitPrice;
          if (Math.abs(eff - db.price) > 0.005) throw new Error("Exchange bundle price mismatch; re-add the bundle.");
          const comps = componentsByBundle.get(it.bundleId);
          if (!comps || comps.length === 0) throw new Error("Exchange bundle has no components.");
          return {
            id: lineId,
            productVariantId: it.productVariantId,
            productName: it.productName,
            variantName: it.variantName,
            sku: it.sku,
            unitPrice: db.price,
            quantity: it.quantity,
            modifierIds: mods,
            modifierTotal,
            bundleId: it.bundleId,
            bundleComponents: comps,
          } as CartLineItem;
        }
        const db = priceByVariant.get(it.productVariantId);
        if (!db) throw new Error("Exchange item is unknown.");
        if (!db.active) throw new Error("Exchange item is no longer available.");
        const eff = it.overridePrice ?? it.unitPrice;
        if (Math.abs(eff - db.price) > 0.005) {
          throw new Error("Exchange item price mismatch; re-add the item (price overrides are not exchangeable).");
        }
        return {
          id: lineId,
          productVariantId: it.productVariantId,
          productName: it.productName,
          variantName: it.variantName,
          sku: it.sku,
          unitPrice: db.price,
          quantity: it.quantity,
          modifierIds: mods,
          modifierTotal,
        } as CartLineItem;
      });

      // Taxes at the register location's rate; no cart discounts on the
      // exchange leg (v1) — the desk refuses discounted carts upstream.
      const syntheticCart = {
        id: saleTxId,
        registerSessionId: context.registerSession.id,
        employeeId: context.employee.id,
        locationId: context.location.id,
        items: saleItems,
        discountAmount: 0,
        discountMode: "fixed" as const,
        taxRate: context.location.taxRate ?? 0,
        status: "open" as const,
      };
      saleTotals = computeTotals(syntheticCart as Cart);
    }

    // Difference due = saleTotal − credit; credit = min(refund, sale).
    const saleGrand = saleTxId && saleTotals ? Number(saleTotals.grandTotal.toFixed(2)) : 0;
    creditApplied = saleTxId ? Number(Math.min(refundGrand, saleGrand).toFixed(2)) : 0;
    differenceDue = saleTxId ? Number((saleGrand - creditApplied).toFixed(2)) : 0;
    if (saleTxId) {
      const diffTenderTotal = Number(diffTenders.reduce((s, t) => s + Number(t.amount), 0).toFixed(2));
      if (differenceDue > 0 && diffTenderTotal + 0.005 < differenceDue) {
        return {
          ok: false,
          error: `Difference ${formatCurrency(differenceDue)} is not fully tendered (captured ${formatCurrency(diffTenderTotal)}).`,
        };
      }
      const nonCash = Number(diffTenders.filter((t) => t.type !== "cash").reduce((s, t) => s + Number(t.amount), 0).toFixed(2));
      if (nonCash > differenceDue + 0.005) {
        return { ok: false, error: "Non-cash difference exceeds the amount due." };
      }
      if (differenceDue === 0 && diffTenderTotal > 0) {
        return { ok: false, error: "The exchange balances to zero — remove the extra tender." };
      }
    }

    // ── Writes. Return leg first, then the exchange sale leg. ───────────────
    const returnSnapshot = {
      items: returnSnapshotItems,
      isReturn: true,
      originalTransactionId: input.originalTransactionId,
      reason,
      ...(note ? { note } : {}),
      ...(saleTxId ? { exchangeSaleTransactionId: saleTxId } : {}),
    };
    const returnTenderType =
      refundPlan.length === 1 ? refundPlan[0].type : refundPlan.length > 1 ? "split" : "cash";

    const insertReturn = await client.query(
      `INSERT INTO transactions (id, organization_id, location_id, register_session_id, employee_id,
         cart_snapshot, subtotal, discount_total, tax_total, grand_total,
         tender_type, amount_tendered, change_due, status, idempotency_key)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 0, $8, $9, $10, $11, 0, 'completed', $12)
       ON CONFLICT (organization_id, idempotency_key) WHERE idempotency_key IS NOT NULL
       DO NOTHING
       RETURNING id`,
      [
        returnTxId,
        organizationId,
        context.location.id,
        context.registerSession.id,
        context.employee.id,
        JSON.stringify(returnSnapshot),
        -refundSubtotalR,
        -refundTax,
        -refundGrand,
        returnTenderType,
        -refundGrand,
        idempotencyKey,
      ],
    );
    if ((insertReturn.rowCount ?? 0) === 0) {
      // Lost the ON CONFLICT race: answer with the winner (WEB-6 shape).
      const winner = await readIdempotentWinner(client, organizationId, idempotencyKey);
      await client.query("ROLLBACK").catch(() => {});
      if (winner) return duplicateResult(winner);
      return { ok: false, error: "Return commit raced with itself; retry." };
    }

    // Refund tender rows — NEGATIVE amounts per the 058 refund-row exemption
    // shape, is_refund set, metadata naming the original sale + reason.
    for (const plan of refundPlan) {
      await client.query(
        `INSERT INTO transaction_tenders (id, transaction_id, tender_type, amount, is_refund, metadata)
         VALUES ($1, $2, $3, $4, true, $5)`,
        [
          randomUUID(),
          returnTxId,
          plan.type,
          -plan.amount,
          JSON.stringify({
            original_transaction_id: input.originalTransactionId,
            is_return: "true",
            reason,
            ...(plan.giftCardId ? { gift_card_id: plan.giftCardId } : {}),
          }),
        ],
      );
    }

    // Gift legs: credit the SAME card the sale used (gift → gift credit).
    for (const plan of refundPlan) {
      if (plan.type !== "gift_card" || !plan.giftCardId) continue;
      const { rows: cardRows } = await client.query(
        `SELECT id, balance FROM gift_cards WHERE id = $1 AND organization_id = $2 FOR UPDATE`,
        [plan.giftCardId, organizationId],
      );
      if (cardRows.length === 0) {
        return { ok: false, error: "Original gift card no longer exists." };
      }
      const balance = Number((cardRows[0] as { balance: string | number }).balance);
      const newBalance = Number((balance + plan.amount).toFixed(2));
      await client.query(
        `UPDATE gift_cards SET balance = $1::numeric,
            status = CASE WHEN $1::numeric > 0 THEN 'active' ELSE status END,
            updated_at = now()
          WHERE id = $2 AND organization_id = $3`,
        [newBalance, plan.giftCardId, organizationId],
      );
      await client.query(
        `INSERT INTO gift_card_transactions (id, gift_card_id, transaction_type, amount, balance_after, employee_id, transaction_id, reason)
         VALUES ($1, $2, 'refund', $3, $4, $5, $6, $7)`,
        [randomUUID(), plan.giftCardId, plan.amount, newBalance, context.employee.id, returnTxId, reason],
      );
    }

    // Store-credit legs credit the sale's customer (store_credit → store credit).
    for (const plan of refundPlan) {
      if (plan.type !== "store_credit") continue;
      const { rows: custRes } = await client.query(
        `SELECT customer_id FROM transactions WHERE id = $1 AND organization_id = $2`,
        [input.originalTransactionId, organizationId],
      );
      const customerId = (custRes[0] as { customer_id: string | null } | undefined)?.customer_id ?? null;
      if (!customerId) {
        return { ok: false, error: "Store-credit refund needs the sale's customer record; none is attached." };
      }
      const { rows: balRows } = await client.query(
        `UPDATE customers SET store_credit_balance = store_credit_balance + $1, updated_at = now()
          WHERE id = $2 AND organization_id = $3 AND is_active = true RETURNING store_credit_balance`,
        [plan.amount, customerId, organizationId],
      );
      if (balRows.length === 0) {
        return { ok: false, error: "The sale's customer no longer exists; store-credit refund refused." };
      }
      await client.query(
        `INSERT INTO store_credit_ledger (id, organization_id, customer_id, transaction_type, amount, balance_after, employee_id, transaction_id, reason)
         VALUES ($1, $2, $3, 'refund', $4, $5, $6, $7, $8)`,
        [
          randomUUID(),
          organizationId,
          customerId,
          plan.amount,
          Number((balRows[0] as { store_credit_balance: string | number }).store_credit_balance),
          context.employee.id,
          returnTxId,
          reason,
        ],
      );
    }
    // Card legs are a FACT-OF-REFUND record only (external terminal, ADR-0001
    // R8): the negative tender row + the event note below are the record; the
    // terminal slip reconciles at day end. No integration, no extra write.

    // Return-side event + audit, in-tx (ADR-0001: server-written or nothing,
    // named actor + reason).
    await client.query(
      `INSERT INTO transaction_events (id, transaction_id, actor_employee_id, event_kind, notes, payload)
       VALUES ($1, $2, $3, 'transaction_placeholder', $4, $5)`,
      [
        randomUUID(),
        returnTxId,
        context.employee.id,
        `Return processed by ${context.employee.displayName}: ${items.reduce((s, i) => s + i.quantity, 0)} unit(s), -${formatCurrency(refundGrand)} per original tender`,
        JSON.stringify({
          location_id: context.location.id,
          register_session_id: context.registerSession.id,
          original_transaction_id: input.originalTransactionId,
          item_count: String(items.reduce((s, i) => s + i.quantity, 0)),
          refund_subtotal: refundSubtotalR.toFixed(2),
          refund_tax: refundTax.toFixed(2),
          grand_total: (-refundGrand).toFixed(2),
          refund_tenders: refundPlan.map((p) => ({ type: p.type, amount: p.amount })),
          reason,
          note,
          is_return: "true",
          ...(saleTxId ? { exchange_sale_transaction_id: saleTxId } : {}),
        }),
      ],
    );
    await client.query(
      `INSERT INTO audit_events (id, organization_id, location_id, actor_employee_id, entity_type, entity_id, event_kind, payload, created_at)
       VALUES ($1, $2, $3, $4, 'transaction', $5, 'return_processed', $6, now())`,
      [
        randomUUID(),
        organizationId,
        context.location.id,
        context.employee.id,
        returnTxId,
        JSON.stringify({
          original_transaction_id: input.originalTransactionId,
          reason,
          item_count: items.reduce((s, i) => s + i.quantity, 0),
          refund_grand_total: refundGrand.toFixed(2),
          refund_tenders: refundPlan.map((p) => ({ type: p.type, amount: p.amount })),
          register_session_id: context.registerSession.id,
          ...(saleTxId ? { exchange_sale_transaction_id: saleTxId } : {}),
        }),
      ],
    );

    // ── Restock: the sale's inventory shape, inverted ────────────────────────
    const restoreByVariant = new Map<string, number>();
    for (const item of items) {
      if (item.bundleId) {
        const origLine = origItems.find((o) => o.bundleId === item.bundleId);
        const comps = origLine?.bundleComponents ?? [];
        for (const c of comps) {
          restoreByVariant.set(
            c.productVariantId,
            (restoreByVariant.get(c.productVariantId) ?? 0) + c.quantity * item.quantity,
          );
        }
      } else {
        const v = item.bundleId ?? item.productVariantId;
        restoreByVariant.set(v, (restoreByVariant.get(v) ?? 0) + item.quantity);
      }
    }
    if (restoreByVariant.size > 0) {
      const variantIds = Array.from(restoreByVariant.keys()).sort();
      const qtys = variantIds.map((v) => restoreByVariant.get(v) ?? 0);
      const restockLocationId = origLocationId;
      const { rows: upserted } = await client.query(
        `INSERT INTO inventory_levels (organization_id, product_variant_id, location_id, on_hand, received_at, updated_at)
         SELECT $1, delta.variant_id, $2, delta.qty, NOW(), NOW()
         FROM (SELECT unnest($3::uuid[]) AS variant_id, unnest($4::int[]) AS qty) AS delta
         ON CONFLICT (product_variant_id, location_id)
         DO UPDATE SET on_hand = inventory_levels.on_hand + EXCLUDED.on_hand, updated_at = NOW()
         RETURNING id, product_variant_id, on_hand`,
        [organizationId, restockLocationId, variantIds, qtys],
      );
      for (const row of upserted as { id: string; product_variant_id: string; on_hand: string | number }[]) {
        await client.query(
          `INSERT INTO inventory_adjustments
             (organization_id, inventory_level_id, product_variant_id, location_id, employee_id, reason, delta, resulting_on_hand)
           VALUES ($1, $2, $3, $4, $5, 'return', $6, $7)`,
          [
            organizationId,
            row.id,
            row.product_variant_id,
            restockLocationId,
            context.employee.id,
            restoreByVariant.get(row.product_variant_id) ?? 0,
            Number(row.on_hand),
          ],
        );
      }
    }

    // ── Exchange sale leg ────────────────────────────────────────────────────
    if (saleTxId && saleItems && saleTotals) {
      const saleTenderRowsFinal: { type: string; amount: number; metadata: Record<string, string> }[] = [];
      if (creditApplied > 0) {
        // The return value applied to this sale. Booked store_credit-typed so
        // tender math stays a positive-sum-equals-total identity (058); the
        // metadata marks it an exchange credit cancelling inside this commit —
        // no customers.store_credit_balance touch, no issuance approval.
        saleTenderRowsFinal.push({
          type: "store_credit",
          amount: creditApplied,
          metadata: {
            exchange_credit: "true",
            return_transaction_id: returnTxId,
            original_transaction_id: input.originalTransactionId,
          },
        });
      }
      // WEB-6 cash semantics on the difference: applied cash net of change,
      // change on the last cash row's metadata, transactions.change_due = 0.
      const nonCashGiven = Number(
        diffTenders.filter((t) => t.type !== "cash").reduce((s, t) => s + Number(t.amount), 0).toFixed(2),
      );
      const cashDue = Number(Math.max(0, differenceDue - nonCashGiven).toFixed(2));
      const cashGiven = Number(
        diffTenders.filter((t) => t.type === "cash").reduce((s, t) => s + Number(t.amount), 0).toFixed(2),
      );
      changeDue = cashGiven > cashDue ? Number((cashGiven - cashDue).toFixed(2)) : 0;
      let remainingCash = cashDue;
      for (const t of diffTenders) {
        if (t.type === "cash") {
          const applied = Math.min(remainingCash, Number(t.amount));
          remainingCash = Number((remainingCash - applied).toFixed(2));
          if (applied <= 0) continue;
          saleTenderRowsFinal.push({ type: "cash", amount: Number(applied.toFixed(2)), metadata: {} });
        } else {
          saleTenderRowsFinal.push({
            type: t.type,
            amount: Number(t.amount.toFixed(2)),
            metadata: { ...(t.metadata ?? {}) },
          });
        }
      }
      if (changeDue > 0) {
        for (let i = saleTenderRowsFinal.length - 1; i >= 0; i--) {
          if (saleTenderRowsFinal[i].type === "cash") {
            saleTenderRowsFinal[i].metadata = { ...saleTenderRowsFinal[i].metadata, change_due: changeDue.toFixed(2) };
            break;
          }
        }
      }
      exchangeSaleTenders = saleTenderRowsFinal.map((t) => ({ type: t.type, amount: t.amount }));

      const saleSnapshot = {
        items: saleItems,
        isExchange: true,
        exchangeReturnTransactionId: returnTxId,
        originalTransactionId: input.originalTransactionId,
        reason,
      };
      const saleTenderType =
        saleTenderRowsFinal.length === 1
          ? saleTenderRowsFinal[0].type
          : saleTenderRowsFinal.length > 1
            ? "split"
            : "cash";
      await client.query(
        `INSERT INTO transactions (id, organization_id, location_id, register_session_id, employee_id,
           cart_snapshot, subtotal, discount_total, tax_total, grand_total,
           tender_type, amount_tendered, change_due, status, idempotency_key)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 0, 'completed', $13)`,
        [
          saleTxId,
          organizationId,
          context.location.id,
          context.registerSession.id,
          context.employee.id,
          JSON.stringify(saleSnapshot),
          saleTotals.subtotal,
          saleTotals.discountTotal,
          saleTotals.taxTotal,
          saleTotals.grandTotal,
          saleTenderType,
          // Physical money captured on the pad; the exchange credit is value
          // cancellation, not tendered cash/card (WEB-6 amount_tendered parity).
          Number(
            saleTenderRowsFinal
              .filter((t) => !(t.type === "store_credit" && t.metadata.exchange_credit === "true"))
              .reduce((s, t) => s + t.amount, 0)
              .toFixed(2),
          ),
          `${idempotencyKey}:sale`,
        ],
      );
      for (const t of saleTenderRowsFinal) {
        await client.query(
          `INSERT INTO transaction_tenders (id, transaction_id, tender_type, amount, is_refund, metadata)
           VALUES ($1, $2, $3, $4, false, $5)`,
          [randomUUID(), saleTxId, t.type, t.amount, JSON.stringify(t.metadata)],
        );
      }
      await client.query(
        `INSERT INTO transaction_events (id, transaction_id, actor_employee_id, event_kind, notes, payload)
         VALUES ($1, $2, $3, 'transaction_placeholder', $4, $5)`,
        [
          randomUUID(),
          saleTxId,
          context.employee.id,
          `Exchange sale completed by ${context.employee.displayName} (return ${saleNumberOf(returnTxId)}): ${formatCurrency(saleTotals.grandTotal)}`,
          JSON.stringify({
            location_id: context.location.id,
            register_session_id: context.registerSession.id,
            item_count: String(saleItems.reduce((s, i) => s + i.quantity, 0)),
            grand_total: saleTotals.grandTotal.toFixed(2),
            exchange_return_transaction_id: returnTxId,
            original_transaction_id: input.originalTransactionId,
            credit_applied: creditApplied.toFixed(2),
            change_due: changeDue.toFixed(2),
            reason,
          }),
        ],
      );
      await client.query(
        `INSERT INTO audit_events (id, organization_id, location_id, actor_employee_id, entity_type, entity_id, event_kind, payload, created_at)
         VALUES ($1, $2, $3, $4, 'transaction', $5, 'transaction_completed', $6, now())`,
        [
          randomUUID(),
          organizationId,
          context.location.id,
          context.employee.id,
          saleTxId,
          JSON.stringify({
            register_session_id: context.registerSession.id,
            exchange_of_return: returnTxId,
            original_transaction_id: input.originalTransactionId,
            grand_total: saleTotals.grandTotal.toFixed(2),
            credit_applied: creditApplied.toFixed(2),
            reason,
          }),
        ],
      );

      // Sale-side inventory decrement — the checkout shape (lock, verify,
      // UPDATE..RETURNING CTE writing adjustment rows reason 'sale').
      const saleByVariant = new Map<string, number>();
      for (const line of saleItems) {
        if (line.bundleId) {
          for (const c of line.bundleComponents ?? []) {
            saleByVariant.set(
              c.productVariantId,
              (saleByVariant.get(c.productVariantId) ?? 0) + c.quantity * line.quantity,
            );
          }
        } else {
          saleByVariant.set(
            line.productVariantId,
            (saleByVariant.get(line.productVariantId) ?? 0) + line.quantity,
          );
        }
      }
      if (saleByVariant.size > 0) {
        const ids = Array.from(saleByVariant.keys()).sort();
        const { rows: locked } = await client.query(
          `SELECT il.product_variant_id, il.on_hand FROM inventory_levels il
            WHERE il.product_variant_id = ANY($1::uuid[]) AND il.location_id = $2 AND il.organization_id = $3
            ORDER BY il.product_variant_id FOR UPDATE`,
          [ids, context.location.id, organizationId],
        );
        const onHand: Record<string, number> = {};
        for (const row of locked as { product_variant_id: string; on_hand: string | number }[]) {
          onHand[row.product_variant_id] = Number(row.on_hand);
        }
        for (const [variantId, need] of saleByVariant) {
          if ((onHand[variantId] ?? 0) < need) {
            return { ok: false, error: "Insufficient inventory for the exchange item." };
          }
        }
        const decrements = ids.map((v) => -(saleByVariant.get(v) ?? 0));
        await client.query(
          `WITH updated AS (
             UPDATE inventory_levels il
             SET on_hand = GREATEST(0, il.on_hand + delta.qty), updated_at = now()
             FROM (SELECT unnest($1::uuid[]) AS variant_id, unnest($2::int[]) AS qty) AS delta
             WHERE il.product_variant_id = delta.variant_id AND il.location_id = $3 AND il.organization_id = $4
             RETURNING il.id AS inventory_level_id, il.product_variant_id, il.on_hand, delta.qty AS delta_qty
           )
           INSERT INTO inventory_adjustments
             (organization_id, inventory_level_id, product_variant_id, location_id, employee_id, reason, delta, resulting_on_hand)
           SELECT $4, inventory_level_id, product_variant_id, $3, $5, 'sale', delta_qty, on_hand FROM updated`,
          [ids, decrements, context.location.id, organizationId, context.employee.id],
        );
      }
    }

    await client.query(
      `UPDATE register_sessions SET last_transaction_id = $1, updated_at = now() WHERE id = $2`,
      [saleTxId ?? returnTxId, context.registerSession.id],
    );

    await client.query("COMMIT");
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    return { ok: false, error: e instanceof Error ? e.message : "Return commit failed." };
  } finally {
    client.release();
  }

  invalidateInventoryCache(organizationId);
  const { invalidateStoreCache } = await import("@/lib/persistence/postgres-read-store");
  invalidateStoreCache(organizationId);
  revalidatePath("/register");

  const result: ReturnCommitResult = {
    ok: true,
    duplicate: false,
    returnTransactionId: returnTxId,
    returnSaleNumber: saleNumberOf(returnTxId),
    refundTotal: refundGrand,
    refundSubtotal: refundSubtotalR,
    refundTax,
    originalSaleNumber: saleNumberOf(input.originalTransactionId),
    refundTenders: refundPlan.map((p) => ({ type: p.type, amount: p.amount })),
  };
  if (saleTxId && saleTotals) {
    result.exchange = {
      saleTransactionId: saleTxId,
      saleNumber: saleNumberOf(saleTxId),
      saleTotal: saleTotals.grandTotal,
      saleTenders: exchangeSaleTenders,
      creditApplied,
      changeDue,
      differenceDue,
    };
  }
  return result;
}
