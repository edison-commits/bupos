import { totalWithTax } from "@/lib/cart/total-with-tax";
import type { RegisterConfig } from "@/lib/config/register-config";
import { formatCurrency } from "@/lib/format";
import { takeSoldStock } from "@/lib/inventory/sold-stock";
import { randomUUID } from "@/lib/uuid";
import type { LayawayActor } from "./layaway-service";
import {
  RegisterPaymentError,
  recordRegisterPayment,
  type DbClient,
  type RegisterPaymentTender,
} from "./register-payments";

/**
 * Special orders at the register: the store does not have the item, the
 * customer pays a deposit, and the sale happens at pickup.
 *
 *   start    saves the order and takes the deposit
 *   advance  marks it arrived, then marks the customer as told
 *   pick up  takes the balance, takes the stock, and records the sale
 *   cancel   gives the deposit back the way it was paid
 *
 * Every function runs inside the caller's transaction and throws
 * RegisterPaymentError with a message the cashier can act on.
 */

export type SpecialOrderActor = LayawayActor;

export type SpecialOrderStatus = "requested" | "ordered" | "received" | "ready" | "fulfilled" | "cancelled";

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

async function audit(client: DbClient, actor: SpecialOrderActor, orderId: string, eventKind: string, payload: Record<string, unknown>) {
  await client.query(
    `INSERT INTO audit_events
       (id, organization_id, location_id, actor_employee_id, entity_type, entity_id, event_kind, payload, created_at)
     VALUES ($1, $2, $3, $4, 'special_order', $5, $6, $7, now())`,
    [randomUUID(), actor.organizationId, actor.locationId, actor.employeeId, orderId, eventKind, JSON.stringify(payload)],
  );
}

export interface StartSpecialOrderInput {
  /** Made once per order on screen, so pressing the button twice saves one order. */
  intentId: string;
  customerId: string;
  lines: { productVariantId: string; quantity: number }[];
  /** The total on screen. The order is refused if prices have changed since. */
  expectedTotal: number;
  /** 0 takes the order without a deposit. */
  deposit: number;
  tenderType: RegisterPaymentTender;
  cardReference?: string;
  neededBy?: string;
  notes?: string;
  taxRate: number;
}

export async function startSpecialOrder(
  client: DbClient,
  actor: SpecialOrderActor,
  input: StartSpecialOrderInput,
): Promise<{ orderId: string; total: number; deposit: number; duplicate: boolean }> {
  const orgId = actor.organizationId;
  await client.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [`special-order:${orgId}:${input.intentId}`]);
  const { rows: existing } = await client.query(
    `SELECT id, deposit_paid FROM special_orders WHERE organization_id = $1 AND idempotency_key = $2`,
    [orgId, input.intentId],
  );
  if (existing[0]) {
    return { orderId: existing[0].id, total: input.expectedTotal, deposit: Number(existing[0].deposit_paid), duplicate: true };
  }

  if (input.lines.length === 0) throw new RegisterPaymentError("Add an item first.");
  if (input.lines.length > 100) throw new RegisterPaymentError("That is too many lines for one order.");
  if (input.lines.some((l) => !Number.isInteger(l.quantity) || l.quantity < 1 || l.quantity > 10_000)) {
    throw new RegisterPaymentError("Check the quantities.");
  }
  if (input.neededBy && !/^\d{4}-\d{2}-\d{2}$/.test(input.neededBy)) throw new RegisterPaymentError("Check the date.");

  const { rows: customers } = await client.query(
    `SELECT tax_exempt FROM customers WHERE id = $1 AND organization_id = $2 AND is_active = true`,
    [input.customerId, orgId],
  );
  if (!customers[0]) throw new RegisterPaymentError("That customer was not found. Choose the customer again.");

  const { rows: variants } = await client.query(
    `SELECT id, price FROM product_variants WHERE id = ANY($1::uuid[]) AND organization_id = $2 AND is_active = true`,
    [[...new Set(input.lines.map((l) => l.productVariantId))], orgId],
  );
  const priceById = new Map(variants.map((v) => [v.id as string, Number(v.price)]));
  const lines = input.lines.map((l) => {
    const price = priceById.get(l.productVariantId);
    if (!price) throw new RegisterPaymentError("One of the items has no price or is no longer sold.");
    return { ...l, price };
  });
  const taxRate = customers[0].tax_exempt === true ? 0 : input.taxRate;
  const { total } = totalWithTax(lines, taxRate);
  if (!(Math.abs(total - input.expectedTotal) <= 0.005)) {
    throw new RegisterPaymentError(
      `The total is now ${formatCurrency(total)} because a price or tax rate changed. Reload the register and start the order again.`,
    );
  }
  const deposit = round2(input.deposit);
  if (!Number.isFinite(deposit) || deposit < 0) throw new RegisterPaymentError("Check the deposit amount.");
  if (deposit > total + 0.005) throw new RegisterPaymentError(`The deposit can't be more than ${formatCurrency(total)}.`);

  const orderId = randomUUID();
  await client.query(
    `INSERT INTO special_orders
       (id, organization_id, location_id, customer_id, request_notes, deposit_due, deposit_paid, needed_by,
        created_by_employee_id, tax_rate, idempotency_key)
     VALUES ($1, $2, $3, $4, $5, $6, $6, $7, $8, $9, $10)`,
    [
      orderId, orgId, actor.locationId, input.customerId, input.notes?.trim().slice(0, 500) || null,
      deposit, input.neededBy || null, actor.employeeId, taxRate, input.intentId,
    ],
  );
  await client.query(
    `INSERT INTO special_order_lines (organization_id, special_order_id, product_variant_id, quantity, unit_price)
     SELECT $1, $2, line.id, line.qty, line.price
       FROM unnest($3::uuid[], $4::int[], $5::numeric[]) AS line(id, qty, price)`,
    [orgId, orderId, lines.map((l) => l.productVariantId), lines.map((l) => l.quantity), lines.map((l) => l.price)],
  );
  if (deposit > 0) {
    await recordRegisterPayment(client, {
      ...actor, kind: "special_order_deposit", tenderType: input.tenderType, amount: deposit,
      referenceId: orderId, customerId: input.customerId, cardReference: input.cardReference,
      idempotencyKey: `special-order:${orderId}:deposit`, note: "Special order deposit",
    });
  }
  await audit(client, actor, orderId, "special_order_created", {
    customer_id: input.customerId, total: total.toFixed(2), deposit: deposit.toFixed(2), tender_type: deposit > 0 ? input.tenderType : null,
  });
  return { orderId, total, deposit, duplicate: false };
}

interface OrderLine {
  product_variant_id: string;
  quantity: number;
  unit_price: string;
  sku: string;
  variant_name: string;
  product_name: string;
}

async function lockOrder(client: DbClient, actor: SpecialOrderActor, orderId: string) {
  const { rows } = await client.query(
    `SELECT so.id, so.status, so.location_id, so.customer_id, so.deposit_paid, so.sale_transaction_id,
            COALESCE(so.tax_rate, CASE WHEN c.tax_exempt THEN 0 ELSE l.tax_rate END, 0) AS tax_rate
       FROM special_orders so
       JOIN customers c ON c.id = so.customer_id AND c.organization_id = $2
       JOIN locations l ON l.id = so.location_id AND l.organization_id = $2
      WHERE so.id = $1 AND so.organization_id = $2
      FOR UPDATE OF so`,
    [orderId, actor.organizationId],
  );
  const order = rows[0];
  if (!order) throw new RegisterPaymentError("That order was not found.");
  if (order.location_id !== actor.locationId) {
    throw new RegisterPaymentError("This order belongs to another store. Use a register there.");
  }
  return order as {
    id: string; status: SpecialOrderStatus; customer_id: string; deposit_paid: string; sale_transaction_id: string | null; tax_rate: string;
  };
}

/** Arrived in the store, or the customer has been told. */
export async function advanceSpecialOrder(client: DbClient, actor: SpecialOrderActor, orderId: string, to: "received" | "ready") {
  const order = await lockOrder(client, actor, orderId);
  if (order.status === to) return;
  const allowed: SpecialOrderStatus[] = to === "received" ? ["requested", "ordered"] : ["received"];
  if (!allowed.includes(order.status)) {
    throw new RegisterPaymentError("This order has changed since it was opened. Open it again to see where it is.");
  }
  await client.query(`UPDATE special_orders SET status = $1, updated_at = now() WHERE id = $2 AND organization_id = $3`, [
    to, orderId, actor.organizationId,
  ]);
  await audit(client, actor, orderId, to === "received" ? "special_order_arrived" : "special_order_customer_told", {});
}

/** What was paid on this order, less anything handed back, by cash and card. */
async function paidByTender(client: DbClient, organizationId: string, orderId: string) {
  const { rows } = await client.query(
    `SELECT tender_type, SUM(CASE WHEN direction = 'in' THEN amount ELSE -amount END)::numeric AS amount
       FROM register_payments
      WHERE organization_id = $1 AND kind = 'special_order_deposit' AND reference_id = $2
      GROUP BY tender_type ORDER BY tender_type`,
    [organizationId, orderId],
  );
  return rows
    .map((r) => ({ tenderType: r.tender_type as RegisterPaymentTender, amount: Number(r.amount) }))
    .filter((r) => r.amount > 0);
}

export async function pickUpSpecialOrder(
  client: DbClient,
  actor: SpecialOrderActor,
  input: { orderId: string; expectedBalance: number; tenderType: RegisterPaymentTender; cardReference?: string },
  loyalty: RegisterConfig["loyalty"],
): Promise<{ transactionId: string; total: number; collected: number; duplicate: boolean }> {
  const orgId = actor.organizationId;
  const order = await lockOrder(client, actor, input.orderId);
  const { rows } = await client.query(
    `SELECT sol.product_variant_id, sol.quantity, sol.unit_price, pv.sku, pv.name AS variant_name, p.name AS product_name
       FROM special_order_lines sol
       JOIN product_variants pv ON pv.id = sol.product_variant_id AND pv.organization_id = $1
       JOIN products p ON p.id = pv.product_id AND p.organization_id = $1
      WHERE sol.organization_id = $1 AND sol.special_order_id = $2
      ORDER BY sol.created_at, sol.id`,
    [orgId, order.id],
  );
  const lines = rows as OrderLine[];
  const taxRate = Number(order.tax_rate);
  const { subtotal, tax, total } = totalWithTax(lines.map((l) => ({ price: Number(l.unit_price), quantity: l.quantity })), taxRate);

  if (order.status === "fulfilled" && order.sale_transaction_id) {
    return { transactionId: order.sale_transaction_id, total, collected: 0, duplicate: true };
  }
  if (order.status === "cancelled") throw new RegisterPaymentError("This order was cancelled.");
  if (order.status !== "received" && order.status !== "ready") {
    throw new RegisterPaymentError("Mark the order as arrived first.");
  }
  if (total <= 0) throw new RegisterPaymentError("This order has no prices. Cancel it and take the order again.");

  const { rows: shifts } = await client.query(
    `SELECT id FROM shifts WHERE id = $1 AND organization_id = $2 AND location_id = $3 AND status = 'open' FOR UPDATE`,
    [actor.shiftId, orgId, actor.locationId],
  );
  if (!shifts[0]) throw new RegisterPaymentError("The cash drawer is closed. Open it, then try again.");

  const deposits = await paidByTender(client, orgId, order.id);
  const balance = round2(total - deposits.reduce((sum, d) => sum + d.amount, 0));
  if (!(Math.abs(balance - input.expectedBalance) <= 0.005)) {
    throw new RegisterPaymentError(`${formatCurrency(balance)} is still owed on this order. Open it again and check the amount.`);
  }

  // The deposits were counted in the drawers that took them. A `deposit` row
  // settles that part of the sale without counting the money again, and
  // `paid_by` sends a later return back the way the customer paid.
  const tenders: { type: string; amount: number; metadata: Record<string, string> }[] = deposits.map((d) => ({
    type: "deposit", amount: d.amount, metadata: { special_order_id: order.id, paid_by: d.tenderType },
  }));
  if (balance > 0) {
    const slip = input.cardReference?.trim().slice(0, 64);
    tenders.push({
      type: input.tenderType, amount: balance,
      metadata: input.tenderType === "card" && slip ? { terminal_ref: slip } : {},
    });
  }

  const transactionId = randomUUID();
  const points = Math.round(total * loyalty.earnRatePerDollar);
  const tenderType = tenders.length === 1 ? tenders[0].type : "split";
  const items = lines.map((l) => ({
    id: randomUUID(), productVariantId: l.product_variant_id, productName: l.product_name, variantName: l.variant_name,
    sku: l.sku, unitPrice: Number(l.unit_price), quantity: l.quantity, modifierIds: [], modifierTotal: 0,
  }));
  const units = items.reduce((sum, i) => sum + i.quantity, 0);
  await client.query(
    `INSERT INTO transactions
       (id, organization_id, location_id, register_session_id, employee_id, customer_id, cart_snapshot,
        subtotal, discount_total, tax_total, grand_total, tender_type, amount_tendered, change_due,
        status, idempotency_key, points_earned)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 0, $9, $10, $11, $10, 0, 'completed', $12, $13)`,
    [
      transactionId, orgId, actor.locationId, actor.registerSessionId, actor.employeeId, order.customer_id,
      JSON.stringify({ items, taxRate, customerId: order.customer_id, status: "checked_out", specialOrderId: order.id }),
      subtotal, tax, total, tenderType, `special-order:${order.id}`, points,
    ],
  );
  for (const t of tenders) {
    await client.query(
      `INSERT INTO transaction_tenders (id, transaction_id, tender_type, amount, metadata) VALUES ($1, $2, $3, $4, $5)`,
      [randomUUID(), transactionId, t.type, t.amount, JSON.stringify(t.metadata)],
    );
  }
  // The back office sales reports read these events.
  await client.query(
    `INSERT INTO transaction_events (id, transaction_id, actor_employee_id, event_kind, notes, payload)
     VALUES ($1, $2, $3, 'transaction_placeholder', 'Special order picked up', $4)`,
    [
      randomUUID(), transactionId, actor.employeeId,
      JSON.stringify({
        location_id: actor.locationId, register_session_id: actor.registerSessionId, customer_id: order.customer_id,
        item_count: units, grand_total: total.toFixed(2), tender_count: tenders.length, primary_tender_type: tenderType,
        change_due: "0.00", special_order_id: order.id,
      }),
    ],
  );

  const quantities = new Map<string, number>();
  for (const i of items) quantities.set(i.productVariantId, (quantities.get(i.productVariantId) ?? 0) + i.quantity);
  await takeSoldStock(client, { organizationId: orgId, locationId: actor.locationId, employeeId: actor.employeeId, quantities });

  await client.query(
    `UPDATE customers SET loyalty_points = loyalty_points + $1, total_spend = total_spend + $2,
            visit_count = visit_count + 1, updated_at = now()
      WHERE id = $3 AND organization_id = $4`,
    [points, total, order.customer_id, orgId],
  );
  await client.query(
    `UPDATE special_orders SET status = 'fulfilled', sale_transaction_id = $1, updated_at = now()
      WHERE id = $2 AND organization_id = $3`,
    [transactionId, order.id, orgId],
  );
  await audit(client, actor, order.id, "special_order_picked_up", {
    transaction_id: transactionId, total: total.toFixed(2), collected: balance.toFixed(2),
  });
  return { transactionId, total, collected: balance, duplicate: false };
}

/**
 * Cancel and give the whole deposit back, cash as cash and card on the card.
 * Cash follows the same rule as any cash out: at or over the limit, a cashier
 * needs a manager.
 */
export async function cancelSpecialOrder(
  client: DbClient,
  actor: SpecialOrderActor,
  input: { orderId: string; approvalId?: string },
  rule: { cashLimit: number; isManager: boolean },
): Promise<{ refunded: { tenderType: RegisterPaymentTender; amount: number }[] }> {
  const orgId = actor.organizationId;
  const order = await lockOrder(client, actor, input.orderId);
  if (order.status === "cancelled") return { refunded: [] };
  if (order.status === "fulfilled") throw new RegisterPaymentError("This order was picked up. Use a return instead.");

  const refunded = await paidByTender(client, orgId, order.id);
  const cash = refunded.find((r) => r.tenderType === "cash")?.amount ?? 0;
  if (cash >= rule.cashLimit && !rule.isManager) {
    const { rows } = await client.query(
      `UPDATE register_session_exceptions
          SET status = 'consumed'
        WHERE id::text = $1 AND register_session_id = $2 AND status = 'pending'
          AND exception_code = 'cash_payout' AND expires_at > now() AND $3::numeric <= approved_amount
        RETURNING id`,
      [input.approvalId ?? "", actor.registerSessionId, cash],
    );
    if (!rows[0]) throw new RegisterPaymentError(`A manager must approve giving back ${formatCurrency(cash)} in cash.`);
  }
  for (const r of refunded) {
    await recordRegisterPayment(client, {
      ...actor, kind: "special_order_deposit", direction: "out", tenderType: r.tenderType, amount: r.amount,
      referenceId: order.id, customerId: order.customer_id,
      idempotencyKey: `special-order:${order.id}:refund:${r.tenderType}`, note: "Special order deposit refund",
    });
  }
  await client.query(
    `UPDATE special_orders SET status = 'cancelled', deposit_paid = 0, updated_at = now() WHERE id = $1 AND organization_id = $2`,
    [order.id, orgId],
  );
  await audit(client, actor, order.id, "special_order_cancelled", {
    refunded: refunded.map((r) => ({ tender_type: r.tenderType, amount: r.amount.toFixed(2) })), approval_id: input.approvalId ?? null,
  });
  return { refunded };
}

export interface SpecialOrderSummary {
  id: string;
  status: SpecialOrderStatus;
  customerName: string;
  customerPhone: string | null;
  items: { name: string; variant: string; quantity: number }[];
  total: number;
  balanceDue: number;
  payments: { id: string; tenderType: RegisterPaymentTender; amount: number; createdAt: string }[];
  neededBy: string | null;
  expectedAt: string | null;
  notes: string | null;
  createdAt: string;
  orderedAt: string | null;
  receivedAt: string | null;
  customerToldAt: string | null;
}

const iso = (value: unknown) => (value ? new Date(value as string).toISOString() : null);

/** Open orders for one store, arrived ones first. */
export async function listOpenSpecialOrders(client: DbClient, organizationId: string, locationId: string): Promise<SpecialOrderSummary[]> {
  const { rows } = await client.query(
    `SELECT so.id, so.status, so.request_notes, so.needed_by::text AS needed_by, so.created_at, so.ordered_at, so.received_at,
            so.customer_told_at, po.expected_at, c.first_name, c.last_name, c.phone,
            COALESCE(so.tax_rate, CASE WHEN c.tax_exempt THEN 0 ELSE l.tax_rate END, 0) AS tax_rate,
            (SELECT COALESCE(json_agg(json_build_object('name', p.name, 'variant', pv.name, 'quantity', sol.quantity,
                               'price', sol.unit_price::float8) ORDER BY sol.created_at, sol.id), '[]'::json)
               FROM special_order_lines sol
               JOIN product_variants pv ON pv.id = sol.product_variant_id AND pv.organization_id = $1
               JOIN products p ON p.id = pv.product_id AND p.organization_id = $1
              WHERE sol.special_order_id = so.id AND sol.organization_id = $1) AS items,
            (SELECT COALESCE(json_agg(json_build_object('id', rp.id, 'tenderType', rp.tender_type,
                               'amount', rp.amount::float8, 'createdAt', rp.created_at) ORDER BY rp.created_at), '[]'::json)
               FROM register_payments rp
              WHERE rp.organization_id = $1 AND rp.kind = 'special_order_deposit' AND rp.reference_id = so.id
                AND rp.direction = 'in') AS payments
       FROM special_orders so
       JOIN customers c ON c.id = so.customer_id AND c.organization_id = $1
       JOIN locations l ON l.id = so.location_id AND l.organization_id = $1
       LEFT JOIN purchase_orders po ON po.id = so.purchase_order_id AND po.organization_id = $1
      WHERE so.organization_id = $1 AND so.location_id = $2 AND so.status IN ('requested', 'ordered', 'received', 'ready')
      ORDER BY (so.status IN ('received', 'ready')) DESC, so.created_at ASC
      LIMIT 500`,
    [organizationId, locationId],
  );
  return rows.map((r) => {
    const items = r.items as { name: string; variant: string; quantity: number; price: number }[];
    const payments = r.payments as SpecialOrderSummary["payments"];
    const { total } = totalWithTax(items, Number(r.tax_rate));
    return {
      id: r.id,
      status: r.status,
      customerName: [r.first_name, r.last_name].filter(Boolean).join(" "),
      customerPhone: r.phone || null,
      items: items.map(({ name, variant, quantity }) => ({ name, variant, quantity })),
      total,
      balanceDue: round2(total - payments.reduce((sum, p) => sum + p.amount, 0)),
      payments,
      neededBy: r.needed_by,
      expectedAt: iso(r.expected_at),
      notes: r.request_notes || null,
      createdAt: iso(r.created_at)!,
      orderedAt: iso(r.ordered_at),
      receivedAt: iso(r.received_at),
      customerToldAt: iso(r.customer_told_at),
    };
  });
}
