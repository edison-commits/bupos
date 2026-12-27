import type { Cart, CartLineItem } from "@/lib/cart/types";
import { computeTotals, manualDiscountTotal, priceOverrideImpact } from "@/lib/cart/cart";
import { formatCurrency } from "@/lib/format";
import { randomUUID } from "@/lib/uuid";
import type { RegisterConfig } from "@/lib/config/register-config";
import {
  RegisterPaymentError,
  recordRegisterPayment,
  type DbClient,
  type RegisterPaymentTender,
} from "./register-payments";
import { loadSessionApprovals, type ApprovalCode } from "./session-approvals";

/**
 * Layaways: the customer pays over time, the store holds the goods, and the
 * sale happens at pickup.
 *
 *   start   holds the stock and takes the first payment
 *   pay     takes more money
 *   collect needs a zero balance, and records the completed sale
 *
 * Every function runs inside the caller's transaction and throws
 * RegisterPaymentError with a message the cashier can act on.
 */

export interface LayawayActor {
  organizationId: string;
  locationId: string;
  employeeId: string;
  /** The open drawer taking the money, and the register session behind it. */
  shiftId: string;
  registerSessionId: string;
}

export const LAYAWAY_MIN_DEPOSIT_RATE = 0.1;

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

export function layawayMinimumDeposit(total: number): number {
  return Math.min(total, Math.max(1, round2(total * LAYAWAY_MIN_DEPOSIT_RATE)));
}

/** Why this cart can't go on layaway, or null when it can. */
export function layawayBlockReason(cart: Pick<Cart, "items" | "customerId" | "promo">): string | null {
  if (cart.items.length === 0) return "Add an item first.";
  if (cart.items.some((i) => i.bundleId)) return "Bundles can't go on layaway. Remove the bundle first.";
  if (cart.promo || cart.items.some((i) => i.promoCodeId)) {
    return "Promo codes can't be used on a layaway. Remove the code first.";
  }
  if (!cart.customerId) return "Attach a customer first, so the layaway can be found later.";
  return null;
}

async function audit(
  client: DbClient,
  actor: Pick<LayawayActor, "organizationId" | "employeeId">,
  locationId: string,
  layawayId: string,
  eventKind: string,
  payload: Record<string, unknown>,
) {
  await client.query(
    `INSERT INTO audit_events
       (id, organization_id, location_id, actor_employee_id, entity_type, entity_id, event_kind, payload, created_at)
     VALUES ($1, $2, $3, $4, 'layaway', $5, $6, $7, now())`,
    [randomUUID(), actor.organizationId, locationId, actor.employeeId, layawayId, eventKind, JSON.stringify(payload)],
  );
}

export interface StartLayawayInput {
  cart: Cart;
  deposit: number;
  tenderType: RegisterPaymentTender;
  cardReference?: string;
  dueDate?: string;
  notes?: string;
  /** The store's sales tax rate. An exempt customer pays none. */
  taxRate: number;
  thresholds: RegisterConfig["approvalThresholds"];
  idempotencyKey: string;
}

export interface LayawayResult {
  layawayId: string;
  grandTotal: number;
  paid: number;
  balanceDue: number;
  duplicate: boolean;
}

export async function startLayaway(client: DbClient, actor: LayawayActor, input: StartLayawayInput): Promise<LayawayResult> {
  const orgId = actor.organizationId;
  await client.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [`layaway:${orgId}:${input.idempotencyKey}`]);
  const { rows: existing } = await client.query(
    `SELECT id, grand_total, deposit_paid, balance_due FROM layaways
      WHERE organization_id = $1 AND idempotency_key = $2`,
    [orgId, input.idempotencyKey],
  );
  if (existing[0]) {
    return {
      layawayId: existing[0].id,
      grandTotal: Number(existing[0].grand_total),
      paid: Number(existing[0].deposit_paid),
      balanceDue: Number(existing[0].balance_due),
      duplicate: true,
    };
  }

  const blocked = layawayBlockReason(input.cart);
  if (blocked) throw new RegisterPaymentError(blocked);
  if (input.cart.items.length > 500) throw new RegisterPaymentError("This sale has too many lines for a layaway.");
  for (const item of input.cart.items) {
    if (!Number.isInteger(item.quantity) || item.quantity <= 0 || item.quantity > 10_000) {
      throw new RegisterPaymentError("One of the quantities isn't valid. Check the sale and try again.");
    }
    if (item.overridePrice !== undefined && !(Number.isFinite(item.overridePrice) && item.overridePrice >= 0)) {
      throw new RegisterPaymentError("One of the changed prices isn't valid. Check the sale and try again.");
    }
  }

  const { rows: customers } = await client.query(
    `SELECT tax_exempt FROM customers WHERE id = $1 AND organization_id = $2 AND is_active = true`,
    [input.cart.customerId, orgId],
  );
  if (customers.length === 0) throw new RegisterPaymentError("That customer was not found.");

  // Prices come from the database, never from the register's copy.
  const variantIds = [...new Set(input.cart.items.map((i) => i.productVariantId))];
  const { rows: variants } = await client.query(
    `SELECT id, price, is_active FROM product_variants WHERE id = ANY($1::uuid[]) AND organization_id = $2`,
    [variantIds, orgId],
  );
  const variantById = new Map(variants.map((v) => [v.id as string, v]));
  const modifierIds = [...new Set(input.cart.items.flatMap((i) => i.modifierIds ?? []))];
  const { rows: modifiers } = modifierIds.length
    ? await client.query(`SELECT id, price FROM modifiers WHERE id = ANY($1::uuid[]) AND organization_id = $2`, [modifierIds, orgId])
    : { rows: [] };
  const modifierPrice = new Map(modifiers.map((m) => [m.id as string, Number(m.price)]));

  const items: CartLineItem[] = input.cart.items.map((item) => {
    const variant = variantById.get(item.productVariantId);
    if (!variant || variant.is_active === false) {
      throw new RegisterPaymentError(`${item.productName} is no longer available.`);
    }
    if (Math.abs(Number(variant.price) - item.unitPrice) > 0.005) {
      throw new RegisterPaymentError(`The price of ${item.productName} has changed. Remove it and add it again.`);
    }
    return {
      ...item,
      unitPrice: Number(variant.price),
      modifierTotal: round2((item.modifierIds ?? []).reduce((s, id) => s + (modifierPrice.get(id) ?? 0), 0)),
    };
  });
  const cart: Cart = { ...input.cart, items, taxRate: customers[0].tax_exempt === true ? 0 : input.taxRate };
  const totals = computeTotals(cart);

  // Discounts and price changes need the same approvals as a normal sale.
  const approvals = await loadSessionApprovals(client, actor.registerSessionId);
  const used: ApprovalCode[] = [];
  const discount = manualDiscountTotal(cart);
  if (discount >= input.thresholds.discountOver) {
    if (!approvals.covers("discount_threshold", discount)) {
      throw new RegisterPaymentError("This discount needs a manager's approval. Apply it again to ask for one.");
    }
    used.push("discount_threshold");
  }
  const overrides = priceOverrideImpact(cart);
  if (overrides > 0) {
    if (!approvals.covers("price_override", overrides)) {
      throw new RegisterPaymentError("The price change needs a manager's approval. Change the price again to ask for one.");
    }
    used.push("price_override");
  }

  const deposit = round2(input.deposit);
  const minimum = layawayMinimumDeposit(totals.grandTotal);
  if (totals.grandTotal <= 0) throw new RegisterPaymentError("There is nothing to pay on this sale.");
  if (!Number.isFinite(deposit) || deposit < minimum - 0.005) {
    throw new RegisterPaymentError(`The first payment must be at least ${formatCurrency(minimum)}.`);
  }
  if (deposit > totals.grandTotal + 0.005) {
    throw new RegisterPaymentError(`The first payment can't be more than ${formatCurrency(totals.grandTotal)}.`);
  }

  const layawayId = randomUUID();
  const balanceDue = round2(totals.grandTotal - deposit);
  await client.query(
    `INSERT INTO layaways
       (id, organization_id, location_id, customer_id, employee_id, status, cart_snapshot,
        subtotal, discount_total, tax_total, grand_total, deposit_paid, balance_due, minimum_deposit,
        due_date, notes, idempotency_key)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)`,
    [
      layawayId, orgId, actor.locationId, cart.customerId, actor.employeeId,
      balanceDue <= 0 ? "paid_in_full" : "partially_paid", JSON.stringify(cart),
      totals.subtotal, totals.discountTotal, totals.taxTotal, totals.grandTotal,
      deposit, balanceDue, minimum, input.dueDate || null, input.notes?.trim().slice(0, 500) || null, input.idempotencyKey,
    ],
  );
  await recordLayawayMoney(client, actor, {
    layawayId, customerId: cart.customerId!, amount: deposit, tenderType: input.tenderType,
    cardReference: input.cardReference, idempotencyKey: input.idempotencyKey, note: "First layaway payment",
  });
  await holdStock(client, actor, items);
  await approvals.consume(used);
  await audit(client, actor, actor.locationId, layawayId, "layaway_created", {
    customer_id: cart.customerId, grand_total: totals.grandTotal.toFixed(2), deposit: deposit.toFixed(2),
    tender_type: input.tenderType, item_count: String(items.length),
  });
  return { layawayId, grandTotal: totals.grandTotal, paid: deposit, balanceDue, duplicate: false };
}

async function recordLayawayMoney(
  client: DbClient,
  actor: LayawayActor,
  p: {
    layawayId: string; customerId: string | null; amount: number; tenderType: RegisterPaymentTender;
    cardReference?: string; idempotencyKey: string; note: string;
  },
) {
  const { paymentId } = await recordRegisterPayment(client, {
    organizationId: actor.organizationId, locationId: actor.locationId, shiftId: actor.shiftId,
    employeeId: actor.employeeId, kind: "layaway_payment", tenderType: p.tenderType, amount: p.amount,
    referenceId: p.layawayId, customerId: p.customerId, cardReference: p.cardReference,
    idempotencyKey: `layaway:${p.layawayId}:${p.idempotencyKey}`, note: p.note,
  });
  const reference = p.cardReference?.trim();
  await client.query(
    `INSERT INTO layaway_payments (id, layaway_id, tender_type, amount, employee_id, metadata, idempotency_key)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [
      paymentId, p.layawayId, p.tenderType, p.amount, actor.employeeId,
      JSON.stringify(reference ? { terminal_ref: reference } : {}), p.idempotencyKey,
    ],
  );
  return paymentId;
}

/** Take the goods off the shelf count so nobody else can sell them. */
async function holdStock(client: DbClient, actor: LayawayActor, items: CartLineItem[]) {
  // One row per variant: two lines of the same size would otherwise be
  // checked, and counted, separately.
  const wanted = new Map<string, number>();
  for (const i of items) wanted.set(i.productVariantId, (wanted.get(i.productVariantId) ?? 0) + i.quantity);
  const ids = [...wanted.keys()].sort();
  const { rows } = await client.query(
    `SELECT product_variant_id, on_hand FROM inventory_levels
      WHERE product_variant_id = ANY($1::uuid[]) AND location_id = $2 AND organization_id = $3
      ORDER BY product_variant_id FOR UPDATE`,
    [ids, actor.locationId, actor.organizationId],
  );
  const onHand = new Map(rows.map((r) => [r.product_variant_id as string, Number(r.on_hand)]));
  for (const id of ids) {
    const have = Math.max(0, onHand.get(id) ?? 0);
    if (have < wanted.get(id)!) {
      const name = items.find((i) => i.productVariantId === id);
      throw new RegisterPaymentError(
        `Only ${have} of ${name?.productName ?? "this item"}${name?.variantName ? ` (${name.variantName})` : ""} in stock, and a layaway has to be held on the shelf.`,
      );
    }
  }
  await client.query(
    `WITH updated AS (
       UPDATE inventory_levels il
          SET on_hand = il.on_hand - delta.qty, updated_at = now()
         FROM (SELECT unnest($1::uuid[]) AS variant_id, unnest($2::int[]) AS qty) AS delta
        WHERE il.product_variant_id = delta.variant_id AND il.location_id = $3 AND il.organization_id = $5
        RETURNING il.id, il.product_variant_id, il.on_hand, delta.qty
     )
     INSERT INTO inventory_adjustments
       (organization_id, inventory_level_id, product_variant_id, location_id, employee_id, reason, delta, resulting_on_hand)
     SELECT $5, id, product_variant_id, $3, $4, 'layaway_hold', -qty, on_hand FROM updated`,
    [ids, ids.map((id) => wanted.get(id)), actor.locationId, actor.employeeId, actor.organizationId],
  );
}

async function lockLayaway(client: DbClient, actor: LayawayActor, layawayId: string) {
  const { rows } = await client.query(
    `SELECT id, status, location_id, customer_id, cart_snapshot, subtotal, discount_total, tax_total,
            grand_total, deposit_paid, balance_due, completed_transaction_id
       FROM layaways WHERE id = $1 AND organization_id = $2 FOR UPDATE`,
    [layawayId, actor.organizationId],
  );
  const layaway = rows[0];
  if (!layaway) throw new RegisterPaymentError("That layaway was not found.");
  if (layaway.location_id !== actor.locationId) {
    throw new RegisterPaymentError("This layaway is held at another store. Use a register there.");
  }
  return layaway;
}

export interface LayawayPaymentInput {
  layawayId: string;
  amount: number;
  tenderType: RegisterPaymentTender;
  cardReference?: string;
  idempotencyKey: string;
}

export async function payLayaway(client: DbClient, actor: LayawayActor, input: LayawayPaymentInput): Promise<LayawayResult> {
  if (!input.idempotencyKey) throw new RegisterPaymentError("This payment has no reference. Try again.");
  const layaway = await lockLayaway(client, actor, input.layawayId);
  const total = Number(layaway.grand_total);
  const { rows: seen } = await client.query(
    `SELECT lp.id FROM layaway_payments lp
       JOIN layaways l ON l.id = lp.layaway_id AND l.organization_id = $3
      WHERE lp.layaway_id = $1 AND lp.idempotency_key = $2`,
    [input.layawayId, input.idempotencyKey, actor.organizationId],
  );
  if (seen.length > 0) {
    return {
      layawayId: layaway.id, grandTotal: total, paid: Number(layaway.deposit_paid),
      balanceDue: Number(layaway.balance_due), duplicate: true,
    };
  }
  if (layaway.status !== "active" && layaway.status !== "partially_paid") {
    throw new RegisterPaymentError(
      layaway.status === "paid_in_full" ? "This layaway is already paid in full." : `This layaway is ${layaway.status}.`,
    );
  }
  const amount = round2(input.amount);
  const due = Number(layaway.balance_due);
  if (!Number.isFinite(amount) || amount <= 0) throw new RegisterPaymentError("Enter an amount.");
  if (amount > due + 0.005) throw new RegisterPaymentError(`Only ${formatCurrency(due)} is still owed.`);

  const paymentId = await recordLayawayMoney(client, actor, {
    layawayId: layaway.id, customerId: layaway.customer_id, amount, tenderType: input.tenderType,
    cardReference: input.cardReference, idempotencyKey: input.idempotencyKey, note: "Layaway payment",
  });
  const paid = round2(Number(layaway.deposit_paid) + amount);
  const balanceDue = round2(due - amount);
  await client.query(
    `UPDATE layaways SET deposit_paid = $1, balance_due = $2, status = $3, updated_at = now()
      WHERE id = $4 AND organization_id = $5`,
    [paid, balanceDue, balanceDue <= 0 ? "paid_in_full" : "partially_paid", layaway.id, actor.organizationId],
  );
  await audit(client, actor, actor.locationId, layaway.id, "layaway_payment", {
    payment_id: paymentId, amount: amount.toFixed(2), new_balance: balanceDue.toFixed(2), tender_type: input.tenderType,
  });
  return { layawayId: layaway.id, grandTotal: total, paid, balanceDue, duplicate: false };
}

/**
 * The customer takes the goods: record the sale. Stock left the shelf count
 * when the layaway started, and the money is already in earlier drawers, so
 * this moves neither.
 */
export async function collectLayaway(
  client: DbClient,
  actor: LayawayActor,
  layawayId: string,
  loyalty: RegisterConfig["loyalty"],
): Promise<{ transactionId: string; duplicate: boolean }> {
  const orgId = actor.organizationId;
  const layaway = await lockLayaway(client, actor, layawayId);
  if (layaway.status === "collected" && layaway.completed_transaction_id) {
    return { transactionId: layaway.completed_transaction_id, duplicate: true };
  }
  if (layaway.status !== "paid_in_full") {
    throw new RegisterPaymentError(
      layaway.status === "active" || layaway.status === "partially_paid"
        ? `${formatCurrency(Number(layaway.balance_due))} is still owed. Take the last payment first.`
        : `This layaway is ${layaway.status}.`,
    );
  }

  // The sale is filed under the drawer that is open now, so it must not land
  // after that drawer was counted.
  const { rows: shifts } = await client.query(
    `SELECT id FROM shifts
      WHERE id = $1 AND organization_id = $2 AND location_id = $3 AND status = 'open' FOR UPDATE`,
    [actor.shiftId, orgId, actor.locationId],
  );
  if (shifts.length === 0) throw new RegisterPaymentError("The cash drawer is closed. Open it, then try again.");

  const snapshot = (typeof layaway.cart_snapshot === "string" ? JSON.parse(layaway.cart_snapshot) : layaway.cart_snapshot) as Partial<Cart>;
  const transactionId = randomUUID();
  const total = Number(layaway.grand_total);
  const points = layaway.customer_id ? Math.round(total * loyalty.earnRatePerDollar) : 0;
  await client.query(
    `INSERT INTO transactions
       (id, organization_id, location_id, register_session_id, employee_id, customer_id, cart_snapshot,
        subtotal, discount_total, tax_total, grand_total, tender_type, amount_tendered, change_due,
        status, idempotency_key, points_earned)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'layaway', $11, 0, 'completed', $12, $13)`,
    [
      transactionId, orgId, actor.locationId, actor.registerSessionId, actor.employeeId, layaway.customer_id,
      JSON.stringify({ ...snapshot, status: "checked_out", layawayId }),
      layaway.subtotal, layaway.discount_total, layaway.tax_total, layaway.grand_total,
      `layaway:${layawayId}`, points,
    ],
  );

  const { rows: paid } = await client.query(
    `SELECT lp.tender_type, SUM(lp.amount)::numeric AS amount
       FROM layaway_payments lp
       JOIN layaways l ON l.id = lp.layaway_id AND l.organization_id = $2
      WHERE lp.layaway_id = $1 GROUP BY lp.tender_type ORDER BY lp.tender_type`,
    [layawayId, orgId],
  );
  for (const p of paid) {
    await client.query(
      `INSERT INTO transaction_tenders (id, transaction_id, tender_type, amount, metadata)
       VALUES ($1, $2, 'layaway', $3, $4)`,
      [randomUUID(), transactionId, p.amount, JSON.stringify({ layaway_id: layawayId, paid_by: p.tender_type })],
    );
  }

  if (layaway.customer_id) {
    await client.query(
      `UPDATE customers SET loyalty_points = loyalty_points + $1, total_spend = total_spend + $2,
              visit_count = visit_count + 1, updated_at = now()
        WHERE id = $3 AND organization_id = $4`,
      [points, total, layaway.customer_id, orgId],
    );
  }
  await client.query(
    `UPDATE layaways SET status = 'collected', completed_transaction_id = $1, updated_at = now()
      WHERE id = $2 AND organization_id = $3`,
    [transactionId, layawayId, orgId],
  );
  await audit(client, actor, actor.locationId, layawayId, "layaway_collected", {
    transaction_id: transactionId, grand_total: total.toFixed(2),
  });
  return { transactionId, duplicate: false };
}

export interface LayawaySummary {
  id: string;
  status: string;
  customerName: string;
  customerPhone: string | null;
  grandTotal: number;
  paid: number;
  balanceDue: number;
  dueDate: string | null;
  createdAt: string;
  notes: string | null;
  items: { name: string; variant: string; quantity: number }[];
  payments: { id: string; tenderType: string; amount: number; createdAt: string }[];
}

/** Open layaways held at one store. Fully paid ones, ready to hand over, come first. */
export async function listOpenLayaways(client: DbClient, organizationId: string, locationId: string): Promise<LayawaySummary[]> {
  const { rows } = await client.query(
    `SELECT l.id, l.status, l.grand_total, l.deposit_paid, l.balance_due, l.due_date, l.created_at, l.notes,
            l.cart_snapshot, c.first_name, c.last_name, c.phone,
            COALESCE((SELECT json_agg(json_build_object('id', lp.id, 'tenderType', lp.tender_type,
                             'amount', lp.amount::float8, 'createdAt', lp.created_at) ORDER BY lp.created_at)
                        FROM layaway_payments lp WHERE lp.layaway_id = l.id), '[]'::json) AS payments
       FROM layaways l
       LEFT JOIN customers c ON c.id = l.customer_id AND c.organization_id = $1
      WHERE l.organization_id = $1 AND l.location_id = $2
        AND l.status IN ('active', 'partially_paid', 'paid_in_full')
      ORDER BY (l.status = 'paid_in_full') DESC, l.due_date ASC NULLS LAST, l.created_at ASC
      LIMIT 500`,
    [organizationId, locationId],
  );
  return rows.map((r) => {
    const snapshot = (typeof r.cart_snapshot === "string" ? JSON.parse(r.cart_snapshot) : r.cart_snapshot) as Partial<Cart>;
    return {
      id: r.id,
      status: r.status,
      customerName: [r.first_name, r.last_name].filter(Boolean).join(" ") || "Customer removed",
      customerPhone: r.phone || null,
      grandTotal: Number(r.grand_total),
      paid: Number(r.deposit_paid),
      balanceDue: Number(r.balance_due),
      dueDate: r.due_date ? new Date(r.due_date).toISOString() : null,
      createdAt: new Date(r.created_at).toISOString(),
      notes: r.notes || null,
      items: (snapshot.items ?? []).map((i) => ({ name: i.productName, variant: i.variantName, quantity: i.quantity })),
      payments: r.payments,
    };
  });
}
