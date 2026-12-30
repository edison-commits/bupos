 
import { SETTLED_TENDER_SQL } from "@/lib/register/deposit-tender";
import { NextResponse } from 'next/server';
import { randomUUID } from '@/lib/uuid';
import { orgQuery, orgTx } from '@/lib/supabase-rest';
import { withDualAuth, withAdminAuth } from '@/lib/api/with-auth';
import { validateBody, returnCreateSchema, returnUpdateSchema } from '@/lib/validation/schemas';
import { invalidateInventoryCache } from "@/lib/cache/inventory-cache";

import { safeErr } from "@/lib/logging/safe-err";
import { storeClockSql } from '@/lib/reports/day-range';
/**
 * Returns API
 * GET  - List all returns (paginated)
 * POST - Create a new return with line items
 * PUT  - Update status (approve/complete/reject). On complete with restock, updates inventory.
 */
export const GET = withDualAuth("audit.view", async (request, ctx) => {
  const { orgId } = ctx;
  const pageRaw = parseInt(request.nextUrl.searchParams.get('page') ?? '1', 10);
  const pageSizeRaw = parseInt(request.nextUrl.searchParams.get('pageSize') ?? '20', 10);
  const page = Number.isFinite(pageRaw) && pageRaw > 0 ? pageRaw : 1;
  const pageSize = Number.isFinite(pageSizeRaw) && pageSizeRaw > 0 ? Math.min(100, pageSizeRaw) : 20;
  const offset = (page - 1) * pageSize;
  try {
    // R12-H-3: location-scope filter. `audit.view` is granted to roles
    // beyond owner/manager (inventory_clerk, support) — without this filter
    // they'd see every return org-wide including customer names + refund
    // amounts for stores they don't work at.
    let locClause = "";
    const params: unknown[] = [orgId];
    if (ctx.allowedLocations !== null) {
      if (ctx.allowedLocations.length === 0) {
        return NextResponse.json({ returns: [], total: 0, page });
      }
      params.push(ctx.allowedLocations);
      locClause = ` AND r.location_id = ANY($2::uuid[])`;
    }
    // Same filter but on the count query (no join alias — count references
    // the table directly). Mirror the logic.
    const countParams: unknown[] = [orgId];
    let countLocClause = "";
    if (ctx.allowedLocations !== null) {
      countParams.push(ctx.allowedLocations);
      countLocClause = ` AND location_id = ANY($2::uuid[])`;
    }

    const pageSizeIdx = params.length + 1;
    const offsetIdx = params.length + 2;

    const [countResult, { rows }] = await Promise.all([
      orgQuery(
        orgId,
        `SELECT COUNT(*)::int as total FROM returns WHERE organization_id = $1${countLocClause}`,
        countParams,
      ),
      orgQuery(
        orgId,
        `SELECT r.*,
        l.name as location_name,
        COUNT(rl.id)::int as line_count,
        COALESCE(SUM(rl.quantity), 0)::int as total_items
      FROM returns r
      JOIN locations l ON r.location_id = l.id AND l.organization_id = $1
      LEFT JOIN return_lines rl ON r.id = rl.return_id
      WHERE r.organization_id = $1${locClause}
      GROUP BY r.id, l.name
      ORDER BY r.created_at DESC
      LIMIT $${pageSizeIdx} OFFSET $${offsetIdx}`,
        [...params, pageSize, offset],
      ),
    ]);
    const total = countResult.rows[0]?.total ?? 0;
    return NextResponse.json({ returns: rows, total, page });
  } catch (error) {
    console.error('Returns GET error:', safeErr(error));
    return NextResponse.json({ error: 'Failed to fetch returns' }, { status: 500 });
  }
});

export const POST = withAdminAuth('employee.manage', async (request, ctx) => {
  const { orgId } = ctx;
  // R32-H8: honor Idempotency-Key header. Without it, a double-click
  // or network retry creates TWO `pending` returns for the same
  // original transaction. The sibling `/api/returns/process` already
  // uses this pattern (R13-M-5-derived); R32-H8 closes the gap here.
  const idempotencyKey = request.headers.get('Idempotency-Key');
  if (idempotencyKey) {
    try {
      const { rows: existing } = await (await import('@/lib/supabase-rest')).orgQuery(
        orgId,
        // R33-H8: return the FULL `returns` row on idempotent replay
        // so the response shape matches a fresh create. Prior shape
        // returned only {return_id, return_number, refund_amount},
        // but the fresh-create path returns the row object — admin
        // UIs that read result.return.status / .refund_method /
        // .notes silently got `undefined` on replays.
        `SELECT id, organization_id, location_id, transaction_id, return_number,
                customer_name, reason, notes, refund_method, refund_amount,
                status, idempotency_key, created_at, updated_at
           FROM returns
          WHERE organization_id = $1 AND idempotency_key = $2 LIMIT 1`,
        [orgId, idempotencyKey],
      );
      if (existing[0]) {
        return NextResponse.json({
          return: existing[0],
          return_id: existing[0].id,
          return_number: existing[0].return_number,
          refund_amount: Number(existing[0].refund_amount),
          success: true,
          _idempotent: true,
        });
      }
    } catch {
      // R33-M-returns-idem: fall through to the main tx path on any
      // lookup error (DB hiccup etc.). The unique (org, idempotency_
      // key) index catches a second create attempt cleanly.
    }
  }
  try {
    const body = await request.json();
    const v = validateBody(returnCreateSchema, body);
    if (!v.success) return NextResponse.json({ error: v.error }, { status: 400 });
    const { transaction_id, customer_name, reason, notes, refund_method, lines } = v.data;

    // Open the transaction up-front so the "original txn" read, the
    // prior-returned aggregation, and the new return INSERT all share one
    // client — and so we can FOR UPDATE the parent transactions row to
    // prevent two concurrent /api/returns POSTs from both passing the
    // remaining-qty check before either persists.
    const client = await orgTx(orgId);
    let origTxnRows: Array<Record<string, unknown>>;
    let priorTable: Array<{ product_variant_id: string; qty: number }>;
    let priorTxn: Array<Record<string, unknown>>;
    try {
      // R31-H5: align with the register-side advisory lock so THIS
      // endpoint, `/api/returns/process`, AND `src/app/register/
      // return-action.ts` all serialize on the same lock scope for the
      // same original transaction. Without this, an admin + register
      // refund can race and both commit.
      await client.query(
        `SELECT pg_advisory_xact_lock((('x' || substr(md5($1), 1, 16))::bit(64)::bigint))`,
        [`return:${transaction_id}`],
      );
      // R13-M-1: SELECT the original txn's location_id so the return row
      // attributes to the RIGHT store's Z-report + inventory restock, not
      // the manager's first-assigned location. Previously used
      // `ctx.employee.locationIds?.[0]`, which meant a manager at Cerritos
      // processing a Bellflower sale's return would land the return on
      // Cerritos' ledger — corrupting cross-location reconciliation.
      const r1 = await client.query(
        `SELECT id, cart_snapshot, subtotal, discount_total, tax_total, grand_total, location_id
         FROM transactions
         WHERE id = $1 AND organization_id = $2 AND status = 'completed'
         FOR UPDATE`,
        [transaction_id, orgId],
      );
      origTxnRows = r1.rows as Array<Record<string, unknown>>;
      if (origTxnRows.length === 0) {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: 'Original transaction not found' }, { status: 404 });
      }
      const r2 = await client.query(
        `SELECT rl.product_variant_id, COALESCE(SUM(rl.quantity), 0)::int AS qty
         FROM return_lines rl
         JOIN returns r ON r.id = rl.return_id
         WHERE r.organization_id = $1 AND r.transaction_id = $2
           AND r.status IN ('pending', 'completed')
         GROUP BY rl.product_variant_id`,
        [orgId, transaction_id],
      );
      priorTable = r2.rows as Array<{ product_variant_id: string; qty: number }>;
      const r3 = await client.query(
        `SELECT cart_snapshot FROM transactions
         WHERE organization_id = $1
           AND status = 'completed'
           AND cart_snapshot->>'originalTransactionId' = $2`,
        [orgId, transaction_id],
      );
      priorTxn = r3.rows as Array<Record<string, unknown>>;
    } catch (e) {
      await client.query("ROLLBACK").catch(() => {});
      client.release();
      throw e;
    }

    // Use the ORIGINAL transaction's location for the return row. Non-managers
    // must be assigned to that location (owner/manager bypass). This blocks
    // a cashier at Store A from processing a return for a Store B sale just
    // because they happen to also be assigned to B — return attribution
    // follows the sale, not the return-processing cashier.
    const originalLocationId = origTxnRows[0].location_id as string;
    const isManager = ctx.employee.roleKey === "owner" || ctx.employee.roleKey === "manager";
    if (!isManager) {
      const employeeLocs = ctx.employee.locationIds ?? [];
      if (!employeeLocs.includes(originalLocationId)) {
        await client.query("ROLLBACK").catch(() => {});
        client.release();
        return NextResponse.json(
          { error: "Cannot process a return for a transaction at a location you're not assigned to" },
          { status: 403 },
        );
      }
    }
    const locationId = originalLocationId;

    // R31-H8 / R30-H11: track `paidQuantity` separately so free-item
    // promo lines (promoCodeId set, or explicit $0 overridePrice) and
    // explicit $0 overrides refund at $0, not at the listed unitPrice.
    // The prior shape on this endpoint summed `quantity` only and used
    // `unitPrice` for every returned unit — the exact exploit vector
    // /api/returns/process closed in R30-H11. Also: R31-H9 — when the
    // same variant appears on both paid and free lines, paid-line
    // pricing wins (Math.max of paid prices so an override-up line
    // doesn't downgrade the paid price, but never use the free $0).
    const origSnapshot = typeof origTxnRows[0].cart_snapshot === 'string'
      ? JSON.parse(origTxnRows[0].cart_snapshot as string) : origTxnRows[0].cart_snapshot;
    const origItems: Array<{ productVariantId: string; unitPrice: number; quantity: number; isFree: boolean }> =
      ((origSnapshot as { items?: Array<{ productVariantId?: string; variantId?: string; unitPrice: number; quantity: number; promoCodeId?: string; overridePrice?: number }> })?.items ?? []).map((i) => ({
        productVariantId: i.productVariantId ?? (i as { variantId?: string }).variantId ?? '',
        // What was paid: a changed price replaces the shelf price.
        unitPrice: Number(i.overridePrice ?? i.unitPrice) || 0,
        quantity: Number(i.quantity) || 0,
        isFree: !!i.promoCodeId || Number(i.overridePrice ?? i.unitPrice) === 0,
      }));
    // Aggregate original quantities by variant. The same variant may appear on
    // MULTIPLE cart_snapshot lines (different modifiers); summing quantities
    // and keeping unit price gives the correct "how many were purchased".
    // R37-H2: track `paidModifierTotal` per variant so refunds include
    // modifier upcharges the customer paid (mirrors the register-side
    // R36-H3 fix and /api/returns/process R37-H2).
    const origByVariant = new Map<string, {
      unitPrice: number;
      quantity: number;
      paidQuantity: number;
      paidModifierTotal: number;
    }>();
    for (const it of origItems) {
      const prev = origByVariant.get(it.productVariantId);
      const lineModifierTotal = Number((it as { modifierTotal?: number }).modifierTotal ?? 0) || 0;
      origByVariant.set(it.productVariantId, {
        unitPrice: Math.max(prev?.unitPrice ?? 0, it.isFree ? 0 : it.unitPrice),
        quantity: (prev?.quantity ?? 0) + it.quantity,
        paidQuantity: (prev?.paidQuantity ?? 0) + (it.isFree ? 0 : it.quantity),
        paidModifierTotal: (prev?.paidModifierTotal ?? 0) + (it.isFree ? 0 : it.quantity * lineModifierTotal),
      });
    }
    const priorReturnedByVariant: Record<string, number> = {};
    for (const r of priorTable as Array<{ product_variant_id: string; qty: number }>) {
      priorReturnedByVariant[r.product_variant_id] = (priorReturnedByVariant[r.product_variant_id] ?? 0) + Number(r.qty);
    }
    for (const r of priorTxn) {
      const snap = typeof r.cart_snapshot === 'string' ? JSON.parse(r.cart_snapshot) : r.cart_snapshot;
      const items = (snap?.items ?? []) as Array<{ productVariantId: string; quantity: number }>;
      for (const it of items) {
        priorReturnedByVariant[it.productVariantId] = (priorReturnedByVariant[it.productVariantId] ?? 0) + Number(it.quantity ?? 0);
      }
    }

    // Proration factors — refund should reflect what the customer ACTUALLY
    // paid per item (after discounts) PLUS the tax charged on it. Without
    // this, a 20%-off sale refunds at the full list price, and the tax
    // component is either omitted (prior bug) or applied at the current
    // location rate (also wrong).
    const origSubtotal = Number(origTxnRows[0].subtotal) || 0;
    const origDiscount = Number(origTxnRows[0].discount_total) || 0;
    const origTax = Number(origTxnRows[0].tax_total) || 0;
    // R37-H2: denominator is now (subtotal + modifiers) — matches
    // computeTotals' cart-discount base. Prior shape used subtotal
    // alone, inflating the tax rate on any modifier-heavy sale and
    // clamping discountFactor to 0 when cart discount exceeded
    // subtotal-but-not-(subtotal+modifiers).
    const origModifiersTotal = origItems.reduce(
      (s, it) => s + (Number(it.quantity) || 0) * (Number((it as { modifierTotal?: number }).modifierTotal ?? 0) || 0),
      0,
    );
    const origTaxableBase = origSubtotal + origModifiersTotal;
    // R30-C4: clamp to [0, 1]. A negative stored origDiscount (from
    // legacy rows created before the clamp in cart.ts) would otherwise
    // produce a factor > 1, inflating the refund beyond what the
    // customer paid.
    const discountFactor = origTaxableBase > 0
      ? Math.min(1, Math.max(0, 1 - origDiscount / origTaxableBase))
      : 1;
    // R32-H8-tax: cap derived tax rate at 0.5 to match the admin
    // `/api/returns/process` path (R28-M9) and the register-side
    // return-action. Without the cap, a malformed original txn (huge
    // forged tax_total on a small subtotal) inflates the refund.
    const taxRateEffective = origTaxableBase > 0
      ? Math.min(0.5, Math.max(0, origTax / origTaxableBase))
      : 0;

    // Validate each line against (original qty - already returned) AND
    // recompute refundAmount server-side using original discount + tax rate.
    // Client unit_price is ignored.
    //
    // IMPORTANT: the client/tx is ALREADY open from the FOR UPDATE above.
    // Early-return paths must ROLLBACK + release before returning so we
    // don't leak a transaction or connection.
    let refundAmount = 0;
    const abort = async (status: number, error: string) => {
      await client.query('ROLLBACK').catch(() => {});
      client.release();
      return NextResponse.json({ error }, { status });
    };

    for (const line of lines) {
      if (!line.quantity || line.quantity <= 0) {
        return abort(400, 'Invalid line quantity');
      }
      const orig = origByVariant.get(line.product_variant_id);
      if (!orig) {
        return abort(400, `Variant ${line.product_variant_id} was not in the original transaction`);
      }
      const alreadyReturned = priorReturnedByVariant[line.product_variant_id] ?? 0;
      const remaining = orig.quantity - alreadyReturned;
      if (line.quantity > remaining) {
        return abort(400, `Only ${Math.max(0, remaining)} of this item remain available to return`);
      }
      // R31-H8 / R30-H11: only the PAID share of this line contributes
      // to the refund subtotal. Units beyond paidQuantity were free
      // (promo or $0 override) and refund at $0.
      // R37-H2: include modifier upcharges — customers who paid for
      // modifiers (add-ons, size bumps) get those dollars back too.
      const paidRemaining = Math.max(0, orig.paidQuantity - alreadyReturned);
      const paidShare = Math.min(line.quantity, paidRemaining);
      const weightedModifierUnit = orig.paidQuantity > 0
        ? orig.paidModifierTotal / orig.paidQuantity
        : 0;
      // Effective price paid = (listPrice + modifiers) * (1 - discount/base) * (1 + tax/base)
      refundAmount += (orig.unitPrice + weightedModifierUnit) * paidShare * discountFactor * (1 + taxRateEffective);
    }
    refundAmount = Number(refundAmount.toFixed(2));

    // R42-A: reject refund methods this PUT branch can't dispense. Prior
    // shape would happily accept `exchange` (or any future enum value)
    // into the pending row; a later PUT(completed) would restock
    // inventory but never move money — the customer walked out with
    // merchandise AND no compensating ledger entry. `original_tender` is
    // an /api/returns/process synonym; accept and map it through.
    const rm = (refund_method || 'store_credit') as string;
    if (rm !== 'store_credit' && rm !== 'cash' && rm !== 'card' && rm !== 'original_tender') {
      return abort(400, `Unsupported refund method: ${rm}`);
    }

    // R42-A: cash/card refund cap — cap refund at what was actually
    // tendered in cash/card minus prior refunds, mirroring
    // /api/returns/process:444-472. store_credit is always allowed (the
    // shop is issuing credit, not cashing out).
    if (rm === 'cash' || rm === 'card' || rm === 'original_tender') {
      // R43-M6: exclude loyalty-tendered rows too. A sale paid partly
      // via the 'loyalty' tender_type must not inflate the cash/card
      // refund cap — loyalty value reverses via points, not cash. The
      // sibling /api/returns/process path has the same fix applied.
      const { rows: capRows } = await client.query(
        `SELECT COALESCE(SUM(tt.amount), 0)::numeric AS cash_tendered,
                COALESCE(SUM(CASE WHEN tt.amount < 0 THEN ABS(tt.amount) ELSE 0 END), 0)::numeric AS prior_refunds
           FROM transaction_tenders tt
           JOIN transactions t ON t.id = tt.transaction_id AND t.organization_id = $2
          WHERE tt.transaction_id = $1
            AND ${SETTLED_TENDER_SQL} NOT IN ('gift_card', 'store_credit', 'loyalty')`,
        [transaction_id, orgId],
      );
      const cashTendered = Math.max(0, Number(capRows[0]?.cash_tendered ?? 0));
      const priorRefunds = Number(capRows[0]?.prior_refunds ?? 0);
      // cash_tendered SUM includes the prior negative refunds; subtract
      // them once more isn't correct. `SUM(amount)` over a mix of
      // positive tenders + negative refund rows already nets out to the
      // "still owed back" balance. Prior = abs of negative rows.
      const maxRefundable = Number((cashTendered).toFixed(2));
      if (refundAmount > maxRefundable + 0.005) {
        return abort(400, `Refund amount ${refundAmount.toFixed(2)} exceeds remaining refundable amount ${maxRefundable.toFixed(2)}`);
      }
      // Expose for downstream visibility; no-op otherwise.
      void priorRefunds;
    }

    // Generate return number: RET-BEL-YYMMDD-NNN — retry loop handles concurrent collision.
    // Reuse the same client so we're still inside the FOR UPDATE lock.
    // R30-C3: belt+suspenders org filter.
    const { rows: locRows } = await client.query(`SELECT name, to_char(${storeClockSql('now()', '$2')}, 'YYMMDD') AS today FROM locations WHERE id = $1 AND organization_id = $2`, [locationId, orgId]);
    const locCode = ((locRows[0] as { name?: string })?.name || 'STR').slice(0, 3).toUpperCase();
    const dateStr = (locRows[0] as { today?: string })?.today ?? '';

    const returnId = randomUUID();
    let returnNumber = '';

    // Atomic: header + all lines in one transaction so a line-insert failure
    // doesn't leave an orphan return record. Use SAVEPOINT around the INSERT
    // so a 23505 collision can be rolled back without aborting the whole tx.
    let retRowsTx: Array<Record<string, unknown>> = [];
    try {
      for (let attempt = 0; attempt < 5; attempt++) {
        const { rows: countRows } = await client.query(
          `SELECT COUNT(*)::int as cnt FROM returns WHERE organization_id = $1 AND return_number LIKE $2`,
          [orgId, `RET-${locCode}-${dateStr}-%`],
        );
        const seq = (countRows[0].cnt || 0) + 1;
        returnNumber = `RET-${locCode}-${dateStr}-${String(seq).padStart(3, '0')}`;
        await client.query('SAVEPOINT sp_ret_insert');
        try {
          const r = await client.query(
            `INSERT INTO returns (id, organization_id, location_id, transaction_id, return_number, customer_name, reason, notes, refund_method, refund_amount, status, idempotency_key)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'pending', $11)
             RETURNING *`,
            [returnId, orgId, locationId, transaction_id, returnNumber, customer_name || null, reason || 'other', notes || null, refund_method || 'store_credit', refundAmount, idempotencyKey || null],
          );
          await client.query('RELEASE SAVEPOINT sp_ret_insert');
          retRowsTx = r.rows;
          break;
        } catch (e) {
          await client.query('ROLLBACK TO SAVEPOINT sp_ret_insert').catch(() => {});
          const err = e as { code?: string; message?: string };
          if (err.code === '23505' || (err.message && err.message.includes('duplicate key'))) continue;
          throw e;
        }
      }
      if (retRowsTx.length === 0) {
        await client.query('ROLLBACK');
        return NextResponse.json({ error: 'Failed to generate unique return number' }, { status: 500 });
      }

      for (const line of lines) {
        // R27-M12: overwrite client-supplied unit_price with the
        // server-authoritative price from the original transaction.
        // Dollar-level refund math (refundAmount above) already uses
        // `orig.unitPrice`, so money is safe; but the prior code
        // persisted the raw client value into return_lines.unit_price,
        // which pollutes reports and misleads managers during
        // dispute investigations.
        const origUnitPrice = origByVariant.get(line.product_variant_id)?.unitPrice ?? 0;
        await client.query(
          `INSERT INTO return_lines (return_id, product_variant_id, quantity, unit_price, restock)
           VALUES ($1, $2, $3, $4, $5)`,
          [returnId, line.product_variant_id, line.quantity, origUnitPrice, line.restock !== false],
        );
      }
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {});
      throw e;
    } finally {
      client.release();
    }

    await invalidateInventoryCache(orgId);
    return NextResponse.json({ return: retRowsTx[0], return_number: returnNumber }, { status: 201 });
  } catch (error) {
    console.error('Returns POST error:', safeErr(error));
    return NextResponse.json({ error: 'Failed to create return' }, { status: 500 });
  }
});

// R49: permission realignment — `employee.manage` was a role-permission
// mismatch. Completing a refund (the `status='completed'` transition
// dispenses money + restocks inventory) is a refund-approval action,
// not employee-management. The register-side return-action maps
// returns → `approval.void_transaction` (per approvalPermissionMap in
// approval-action.ts). The admin refund complete path should use the
// same permission so both surfaces share one gate.
export const PUT = withAdminAuth('approval.void_transaction', async (request, ctx) => {
  const { orgId } = ctx;
  try {
    const body = await request.json();
    const v = validateBody(returnUpdateSchema, body);
    if (!v.success) return NextResponse.json({ error: v.error }, { status: 400 });
    const { id, status } = v.data;

    // R48: step-up re-auth on status transitions that dispense money.
    // The PUT branch for `status='completed'` writes negative tenders +
    // store-credit ledger + loyalty reversal + inventory restock; a
    // stolen cookie without the actor's password was previously able
    // to complete any pending return. Gating `completed` (the only
    // transition that moves money) keeps the approve/reject review
    // workflow accessible without re-auth for rejections.
    if (status === 'completed') {
      const { requireStepUp } = await import('@/lib/auth/step-up');
      const stepUp = await requireStepUp({
        actorId: ctx.employee.id,
        orgId,
        actorPassword: (body as { actorPassword?: string }).actorPassword,
        bucketKey: 'returns-complete-stepup',
      });
      if (!stepUp.ok) {
        return NextResponse.json({ error: stepUp.error }, { status: stepUp.status });
      }
    }

    // processed_by is always the authenticated admin — never from the body.
    // Otherwise an admin could blame a return on a coworker in the audit trail.
    const processed_by = ctx.employee.id;

    const client = await orgTx(orgId);
    try {
      // R42-A: take the advisory lock BEFORE reading the row so this PUT
      // serializes with /api/returns POST, /api/returns/process, and
      // register-side return-action.ts on the same original transaction.
      // Without this, PUT(completed) dispensing money can interleave with
      // a fresh refund created elsewhere — the two paths compute prior-
      // refunds against a stale snapshot and double-dispense.
      //
      // The lock key is derived from the return row's transaction_id; we
      // have to look it up first (before the lock, with FOR NO KEY UPDATE
      // to serialize the minimum row-level access) to know the key.
      const { rows: retPre } = await client.query(
        `SELECT id, status, location_id, transaction_id, refund_method, refund_amount, customer_name, reason
           FROM returns WHERE id = $1 AND organization_id = $2
          FOR NO KEY UPDATE`,
        [id, orgId],
      );
      if (retPre.length === 0) {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: 'Return not found' }, { status: 404 });
      }
      const retRow = retPre[0] as {
        id: string;
        status: string;
        location_id: string;
        transaction_id: string;
        refund_method: string;
        refund_amount: string | number;
        customer_name: string | null;
        reason: string | null;
      };
      await client.query(
        `SELECT pg_advisory_xact_lock((('x' || substr(md5($1), 1, 16))::bit(64)::bigint))`,
        [`return:${retRow.transaction_id}`],
      );
      // R78-DB-H2 (HIGH): state-machine on returns.status. Prior
      // shape only blocked completed→completed; every other
      // transition was unconstrained. A manager could cycle
      // completed → pending → completed to double-dispense a
      // refund; rejected → completed would trigger money
      // dispensation on an explicitly-denied refund. Also
      // completed / rejected / cancelled are terminal — any
      // transition OUT of them must fail. Mirror PO PUT
      // R77-DB-H2 allowed-from table.
      const allowedByFrom: Record<string, string[]> = {
        pending:   ['approved', 'completed', 'rejected', 'cancelled'],
        approved:  ['completed', 'rejected', 'cancelled'],
        completed: [],
        rejected:  [],
        cancelled: [],
      };
      if (status !== undefined && status !== retRow.status) {
        const allowed = allowedByFrom[retRow.status] ?? [];
        if (!allowed.includes(status)) {
          await client.query("ROLLBACK");
          return NextResponse.json(
            { error: `Return cannot transition from '${retRow.status}' to '${status}'.` },
            { status: 409 },
          );
        }
      }
      if (status === 'completed' && retRow.status === 'completed') {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: 'Return already completed' }, { status: 409 });
      }

      if (status === 'completed' && retRow.status !== 'completed') {
        // R27-C10: JOIN through returns to enforce org on the lines.
        // R78-DB-H1 (HIGH): aggregate by product_variant_id.
        // return_lines has no UNIQUE (return_id, product_variant_id)
        // and POST doesn't de-dupe lines[], so a return created with
        // duplicate variant lines produces two rows. The unnest
        // delta-join below then emits two delta rows joining the
        // SAME inventory_levels row → SQLSTATE 21000 "cannot affect
        // row a second time", entire completion tx ROLLBACKs, return
        // gets stuck in 'approved' permanently. GROUP BY keeps
        // money dispensation accurate (sum amount) and collapses
        // the UPSERT input to one row per variant. Same class as
        // R75-H3, R76-SEC-H1, R77-DB-M1.
        const { rows: lines } = await client.query(
          `SELECT rl.product_variant_id, SUM(rl.quantity)::int AS quantity
           FROM return_lines rl
           JOIN returns r ON r.id = rl.return_id AND r.organization_id = $2
           WHERE rl.return_id = $1 AND rl.restock = true
           GROUP BY rl.product_variant_id`,
          [id, orgId],
        );

        if (lines.length > 0) {
          // Batched UPSERT via unnest — restocks to existing rows AND creates
          // the row if no inventory_level exists yet (matches returns/process
          // behavior). Without the INSERT fallback, restocks silently no-op
          // for variants that have never been stocked at this location.
          const variantIds = lines.map((l: { product_variant_id: string }) => l.product_variant_id);
          const quantities = lines.map((l: { quantity: number }) => l.quantity);
          // Restocks from refunds must NOT touch received_at (supplier-receipt
          // semantic; used by FIFO aging). First-time rows get received_at = NOW()
          // at creation (unavoidable — it's a new shelf-unit), but subsequent
          // restocks only bump on_hand + updated_at.
          await client.query(
            `INSERT INTO inventory_levels (organization_id, product_variant_id, location_id, on_hand, received_at, updated_at)
             SELECT $1, delta.variant_id, $2, delta.qty, NOW(), NOW()
             FROM (SELECT unnest($3::uuid[]) as variant_id, unnest($4::int[]) as qty) AS delta
             ON CONFLICT (product_variant_id, location_id)
             DO UPDATE SET
               on_hand = inventory_levels.on_hand + EXCLUDED.on_hand,
               updated_at = NOW()`,
            [orgId, retRow.location_id, variantIds, quantities],
          );
        }

        // R42-A: dispense the money. Prior shape silently restocked
        // inventory while writing ZERO financial rows — accounting-
        // looking-but-money-absent refunds that diverged cash drawers
        // and robbed store_credit customers. Mirror the dispensation
        // logic in /api/returns/process:676-753.
        const refundAmount = Number(retRow.refund_amount) || 0;
        const refundMethod = retRow.refund_method || 'store_credit';

        // R76-DB-H1 (HIGH): resolve `original_tender` to the dominant
        // tender on the original sale, same as /api/returns/process
        // R47-M4. Prior shape:
        //   • original_tender always landed as tender_type='card'
        //     (cash-origin sales had their refund labeled 'card' →
        //     shift-close's `cashSales` filter on tender_type='cash'
        //     didn't see the refund → cash left the drawer, cashier
        //     closes over expected).
        //   • The cross-shift pay_out block at line 610 was gated on
        //     `refundMethod === 'cash'` (the raw value), not the
        //     resolved value — so even if we had correctly labeled
        //     the tender, no pay_out would fire for an original_tender
        //     refund on a cash-origin sale.
        let effectiveTenderType: string = refundMethod === 'cash' ? 'cash' : 'card';
        let effectiveMethod: string = refundMethod;
        if (refundMethod === 'original_tender') {
          const { rows: origTenderRows } = await client.query(
            `SELECT ${SETTLED_TENDER_SQL} AS tender_type, SUM(tt.amount)::numeric AS total
               FROM transaction_tenders tt
               JOIN transactions t ON t.id = tt.transaction_id AND t.organization_id = $2
              WHERE tt.transaction_id = $1 AND tt.amount > 0
                AND ${SETTLED_TENDER_SQL} NOT IN ('gift_card', 'store_credit', 'loyalty')
              GROUP BY 1
              ORDER BY total DESC
              LIMIT 1`,
            [retRow.transaction_id, orgId],
          );
          const dominantTender = origTenderRows[0]?.tender_type as string | undefined;
          if (dominantTender === 'cash') {
            effectiveTenderType = 'cash';
            effectiveMethod = 'cash';
          } else {
            effectiveTenderType = dominantTender ?? 'card';
          }
        }
        if (refundAmount > 0) {
          if (refundMethod === 'cash' || refundMethod === 'card' || refundMethod === 'original_tender') {
            // INT-AUDIT5-HIGH1: re-verify the cash/card refund cap RIGHT
            // HERE before the negative tender insert. The POST handler
            // ran the cap check at return-creation time, but between
            // POST(pending|approved) and this PUT(completed) transition,
            // a parallel refund path (/api/returns/process, register-
            // side return-action, or another concurrent PUT on a sibling
            // return for the same txn) can land negative tenders that
            // shrink the remaining refundable. Without this re-check, two
            // returns for the same transaction can both clear their
            // creation-time cap and then both complete — producing
            // cumulative refund > original cash/card tender. Mirrors the
            // pattern at /api/returns/process:444-481 + POST line 348-374.
            const { rows: capRecheckRows } = await client.query(
              `SELECT COALESCE(SUM(tt.amount), 0)::numeric AS cash_tendered
                 FROM transaction_tenders tt
                 JOIN transactions t ON t.id = tt.transaction_id AND t.organization_id = $2
                WHERE tt.transaction_id = $1
                  AND ${SETTLED_TENDER_SQL} NOT IN ('gift_card', 'store_credit', 'loyalty')`,
              [retRow.transaction_id, orgId],
            );
            const remainingCap = Math.max(0, Number(capRecheckRows[0]?.cash_tendered ?? 0));
            if (refundAmount > remainingCap + 0.005) {
              await client.query("ROLLBACK");
              return NextResponse.json(
                {
                  error: `Refund amount ${refundAmount.toFixed(2)} exceeds remaining refundable amount ${remainingCap.toFixed(2)}. Another refund may have completed since this return was approved — re-create the return with the updated amount.`,
                },
                { status: 409 },
              );
            }
            // Negative-amount convention marks the row as a refund.
            await client.query(
              `INSERT INTO transaction_tenders (id, transaction_id, tender_type, amount, metadata)
               VALUES (gen_random_uuid(), $1, $2, $3, $4)`,
              [
                retRow.transaction_id,
                effectiveTenderType,
                -refundAmount,
                JSON.stringify({ is_return: 'true', return_id: id, reason: retRow.reason || 'other', resolved_from: refundMethod }),
              ],
            );
            // R44-C1: conditional pay_out for cross-shift cash refunds.
            //
            // R43-C1 removed the pay_out row on the rationale that
            // shift-close's `cashSales = SUM(amount) WHERE tender_type
            // ='cash'` already includes negative tender rows. That's
            // true — but ONLY when the negative tender's transaction
            // is in the CURRENT shift's txn set. shift-close scopes
            // `allShiftTxnIds` via `JOIN shifts s ON t.register_session_id
            // = s.register_session_id WHERE s.id = $shiftId`. Our
            // negative tender is attached to `retRow.transaction_id`
            // — the ORIGINAL sale, whose `register_session_id` is the
            // SALE's session (potentially a different / older session).
            //
            // If the original sale and the refund happen in the SAME
            // shift session: negative tender aggregates into cashSales
            // → expectedCash reduces correctly → no pay_out needed.
            // If DIFFERENT sessions (yesterday's sale refunded today,
            // or on a different register): shift-close filters the
            // negative tender out → expectedCash is unaware of the
            // outflow → cashier closes $N over → silent reconciliation
            // gap. The fix is a conditional pay_out row: only when the
            // original transaction is NOT on the current open shift's
            // session. In that case, shift-close counts the pay_out
            // only (no tender overlap), so no double-count.
            // R76-DB-H1: use `effectiveMethod` (resolved from
            // original_tender via the dominant-tender query above),
            // not the raw `refundMethod`. Without this, a cash-origin
            // sale refunded via original_tender skipped the pay_out
            // → shift-close couldn't see the outflow.
            if (effectiveMethod === 'cash') {
              // R77-DB-H1: FOR UPDATE SKIP LOCKED on the open-shift
              // SELECT. Prior shape did a plain SELECT with no lock;
              // closeShiftEnhancedAction (R76-DB-H2) takes FOR UPDATE
              // on the shift row + advisory lock, and this SELECT
              // without a lock did NOT wait on it. Interleaving:
              //   closeShift: FOR UPDATE shifts; aggregate
              //     pay_in_outs (sees nothing); UPDATE status='closed';
              //     COMMIT.
              //   returns:    plain SELECT returns the still-open
              //     snapshot; INSERT pay_in_outs references the now-
              //     closed shift id → invisible to shift-close and
              //     to the next shift-close. Physical cash left
              //     drawer with zero reconciliation ledger.
              // Mirror layaway-action.ts / admin/layaway-actions.ts
              // pattern — SKIP LOCKED means "if a close is
              // currently holding this row, return 0 rows and
              // reject cleanly rather than block or read stale".
              const { rows: shiftRows } = await client.query(
                `SELECT id, register_session_id, opened_at FROM shifts
                  WHERE organization_id = $1 AND location_id = $2 AND status = 'open'
                  ORDER BY opened_at DESC LIMIT 1
                  FOR UPDATE SKIP LOCKED`,
                [orgId, retRow.location_id],
              );
              if (shiftRows.length === 0) {
                await client.query('ROLLBACK');
                return NextResponse.json(
                  { error: 'Cash refund requires an open shift at the return location (or shift is being closed — retry).' },
                  { status: 409 },
                );
              }
              const openShift = shiftRows[0] as { id: string; register_session_id: string; opened_at: string };
              // R45-C1: "cross-shift" is BOTH the session mismatch AND
              // the time-window test. A single register_session can
              // span MULTIPLE shifts (cashier closes Shift 1, opens
              // Shift 2 on the same login — register_close_shift RPC
              // doesn't end the register session). shift-close's
              // expectedCash JOIN scopes by `register_session_id =
              // s.register_session_id AND t.created_at BETWEEN
              // s.opened_at AND s.closed_at`, so a negative tender on
              // a same-session-but-earlier-shift transaction is
              // INVISIBLE to the current shift close. R44-C1 only
              // checked session; we now also require the original
              // txn's timestamp to fall within the OPEN shift window.
              const { rows: origTxnRows } = await client.query(
                `SELECT register_session_id, created_at FROM transactions
                  WHERE id = $1 AND organization_id = $2`,
                [retRow.transaction_id, orgId],
              );
              const origRow = origTxnRows[0] as { register_session_id: string | null; created_at: string } | undefined;
              const origSessionId = origRow?.register_session_id ?? null;
              const origCreatedAt = origRow?.created_at ? new Date(origRow.created_at).getTime() : 0;
              const openShiftOpenedAt = new Date(openShift.opened_at).getTime();
              const sameSession = !!origSessionId && origSessionId === openShift.register_session_id;
              const inShiftWindow = sameSession && origCreatedAt >= openShiftOpenedAt;
              const isCrossShift = !inShiftWindow;
              if (isCrossShift) {
                // Cross-shift: shift-close's cashSales aggregate won't
                // see the negative tender; record the outflow via
                // pay_in_outs so expectedCash reflects the physical
                // cash leaving the drawer.
                await client.query(
                  `INSERT INTO pay_in_outs (id, organization_id, shift_id, location_id, employee_id, direction, amount, reason, note, created_at)
                   VALUES (gen_random_uuid(), $1, $2, $3, $4, 'pay_out', $5, $6, $7, now())`,
                  [
                    orgId,
                    openShift.id,
                    retRow.location_id,
                    processed_by,
                    refundAmount,
                    'refund',
                    `Return ${id} (cross-shift cash refund)`,
                  ],
                );
              }
            }
          } else if (refundMethod === 'store_credit') {
            // Resolve customer: prefer the original transaction's
            // customer_id; fall back to first_name+last_name match on
            // the return row's customer_name. Same pattern as
            // /api/returns/process.
            const { rows: txnCustRows } = await client.query(
              `SELECT customer_id FROM transactions
                WHERE id = $1 AND organization_id = $2`,
              [retRow.transaction_id, orgId],
            );
            // R75-M: `AND is_active = true` — skip anonymized
            // customers (GDPR erasure). A late refund targeting
            // a [deleted] record would mutate erased PII and
            // create invisible liability (checkout filters
            // is_active on redeem).
            let custRows: Array<{ id: string; store_credit_balance: number | string }>;
            if (txnCustRows[0]?.customer_id) {
              const r = await client.query(
                `SELECT id, store_credit_balance FROM customers
                  WHERE id = $1 AND organization_id = $2 AND is_active = true LIMIT 1 FOR UPDATE`,
                [txnCustRows[0].customer_id, orgId],
              );
              custRows = r.rows;
            } else if (retRow.customer_name && retRow.customer_name.trim().length > 0) {
              const r = await client.query(
                `SELECT id, store_credit_balance FROM customers
                  WHERE first_name || ' ' || last_name = $1 AND organization_id = $2 AND is_active = true
                  LIMIT 1 FOR UPDATE`,
                [retRow.customer_name.trim(), orgId],
              );
              custRows = r.rows;
            } else {
              custRows = [];
            }
            if (custRows.length === 0) {
              await client.query('ROLLBACK');
              return NextResponse.json(
                { error: 'Store-credit refund requires a customer on the original transaction (or a matching customer name)' },
                { status: 400 },
              );
            }
            const customer = custRows[0];
            const newBalance = Number(
              ((Number(customer.store_credit_balance) || 0) + refundAmount).toFixed(2),
            );
            await client.query(
              `UPDATE customers SET store_credit_balance = $1, updated_at = NOW()
                WHERE id = $2 AND organization_id = $3`,
              [newBalance, customer.id, orgId],
            );
            await client.query(
              `INSERT INTO store_credit_ledger (id, organization_id, customer_id, transaction_type, amount, balance_after, employee_id, transaction_id, reason, created_at)
               VALUES ($1, $2, $3, 'refund', $4, $5, $6, $7, $8, now())`,
              [randomUUID(), orgId, customer.id, refundAmount, newBalance, processed_by, retRow.transaction_id, `Return: ${retRow.reason || 'other'}`],
            );
          } else {
            // R76-DB-H1: prior shape silently fell through to the
            // inventory-restock + status='completed' UPDATE below for
            // any refund_method that wasn't cash/card/original_tender/
            // store_credit — gift_card / credit_card / debit_card /
            // exchange / anything. The return row flipped to
            // 'completed' with merchandise restocked but ZERO
            // financial rows. Reject explicitly. Matches
            // /api/returns/process:670 guard.
            await client.query('ROLLBACK');
            return NextResponse.json(
              { error: `Unsupported refund_method: ${refundMethod}. Expected cash, card, original_tender, or store_credit.` },
              { status: 400 },
            );
          }

          // R28-C4 / R40-2 / R43-H3: reverse loyalty points using the
          // cumulative-share pattern so admin + register refunds don't
          // double-reverse. Wrapped in a SAVEPOINT so a query error
          // inside the loyalty block rolls back ONLY the loyalty work
          // — not the committed money movement above. Prior shape
          // relied on a try/catch around `await client.query`, but in
          // Postgres the entire transaction enters 'aborted' state on
          // any query error (SQLSTATE 25P02); subsequent queries (the
          // `UPDATE returns SET status = …` below) then throw "current
          // transaction is aborted", and the outer catch ROLLBACKs the
          // whole thing — silently undoing the refund despite the
          // comment's claim that "money movement is committed". The
          // SAVEPOINT/RELEASE/ROLLBACK TO SAVEPOINT dance genuinely
          // isolates the sub-block.
          await client.query('SAVEPOINT sp_loyalty');
          try {
            const { rows: origRows } = await client.query(
              `SELECT customer_id, points_earned, grand_total FROM transactions
                WHERE id = $1 AND organization_id = $2`,
              [retRow.transaction_id, orgId],
            );
            const origCustomerId = origRows[0]?.customer_id as string | null;
            const origPointsEarned = Number(origRows[0]?.points_earned ?? 0) || 0;
            const origGrandTotal = Number(origRows[0]?.grand_total ?? 0) || 0;
            if (origCustomerId && origPointsEarned > 0 && origGrandTotal > 0) {
              const { rows: priorAdminRows } = await client.query(
                `SELECT COALESCE(SUM(refund_amount), 0)::numeric AS admin_prior
                   FROM returns
                  WHERE organization_id = $1 AND transaction_id = $2
                    AND status IN ('pending', 'completed')
                    AND id <> $3`,
                [orgId, retRow.transaction_id, id],
              );
              const { rows: priorRegRows } = await client.query(
                `SELECT COALESCE(SUM(grand_total), 0)::numeric AS reg_prior
                   FROM transactions
                  WHERE organization_id = $1 AND status = 'completed'
                    AND cart_snapshot->>'originalTransactionId' = $2`,
                [orgId, retRow.transaction_id],
              );
              const adminPrior = Number(priorAdminRows[0]?.admin_prior ?? 0) || 0;
              const regPriorAbs = Math.abs(Number(priorRegRows[0]?.reg_prior ?? 0)) || 0;
              const priorRefundTotal = adminPrior + regPriorAbs;
              const priorShare = Math.min(1, Math.max(0, priorRefundTotal / origGrandTotal));
              const priorExpectedReverse = Math.round(origPointsEarned * priorShare);
              const newCumulative = priorRefundTotal + refundAmount;
              const newCumulativeShare = Math.min(1, Math.max(0, newCumulative / origGrandTotal));
              const newExpectedReverse = Math.round(origPointsEarned * newCumulativeShare);
              const pointsToReverse = Math.max(0, Math.min(
                origPointsEarned - priorExpectedReverse,
                newExpectedReverse - priorExpectedReverse,
              ));
              if (pointsToReverse > 0) {
                await client.query(
                  `UPDATE customers
                      SET loyalty_points = GREATEST(0, loyalty_points - $1), updated_at = NOW()
                    WHERE id = $2 AND organization_id = $3`,
                  [pointsToReverse, origCustomerId, orgId],
                );
              }

              // R83-SEC-H1 (HIGH): reverse denormalized total_spend +
              // visit_count on the PUT-approval path too. R82-DB-H1
              // added this to register/return-action.ts and
              // /api/returns/process but missed this third twin —
              // the admin-approval PUT. Parity matters because the
              // customer list view reads total_spend directly.
              const wasPriorFullyRefunded = priorRefundTotal >= origGrandTotal - 0.005;
              const isNowFullyRefunded = newCumulative >= origGrandTotal - 0.005;
              const visitCountDelta = !wasPriorFullyRefunded && isNowFullyRefunded ? 1 : 0;
              await client.query(
                `UPDATE customers
                    SET total_spend = GREATEST(0, total_spend - $1),
                        visit_count = GREATEST(0, visit_count - $2),
                        updated_at = NOW()
                  WHERE id = $3 AND organization_id = $4`,
                [refundAmount, visitCountDelta, origCustomerId, orgId],
              );
            }
            await client.query('RELEASE SAVEPOINT sp_loyalty');
          } catch (err) {
            await client.query('ROLLBACK TO SAVEPOINT sp_loyalty').catch(() => {});
            console.error('[api/returns PUT] loyalty reversal failed:', safeErr(err));
          }
        }

        // R43-H5: audit the state transition inside the same
        // transaction. Prior shape wrote no audit row for the status
        // flip, so an owner flipping pending→completed (dispensing
        // money) left no discrete audit record beyond the returns
        // row itself. If the owner's account is compromised, the
        // attacker can drain store_credit or issue cash pay_outs
        // without a standalone audit trail.
        await client.query(
          `INSERT INTO audit_events (id, organization_id, location_id, actor_employee_id, entity_type, entity_id, event_kind, payload, created_at)
           VALUES ($1, $2, $3, $4, 'return', $5, 'return_completed', $6, now())`,
          [
            randomUUID(), orgId, retRow.location_id, processed_by, id,
            JSON.stringify({
              transaction_id: retRow.transaction_id,
              refund_method: retRow.refund_method,
              refund_amount: Number(retRow.refund_amount),
            }),
          ],
        );
      }

      // R27-C10: explicit org filter on the status UPDATE.
      // R78-DB-H2: status predicate as belt-and-braces so a
      // future code path that acquires the FOR NO KEY UPDATE row
      // lock in different order can't sneak past the allowedByFrom
      // table check above. 409 if the transition races.
      const { rows } = await client.query(
        `UPDATE returns SET status = $1, processed_by = $2, updated_at = NOW()
         WHERE id = $3 AND organization_id = $4 AND status = $5 RETURNING *`,
        [status, processed_by || null, id, orgId, retRow.status],
      );
      if (rows.length === 0) {
        await client.query("ROLLBACK");
        return NextResponse.json(
          { error: 'Return status changed concurrently. Retry.' },
          { status: 409 },
        );
      }
      await client.query("COMMIT");
      await invalidateInventoryCache(orgId);
      return NextResponse.json({ return: rows[0] }, { status: 200 });
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  } catch (error) {
    console.error('Returns PUT error:', safeErr(error));
    return NextResponse.json({ error: 'Failed to update return' }, { status: 500 });
  }
});
