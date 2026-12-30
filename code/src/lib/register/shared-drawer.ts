/**
 * Shared cash drawer: one drawer stays open while cashiers swap on a register.
 *
 * A drawer IS an open `shifts` row plus the `register_sessions` row it was
 * opened on. Every money query in the app (Z report, ledger, voids, offline
 * replay) finds a drawer's sales through that register session id, so when the
 * next cashier signs in we keep the drawer's register session and move the new
 * sign-in onto it, rather than moving the drawer onto the new session. That
 * way expected cash still includes everyone's sales. Who rang each sale is
 * recorded on the sale itself (`transactions.employee_id`) and never changes.
 *
 * This is the same hand-over `register_quick_switch` does for a PIN switch.
 *
 * `joinDrawerCore` runs on a caller-supplied orgTx client and never commits.
 */

type QueryResult = { rows: Record<string, unknown>[]; rowCount?: number | null };
export type Queryable = { query: (sql: string, params?: unknown[]) => Promise<QueryResult> };

export interface OpenDrawer {
  shiftId: string;
  openedAt: string;
  openingFloat: number;
  /** The last person the drawer was signed over to. */
  employeeName: string | null;
  /** Opened on this same register (matching device id). */
  onThisRegister: boolean;
}

/** A drawer open this long was almost certainly missed at closing time. */
export const DRAWER_FORGOTTEN_HOURS = 18;

// A drawer is in use when someone is still signed in on its register session.
// 8 hours matches the stale guard in resolve_register_session.
export const IN_USE_SQL = `(rs.status = 'active' AND EXISTS (
  SELECT 1 FROM sessions a
   WHERE a.id = rs.auth_session_id
     AND a.expires_at > now()
     AND (a.last_seen_at IS NULL OR a.last_seen_at > now() - interval '8 hours')
))`;

/**
 * Open drawers at this store that the signed-in cashier could take over. A
 * drawer somebody is signed in on at another register is left out.
 */
export async function listAvailableDrawers(
  db: Queryable,
  p: { organizationId: string; locationId: string; registerSessionId: string; deviceId?: string | null },
): Promise<OpenDrawer[]> {
  const { rows } = await db.query(
    `SELECT s.id, s.opened_at, s.opening_float, e.display_name,
            COALESCE(rs.id = $3::uuid OR rs.device_id = $4::text, false) AS on_this_register
       FROM shifts s
       LEFT JOIN register_sessions rs ON rs.id = s.register_session_id AND rs.organization_id = $1
       LEFT JOIN employees e ON e.id = s.employee_id AND e.organization_id = $1
      WHERE s.organization_id = $1 AND s.location_id = $2 AND s.status = 'open'
        AND (rs.id IS NULL OR rs.id = $3::uuid OR NOT ${IN_USE_SQL})
      ORDER BY on_this_register DESC, s.opened_at DESC
      LIMIT 10`,
    [p.organizationId, p.locationId, p.registerSessionId, p.deviceId ?? null],
  );
  return rows.map((r) => ({
    shiftId: String(r.id),
    openedAt: new Date(r.opened_at as string).toISOString(),
    openingFloat: Number(r.opening_float) || 0,
    employeeName: (r.display_name as string | null) ?? null,
    onThisRegister: Boolean(r.on_this_register),
  }));
}

export type JoinDrawerResult =
  | { ok: true; registerSessionId: string }
  | { ok: false; error: string };

export async function joinDrawerCore(
  client: Queryable,
  p: {
    organizationId: string;
    locationId: string;
    employeeId: string;
    authSessionId: string;
    /** The register session this sign-in just created. */
    registerSessionId: string;
    deviceId?: string | null;
    shiftId: string;
  },
): Promise<JoinDrawerResult> {
  // Shift first, then register sessions: the same order the close uses.
  const { rows: shiftRows } = await client.query(
    `SELECT register_session_id FROM shifts
      WHERE id = $1 AND organization_id = $2 AND location_id = $3 AND status = 'open'
      FOR UPDATE`,
    [p.shiftId, p.organizationId, p.locationId],
  );
  if (shiftRows.length === 0) {
    return { ok: false, error: "That drawer has already been closed." };
  }

  const { rows: mine } = await client.query(
    `SELECT rs.id, s.status AS shift_status
       FROM register_sessions rs
       LEFT JOIN shifts s ON s.id = rs.active_shift_id AND s.organization_id = $2
      WHERE rs.id = $1 AND rs.organization_id = $2 AND rs.auth_session_id = $3 AND rs.status = 'active'
      FOR UPDATE OF rs`,
    [p.registerSessionId, p.organizationId, p.authSessionId],
  );
  if (mine.length === 0) {
    return { ok: false, error: "Your sign-in has ended. Please sign in again." };
  }
  if (mine[0].shift_status === "open") {
    return { ok: false, error: "This register already has an open drawer." };
  }

  const drawerSessionId = (shiftRows[0].register_session_id as string | null) ?? null;

  if (drawerSessionId === null) {
    // Opened in the back office before anyone signed in on a register.
    await client.query(
      `UPDATE shifts SET register_session_id = $1, updated_at = now() WHERE id = $2 AND organization_id = $3`,
      [p.registerSessionId, p.shiftId, p.organizationId],
    );
  } else if (drawerSessionId !== p.registerSessionId) {
    const { rows: drawer } = await client.query(
      `SELECT ${IN_USE_SQL} AS in_use FROM register_sessions rs
        WHERE rs.id = $1 AND rs.organization_id = $2 FOR UPDATE OF rs`,
      [drawerSessionId, p.organizationId],
    );
    if (drawer.length === 0) return { ok: false, error: "That drawer could not be found." };
    if (drawer[0].in_use) {
      return { ok: false, error: "Someone is still signed in on that drawer at another register." };
    }
    await client.query(
      `UPDATE register_sessions
          SET status = 'ended', ended_at = now(), active_shift_id = NULL, updated_at = now()
        WHERE id = $1 AND organization_id = $2`,
      [p.registerSessionId, p.organizationId],
    );
    // A manager approval given to the last cashier must not carry over.
    // check-pool-org-filter: scoped-by-register-session-id-locked-above
    await client.query(
      `UPDATE register_session_exceptions SET expires_at = now()
        WHERE register_session_id = $1 AND status = 'pending'`,
      [drawerSessionId],
    );
  }

  const registerSessionId = drawerSessionId ?? p.registerSessionId;
  await client.query(
    `UPDATE register_sessions
        SET status = 'active', ended_at = NULL, auth_session_id = $1, employee_id = $2,
            device_id = $3, active_shift_id = $4, updated_at = now()
      WHERE id = $5 AND organization_id = $6`,
    [p.authSessionId, p.employeeId, p.deviceId ?? null, p.shiftId, registerSessionId, p.organizationId],
  );
  // Put the drawer in the new cashier's name, which frees the last one to open
  // another drawer. One name can hold only one open drawer (migration 043), so
  // leave it as it is when the new cashier already holds one elsewhere.
  await client.query(
    `UPDATE shifts s SET employee_id = $1, updated_at = now()
      WHERE s.id = $2 AND s.organization_id = $3
        AND NOT EXISTS (
          SELECT 1 FROM shifts o
           WHERE o.organization_id = $3 AND o.employee_id = $1 AND o.status = 'open' AND o.id <> s.id
        )`,
    [p.employeeId, p.shiftId, p.organizationId],
  );
  await client.query(
    `INSERT INTO audit_events
       (id, organization_id, location_id, actor_employee_id, entity_type, entity_id, event_kind, payload, created_at)
     VALUES (gen_random_uuid(), $1, $2, $3, 'shift', $4, 'drawer_joined', $5::jsonb, now())`,
    [
      p.organizationId, p.locationId, p.employeeId, p.shiftId,
      JSON.stringify({ shift_id: p.shiftId, register_session_id: registerSessionId }),
    ],
  );
  return { ok: true, registerSessionId };
}
