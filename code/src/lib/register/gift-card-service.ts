import { formatCurrency } from "@/lib/format";
import { randomUUID } from "@/lib/uuid";
import {
  RegisterPaymentError,
  recordRegisterPayment,
  type DbClient,
  type RegisterPaymentTender,
} from "./register-payments";

/**
 * Selling a gift card. The money is not a sale and has no tax: the sale happens
 * when the card is spent. The limits match the back office.
 */

export const GIFT_CARD_MAX = 5_000;
const DAILY_MAX_PER_CASHIER = 25_000;
const CODE = /^[A-Z0-9-]{4,32}$/;

export const normalizeGiftCardCode = (raw: string) => raw.trim().toUpperCase();

/** Without the pairs that get misread on a slip: 0/O, 1/I/L. */
const CODE_LETTERS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

/** A 16-character code that can't be guessed, for a store without printed cards. */
export function newGiftCardCode(): string {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(64));
  // Skip the top of the range so every letter is equally likely.
  const limit = 256 - (256 % CODE_LETTERS.length);
  const letters = [...bytes].filter((b) => b < limit).slice(0, 16).map((b) => CODE_LETTERS[b % CODE_LETTERS.length]);
  return letters.join("").replace(/(.{4})(?=.)/g, "$1-");
}

export interface SellGiftCardInput {
  organizationId: string;
  locationId: string;
  shiftId: string;
  employeeId: string;
  code: string;
  amount: number;
  tenderType: RegisterPaymentTender;
  cardReference?: string;
  customerId?: string | null;
  idempotencyKey: string;
}

export async function sellGiftCard(
  client: DbClient,
  p: SellGiftCardInput,
): Promise<{ giftCardId: string; code: string; amount: number; duplicate: boolean }> {
  if (!p.idempotencyKey) throw new RegisterPaymentError("This sale has no reference. Try again.");
  // One at a time per cashier, so the daily limit can't be passed by two at once.
  // The back office takes the same lock.
  await client.query(`SELECT pg_advisory_xact_lock((('x' || substr(md5($1), 1, 16))::bit(64)::bigint))`, [
    `gift-card-actor:${p.organizationId}:${p.employeeId}`,
  ]);
  const key = `gift-card:${p.idempotencyKey}`;
  const { rows: sold } = await client.query(
    `SELECT gc.id, gc.code, rp.amount FROM register_payments rp
       JOIN gift_cards gc ON gc.id = rp.reference_id AND gc.organization_id = rp.organization_id
      WHERE rp.organization_id = $1 AND rp.idempotency_key = $2`,
    [p.organizationId, key],
  );
  if (sold[0]) return { giftCardId: sold[0].id, code: sold[0].code, amount: Number(sold[0].amount), duplicate: true };

  const code = normalizeGiftCardCode(p.code);
  if (!CODE.test(code)) throw new RegisterPaymentError("Card numbers are 4 to 32 letters, numbers or dashes.");
  const amount = Math.round(p.amount * 100) / 100;
  if (!Number.isFinite(amount) || amount < 1 || amount > GIFT_CARD_MAX) {
    throw new RegisterPaymentError(`A gift card can hold from ${formatCurrency(1)} to ${formatCurrency(GIFT_CARD_MAX)}.`);
  }
  const { rows: today } = await client.query(
    `SELECT COALESCE(SUM(gct.amount), 0)::numeric AS total
       FROM gift_card_transactions gct
       JOIN gift_cards gc ON gc.id = gct.gift_card_id AND gc.organization_id = $1
      WHERE gct.employee_id = $2 AND gct.transaction_type IN ('activation', 'reload')
        AND gct.created_at >= now() - interval '24 hours'`,
    [p.organizationId, p.employeeId],
  );
  if (Number(today[0].total) + amount > DAILY_MAX_PER_CASHIER) {
    throw new RegisterPaymentError(
      `One person can sell up to ${formatCurrency(DAILY_MAX_PER_CASHIER)} in gift cards in 24 hours. Ask a manager to sell this one.`,
    );
  }
  if (p.customerId) {
    const { rows } = await client.query(`SELECT 1 FROM customers WHERE id = $1 AND organization_id = $2`, [
      p.customerId, p.organizationId,
    ]);
    if (rows.length === 0) throw new RegisterPaymentError("That customer was not found.");
  }

  const giftCardId = randomUUID();
  const { rows: created } = await client.query(
    `INSERT INTO gift_cards
       (id, organization_id, code, balance, initial_balance, status, customer_id, activated_by, activated_at)
     VALUES ($1, $2, $3, $4, $4, 'active', $5, $6, now())
     ON CONFLICT (organization_id, lower(code)) DO NOTHING
     RETURNING id`,
    [giftCardId, p.organizationId, code, amount, p.customerId ?? null, p.employeeId],
  );
  if (created.length === 0) throw new RegisterPaymentError("That card number is already in use. Use a different card.");
  await client.query(
    `INSERT INTO gift_card_transactions
       (id, gift_card_id, transaction_type, amount, balance_after, employee_id, reason, created_at)
     VALUES ($1, $2, 'activation', $3, $3, $4, 'Sold at the register', now())`,
    [randomUUID(), giftCardId, amount, p.employeeId],
  );
  const { paymentId } = await recordRegisterPayment(client, {
    organizationId: p.organizationId, locationId: p.locationId, shiftId: p.shiftId, employeeId: p.employeeId,
    kind: "gift_card_sale", tenderType: p.tenderType, amount, referenceId: giftCardId, customerId: p.customerId,
    cardReference: p.cardReference, idempotencyKey: key, note: `Gift card ending ${code.slice(-4)}`,
  });
  await client.query(
    `INSERT INTO audit_events
       (id, organization_id, location_id, actor_employee_id, entity_type, entity_id, event_kind, payload, created_at)
     VALUES ($1, $2, $3, $4, 'gift_card', $5, 'gift_card_created', $6, now())`,
    [
      randomUUID(), p.organizationId, p.locationId, p.employeeId, giftCardId,
      JSON.stringify({ amount: amount.toFixed(2), tender_type: p.tenderType, payment_id: paymentId, code_ending: code.slice(-4) }),
    ],
  );
  return { giftCardId, code, amount, duplicate: false };
}
