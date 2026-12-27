/**
 * Customers at the register, against real Postgres: adding one, and turning
 * sales tax off. Without a manager that must fail, and an approval must only
 * work once, for the customer it was given for, on the register it was given on.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Pool } from "pg";

process.env.USE_POSTGRES = "true";
process.env.DATABASE_URL ??= "postgresql://postgres:postgres@localhost:54329/bupos_test";

const org = randomUUID();
const otherOrg = randomUUID();
const store = randomUUID();
const cashier = randomUUID();
const manager = randomUUID();
const authSession = randomUUID();
const register = randomUUID();

const signedIn = { id: cashier, roleKey: "cashier" };
vi.mock("server-only", () => ({}));
vi.mock("@/lib/authz", () => ({
  requireRegisterPermission: async () => ({
    employee: { ...signedIn, organizationId: org, displayName: "Test" },
    location: { id: store },
    registerSession: { id: register },
  }),
}));

type Actions = typeof import("@/app/register/customer-actions");
let actions: Actions;
let pool: Pool;

beforeAll(async () => {
  pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
  for (const id of [org, otherOrg]) {
    await pool.query(
      `INSERT INTO organizations (id, name, slug, legal_name, timezone, currency_code)
       VALUES ($1, 'Customers', $2, 'Customers', 'UTC', 'USD')`,
      [id, `customers-${id}`],
    );
  }
  await pool.query(
    `INSERT INTO locations (id, organization_id, name, code, address1, city, region, postal_code, tax_rate)
     VALUES ($1, $2, 'Store', 'CU', '1 St', 'LA', 'CA', '90001', 0.1)`,
    [store, org],
  );
  for (const [id, role] of [[cashier, "cashier"], [manager, "manager"]]) {
    await pool.query(
      `INSERT INTO employees (id, organization_id, role_key, first_name, last_name, display_name, email, pin_hint, is_active, location_ids)
       VALUES ($1, $2, $3, 'A', 'B', 'A B', $4, '', true, ARRAY[$5]::uuid[])`,
      [id, org, role, `${id}@bupos.test`, store],
    );
  }
  await pool.query(
    `INSERT INTO sessions (id, organization_id, employee_id, location_id, scope, expires_at, last_seen_at)
     VALUES ($1, $2, $3, $4, 'register', now() + interval '8 hours', now())`,
    [authSession, org, cashier, store],
  );
  await pool.query(
    `INSERT INTO register_sessions (id, organization_id, auth_session_id, employee_id, location_id, device_id, status, started_at)
     VALUES ($1, $2, $3, $4, $5, 'device', 'active', now())`,
    [register, org, authSession, cashier, store],
  );
  actions = await import("@/app/register/customer-actions");
});
afterAll(() => pool.end());
beforeEach(() => Object.assign(signedIn, { id: cashier, roleKey: "cashier" }));

async function newCustomer(organizationId = org): Promise<string> {
  const { rows } = await pool.query(
    `INSERT INTO customers (organization_id, first_name, last_name) VALUES ($1, 'Pat', 'Kim') RETURNING id`,
    [organizationId],
  );
  return rows[0].id;
}
async function approvalFor(customerId: string, expires = "10 minutes"): Promise<string> {
  const { rows } = await pool.query(
    `INSERT INTO register_session_exceptions (register_session_id, exception_code, status, approved_by, expires_at)
     VALUES ($1, $2, 'pending', $3, now() + $4::interval) RETURNING id`,
    [register, `tax_exempt:${customerId}`, manager, expires],
  );
  return rows[0].id;
}
const isExempt = async (id: string) =>
  (await pool.query(`SELECT tax_exempt FROM customers WHERE id = $1`, [id])).rows[0].tax_exempt;

describe("addCustomerAction", () => {
  it("saves the customer with an audit record", async () => {
    const result = await actions.addCustomerAction({ firstName: " Rosa ", lastName: "Diaz", phone: "562 555 0101", email: "" });
    expect(result).toMatchObject({ ok: true, customer: { firstName: "Rosa", lastName: "Diaz", phone: "562 555 0101", taxExempt: false } });
    if (!result.ok) return;
    const { rows } = await pool.query(`SELECT event_kind, actor_employee_id FROM audit_events WHERE entity_id = $1`, [result.customer.id]);
    expect(rows).toEqual([{ event_kind: "customer_created", actor_employee_id: cashier }]);
  });

  it("explains a repeated email and a missing name instead of throwing", async () => {
    const input = { firstName: "Lee", lastName: "Park", email: "lee@bupos.test" };
    expect((await actions.addCustomerAction(input)).ok).toBe(true);
    expect(await actions.addCustomerAction({ ...input, email: "LEE@bupos.test" })).toMatchObject({
      ok: false, error: expect.stringContaining("already exists"),
    });
    expect((await actions.addCustomerAction({ firstName: "Lee", lastName: " " })).ok).toBe(false);
  });
});

describe("setCustomerTaxExemptAction", () => {
  const exempt = (customerId: string, approvalId?: string, reason = "SR 100-200") =>
    actions.setCustomerTaxExemptAction({ customerId, exempt: true, reason, approvalId });

  it("refuses a cashier without an approval", async () => {
    const id = await newCustomer();
    expect((await exempt(id)).ok).toBe(false);
    expect((await exempt(id, randomUUID())).ok).toBe(false);
    expect(await isExempt(id)).toBe(false);
  });

  it("spends an approval once and records who approved it and why", async () => {
    const id = await newCustomer();
    const approval = await approvalFor(id);
    expect(await exempt(id, approval)).toMatchObject({ ok: true, customer: { taxExempt: true } });
    const { rows } = await pool.query(
      `SELECT payload FROM audit_events WHERE entity_id = $1 AND event_kind = 'customer_tax_exempt_changed'`, [id],
    );
    expect(rows[0].payload).toMatchObject({ tax_exempt: true, reason: "SR 100-200", approved_by: manager });

    // Turning tax back on needs nobody.
    expect(await actions.setCustomerTaxExemptAction({ customerId: id, exempt: false, reason: "" })).toMatchObject({ ok: true });
    expect((await exempt(id, approval)).ok).toBe(false);
    expect(await isExempt(id)).toBe(false);
  });

  it("refuses an approval given for someone else, or one that ran out", async () => {
    const [id, other] = [await newCustomer(), await newCustomer()];
    expect((await exempt(id, await approvalFor(other))).ok).toBe(false);
    expect((await exempt(id, await approvalFor(id, "-1 minute"))).ok).toBe(false);
    expect(await isExempt(id)).toBe(false);
  });

  it("lets a manager do it directly, but never without a reason or in another company", async () => {
    Object.assign(signedIn, { id: manager, roleKey: "manager" });
    const id = await newCustomer();
    expect((await exempt(id, undefined, "  ")).ok).toBe(false);
    expect((await exempt(id)).ok).toBe(true);
    const elsewhere = await newCustomer(otherOrg);
    expect((await exempt(elsewhere)).ok).toBe(false);
    expect(await isExempt(elsewhere)).toBe(false);
  });
});

describe("customerHistoryAction", () => {
  it("shows this company's sales with what was bought, newest first", async () => {
    const id = await newCustomer();
    for (const [total, age] of [[20, "2 days"], [40, "1 day"]]) {
      const items = [{ productName: "Scrub top", variantName: "Navy M", quantity: Number(total) / 20 }, { name: "Saved in an older shape" }];
      await pool.query(
        `INSERT INTO transactions (organization_id, location_id, register_session_id, employee_id, customer_id, cart_snapshot,
           subtotal, discount_total, tax_total, grand_total, tender_type, amount_tendered, change_due, status, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 0, 0, $7, 'cash', $7, 0, 'completed', now() - $8::interval)`,
        [org, store, register, cashier, id, JSON.stringify({ items }), total, age],
      );
    }
    expect(await actions.customerHistoryAction(id)).toMatchObject({
      ok: true,
      purchases: [
        { total: 40, items: [{ name: "Scrub top, Navy M", quantity: 2 }] },
        { total: 20, items: [{ name: "Scrub top, Navy M", quantity: 1 }] },
      ],
    });
    expect(await actions.customerHistoryAction(await newCustomer(otherOrg))).toMatchObject({ ok: true, purchases: [] });
  });
});
