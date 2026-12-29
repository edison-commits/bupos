"use server";

/**
 * Return items when the customer has no receipt.
 *
 * There is no original sale to check against, so the customer must be named and
 * the refund is today's price. It goes on store credit, or is paid in cash if a
 * manager approves the amount (Edison's choice, 2026-12-27).
 */
import { randomUUID } from "@/lib/uuid";
import { revalidatePath } from "next/cache";
import { requireRegisterPermission } from "@/lib/authz";
import { invalidateInventoryCache } from "@/lib/cache/inventory-cache";
import { formatCurrency } from "@/lib/format";
import { totalWithTax } from "@/lib/cart/total-with-tax";
import { RETURN_REASONS, type NoReceiptRefundMethod, type NoReceiptReturnLine } from "@/lib/returns/no-receipt";
import { orgTx } from "@/lib/supabase-rest";
import { RETURN_UUID_RE, saleNumberOf } from "./return-shared";

export interface NoReceiptReturnInput {
  /** Made once per return, so pressing the button twice records one return. */
  intentId: string;
  customerId: string;
  lines: NoReceiptReturnLine[];
  /** The refund on screen. The return is refused if prices have changed since. */
  expectedTotal: number;
  refundAs: NoReceiptRefundMethod;
  /** Cash only. From verifyManagerApproval with action type return_no_receipt. */
  approvalId?: string;
}

export type NoReceiptReturnResult =
  | {
      ok: true;
      duplicate: boolean;
      returnTransactionId: string;
      returnNumber: string;
      subtotal: number;
      tax: number;
      total: number;
      refundAs: NoReceiptRefundMethod;
      /** The customer's balance after a store credit refund. */
      storeCreditBalance: number | null;
    }
  | { ok: false; error: string };

function checkInput(input: NoReceiptReturnInput): string | null {
  if (!RETURN_UUID_RE.test(String(input?.intentId ?? ""))) return "This return could not be identified. Start it again.";
  if (!RETURN_UUID_RE.test(String(input.customerId ?? ""))) return "Choose the customer first.";
  if (input.refundAs !== "store_credit" && input.refundAs !== "cash") return "Choose store credit or cash.";
  if (input.refundAs === "cash" && !RETURN_UUID_RE.test(String(input.approvalId ?? ""))) {
    return "A manager must approve a cash refund with no receipt.";
  }
  if (!Array.isArray(input.lines) || input.lines.length === 0) return "Add the items coming back.";
  if (input.lines.length > 50) return "That is too many lines for one return.";
  for (const line of input.lines) {
    if (!RETURN_UUID_RE.test(String(line?.productVariantId ?? ""))) return "One of the items could not be identified.";
    if (!Number.isInteger(line.quantity) || line.quantity < 1 || line.quantity > 999) return "Check the quantities.";
    if (!RETURN_REASONS.includes(line.reason)) return "Choose a reason for each item.";
    if (line.destination !== "shelf" && line.destination !== "damaged") return "Choose where each item goes.";
  }
  return null;
}

export async function commitNoReceiptReturnAction(input: NoReceiptReturnInput): Promise<NoReceiptReturnResult> {
  const context = await requireRegisterPermission("register.open");
  if (!process.env.USE_POSTGRES) return { ok: false, error: "Returns need the store database." };
  const problem = checkInput(input);
  if (problem) return { ok: false, error: problem };

  const organizationId = context.employee.organizationId;
  const locationId = context.location.id;
  const employeeId = context.employee.id;
  const registerSessionId = context.registerSession.id;
  const idempotencyKey = `no-receipt:${organizationId}:${input.intentId}`;
  const returnId = randomUUID();

  const client = await orgTx(organizationId);
  let result: NoReceiptReturnResult;
  try {
    const refuse = async (error: string): Promise<NoReceiptReturnResult> => {
      await client.query("ROLLBACK");
      return { ok: false, error };
    };

    await client.query(`SELECT pg_advisory_xact_lock((('x' || substr(md5($1), 1, 16))::bit(64)::bigint))`, [idempotencyKey]);
    const { rows: done } = await client.query(
      `SELECT t.id, t.subtotal, t.tax_total, t.grand_total, t.tender_type, l.balance_after
         FROM transactions t
         LEFT JOIN store_credit_ledger l ON l.transaction_id = t.id AND l.organization_id = t.organization_id
        WHERE t.organization_id = $1 AND t.idempotency_key = $2`,
      [organizationId, idempotencyKey],
    );
    if (done[0]) {
      const row = done[0] as Record<string, string>;
      await client.query("ROLLBACK");
      return {
        ok: true,
        duplicate: true,
        returnTransactionId: row.id,
        returnNumber: saleNumberOf(row.id),
        subtotal: -Number(row.subtotal),
        tax: -Number(row.tax_total),
        total: -Number(row.grand_total),
        refundAs: row.tender_type as NoReceiptRefundMethod,
        storeCreditBalance: row.balance_after == null ? null : Number(row.balance_after),
      };
    }

    // Same lock as a sale, so the shift can't close halfway through.
    await client.query(`SELECT id FROM register_sessions WHERE id = $1 AND organization_id = $2 FOR UPDATE`, [
      registerSessionId,
      organizationId,
    ]);
    const { rows: customers } = await client.query(
      `SELECT tax_exempt, trim(concat_ws(' ', first_name, last_name)) AS name FROM customers WHERE id = $1 AND organization_id = $2 AND is_active = true FOR UPDATE`,
      [input.customerId, organizationId],
    );
    if (!customers[0]) return await refuse("That customer was not found. Choose the customer again.");

    const variantIds = [...new Set(input.lines.map((l) => l.productVariantId))];
    const { rows: variants } = await client.query(
      `SELECT pv.id, pv.name, pv.sku, pv.price, p.name AS product_name
         FROM product_variants pv
         JOIN products p ON p.id = pv.product_id AND p.organization_id = pv.organization_id
        WHERE pv.id = ANY($1::uuid[]) AND pv.organization_id = $2`,
      [variantIds, organizationId],
    );
    const itemById = new Map((variants as Record<string, string>[]).map((v) => [v.id, v]));
    if (itemById.size !== variantIds.length) return await refuse("One of the items is no longer in the catalog.");

    // A tax-exempt customer never paid the tax, so none is given back.
    const taxRate = (customers[0] as { tax_exempt: boolean }).tax_exempt ? 0 : context.location.taxRate ?? 0;
    const refund = totalWithTax(
      input.lines.map((l) => ({ price: Number(itemById.get(l.productVariantId)!.price), quantity: l.quantity })),
      taxRate,
    );
    if (refund.total <= 0) return await refuse("These items have no price today, so there is nothing to refund.");
    if (Math.abs(refund.total - Number(input.expectedTotal)) > 0.005 || !Number.isFinite(Number(input.expectedTotal))) {
      return await refuse(
        `The refund is now ${formatCurrency(refund.total)} because a price or tax rate changed. Reload the register and start the return again.`,
      );
    }

    let approvedBy: string | null = null;
    if (input.refundAs === "cash") {
      // The cash leaves this register's drawer, so its count has to include it.
      const { rows: shift } = await client.query(
        `SELECT id FROM shifts WHERE id = $1 AND organization_id = $2 AND status = 'open' FOR UPDATE`,
        [context.activeShift?.id ?? null, organizationId],
      );
      if (!shift[0]) return await refuse("Open the cash drawer before giving cash back.");
      // check-pool-org-filter: scoped-by-register-session-cookie
      const { rows: approvals } = await client.query(
        `UPDATE register_session_exceptions
            SET status = 'consumed'
          WHERE id = $1 AND register_session_id = $2 AND status = 'pending'
            AND exception_code = 'return_no_receipt'
            AND expires_at > now()
            AND $3::numeric <= approved_amount
          RETURNING approved_by`,
        [input.approvalId, registerSessionId, refund.total],
      );
      if (!approvals[0]) return await refuse("That approval has expired or was for a smaller amount. Ask the manager again.");
      approvedBy = (approvals[0] as { approved_by: string }).approved_by;
    }

    const items = input.lines.map((l) => {
      const item = itemById.get(l.productVariantId)!;
      return {
        productVariantId: l.productVariantId,
        productName: item.product_name,
        variantName: item.name,
        sku: item.sku,
        unitPrice: Number(item.price),
        quantity: l.quantity,
        reason: l.reason,
        destination: l.destination,
      };
    });
    const units = items.reduce((sum, i) => sum + i.quantity, 0);
    const reason = [...new Set(items.map((i) => i.reason))].join(", ");

    await client.query(
      `INSERT INTO transactions (id, organization_id, location_id, register_session_id, employee_id, customer_id,
         cart_snapshot, subtotal, discount_total, tax_total, grand_total,
         tender_type, amount_tendered, change_due, status, idempotency_key)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 0, $9, $10, $12, $10, 0, 'completed', $11)`,
      [
        returnId, organizationId, locationId, registerSessionId, employeeId, input.customerId,
        JSON.stringify({ items, isReturn: true, noReceipt: true, reason, customerName: (customers[0] as { name: string }).name, ...(approvedBy ? { approvedBy } : {}) }),
        -refund.subtotal, -refund.tax, -refund.total, idempotencyKey, input.refundAs,
      ],
    );
    await client.query(
      `INSERT INTO transaction_tenders (id, transaction_id, tender_type, amount, is_refund, metadata)
       VALUES ($1, $2, $3, $4, true, $5)`,
      [randomUUID(), returnId, input.refundAs, -refund.total, JSON.stringify({ is_return: "true", no_receipt: "true", reason })],
    );
    let storeCreditBalance: number | null = null;
    if (input.refundAs === "store_credit") {
      const { rows: balances } = await client.query(
        `UPDATE customers SET store_credit_balance = store_credit_balance + $1, updated_at = now()
          WHERE id = $2 AND organization_id = $3 RETURNING store_credit_balance`,
        [refund.total, input.customerId, organizationId],
      );
      storeCreditBalance = Number((balances[0] as { store_credit_balance: string }).store_credit_balance);
      await client.query(
        `INSERT INTO store_credit_ledger
           (id, organization_id, customer_id, transaction_type, amount, balance_after, employee_id, transaction_id, reason)
         VALUES ($1, $2, $3, 'refund', $4, $5, $6, $7, $8)`,
        [
          randomUUID(), organizationId, input.customerId, refund.total, storeCreditBalance,
          employeeId, returnId, `Return without a receipt: ${reason}`,
        ],
      );
    }

    await client.query(
      `INSERT INTO transaction_events (id, transaction_id, actor_employee_id, event_kind, notes, payload)
       VALUES ($1, $2, $3, 'transaction_placeholder', $4, $5)`,
      [
        randomUUID(), returnId, employeeId,
        `Return without a receipt by ${context.employee.displayName}: ${units} unit(s), ${formatCurrency(refund.total)} ${input.refundAs === "cash" ? "cash" : "store credit"}`,
        JSON.stringify({
          location_id: locationId,
          register_session_id: registerSessionId,
          customer_id: input.customerId,
          item_count: String(units),
          refund_subtotal: refund.subtotal.toFixed(2),
          refund_tax: refund.tax.toFixed(2),
          grand_total: (-refund.total).toFixed(2),
          refund_tenders: [{ type: input.refundAs, amount: refund.total }],
          reason,
          is_return: "true",
          no_receipt: "true",
        }),
      ],
    );
    await client.query(
      `INSERT INTO audit_events (id, organization_id, location_id, actor_employee_id, entity_type, entity_id, event_kind, payload, created_at)
       VALUES ($1, $2, $3, $4, 'transaction', $5, 'return_processed', $6, now())`,
      [
        randomUUID(), organizationId, locationId, employeeId, returnId,
        JSON.stringify({
          no_receipt: true,
          reason,
          item_count: units,
          refund_grand_total: refund.total.toFixed(2),
          refund_tenders: [{ type: input.refundAs, amount: refund.total }],
          customer_id: input.customerId,
          approved_by: approvedBy,
          approval_id: approvedBy ? input.approvalId : null,
          register_session_id: registerSessionId,
        }),
      ],
    );

    const toShelf = new Map<string, number>();
    for (const l of input.lines) {
      if (l.destination === "shelf") toShelf.set(l.productVariantId, (toShelf.get(l.productVariantId) ?? 0) + l.quantity);
    }
    if (toShelf.size > 0) {
      const ids = [...toShelf.keys()].sort();
      await client.query(
        `WITH back AS (
           INSERT INTO inventory_levels AS il (organization_id, product_variant_id, location_id, on_hand, received_at)
           SELECT $1, item.id, $2, item.qty, now() FROM unnest($4::uuid[], $5::int[]) AS item(id, qty)
           ON CONFLICT (product_variant_id, location_id)
           DO UPDATE SET on_hand = il.on_hand + EXCLUDED.on_hand, updated_at = now() WHERE il.organization_id = $1
           RETURNING il.id, il.product_variant_id, il.on_hand
         )
         INSERT INTO inventory_adjustments
           (organization_id, inventory_level_id, product_variant_id, location_id, employee_id, reason, delta, resulting_on_hand)
         SELECT $1, back.id, back.product_variant_id, $2, $3, 'return', item.qty, back.on_hand
           FROM back JOIN unnest($4::uuid[], $5::int[]) AS item(id, qty) ON item.id = back.product_variant_id`,
        [organizationId, locationId, employeeId, ids, ids.map((id) => toShelf.get(id)!)],
      );
    }

    // check-pool-org-filter: scoped-by-register-session-cookie
    await client.query(`UPDATE register_sessions SET last_transaction_id = $1, updated_at = now() WHERE id = $2`, [
      returnId,
      registerSessionId,
    ]);
    await client.query("COMMIT");
    result = {
      ok: true,
      duplicate: false,
      returnTransactionId: returnId,
      returnNumber: saleNumberOf(returnId),
      ...refund,
      refundAs: input.refundAs,
      storeCreditBalance,
    };
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    const { safeErr } = await import("@/lib/logging/safe-err");
    console.error("[no-receipt-return] failed:", safeErr(e));
    return { ok: false, error: "The return was not saved. Try again." };
  } finally {
    client.release();
  }

  invalidateInventoryCache(organizationId);
  const { invalidateStoreCache } = await import("@/lib/persistence/postgres-read-store");
  invalidateStoreCache(organizationId);
  revalidatePath("/register");
  return result;
}
