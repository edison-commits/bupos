/**
 * Closing the drawer a person left behind when they sign in again.
 *
 * One name can hold only one open drawer (migration 043), so a drawer left open
 * on another register, or on an earlier day, stops that person from starting a
 * new one. Signing in already ends their sign-in everywhere else, so by now a
 * drawer in their name is unattended unless somebody else is signed in on it.
 *
 * Nobody counts the cash here, so the count and the difference stay empty: a
 * $0.00 difference would hide a shortage. Expected cash is saved, so that the
 * drawer can still be checked by hand.
 *
 * Runs on a caller-supplied orgTx client and never commits.
 */
import { DRAWER_FORGOTTEN_HOURS, IN_USE_SQL, type Queryable } from "./shared-drawer";

export interface ClosedDrawer {
  shiftId: string;
  expectedCash: number;
}

export async function closeLeftoverDrawer(
  client: Queryable,
  p: {
    organizationId: string;
    /** Where the person is signing in now. */
    locationId: string;
    employeeId: string;
    deviceId?: string | null;
  },
): Promise<ClosedDrawer | null> {
  const { rows: found } = await client.query(
    `SELECT id FROM shifts WHERE organization_id = $1 AND employee_id = $2 AND status = 'open' LIMIT 1`,
    [p.organizationId, p.employeeId],
  );
  if (found.length === 0) return null;
  const shiftId = String(found[0].id);

  // The same locks, in the same order, as every other way to close a drawer.
  await client.query(
    `SELECT pg_advisory_xact_lock((('x' || substr(md5($1), 1, 16))::bit(64)::bigint))`,
    [`shift-close:${shiftId}`],
  );
  const { rows: shiftRows } = await client.query(
    `SELECT location_id, register_session_id,
            opened_at < now() - make_interval(hours => $4) AS forgotten
       FROM shifts
      WHERE id = $1 AND organization_id = $2 AND employee_id = $3 AND status = 'open'
      FOR UPDATE`,
    [shiftId, p.organizationId, p.employeeId, DRAWER_FORGOTTEN_HOURS],
  );
  const shift = shiftRows[0];
  if (!shift) return null; // Closed, or handed to someone else, in the meantime.

  const drawerSessionId = (shift.register_session_id as string | null) ?? null;
  let onThisRegister = false;
  if (drawerSessionId) {
    const { rows } = await client.query(
      `SELECT rs.device_id, ${IN_USE_SQL} AS in_use FROM register_sessions rs
        WHERE rs.id = $1 AND rs.organization_id = $2 FOR UPDATE OF rs`,
      [drawerSessionId, p.organizationId],
    );
    if (rows[0]?.in_use) return null;
    onThisRegister = Boolean(p.deviceId) && rows[0]?.device_id === p.deviceId;
  }

  if (!shift.forgotten) {
    // Their own drawer from today on this register: they carry on with it.
    if (onThisRegister) return null;
    // Without a device id we can't tell whether it is this register.
    if (!p.deviceId) return null;
    // Opened for them in the back office and waiting to be picked up here.
    if (!drawerSessionId && shift.location_id === p.locationId) return null;
  }

  const { buildZReport } = await import("@/app/api/shift-close/route");
  const { expectedCash } = await buildZReport(p.organizationId, shiftId, client);

  await client.query(
    `UPDATE shifts
        SET status = 'closed', closed_at = now(), closing_expected_cash = $1,
            closing_declared_cash = NULL, closing_variance = NULL, closed_note = $2, updated_at = now()
      WHERE id = $3 AND organization_id = $4 AND status = 'open'`,
    [
      expectedCash,
      "Closed automatically when its cashier signed in again. The cash was NOT counted.",
      shiftId, p.organizationId,
    ],
  );
  if (drawerSessionId) {
    await client.query(
      `UPDATE register_sessions
          SET status = 'ended', ended_at = COALESCE(ended_at, now()), active_shift_id = NULL, updated_at = now()
        WHERE id = $1 AND organization_id = $2`,
      [drawerSessionId, p.organizationId],
    );
  }
  await client.query(
    `INSERT INTO audit_events
       (id, organization_id, location_id, actor_employee_id, entity_type, entity_id, event_kind, payload, created_at)
     VALUES (gen_random_uuid(), $1, $2, $3, 'shift', $4, 'shift_auto_closed', $5::jsonb, now())`,
    [
      p.organizationId, shift.location_id, p.employeeId, shiftId,
      JSON.stringify({
        register_session_id: drawerSessionId,
        auto_closed: "true",
        reason: "signed_in_again",
        unreconciled: "true",
        expected_cash: expectedCash.toFixed(2),
      }),
    ],
  );
  return { shiftId, expectedCash };
}
