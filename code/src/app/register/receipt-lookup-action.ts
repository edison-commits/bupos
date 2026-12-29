"use server";

/**
 * Receipts for reprinting. Read-only: every amount is read from the stored
 * transaction, never recalculated, so a reprint matches what was charged.
 */

import { requireRegisterPermission } from "@/lib/authz";
import { orgQuery } from "@/lib/supabase-rest";
import {
  tendersAsHandedOver,
  toReceiptLine,
  type PrintableReceipt,
  type ReceiptLineSource,
} from "@/lib/receipt/printable-receipt";
import { RETURN_SALE_NUMBER_ERROR, RETURN_UUID_RE, saleNumberOf } from "./return-shared";

export interface RecentReceipt {
  transactionId: string;
  saleNumber: string;
  timestamp: string;
  grandTotal: number;
  cashierName: string;
  itemCount: number;
  kind: "sale" | "return";
}

export type ReceiptLookupResult =
  | { ok: true; receipt: PrintableReceipt }
  | { ok: false; error: string };

const RECENT_LIMIT = 20;

interface StoredSnapshot {
  items?: ReceiptLineSource[];
  customerName?: string;
  isReturn?: boolean;
  noReceipt?: boolean;
  originalTransactionId?: string;
}

function parseSnapshot(raw: unknown): StoredSnapshot {
  const value = typeof raw === "string" ? JSON.parse(raw) : raw;
  return (value ?? {}) as StoredSnapshot;
}

/** The latest completed sales and returns at this register's store. */
export async function listRecentReceipts(): Promise<RecentReceipt[]> {
  const context = await requireRegisterPermission("register.open");
  if (!process.env.USE_POSTGRES) return [];
  const organizationId = context.employee.organizationId;
  const { rows } = await orgQuery(
    organizationId,
    `SELECT t.id, t.created_at, t.grand_total, t.cart_snapshot, e.display_name AS cashier_name
       FROM transactions t
       LEFT JOIN employees e ON e.id = t.employee_id AND e.organization_id = $1
      WHERE t.organization_id = $1 AND t.location_id = $2 AND t.status = 'completed'
      ORDER BY t.created_at DESC
      LIMIT ${RECENT_LIMIT}`,
    [organizationId, context.location.id],
  );
  return rows.map((row) => {
    const snapshot = parseSnapshot(row.cart_snapshot);
    return {
      transactionId: String(row.id),
      saleNumber: saleNumberOf(String(row.id)),
      timestamp: new Date(row.created_at as string).toISOString(),
      grandTotal: Number(row.grand_total) || 0,
      cashierName: String(row.cashier_name ?? ""),
      itemCount: (snapshot.items ?? []).reduce((sum, i) => sum + (Number(i.quantity) || 0), 0),
      kind: snapshot.isReturn ? "return" : "sale",
    };
  });
}

/** One receipt, by the number printed on it or by its full transaction id. */
export async function findReceipt(rawQuery: string): Promise<ReceiptLookupResult> {
  const context = await requireRegisterPermission("register.open");
  if (!process.env.USE_POSTGRES) return { ok: false, error: "Reprinting needs the store database." };
  const organizationId = context.employee.organizationId;

  const query = String(rawQuery ?? "").trim().replace(/^#/, "");
  const isId = RETURN_UUID_RE.test(query);
  if (!isId && !/^[0-9a-f]{8}$/i.test(query)) return { ok: false, error: RETURN_SALE_NUMBER_ERROR };

  const { rows } = await orgQuery(
    organizationId,
    `SELECT t.id, t.created_at, t.discount_total, t.tax_total, t.grand_total, t.change_due, t.cart_snapshot,
            e.display_name AS cashier_name, l.name AS location_name,
            o.name AS store_name, o.receipt_header, o.receipt_footer
       FROM transactions t
       JOIN organizations o ON o.id = t.organization_id
       JOIN locations l ON l.id = t.location_id AND l.organization_id = $1
       LEFT JOIN employees e ON e.id = t.employee_id AND e.organization_id = $1
      WHERE t.organization_id = $1 AND t.status = 'completed'
        AND (($2::uuid IS NOT NULL AND t.id = $2::uuid)
             OR ($3::text IS NOT NULL AND left(upper(replace(t.id::text, '-', '')), 8) = $3::text))
      ORDER BY t.created_at DESC
      LIMIT 1`,
    [organizationId, isId ? query : null, isId ? null : query.toUpperCase()],
  );
  const row = rows[0];
  if (!row) return { ok: false, error: "No completed sale matches that number." };

  const transactionId = String(row.id);
  const { rows: tenderRows } = await orgQuery(
    organizationId,
    `SELECT tt.tender_type, tt.amount, tt.metadata
       FROM transaction_tenders tt
       JOIN transactions t ON t.id = tt.transaction_id AND t.organization_id = $2
      WHERE tt.transaction_id = $1
      ORDER BY tt.created_at ASC, tt.id ASC`,
    [transactionId, organizationId],
  );

  // Change handed back is kept on a tender row; the column is 0 for those sales.
  let changeDue = Number(row.change_due) || 0;
  for (const t of tenderRows) {
    const recorded = Number((t.metadata as Record<string, string> | null)?.change_due);
    if (recorded > 0) changeDue = recorded;
  }

  const snapshot = parseSnapshot(row.cart_snapshot);
  const grandTotal = Number(row.grand_total) || 0;
  const taxTotal = Number(row.tax_total) || 0;
  const discountTotal = Number(row.discount_total) || 0;
  return {
    ok: true,
    receipt: {
      transactionId,
      saleNumber: saleNumberOf(transactionId),
      kind: snapshot.isReturn ? "return" : "sale",
      reprint: true,
      storeName: String(row.store_name || row.location_name),
      locationName: String(row.location_name),
      header: (row.receipt_header as string | null) || undefined,
      footer: (row.receipt_footer as string | null) || undefined,
      cashierName: String(row.cashier_name ?? ""),
      customerName: snapshot.customerName || undefined,
      timestamp: new Date(row.created_at as string).toISOString(),
      lines: (snapshot.items ?? []).map(toReceiptLine),
      // The stored subtotal leaves out modifiers, so work back from the total.
      subtotal: Number((grandTotal - taxTotal + discountTotal).toFixed(2)),
      discountTotal,
      taxTotal,
      grandTotal,
      tenders: tendersAsHandedOver(
        tenderRows.map((t) => ({ type: String(t.tender_type), amount: Number(t.amount) })),
        grandTotal,
        changeDue,
      ),
      changeDue,
      noReceipt: snapshot.noReceipt === true || undefined,
      referenceSaleNumber: snapshot.originalTransactionId ? saleNumberOf(snapshot.originalTransactionId) : undefined,
    },
  };
}
