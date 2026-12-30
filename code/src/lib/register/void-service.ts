/**
 * WEB-8 (t_ab10a320) G2 — committed-sale void, ONCE (server core).
 *
 * Web translation of the WPF store contract (bupos-clean `Sales.cs` VoidSale
 * tx, receipt `feat-void-cash-events.md` store-invariants 18–30 / 33–57):
 *
 *   - ONE void per sale, ever: `transaction_voids.transaction_id` UNIQUE is the
 *     once-guard — the store keeps it, not the UI.
 *   - Idempotent per WEB-6/7: the caller supplies an intent-scoped
 *     idempotency key; a replay resolves to the winning row (`duplicate`),
 *     a NEW intent after the fact is refused (`already voided`).
 *   - Same-shift only: the sale's shift must still be open (refused once the Z
 *     closes); a foreign-shift void (different acting session shift) refuses.
 *   - Once-rule across corrections: a sale with prior returns cannot be voided
 *     and vice-versa — corrected once, by return or by void (ADR-0001 G6).
 *   - The unwind is in-tx and mirrors checkout's shapes inverted: stock
 *     credited 1:1 (`inventory_adjustments` reason `return`), gift-card
 *     redemptions restored card-for-card (ledger kind `void`), store credit
 *     restored (ledger kind `void`), loyalty redemption returned / earn
 *     revoked / spend+visit rolled back, all floored at zero.
 *   - Card tenders set `card_refund_pending` — the store flags the debt, only
 *     the terminal proves the refund.
 *   - The receipt inputs are frozen into `receipt_body` at void time from the
 *     BOOKS (never client values) so a reprint is byte-stable.
 *   - The sale row's money columns are untouched; `status` flips once via the
 *     G6 transition guard trigger; the audit row `transaction_voided` lands
 *     inside the same transaction (who / when / why).
 *
 * The core is UI-agnostic: it runs on a caller-supplied orgTx client (RLS org
 * GUC set) and never commits — the server action owns the transaction.
 * Zero client-trusted amounts: every number below is read from the rows.
 */

import { isExchangeCredit } from "./deposit-tender";

type QueryResult = { rows: Record<string, unknown>[]; rowCount?: number | null };

export interface VoidCoreParams {
  organizationId: string;
  /** Session employee executing the void (cashier pad path or manager). */
  actorEmployeeId: string;
  /** The approving manager/owner of record (== actor on the direct path, null when an exception carries it). */
  approverEmployeeId: string | null;
  /** Acting register session — used for the foreign-shift check + approval burn. */
  registerSessionId: string;
  transactionId: string;
  reason: string;
  idempotencyKey: string;
  /** Server-side redemption valuation, matching checkout's sale-time derivation. */
  loyaltyRedemptionValuePerPoint: number;
  /**
   * Cashier self-void ceiling (exclusive). House approval matrix (§5.1):
   * `transactionVoidOver`. Voids strictly below it need no exception; at or
   * above, a manager/owner approval is required. Absent = always approval.
   */
  selfVoidMaxExclusive?: number | null;
  /** Pending cash_payout-style approval to burn atomically (pad path). */
  approvalExceptionId?: string | null;
}

export type VoidCoreResult =
  | {
      ok: true;
      voidId: string;
      transactionId: string;
      duplicate: boolean;
      cardRefundPending: boolean;
    }
  | { ok: false; error: string };

const ADVISORY_KEY = (org: string, tx: string) => `web8void:${org}:${tx}`;

export async function voidTransactionCore(
  client: {
    query: (sql: string, params?: unknown[]) => Promise<QueryResult>;
  },
  p: VoidCoreParams,
): Promise<VoidCoreResult> {
  // Serialize concurrent voids of the same sale (checkout's tx-scoped lock shape).
  await client.query(
    `SELECT pg_advisory_xact_lock((('x' || substr(md5($1), 1, 16))::bit(64)::bigint))`,
    [ADVISORY_KEY(p.organizationId, p.transactionId)],
  );

  // Early winner read (WEB-6 pattern): a replayed commit is answered by the
  // winning void, before any validation, so a retry can never be refused.
  const prior = await client.query(
    `SELECT id FROM transaction_voids
      WHERE organization_id = $1 AND idempotency_key = $2`,
    [p.organizationId, p.idempotencyKey],
  );
  if (prior.rows.length > 0) {
    return {
      ok: true,
      voidId: prior.rows[0].id as string,
      transactionId: p.transactionId,
      duplicate: true,
      cardRefundPending: false,
    };
  }

  // Approval burn FIRST (atomic with the books): a pad approval is consumed
  // by exactly this void or by nothing. Mirrors checkout's terminal burn.
  let approvedBy: string | null = null;
  if (p.approvalExceptionId) {
    const burned = await client.query(
      `UPDATE register_session_exceptions
          SET status = 'consumed'
        WHERE id = $1::uuid AND status = 'pending'
          AND ($2::uuid IS NULL OR register_session_id = $2::uuid)
          AND (expires_at IS NULL OR expires_at > now())
          AND exception_code = 'transaction_void'
        RETURNING id, approved_by`,
      [p.approvalExceptionId, p.registerSessionId],
    );
    if ((burned.rowCount ?? 0) !== 1) {
      return { ok: false, error: "Manager approval is missing, consumed, or expired." };
    }
    approvedBy = (burned.rows[0].approved_by as string | null) ?? null;
  }
  const approverEmployeeId = approvedBy ?? p.approverEmployeeId ?? null;

  // The sale, locked.
  const txRes = await client.query(
    `SELECT id, status, grand_total, subtotal, discount_total, tax_total, change_due,
            employee_id, register_session_id, location_id, customer_id, cart_snapshot,
            points_earned, created_at
       FROM transactions
      WHERE id = $1 AND organization_id = $2
      FOR UPDATE`,
    [p.transactionId, p.organizationId],
  );
  if (txRes.rows.length === 0) {
    return { ok: false, error: "Transaction not found." };
  }
  const tx = txRes.rows[0];
  const status = String(tx.status);
  if (status === "voided") {
    return { ok: false, error: "Transaction already voided." };
  }
  if (status !== "completed") {
    return { ok: false, error: `Transaction is ${status}; only completed sales can be voided.` };
  }

  // Authorization gate (§5.1 matrix): direct approver, or a cashier void
  // strictly below the configured void threshold. Everything else refuses
  // here — before any books movement.
  const grandEarly = Number(tx.grand_total);
  const directAuthorized = approverEmployeeId !== null;
  const selfAllowed =
    typeof p.selfVoidMaxExclusive === "number" &&
    Number.isFinite(p.selfVoidMaxExclusive) &&
    grandEarly < p.selfVoidMaxExclusive;
  if (!directAuthorized && !selfAllowed) {
    return { ok: false, error: "Manager approval required to void a sale." };
  }
  const voidedBy = approverEmployeeId ?? p.actorEmployeeId;

  // Same-shift only (Sales.cs:556/593): the sale's shift must be open.
  const shiftRes = await client.query(
    `SELECT s.id, s.status
       FROM shifts s
      WHERE s.register_session_id = $1 AND s.organization_id = $2
      ORDER BY s.opened_at DESC
      LIMIT 1`,
    [tx.register_session_id, p.organizationId],
  );
  if (shiftRes.rows.length === 0) {
    return { ok: false, error: "Sale has no shift; cannot void." };
  }
  const saleShiftId = shiftRes.rows[0].id as string;
  if (shiftRes.rows[0].status !== "open") {
    return {
      ok: false,
      error: "Sale's shift is closed; voids are same-shift only once the Z closes.",
    };
  }

  // Foreign-shift refusal: the acting session must be the sale's session
  // shift (the pad path keeps the cashier's session — the WPF same-drawer rule).
  const actorShiftRes = await client.query(
    `SELECT active_shift_id FROM register_sessions WHERE id = $1 AND organization_id = $2`,
    [p.registerSessionId, p.organizationId],
  );
  const actorShiftId = actorShiftRes.rows[0]?.active_shift_id as string | null | undefined;
  if (actorShiftId && actorShiftId !== saleShiftId) {
    return {
      ok: false,
      error: "Foreign-shift void refused; void the sale from the shift that made it.",
    };
  }

  // Once-rule across corrections: prior returns block the void
    // (register returns = child transactions referencing the original;
  // admin returns = returns/return_lines rows). Mirrors WEB-7's two-source tally.
  const priorReturns = await client.query(
    `SELECT
       (SELECT count(*) FROM transactions
         WHERE organization_id = $1::uuid AND status = 'completed'
           AND cart_snapshot->>'originalTransactionId' = $2::text) AS register_returns,
       (SELECT count(*) FROM returns r
         WHERE r.organization_id = $1::uuid AND r.transaction_id = $2::uuid
           AND r.status IN ('pending', 'completed')) AS desk_returns`,
    [p.organizationId, p.transactionId],
  );
  const returnsCount =
    Number(priorReturns.rows[0].register_returns) + Number(priorReturns.rows[0].desk_returns);
  if (returnsCount > 0) {
    return {
      ok: false,
      error:
        "Sale already has returns; a sale is corrected once — by return or by void (ADR-0001 G6).",
    };
  }

  // Tender lines (the refund/restore truth).
  const tendersRes = await client.query(
    `SELECT tender_type, amount, metadata FROM transaction_tenders WHERE transaction_id = $1`,
    [p.transactionId],
  );
  const tenders = tendersRes.rows.map((r) => ({
    type: String(r.tender_type),
    amount: Number(r.amount),
    metadata: (r.metadata ?? {}) as Record<string, unknown>,
  }));
  if (tenders.some((t) => t.type === "deposit")) {
    // The customer paid on earlier days, so there is no money in this drawer to
    // undo. A return sends it back the way it was paid.
    return { ok: false, error: "This sale was paid for on earlier days, so it can't be voided. Use a return instead." };
  }
  if (tenders.some((t) => isExchangeCredit(t.type, t.metadata))) {
    // Part of it was paid with returned goods, which a void would not give back.
    return { ok: false, error: "This sale is part of an exchange, so it can't be voided. Use a return instead." };
  }
  const cardRefundPending = tenders.some((t) => t.type === "card");

  // ── stock credit 1:1 (reason `return`) from the sale-time cart truth ────────
  const snapshot = typeof tx.cart_snapshot === "string"
    ? (JSON.parse(tx.cart_snapshot as string) as CartSnapshot)
    : (tx.cart_snapshot as CartSnapshot);
  const qtyByVariant = new Map<string, number>();
  for (const item of snapshot.items ?? []) {
    const qty = Number(item.quantity ?? 0);
    const itemVariantId = item.productVariantId;
    if (qty <= 0 || !itemVariantId) continue;
    qtyByVariant.set(itemVariantId, (qtyByVariant.get(itemVariantId) ?? 0) + qty);
    for (const comp of item.bundleComponents ?? []) {
      const cq = Number(comp.quantity ?? 0) * qty;
      if (cq <= 0 || !comp.productVariantId) continue;
      const k = comp.productVariantId;
      qtyByVariant.set(k, (qtyByVariant.get(k) ?? 0) + cq);
    }
  }
  for (const [variantId, qty] of qtyByVariant) {
    await client.query(
      `WITH upd AS (
         UPDATE inventory_levels
            SET on_hand = on_hand + $2, updated_at = now()
          WHERE organization_id = $3 AND location_id = $4 AND product_variant_id = $1
          RETURNING id, on_hand
       )
       INSERT INTO inventory_adjustments
         (organization_id, inventory_level_id, product_variant_id, location_id, employee_id, reason, delta, resulting_on_hand)
       SELECT $3, id, $1, $4, $5, 'return', $2, on_hand FROM upd`,
      [variantId, qty, p.organizationId, tx.location_id, p.actorEmployeeId],
    );
  }

  // ── loyalty / store credit / gift-card restores ─────────────────────────────
  const grandTotal = Number(tx.grand_total);
  if (tx.customer_id) {
    const loyaltyTendered = tenders
      .filter((t) => t.type === "loyalty")
      .reduce((s, t) => s + t.amount, 0);
    const redeemedPoints = Math.round(loyaltyTendered / p.loyaltyRedemptionValuePerPoint);
    const earnedPoints = Number(tx.points_earned ?? 0);
    await client.query(
      `UPDATE customers
          SET loyalty_points = GREATEST(0, loyalty_points - $1 + $2),
              total_spend = GREATEST(0, total_spend - $3),
              visit_count = GREATEST(0, visit_count - 1),
              updated_at = now()
        WHERE id = $4 AND organization_id = $5`,
      [earnedPoints, redeemedPoints, grandTotal, tx.customer_id, p.organizationId],
    );

    const storeCreditTendered = tenders
      .filter((t) => t.type === "store_credit")
      .reduce((s, t) => s + t.amount, 0);
    if (storeCreditTendered > 0) {
      const balRes = await client.query(
        `SELECT store_credit_balance FROM customers WHERE id = $1 AND organization_id = $2 FOR UPDATE`,
        [tx.customer_id, p.organizationId],
      );
      const newBalance = Number(balRes.rows[0].store_credit_balance) + storeCreditTendered;
      await client.query(
        `UPDATE customers SET store_credit_balance = $1, updated_at = now()
          WHERE id = $2 AND organization_id = $3`,
        [newBalance, tx.customer_id, p.organizationId],
      );
      await client.query(
        `INSERT INTO store_credit_ledger
           (id, organization_id, customer_id, transaction_type, amount, balance_after, employee_id, transaction_id, reason, created_at)
         VALUES (md5(random()::text)::uuid, $1, $2, 'void', $3, $4, $5, $6, 'Committed-sale void', now())`,
        [p.organizationId, tx.customer_id, storeCreditTendered, newBalance, p.actorEmployeeId, p.transactionId],
      );
    }
  }

  for (const t of tenders) {
    if (t.type !== "gift_card") continue;
    const giftCardId = t.metadata?.gift_card_id;
    if (!giftCardId) continue;
    const gcRes = await client.query(
      `SELECT balance FROM gift_cards WHERE id = $1 AND organization_id = $2 FOR UPDATE`,
      [giftCardId, p.organizationId],
    );
    if (gcRes.rows.length === 0) continue; // card deleted after sale: the audit row still tells the story
    const newBalance = Number(gcRes.rows[0].balance) + t.amount;
    await client.query(
      `UPDATE gift_cards
          SET balance = $1::numeric,
              status = CASE WHEN $1::numeric > 0 THEN 'active' ELSE status END,
              updated_at = now()
        WHERE id = $2 AND organization_id = $3`,
      [newBalance, giftCardId, p.organizationId],
    );
    await client.query(
      `INSERT INTO gift_card_transactions
         (id, gift_card_id, transaction_type, amount, balance_after, employee_id, transaction_id, reason, created_at)
       VALUES (md5(random()::text)::uuid, $1, 'void', $2, $3, $4, $5, 'Committed-sale void', now())`,
      [giftCardId, t.amount, newBalance, p.actorEmployeeId, p.transactionId],
    );
  }

  // Give the promo code its use back. The redemption row stays as the record of
  // what happened; per-customer limits skip voided sales.
  await client.query(
    `UPDATE promo_codes pc
        SET current_redemptions = GREATEST(0, pc.current_redemptions - 1),
            status = CASE WHEN pc.status = 'depleted' THEN 'active' ELSE pc.status END,
            updated_at = now()
       FROM promo_redemptions pr
      WHERE pr.promo_code_id = pc.id AND pr.transaction_id = $1 AND pc.organization_id = $2`,
    [p.transactionId, p.organizationId],
  );

  // ── the void row (once-guard lives here) + frozen receipt inputs ────────────
  const receiptBody = {
    transaction: {
      id: tx.id,
      subtotal: tx.subtotal,
      discount_total: tx.discount_total,
      tax_total: tx.tax_total,
      grand_total: tx.grand_total,
      change_due: tx.change_due,
      status_at_void: "completed",
      created_at: tx.created_at,
      cart_snapshot: snapshot,
    },
    tenders,
    points_earned: Number(tx.points_earned ?? 0),
    frozen_at: new Date().toISOString(),
    void: { reason: p.reason, voided_by: voidedBy, actor: p.actorEmployeeId },
  };
  const insRes = await client.query(
    `INSERT INTO transaction_voids
       (id, organization_id, transaction_id, shift_id, reason, card_refund_pending, receipt_body, voided_by, idempotency_key)
     VALUES (md5(random()::text)::uuid, $1, $2, $3, $4, $5, $6::jsonb, $7, $8)
     ON CONFLICT (transaction_id) DO NOTHING
     RETURNING id`,
    [
      p.organizationId, p.transactionId, saleShiftId, p.reason, cardRefundPending,
      JSON.stringify(receiptBody), voidedBy, p.idempotencyKey,
    ],
  );
  if ((insRes.rowCount ?? 0) !== 1) {
    // Lost the once-guard race to a DIFFERENT intent: name it.
    return { ok: false, error: "Transaction already voided." };
  }
  const voidId = insRes.rows[0].id as string;

  // Status flips ONCE, through the G6 guard trigger.
  await client.query(
    `UPDATE transactions SET status = 'voided', updated_at = now()
      WHERE id = $1 AND organization_id = $2 AND status = 'completed'`,
    [p.transactionId, p.organizationId],
  );

  // Audit of record — in-tx, who/when/why (R4/R6 parity).
  await client.query(
    `INSERT INTO audit_events
       (id, organization_id, location_id, actor_employee_id, entity_type, entity_id, event_kind, payload, created_at)
     VALUES (md5(random()::text)::uuid, $1, $2, $3, 'transaction', $4, 'transaction_voided', $5::jsonb, now())`,
    [
      p.organizationId, tx.location_id, p.actorEmployeeId, p.transactionId,
      JSON.stringify({
        transaction_id: p.transactionId,
        reason: p.reason,
        voided_by: voidedBy,
        actor_employee_id: p.actorEmployeeId,
        shift_id: saleShiftId,
        register_session_id: p.registerSessionId,
        card_refund_pending: cardRefundPending,
        grand_total: grandTotal.toFixed(2),
        idempotency_key: p.idempotencyKey,
      }),
    ],
  );

  return {
    ok: true,
    voidId,
    transactionId: p.transactionId,
    duplicate: false,
    cardRefundPending,
  };
}

interface CartSnapshot {
  items?: Array<{
    productVariantId?: string;
    quantity?: number | string;
    bundleComponents?: Array<{ productVariantId?: string; quantity?: number | string }>;
  }>;
}
