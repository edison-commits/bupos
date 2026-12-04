import { NextResponse } from 'next/server';
import { orgTx } from '@/lib/supabase-rest';
import { withDualAuth } from '@/lib/api/with-auth';
import { checkRateLimit } from '@/lib/auth/rate-limit';
import { validateBody, returnProcessSchema } from '@/lib/validation/schemas';
// R95-MED: returns/process mutates inventory_levels (restock),
// transaction_tenders (refund rows), and pay_in_outs (cross-shift
// cash). All three are in readStore. invalidateInventoryCache
// cascades to invalidateStoreCache per R94, so one call covers
// both concerns (and matches the pattern in /api/returns PUT).
import { invalidateInventoryCache } from '@/lib/cache/inventory-cache';

import { safeErr } from "@/lib/logging/safe-err";
// OFF-2 (t_c83bcb8d): shared return-commit core (see module doc).
import { commitReturn } from "@/lib/returns/commit-return";

interface ReturnLineItem {
  product_id: string;
  product_name: string;
  sku: string;
  quantity: number;
  unit_price: number;
}

interface _ProcessReturnRequest {
  transaction_id: string;
  customer_name: string | null;
  reason: string;
  notes: string;
  refund_method: 'original_tender' | 'store_credit' | 'cash';
  items: ReturnLineItem[];
  refund_amount: number;
  processed_by?: string;
}

/**
 * POST /api/returns/process
 *
 * Process a return from an original transaction:
 * 1. Create a return record
 * 2. Create return line items
 * 3. If restocking, adjust inventory
 * 4. Record refund tender/transaction
 */
export const POST = withDualAuth('register.open', async (request, ctx) => {
  const idempotencyKey = request.headers.get('Idempotency-Key');
  const { orgId, employee, registerSession: _registerSession, locationId } = ctx;
  const employeeId = employee.id;

  // SIM-AUDIT8: returns is a normal business operation, not a credential
  // endpoint — but this used checkRateLimit's DEFAULT config (3 attempts /
  // 5 min), which is explicitly tuned for 4-digit-PIN brute-force. That
  // throttled a cashier to 3 returns per 5 minutes (a busy post-holiday
  // returns desk trivially exceeds it). Calibrate for legitimate return
  // volume while still capping runaway/automated refund abuse (the
  // manager-threshold + step-up gates are the primary money controls).
  const rl = checkRateLimit(`returns:${employeeId}`, { maxAttempts: 20, windowMs: 300_000 });
  if (!rl.allowed) {
    return NextResponse.json({ error: 'Too many requests' }, { status: 429 });
  }

  const client = await orgTx(orgId);

  // Idempotency check: if key provided, look for an already-succeeded return.
  // MUST release the client on early return to prevent connection pool leak.
  if (idempotencyKey) {
    try {
      const existing = await client.query(
        `SELECT id, return_number, refund_amount FROM returns
         WHERE organization_id = $1 AND idempotency_key = $2
         LIMIT 1`,
        [orgId, idempotencyKey],
      );
      if (existing.rows.length > 0) {
        await client.query('ROLLBACK');
        const row = existing.rows[0];
        client.release();
        return NextResponse.json({
          return_id: row.id,
          return_number: row.return_number,
          refund_amount: Number(row.refund_amount),
          success: true,
          _idempotent: true,
        });
      }
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {});
      client.release();
      throw e;
    }
  }

  try {
    const raw = await request.json();
    const v = validateBody(returnProcessSchema, raw);
    if (!v.success) return NextResponse.json({ error: v.error }, { status: 400 });
    const {
      transaction_id,
      customer_name,
      reason,
      notes,
      refund_method,
      items,
      refund_amount: requestedRefundAmount,
    } = v.data;
    // SIM-AUDIT8: `refund_amount` becomes the AMOUNT ACTUALLY APPLIED. It
    // starts as the client's request (so the manager-threshold + step-up
    // gates below evaluate the client's claim — conservative), then is capped
    // at the server-computed refundable amount once that's known (see the
    // Math.min below). The cap can only REDUCE it, so the early gates remain
    // sound and the money moved never exceeds the server's own computation.
    const refund_amount = requestedRefundAmount;

    if (refund_amount < 0) {
      await client.query('ROLLBACK');
      return NextResponse.json(
        { error: `Refund amount cannot be negative: ${refund_amount}` },
        { status: 400 }
      );
    }

    // R38-A-F3: register-side `return-action.ts` enforces a
    // `returnWithoutManagerOver` threshold — refunds above it require
    // the cashier to be owner/manager. The admin `/api/returns/process`
    // sibling had NO such gate, so a cashier with `register.open` (via
    // dual-auth) could POST any `refund_amount` and drain the refund
    // without manager role. Mirror the register-side gate here.
    const { getRegisterConfig } = await import("@/lib/config/register-config");
    const returnCfg = await getRegisterConfig(orgId);
    const returnThreshold = returnCfg.approvalThresholds.returnWithoutManagerOver;
    const isManagerRole = employee.roleKey === 'owner' || employee.roleKey === 'manager';
    if (refund_amount >= returnThreshold && !isManagerRole) {
      await client.query('ROLLBACK');
      return NextResponse.json(
        { error: `Refund of ${refund_amount.toFixed(2)} exceeds ${returnThreshold.toFixed(2)} threshold. Manager must process.` },
        { status: 403 },
      );
    }

    // R33-H5: require step-up for cash refunds OR large refunds. A
    // stolen cashier cookie otherwise opens the drawer for up to
    // grand_total in cash on ANY completed transaction. R32-H10
    // gated the corresponding mint paths (store-credit, gift-card,
    // loyalty) with step-up; the cash-out counterpart went un-
    // gated. `original_tender` + `cash` both open the drawer when
    // the original sale was cash-tendered, so both paths need the
    // gate. `store_credit` refunds don't need step-up because the
    // store credit balance already requires the customer to redeem
    // via a future sale (which is itself gated).
    const CASH_REFUND_STEP_UP_THRESHOLD = 100;
    const needsStepUp =
      refund_method === 'cash' ||
      refund_method === 'original_tender' ||
      refund_amount > CASH_REFUND_STEP_UP_THRESHOLD;
    if (needsStepUp) {
      const { requireStepUp } = await import('@/lib/auth/step-up');
      const stepUp = await requireStepUp({
        actorId: employeeId,
        orgId,
        actorPassword: (raw as { actorPassword?: string }).actorPassword,
        bucketKey: 'returns-process-stepup',
      });
      if (!stepUp.ok) {
        await client.query('ROLLBACK');
        return NextResponse.json({ error: stepUp.error }, { status: stepUp.status });
      }
    }
    // OFF-2 (t_c83bcb8d): the commit body (advisory lock through audit
    // insert) now lives in src/lib/returns/commit-return.ts — extracted
    // verbatim so the offline replay branch in /api/offline-sync commits
    // returns through the SAME money-path code (ADR-0003: single replay
    // authority, identical books). Gates above (rate limit, manager role,
    // step-up, idempotency pre-check) remain session-shaped and route-local;
    // the core owns tx-internal revalidation and the caller commits on ok.
    const commit = await commitReturn(client, {
      orgId,
      actor: { employeeId, roleKey: employee.roleKey, locationIds: employee.locationIds ?? [] },
      // dual-auth register ctx types locationId optional; the register lane always resolves it (historical behavior passed it straight through).
      actorLocationId: locationId ?? "",
      transactionId: transaction_id,
      items,
      refundMethod: refund_method,
      requestedRefundAmount,
      customerName: customer_name,
      reason,
      notes,
      idempotencyKey,
    });
    if (!commit.ok) {
      return NextResponse.json({ error: commit.error }, { status: commit.status });
    }
    if (commit.idempotentRepeat) {
      // The core's idempotent-repeat exit rolled back already; the
      // pre-existing winner is returned verbatim (same shape as the
      // pre-check fast path at the top of this handler).
      return NextResponse.json({
        return_id: commit.returnId,
        return_number: commit.returnNumber,
        refund_amount: commit.refundAmount,
        success: true,
        _idempotent: true,
      });
    }
    await client.query('COMMIT');
    // AUDIT9: await — this file has NO synchronous invalidateStoreCache
    // backstop, so a fire-and-forget cascade is cancelled on a cold isolate
    // (response returns during the getCloudflareContext import gap) -> up to
    // 30s of stale admin on_hand/refund data after every processed return.
    await invalidateInventoryCache(orgId);
    return NextResponse.json({
      return_id: commit.returnId,
      return_number: commit.returnNumber,
      refund_amount: commit.refundAmount,
      success: true,
    });
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('POST /api/returns/process error:', safeErr(error));
    return NextResponse.json(
      { error: 'Failed to process return' },
      { status: 500 }
    );
  } finally {
    client.release();
  }
});
