/**
 * WEB-8 (t_ab10a320) G3 — cash desk ledger cores (server side).
 *
 * WPF parity (`Shifts.cs` RecordNoSale + the cash_movements trio, receipt
 * `feat-void-cash-events.md` invariants 20–28 / 52–57):
 *
 *   - `recordNoSaleCore` — the drawer opened, no money moved: an amount-less
 *     `shift_no_sales` row + the `shift_no_sale` audit event, in-tx.
 *   - `recordDrawerDropCore` — the third drawer movement, the `drop` (cash to
 *     the safe mid-shift; distinct from a pay-out to a person) as a
 *     `pay_in_outs` direction `drop` row + `cash_drop` audit event, in-tx.
 *     Approval-gated exactly like a pay-out (ADR-0001 §5.1): manager/owner act
 *     on their own permission; a cashier burns a `cash_payout` approval whose
 *     bound amount covers the drop (R38-A-F2) — same bucket, same rule the
 *     cash-drawer route uses for pay-in/pay-out.
 *
 * Both cores run on a caller-supplied orgTx client and never commit.
 * Zero client-trusted amounts: the amount is validated server-side; approvals
 * are consumed by guarded UPDATE, never trusted present.
 */

type QueryResult = { rows: Record<string, unknown>[]; rowCount?: number | null };

export interface CashDeskActor {
  employeeId: string;
  roleKey: string;
}

export type CashDeskResult = { ok: true; id: string } | { ok: false; error: string };

export async function recordNoSaleCore(
  client: { query: (sql: string, params?: unknown[]) => Promise<QueryResult> },
  p: {
    organizationId: string;
    actorEmployeeId: string;
    shiftId: string;
    locationId: string;
    reason?: string | null;
  },
): Promise<CashDeskResult> {
  const shift = await client.query(
    `SELECT status FROM shifts WHERE id = $1 AND organization_id = $2`,
    [p.shiftId, p.organizationId],
  );
  if (shift.rows.length === 0 || shift.rows[0].status !== "open") {
    return { ok: false, error: "Shift not found or not open." };
  }
  const ins = await client.query(
    `INSERT INTO shift_no_sales (id, organization_id, location_id, shift_id, employee_id, reason)
     VALUES (md5(random()::text)::uuid, $1, $2, $3, $4, $5)
     RETURNING id`,
    [p.organizationId, p.locationId, p.shiftId, p.actorEmployeeId, p.reason ?? null],
  );
  const id = ins.rows[0].id as string;
  await client.query(
    `INSERT INTO audit_events
       (id, organization_id, location_id, actor_employee_id, entity_type, entity_id, event_kind, payload, created_at)
     VALUES (md5(random()::text)::uuid, $1, $2, $3, 'shift', $4, 'shift_no_sale', $5::jsonb, now())`,
    [
      p.organizationId, p.locationId, p.actorEmployeeId, p.shiftId,
      JSON.stringify({ shift_id: p.shiftId, no_sale_id: id, reason: p.reason ?? null }),
    ],
  );
  return { ok: true, id };
}

export async function recordDrawerDropCore(
  client: { query: (sql: string, params?: unknown[]) => Promise<QueryResult> },
  p: {
    organizationId: string;
    actor: CashDeskActor;
    registerSessionId?: string | null;
    shiftId: string;
    locationId: string;
    amount: number;
    reason: string;
    note?: string | null;
    /** Pending cash_payout approval id — required for non-manager actors. */
    approvalExceptionId?: string | null;
  },
): Promise<CashDeskResult> {
  const amount = Number(p.amount);
  if (!Number.isFinite(amount) || amount <= 0) {
    return { ok: false, error: "Drop amount must be a positive number." };
  }
  if (!p.reason || !p.reason.trim()) {
    return { ok: false, error: "A drop reason is required." };
  }
  const shift = await client.query(
    `SELECT status FROM shifts WHERE id = $1 AND organization_id = $2`,
    [p.shiftId, p.organizationId],
  );
  if (shift.rows.length === 0 || shift.rows[0].status !== "open") {
    return { ok: false, error: "Shift not found or not open." };
  }

  // Approval gate (ADR-0001 §5.1): manager/owner by permission; cashier burns
  // a cash_payout approval bound to at least this amount.
  const isApprover = p.actor.roleKey === "manager" || p.actor.roleKey === "owner";
    if (!isApprover) {
    if (!p.approvalExceptionId) {
      return { ok: false, error: "Manager approval required for a drawer drop." };
    }
    const burned = await client.query(
      `UPDATE register_session_exceptions
          SET status = 'consumed'
        WHERE id = $1::uuid AND status = 'pending'
          AND ($2::uuid IS NULL OR register_session_id = $2::uuid)
          AND (expires_at IS NULL OR expires_at > now())
          AND exception_code = 'cash_payout'
          AND (approved_amount IS NULL OR approved_amount >= $3::numeric)
        RETURNING id`,
      [p.approvalExceptionId, p.registerSessionId ?? null, amount],
    );
    if ((burned.rowCount ?? 0) !== 1) {
      return {
        ok: false,
        error: "Manager approval is missing, consumed, expired, or below the drop amount.",
      };
    }
  }

  const ins = await client.query(
    `INSERT INTO pay_in_outs (id, shift_id, location_id, employee_id, direction, amount, reason, note, organization_id)
     VALUES (md5(random()::text)::uuid, $1, $2, $3, 'drop', $4, $5, $6, $7)
     RETURNING id`,
    [p.shiftId, p.locationId, p.actor.employeeId, amount, p.reason.trim(), p.note ?? null, p.organizationId],
  );
  const id = ins.rows[0].id as string;
  await client.query(
    `INSERT INTO audit_events
       (id, organization_id, location_id, actor_employee_id, entity_type, entity_id, event_kind, payload, created_at)
     VALUES (md5(random()::text)::uuid, $1, $2, $3, 'shift', $4, 'cash_drop', $5::jsonb, now())`,
    [
      p.organizationId, p.locationId, p.actor.employeeId, p.shiftId,
      JSON.stringify({
        amount: amount.toFixed(2),
        reason: p.reason.trim(),
        note: p.note ?? null,
        pay_in_out_id: id,
        shift_id: p.shiftId,
        actor_role: p.actor.roleKey,
      }),
    ],
  );
  return { ok: true, id };
}
