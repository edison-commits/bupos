import { randomUUID } from "@/lib/uuid";

/**
 * Money taken at the register that is not a sale yet: layaway payments, gift
 * cards sold and special order deposits (migration 098).
 *
 * Call `recordRegisterPayment` inside the transaction that changes the layaway,
 * card or order, so the money and what it paid for are saved together.
 */

export type RegisterPaymentKind = "layaway_payment" | "gift_card_sale" | "special_order_deposit";
export type RegisterPaymentTender = "cash" | "card";

export interface DbClient {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- matches the pg driver's row type
  query: (text: string, values?: unknown[]) => Promise<{ rows: any[]; rowCount?: number | null }>;
}

/** A refusal the cashier can act on. The message is shown as written. */
export class RegisterPaymentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RegisterPaymentError";
  }
}

export interface RegisterPaymentInput {
  organizationId: string;
  locationId: string;
  /** The open drawer on this register. */
  shiftId: string;
  employeeId: string;
  kind: RegisterPaymentKind;
  /** "out" hands money back, for example a refunded deposit. Defaults to "in". */
  direction?: "in" | "out";
  tenderType: RegisterPaymentTender;
  amount: number;
  /** Same key, same payment: a retry returns the first payment and moves no money. */
  idempotencyKey: string;
  referenceId?: string | null;
  customerId?: string | null;
  cardReference?: string | null;
  note?: string | null;
}

const MAX_PAYMENT = 50_000;

export async function recordRegisterPayment(
  client: DbClient,
  p: RegisterPaymentInput,
): Promise<{ paymentId: string; duplicate: boolean }> {
  const amount = Math.round(p.amount * 100) / 100;
  if (!Number.isFinite(amount) || amount <= 0 || amount > MAX_PAYMENT) {
    throw new RegisterPaymentError("Enter an amount between $0.01 and $50,000.");
  }
  if (p.tenderType !== "cash" && p.tenderType !== "card") {
    throw new RegisterPaymentError("Choose cash or card.");
  }
  if (!p.idempotencyKey) throw new RegisterPaymentError("This payment has no reference. Try again.");

  // Locking the drawer makes this wait for a close in progress, and then find
  // the drawer closed, instead of adding money after the count.
  const { rows: shifts } = await client.query(
    `SELECT id FROM shifts
      WHERE id = $1 AND organization_id = $2 AND location_id = $3 AND status = 'open'
      FOR UPDATE`,
    [p.shiftId, p.organizationId, p.locationId],
  );
  if (shifts.length === 0) {
    throw new RegisterPaymentError("The cash drawer is closed. Open it, then try again.");
  }

  const paymentId = randomUUID();
  const direction = p.direction ?? "in";
  const { rows: inserted } = await client.query(
    `INSERT INTO register_payments
       (id, organization_id, location_id, shift_id, employee_id, customer_id, kind, direction,
        tender_type, amount, reference_id, card_reference, note, idempotency_key)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
     ON CONFLICT (organization_id, idempotency_key) DO NOTHING
     RETURNING id`,
    [
      paymentId, p.organizationId, p.locationId, p.shiftId, p.employeeId, p.customerId ?? null,
      p.kind, direction, p.tenderType, amount, p.referenceId ?? null,
      p.cardReference?.trim().slice(0, 64) || null, p.note ?? null, p.idempotencyKey,
    ],
  );
  if (inserted.length === 0) {
    const { rows } = await client.query(
      `SELECT id FROM register_payments WHERE organization_id = $1 AND idempotency_key = $2`,
      [p.organizationId, p.idempotencyKey],
    );
    return { paymentId: rows[0].id as string, duplicate: true };
  }

  // Expected cash is worked out from pay_in_outs everywhere, so cash goes
  // there too, under the same id.
  if (p.tenderType === "cash") {
    await client.query(
      `INSERT INTO pay_in_outs
         (id, organization_id, shift_id, location_id, employee_id, direction, amount, reason, note)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        paymentId, p.organizationId, p.shiftId, p.locationId, p.employeeId,
        direction === "in" ? "pay_in" : "pay_out", amount, p.kind, p.note ?? null,
      ],
    );
  }
  return { paymentId, duplicate: false };
}

export interface RegisterPaymentTotal {
  kind: RegisterPaymentKind;
  tenderType: RegisterPaymentTender;
  count: number;
  /** Net of money handed back. */
  amount: number;
}

/** What one drawer took for layaways, gift cards and deposits, by cash and card. */
export async function registerPaymentTotals(
  client: DbClient,
  organizationId: string,
  shiftId: string,
): Promise<RegisterPaymentTotal[]> {
  const { rows } = await client.query(
    `SELECT kind, tender_type, COUNT(*)::int AS count,
            SUM(CASE WHEN direction = 'in' THEN amount ELSE -amount END)::numeric AS amount
       FROM register_payments
      WHERE organization_id = $1 AND shift_id = $2
      GROUP BY kind, tender_type
      ORDER BY kind, tender_type`,
    [organizationId, shiftId],
  );
  return rows.map((r) => ({
    kind: r.kind as RegisterPaymentKind,
    tenderType: r.tender_type as RegisterPaymentTender,
    count: Number(r.count),
    amount: Number(r.amount),
  }));
}

export const REGISTER_PAYMENT_LABELS: Record<RegisterPaymentKind, string> = {
  layaway_payment: "Layaway payments",
  gift_card_sale: "Gift cards sold",
  special_order_deposit: "Special order deposits",
};
