/**
 * Shared cash drawer, against real Postgres: a drawer stays open while cashiers
 * swap, and its expected cash covers everyone who rang on it.
 *
 * Each test runs in one transaction that rolls back.
 */
import { afterAll, beforeAll, beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { Pool, type PoolClient } from "pg";
import { closeLeftoverDrawer } from "@/lib/register/leftover-drawer";
import { joinDrawerCore, listAvailableDrawers } from "@/lib/register/shared-drawer";

vi.mock("server-only", () => ({}));

const DATABASE_URL =
  process.env.DATABASE_URL ?? "postgresql://postgres:postgres@localhost:54329/bupos_test";

const org = randomUUID();
const otherOrg = randomUUID();
const store = randomUUID();
const otherStore = randomUUID();
const ana = randomUUID();
const ben = randomUUID();

let pool: Pool;
let db: PoolClient;

beforeAll(() => {
  pool = new Pool({ connectionString: DATABASE_URL, max: 1 });
});
afterAll(() => pool.end());

beforeEach(async () => {
  db = await pool.connect();
  await db.query("BEGIN");
  for (const id of [org, otherOrg]) {
    await db.query(
      `INSERT INTO organizations (id, name, slug, legal_name, timezone, currency_code, plan, is_active)
       VALUES ($1, 'Drawer', $2, 'Drawer', 'UTC', 'USD', 'free', true)`,
      [id, `drawer-${id}`],
    );
  }
  for (const id of [store, otherStore]) {
    await db.query(
      `INSERT INTO locations (id, organization_id, name, code, address1, city, region, postal_code, tax_rate, is_active)
       VALUES ($1, $2, 'Store', $3, '1 St', 'LA', 'CA', '90001', 0, true)`,
      [id, org, id.slice(0, 8)],
    );
  }
  for (const id of [ana, ben]) {
    await db.query(
      `INSERT INTO employees (id, organization_id, role_key, first_name, last_name, display_name, email, pin_hint, is_active, location_ids)
       VALUES ($1, $2, 'cashier', 'A', 'B', $3, $4, '', true, ARRAY[$5]::uuid[])`,
      [id, org, id === ana ? "Ana" : "Ben", `${id}@bupos.test`, store],
    );
  }
});
afterEach(async () => {
  await db.query("ROLLBACK");
  db.release();
});

/** Sign someone in on a device, the way the register does. */
async function signIn(employeeId: string, deviceId: string, locationId = store) {
  const authSessionId = randomUUID();
  const registerSessionId = randomUUID();
  await db.query(
    `INSERT INTO sessions (id, organization_id, employee_id, location_id, scope, expires_at, last_seen_at)
     VALUES ($1, $2, $3, $4, 'register', now() + interval '8 hours', now())`,
    [authSessionId, org, employeeId, locationId],
  );
  await db.query(
    `INSERT INTO register_sessions (id, organization_id, auth_session_id, employee_id, location_id, device_id, status, started_at)
     VALUES ($1, $2, $3, $4, $5, $6, 'active', now())`,
    [registerSessionId, org, authSessionId, employeeId, locationId, deviceId],
  );
  return { organizationId: org, locationId, employeeId, authSessionId, registerSessionId, deviceId };
}
type SignIn = Awaited<ReturnType<typeof signIn>>;

async function signOut(s: SignIn) {
  await db.query(`DELETE FROM sessions WHERE id = $1`, [s.authSessionId]);
  await db.query(`UPDATE register_sessions SET status = 'ended', ended_at = now() WHERE id = $1`, [s.registerSessionId]);
}

async function openDrawer(s: SignIn) {
  const id = randomUUID();
  await db.query(
    `INSERT INTO shifts (id, organization_id, location_id, employee_id, register_session_id, status, opened_at, opening_float)
     VALUES ($1, $2, $3, $4, $5, 'open', now(), 100)`,
    [id, org, s.locationId, s.employeeId, s.registerSessionId],
  );
  await db.query(`UPDATE register_sessions SET active_shift_id = $1 WHERE id = $2`, [id, s.registerSessionId]);
  return id;
}

describe("shared cash drawer", () => {
  it("hands an open drawer to the next cashier on the same register", async () => {
    const first = await signIn(ana, "till-1");
    const shiftId = await openDrawer(first);
    await signOut(first);

    const second = await signIn(ben, "till-1");
    const [drawer] = await listAvailableDrawers(db, second);
    expect(drawer).toMatchObject({ shiftId, openingFloat: 100, employeeName: "Ana", onThisRegister: true });

    const joined = await joinDrawerCore(db, { ...second, shiftId });
    // The drawer keeps the register session its sales are recorded against.
    expect(joined).toEqual({ ok: true, registerSessionId: first.registerSessionId });

    const { rows } = await db.query(
      `SELECT rs.id, rs.status, rs.auth_session_id, rs.active_shift_id, s.employee_id, s.status AS shift_status
         FROM shifts s JOIN register_sessions rs ON rs.id = s.register_session_id WHERE s.id = $1`,
      [shiftId],
    );
    expect(rows[0]).toEqual({
      id: first.registerSessionId, status: "active", auth_session_id: second.authSessionId,
      active_shift_id: shiftId, employee_id: ben, shift_status: "open",
    });
    // Only one live register session answers for the new sign-in.
    const live = await db.query(
      `SELECT id FROM register_sessions WHERE auth_session_id = $1 AND status = 'active'`,
      [second.authSessionId],
    );
    expect(live.rows).toEqual([{ id: first.registerSessionId }]);
  });

  it("leaves a drawer alone while someone is signed in on it at another register", async () => {
    const shiftId = await openDrawer(await signIn(ana, "till-1"));
    const second = await signIn(ben, "till-2");
    expect(await listAvailableDrawers(db, second)).toEqual([]);
    expect(await joinDrawerCore(db, { ...second, shiftId })).toMatchObject({ ok: false });
  });

  it("offers a drawer whose cashier signed out to another register at the store", async () => {
    const first = await signIn(ana, "till-1");
    const shiftId = await openDrawer(first);
    await signOut(first);
    const second = await signIn(ben, "till-2");
    expect(await listAvailableDrawers(db, second)).toMatchObject([{ shiftId, onThisRegister: false }]);
    expect(await joinDrawerCore(db, { ...second, shiftId })).toMatchObject({ ok: true });
  });

  it("refuses a drawer from another store, another business, or one already closed", async () => {
    const first = await signIn(ana, "till-1");
    const shiftId = await openDrawer(first);
    await signOut(first);

    const elsewhere = await signIn(ben, "till-1", otherStore);
    expect(await listAvailableDrawers(db, elsewhere)).toEqual([]);
    expect(await joinDrawerCore(db, { ...elsewhere, shiftId })).toMatchObject({ ok: false });
    expect(await joinDrawerCore(db, { ...elsewhere, organizationId: otherOrg, locationId: store, shiftId })).toMatchObject({ ok: false });

    const second = await signIn(ben, "till-1");
    await db.query(`UPDATE shifts SET status = 'closed', closed_at = now() WHERE id = $1`, [shiftId]);
    expect(await joinDrawerCore(db, { ...second, shiftId })).toMatchObject({ ok: false });
  });

  it("will not swap a register that already has an open drawer onto another one", async () => {
    const first = await signIn(ana, "till-1");
    const shiftId = await openDrawer(first);
    await signOut(first);
    const second = await signIn(ben, "till-2");
    await openDrawer(second);
    expect(await joinDrawerCore(db, { ...second, shiftId })).toMatchObject({ ok: false });
  });

  it("does not pass a manager's approval on to the next cashier", async () => {
    const first = await signIn(ana, "till-1");
    const shiftId = await openDrawer(first);
    const approvalId = randomUUID();
    await db.query(
      `INSERT INTO register_session_exceptions (id, register_session_id, exception_code, status, expires_at)
       VALUES ($1, $2, 'cash_payout', 'pending', now() + interval '5 minutes')`,
      [approvalId, first.registerSessionId],
    );
    await signOut(first);
    await joinDrawerCore(db, { ...(await signIn(ben, "till-1")), shiftId });
    const { rows } = await db.query(
      `SELECT expires_at <= now() AS expired FROM register_session_exceptions WHERE id = $1`, [approvalId],
    );
    expect(rows[0].expired).toBe(true);
  });
});

describe("closing the drawer someone left behind", () => {
  /** What the register does: signing in ends that person's sign-in everywhere else. */
  async function signInAgain(previous: SignIn, deviceId: string, locationId = store) {
    await signOut(previous);
    return signIn(previous.employeeId, deviceId, locationId);
  }
  async function shiftRow(id: string) {
    const { rows } = await db.query(
      `SELECT status, closing_expected_cash::float AS expected, closing_declared_cash AS counted,
              closing_variance AS variance, closed_note FROM shifts WHERE id = $1`,
      [id],
    );
    return rows[0];
  }
  const age = (id: string, hours: number) =>
    db.query(`UPDATE shifts SET opened_at = now() - make_interval(hours => $2) WHERE id = $1`, [id, hours]);

  it("closes a drawer left on another register, with the expected cash but no count", async () => {
    const first = await signIn(ana, "till-1");
    const shiftId = await openDrawer(first);
    await db.query(
      `INSERT INTO pay_in_outs (id, organization_id, shift_id, location_id, employee_id, direction, amount, reason)
       VALUES (gen_random_uuid(), $1, $2, $3, $4, 'pay_in', 25, 'Change')`,
      [org, shiftId, store, ana],
    );
    const second = await signInAgain(first, "till-2");
    expect(await closeLeftoverDrawer(db, second)).toEqual({ shiftId, expectedCash: 125 });

    expect(await shiftRow(shiftId)).toMatchObject({
      status: "closed", expected: 125, counted: null, variance: null,
      closed_note: expect.stringContaining("NOT counted"),
    });
    const audit = await db.query(
      `SELECT payload FROM audit_events WHERE entity_id = $1 AND event_kind = 'shift_auto_closed'`, [shiftId],
    );
    expect(audit.rows).toHaveLength(1);
    expect(audit.rows[0].payload).toMatchObject({ reason: "signed_in_again", expected_cash: "125.00" });
    // Their name is free again. Before, this broke the one-drawer-per-person rule.
    await openDrawer(second);
  });

  it("closes one left at another store", async () => {
    const first = await signIn(ana, "till-1", otherStore);
    const shiftId = await openDrawer(first);
    expect(await closeLeftoverDrawer(db, await signInAgain(first, "till-2"))).toMatchObject({ shiftId });
  });

  it("carries on with today's drawer on the same register, but closes an old one", async () => {
    const first = await signIn(ana, "till-1");
    const shiftId = await openDrawer(first);
    const second = await signInAgain(first, "till-1");
    expect(await closeLeftoverDrawer(db, second)).toBeNull();
    expect(await listAvailableDrawers(db, second)).toMatchObject([{ shiftId, onThisRegister: true }]);

    await age(shiftId, 20);
    expect(await closeLeftoverDrawer(db, second)).toMatchObject({ shiftId });
    expect(await listAvailableDrawers(db, second)).toEqual([]);
  });

  it("never closes a drawer another cashier is signed in on, however old", async () => {
    const first = await signIn(ana, "till-1");
    const shiftId = await openDrawer(first);
    await age(shiftId, 20);
    await signOut(first);
    // Ben is on the drawer, which is still in Ana's name.
    const other = await signIn(ben, "till-1");
    await db.query(
      `UPDATE register_sessions SET status = 'active', auth_session_id = $1, employee_id = $2 WHERE id = $3`,
      [other.authSessionId, ben, first.registerSessionId],
    );
    expect(await closeLeftoverDrawer(db, await signIn(ana, "till-2"))).toBeNull();
    expect(await shiftRow(shiftId)).toMatchObject({ status: "open" });
  });

  it("leaves other people's drawers alone", async () => {
    const first = await signIn(ana, "till-1");
    const shiftId = await openDrawer(first);
    await age(shiftId, 20);
    await signOut(first);
    expect(await closeLeftoverDrawer(db, await signIn(ben, "till-2"))).toBeNull();
    expect(await shiftRow(shiftId)).toMatchObject({ status: "open" });
  });

  it("keeps a drawer that was opened for them in the back office", async () => {
    const shiftId = randomUUID();
    await db.query(
      `INSERT INTO shifts (id, organization_id, location_id, employee_id, status, opened_at, opening_float)
       VALUES ($1, $2, $3, $4, 'open', now(), 100)`,
      [shiftId, org, store, ana],
    );
    const s = await signIn(ana, "till-1");
    expect(await closeLeftoverDrawer(db, s)).toBeNull();
    await age(shiftId, 20);
    expect(await closeLeftoverDrawer(db, s)).toMatchObject({ shiftId });
  });

  it("does not guess when the register is unknown", async () => {
    const first = await signIn(ana, "till-1");
    await openDrawer(first);
    await signInAgain(first, "till-2");
    expect(await closeLeftoverDrawer(db, { ...first, deviceId: undefined })).toBeNull();
  });
});
