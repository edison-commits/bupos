"use server";

/**
 * Receipts for reprinting. Read-only: every amount is read from the stored
 * transaction, never recalculated, so a reprint matches what was charged.
 */

import { requireRegisterPermission } from "@/lib/authz";
import { orgQuery } from "@/lib/supabase-rest";
import { isExchangeCredit } from "@/lib/register/deposit-tender";
import {
  exchangeTendersAsHandedOver,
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
  /** On the return half of an exchange: the sale of the new items. */
  exchangeSaleTransactionId?: string;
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

type Metadata = Record<string, string> | null;

/** The money on a transaction. Change handed back is kept on a tender row. */
async function readTenders(organizationId: string, transactionId: string) {
  const { rows } = await orgQuery(
    organizationId,
    `SELECT tt.tender_type, tt.amount, tt.metadata
       FROM transaction_tenders tt
       JOIN transactions t ON t.id = tt.transaction_id AND t.organization_id = $2
      WHERE tt.transaction_id = $1
      ORDER BY tt.created_at ASC, tt.id ASC`,
    [transactionId, organizationId],
  );
  let changeDue = 0;
  for (const t of rows) {
    const recorded = Number((t.metadata as Metadata)?.change_due);
    if (recorded > 0) changeDue = recorded;
  }
  const tenders = rows.map((t) => ({
    type: isExchangeCredit(String(t.tender_type), t.metadata as Metadata) ? "exchange_credit" : String(t.tender_type),
    amount: Number(t.amount),
  }));
  return { tenders, changeDue };
}

const realMoney = (t: { type: string }) => t.type !== "exchange_credit";

/** The new items of an exchange, for the receipt that covers both halves. */
async function readExchange(organizationId: string, saleId: string) {
  const { rows } = await orgQuery(
    organizationId,
    `SELECT grand_total, cart_snapshot FROM transactions
      WHERE id = $1 AND organization_id = $2 AND status = 'completed'`,
    [saleId, organizationId],
  );
  if (!rows[0]) return null;
  const { tenders, changeDue } = await readTenders(organizationId, saleId);
  return {
    changeDue,
    exchange: {
      saleNumber: saleNumberOf(saleId),
      lines: (parseSnapshot(rows[0].cart_snapshot).items ?? []).map(toReceiptLine),
      total: Number(rows[0].grand_total) || 0,
      paid: exchangeTendersAsHandedOver(tenders.filter(realMoney), changeDue),
    },
  };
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
  const stored = await readTenders(organizationId, transactionId);
  const snapshot = parseSnapshot(row.cart_snapshot);
  const grandTotal = Number(row.grand_total) || 0;
  const taxTotal = Number(row.tax_total) || 0;
  const discountTotal = Number(row.discount_total) || 0;
  const exchanged = snapshot.isReturn && snapshot.exchangeSaleTransactionId
    ? await readExchange(organizationId, snapshot.exchangeSaleTransactionId)
    : null;
  // The column is 0 for sales that keep the change on a tender row.
  const changeDue = exchanged?.changeDue || stored.changeDue || Number(row.change_due) || 0;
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
      tenders: exchanged
        ? stored.tenders.filter(realMoney)
        : tendersAsHandedOver(stored.tenders, grandTotal, changeDue),
      changeDue,
      noReceipt: snapshot.noReceipt === true || undefined,
      referenceSaleNumber: snapshot.originalTransactionId ? saleNumberOf(snapshot.originalTransactionId) : undefined,
      exchange: exchanged?.exchange,
    },
  };
}
