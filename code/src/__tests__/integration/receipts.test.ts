/**
 * Reprint lookup and receipt email against real Postgres: amounts come back
 * exactly as stored, other stores' sales stay out of reach, and the email
 * route enforces who may be sent a receipt. The mail provider is a stub.
 *
 * Fixtures are committed once under their own organizations (fixed ids),
 * because tenders and events are append-only. Sales use fresh ids per run.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { Pool, type PoolClient } from "pg";

vi.mock("server-only", () => ({}));

interface Caller { id: string; organizationId: string; roleKey: string }
let caller: Caller;
let callerLocation: string;

vi.mock("@/lib/authz", () => ({
  requireRegisterPermission: async () => ({ employee: caller, location: { id: callerLocation } }),
}));
vi.mock("@/lib/api/with-auth", () => ({
  withDualAuth: (_permission: string, handler: (req: NextRequest, ctx: unknown) => Promise<Response>) =>
    (req: NextRequest) => handler(req, { orgId: caller.organizationId, employee: caller }),
}));
vi.mock("@/lib/auth/step-up", () => ({
  requireStepUp: async ({ actorPassword }: { actorPassword?: string }) =>
    actorPassword === "right" ? { ok: true } : { ok: false, error: "Password required", status: 401 },
}));
// The per-employee limiter keeps its own tests; here it would only count calls.
vi.mock("@/lib/auth/rate-limit", () => ({ checkRateLimit: () => ({ allowed: true }) }));

const id = (store: string, n: string) => `aaaa9${store}00-0000-4000-8000-0000000000${n}`;
const store = (s: string) => ({ org: id(s, "01"), loc: id(s, "02"), cashier: id(s, "03"), manager: id(s, "04"), auth: id(s, "05"), session: id(s, "06"), customer: id(s, "07") });
const A = store("a");
const B = store("b");

let pool: Pool;

async function seedStore(c: PoolClient, s: typeof A, name: string) {
  await c.query(
    `INSERT INTO organizations (id, name, slug, legal_name, timezone, currency_code, receipt_footer)
     VALUES ($1, $2, $3, $2, 'America/Los_Angeles', 'USD', 'Thanks from us') ON CONFLICT (id) DO NOTHING`,
    [s.org, name, `receipts-${s.org.slice(4, 6)}`],
  );
  await c.query(
    `INSERT INTO locations (id, organization_id, name, code, address1, city, region, postal_code, tax_rate)
     VALUES ($1, $2, 'Main St', 'M1', '1 Test Way', 'Testville', 'CA', '90000', 0) ON CONFLICT (id) DO NOTHING`,
    [s.loc, s.org],
  );
  for (const [employeeId, role] of [[s.cashier, "cashier"], [s.manager, "manager"]]) {
    await c.query(
      `INSERT INTO employees (id, organization_id, role_key, first_name, last_name, display_name, email, pin_hint, is_active, location_ids)
       VALUES ($1, $2, $3, $3, 'R', $4, $5, '', true, ARRAY[$6]::uuid[]) ON CONFLICT (id) DO NOTHING`,
      [employeeId, s.org, role, `${role} R.`, `${employeeId}@receipts.test`, s.loc],
    );
  }
  await c.query(
    `INSERT INTO customers (id, organization_id, first_name, last_name, email)
     VALUES ($1, $2, 'Pat', 'R', 'pat@receipts.test') ON CONFLICT (id) DO NOTHING`,
    [s.customer, s.org],
  );
  await c.query(
    `INSERT INTO sessions (id, organization_id, employee_id, location_id, scope, last_seen_at, expires_at)
     VALUES ($1, $2, $3, $4, 'register', now(), now() + interval '1 day') ON CONFLICT (id) DO NOTHING`,
    [s.auth, s.org, s.cashier, s.loc],
  );
  await c.query(
    `INSERT INTO register_sessions (id, organization_id, auth_session_id, employee_id, location_id, status, started_at)
     VALUES ($1, $2, $3, $4, $5, 'ended', now()) ON CONFLICT (id) DO NOTHING`,
    [s.session, s.org, s.auth, s.cashier, s.loc],
  );
}

interface SaleOptions { store?: typeof A; status?: string; minutesAgo?: number; customer?: boolean; isReturn?: boolean }

/** A $25 item with a $5 modifier, $3 off, $2 tax: $29, paid with $40 cash. */
async function sell({ store: s = A, status = "completed", minutesAgo = 0, customer = false, isReturn = false }: SaleOptions = {}) {
  const txn = randomUUID();
  const sign = isReturn ? -1 : 1;
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    await c.query(
      `INSERT INTO transactions (id, organization_id, location_id, register_session_id, employee_id, customer_id, cart_snapshot,
                                 subtotal, discount_total, tax_total, grand_total, tender_type, amount_tendered, change_due, status, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'cash', $11, 0, $12, now() - make_interval(mins => $13))`,
      [txn, s.org, s.loc, s.session, s.cashier, customer ? s.customer : null,
        JSON.stringify(isReturn
          ? { isReturn: true, originalTransactionId: "ffff0000-0000-4000-8000-000000000000", items: [] }
          : { items: [{ productName: "Polo", variantName: "Navy M", unitPrice: 25, modifierTotal: 5, quantity: 1 }] }),
        25 * sign, isReturn ? 0 : 3, 2 * sign, isReturn ? -27 : 29, status, minutesAgo],
    );
    await c.query(
      `INSERT INTO transaction_tenders (transaction_id, tender_type, amount, is_refund, metadata) VALUES ($1, 'cash', $2, $3, $4)`,
      [txn, isReturn ? -27 : 29, isReturn, JSON.stringify(isReturn ? {} : { change_due: "11.00" })],
    );
    await c.query("COMMIT");
  } catch (e) {
    await c.query("ROLLBACK");
    throw e;
  } finally {
    c.release();
  }
  return txn;
}
const numberOf = (txn: string) => txn.replace(/-/g, "").slice(0, 8).toUpperCase();
const actAs = (roleKey: "cashier" | "manager", s = A) => {
  caller = { id: roleKey === "manager" ? s.manager : s.cashier, organizationId: s.org, roleKey };
  callerLocation = s.loc;
};

beforeAll(async () => {
  process.env.USE_POSTGRES ??= "true";
  process.env.DATABASE_URL ??= "postgresql://postgres:postgres@localhost:54329/bupos_test";
  pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
  const c = await pool.connect();
  try {
    await seedStore(c, A, "Receipts A");
    await seedStore(c, B, "Receipts B");
  } finally {
    c.release();
  }
});
afterAll(() => pool?.end());
beforeEach(() => actAs("cashier"));

describe("reprint lookup", () => {
  it("returns the stored sale by its printed number, with the cash as handed over", async () => {
    const { findReceipt } = await import("@/app/register/receipt-lookup-action");
    const txn = await sell();
    const byNumber = await findReceipt(`#${numberOf(txn).toLowerCase()}`);
    expect(byNumber).toMatchObject({
      ok: true,
      receipt: {
        transactionId: txn, saleNumber: numberOf(txn), kind: "sale", reprint: true,
        storeName: "Receipts A", locationName: "Main St", footer: "Thanks from us", cashierName: "cashier R.",
        lines: [{ name: "Polo", variant: "Navy M", quantity: 1, unitPrice: 30, lineTotal: 30 }],
        subtotal: 30, discountTotal: 3, taxTotal: 2, grandTotal: 29,
        tenders: [{ type: "cash", amount: 40 }], changeDue: 11,
      },
    });
    expect(await findReceipt(txn)).toEqual(byNumber);
  });

  it("marks a return and names the sale it refunded", async () => {
    const { findReceipt } = await import("@/app/register/receipt-lookup-action");
    expect(await findReceipt(await sell({ isReturn: true }))).toMatchObject({
      ok: true, receipt: { kind: "return", referenceSaleNumber: "FFFF0000", grandTotal: -27, changeDue: 0 },
    });
  });

  it("does not find another organization's sale, a voided sale or a malformed number", async () => {
    const { findReceipt } = await import("@/app/register/receipt-lookup-action");
    for (const query of [await sell({ store: B }), await sell({ status: "voided" }), "nope", "' OR 1=1"]) {
      expect((await findReceipt(query)).ok, query).toBe(false);
    }
  });

  it("lists this store's completed sales, newest first", async () => {
    const { listRecentReceipts } = await import("@/app/register/receipt-lookup-action");
    const other = await sell({ store: B });
    const voided = await sell({ status: "voided" });
    const older = await sell();
    const newer = await sell();
    const ids = (await listRecentReceipts()).map((r) => r.transactionId);
    expect(ids.slice(0, 2)).toEqual([newer, older]);
    expect(ids).not.toContain(other);
    expect(ids).not.toContain(voided);
  });
});

describe("emailing a receipt", () => {
  const sent: { to: string[]; html: string }[] = [];
  beforeEach(() => {
    sent.length = 0;
    vi.stubEnv("RESEND_API_KEY", "test-key");
    vi.stubEnv("RESEND_FROM_EMAIL", "receipts@store.test");
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      sent.push(JSON.parse(String(init.body)));
      return Response.json({ id: "stub" });
    });
    return () => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); };
  });
  const email = async (transactionId: string, to: string, extra: { override?: boolean; actorPassword?: string } = {}) => {
    const { POST } = await import("@/app/api/email-receipt/route");
    const { override, ...body } = extra;
    const res = await (POST as unknown as (r: NextRequest) => Promise<Response>)(new NextRequest(
      `http://localhost/api/email-receipt${override ? "?override=true" : ""}`,
      { method: "POST", body: JSON.stringify({ to, transactionId, ...body }) },
    ));
    return { status: res.status, body: await res.json() };
  };

  it("lets the cashier who just rang the sale send it to the address given", async () => {
    expect((await email(await sell(), "walkin@receipts.test")).status).toBe(200);
    expect(sent[0].to).toEqual(["walkin@receipts.test"]);
    expect(sent[0].html).toContain("$30.00");
    expect(sent[0].html).toContain("-$3.00");
    expect(sent[0].html).toContain("$29.00");
  });

  it.each([
    ["an older sale with no customer", { minutesAgo: 45 }],
    ["a sale whose customer has a different address", { customer: true }],
  ])("asks for a manager on %s", async (_name, options) => {
    const txn = await sell(options);
    expect(await email(txn, "walkin@receipts.test")).toMatchObject({ status: 403, body: { overrideRequired: true } });
    // A cashier cannot grant the override to themselves.
    expect((await email(txn, "walkin@receipts.test", { override: true, actorPassword: "right" })).status).toBe(403);
    actAs("manager");
    expect((await email(txn, "walkin@receipts.test", { override: true })).status).toBe(401);
    expect(sent).toHaveLength(0);
    expect((await email(txn, "walkin@receipts.test", { override: true, actorPassword: "right" })).status).toBe(200);
  });

  it("asks for a manager when a different employee rang the sale", async () => {
    const txn = await sell();
    actAs("manager");
    expect((await email(txn, "walkin@receipts.test")).status).toBe(403);
  });

  it("always reaches the customer on the sale", async () => {
    expect((await email(await sell({ customer: true, minutesAgo: 600 }), "Pat@receipts.test")).status).toBe(200);
  });

  it("refuses voided sales, returns and other organizations' sales", async () => {
    expect((await email(await sell({ status: "voided" }), "a@receipts.test")).status).toBe(400);
    expect((await email(await sell({ isReturn: true }), "a@receipts.test")).status).toBe(400);
    expect((await email(await sell({ store: B }), "a@receipts.test")).status).toBe(404);
    expect(sent).toHaveLength(0);
  });

  it("stops after three sends of the same sale", async () => {
    const txn = await sell();
    const statuses = [];
    for (let i = 0; i < 4; i++) statuses.push((await email(txn, "walkin@receipts.test")).status);
    expect(statuses).toEqual([200, 200, 200, 429]);
  });
});
