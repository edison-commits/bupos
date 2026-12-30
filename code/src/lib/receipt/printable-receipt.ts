/**
 * The one receipt model behind every receipt the live register produces: the
 * on-screen preview, the Windows print job, the ESC/POS print job and a
 * reprint. Pure, so the server action, the offline cache and the tests all
 * share it. Amounts come from the committed sale and are never re-priced here.
 */

import type { ReceiptData } from "@/components/register/usePOSTerminal";
import { saleNumberOf } from "@/app/register/return-shared";
import { lineDiscountAmount } from "@/lib/cart/cart";
import type { CartLineItem } from "@/lib/cart/types";

export interface PrintableReceiptLine {
  name: string;
  variant: string;
  quantity: number;
  /** Price of one unit, including modifiers, before any line discount. */
  unitPrice: number;
  lineTotal: number;
  /** Positive amount taken off this line. Already part of `discountTotal`. */
  discount: number;
}

export interface PrintableReceipt {
  transactionId: string;
  /** Null while an offline sale waits to sync: the store has not numbered it. */
  saleNumber: string | null;
  kind: "sale" | "return";
  reprint: boolean;
  storeName: string;
  locationName: string;
  header?: string;
  footer?: string;
  cashierName: string;
  customerName?: string;
  /** ISO time of the original sale, also on a reprint. */
  timestamp: string;
  lines: PrintableReceiptLine[];
  subtotal: number;
  discountTotal: number;
  taxTotal: number;
  grandTotal: number;
  tenders: { type: string; amount: number }[];
  changeDue: number;
  referenceSaleNumber?: string;
  /** A return with no original sale. */
  noReceipt?: boolean;
  /** The customer's balance right after a refund to store credit. Left off a reprint, where it could be old. */
  storeCreditBalance?: number;
  /** The new sale, when the return was an exchange. `tenders` then holds only money given back. */
  exchange?: ReceiptExchange;
}

/** The new goods in an exchange, and what the customer paid on top of the returned ones. */
export interface ReceiptExchange {
  saleNumber: string;
  lines: PrintableReceiptLine[];
  total: number;
  /** As handed over, like `tenders`. */
  paid: { type: string; amount: number }[];
}

/** What the customer gets for money that isn't a sale: a layaway payment or a gift card. */
export interface PaymentReceipt {
  title: string;
  storeName: string;
  locationName: string;
  header?: string;
  footer?: string;
  cashierName: string;
  customerName?: string;
  timestamp: string;
  /** What the money was for, one line each. */
  details: string[];
  rows: { label: string; amount: number; strong?: boolean }[];
}

export interface ReceiptStoreInfo {
  storeName?: string;
  locationName: string;
  receiptHeader?: string;
  receiptFooter?: string;
}

export const DEFAULT_RECEIPT_FOOTER = "Thank you for shopping with us!";

const cents = (n: number) => Number((Number.isFinite(n) ? n : 0).toFixed(2));

export function tenderName(type: string): string {
  switch (type) {
    case "cash": return "Cash";
    case "card": return "Card";
    case "gift_card": return "Gift card";
    case "store_credit": return "Store credit";
    case "loyalty": return "Loyalty points";
    case "deposit": return "Paid earlier";
    case "exchange_credit": return "Exchange credit";
    default: return type.charAt(0).toUpperCase() + type.slice(1).replace(/_/g, " ");
  }
}

/** The snapshot fields a receipt line needs. Stored carts can miss some of them. */
export type ReceiptLineSource = Pick<CartLineItem, "productName" | "variantName" | "unitPrice" | "quantity"> &
  Partial<Pick<CartLineItem, "overridePrice" | "modifierTotal" | "lineDiscount" | "sku">>;

/** Many catalogs repeat the product inside the variant name ("Polo", "Polo M Navy"). */
function variantOnly(product: string, variant: string): string {
  if (variant === product) return "";
  return product && variant.startsWith(`${product} `) ? variant.slice(product.length).trim() : variant;
}

export function toReceiptLine(item: ReceiptLineSource): PrintableReceiptLine {
  const quantity = Number(item.quantity) || 0;
  const unitPrice = cents(Number(item.overridePrice ?? item.unitPrice) + (Number(item.modifierTotal) || 0));
  return {
    name: item.productName || item.sku || "Item",
    variant: variantOnly(item.productName ?? "", item.variantName ?? ""),
    quantity,
    unitPrice,
    lineTotal: cents(unitPrice * quantity),
    discount: cents(lineDiscountAmount(item as CartLineItem)),
  };
}

/**
 * The books store cash net of change; the screen holds the cash handed over.
 * A receipt always shows the cash handed over with the change under it, so a
 * reprint matches the first copy.
 */
export function tendersAsHandedOver(
  tenders: { type: string; amount: number }[],
  grandTotal: number,
  changeDue: number,
): { type: string; amount: number }[] {
  const rows = tenders.map((t) => ({ type: t.type, amount: cents(t.amount) }));
  const paid = cents(rows.reduce((sum, t) => sum + t.amount, 0));
  const netOfChange = changeDue > 0 && Math.abs(paid - grandTotal) < 0.005;
  if (!netOfChange) return rows;
  const lastCash = rows.map((t) => t.type).lastIndexOf("cash");
  if (lastCash === -1) return [...rows, { type: "cash", amount: cents(changeDue) }];
  return rows.map((t, i) => (i === lastCash ? { ...t, amount: cents(t.amount + changeDue) } : t));
}

/** The receipt on screen right after a sale or return, as a printable one. */
export function printableFromRegister(
  receipt: ReceiptData,
  info: ReceiptStoreInfo & { cashierName: string },
): PrintableReceipt {
  const { totals } = receipt;
  return {
    transactionId: receipt.transactionId,
    saleNumber: receipt.queued ? null : saleNumberOf(receipt.transactionId),
    kind: receipt.variant === "return" ? "return" : "sale",
    reprint: false,
    storeName: info.storeName || info.locationName,
    locationName: info.locationName,
    header: info.receiptHeader || undefined,
    footer: info.receiptFooter || undefined,
    cashierName: info.cashierName,
    customerName: receipt.cart.customerName || undefined,
    timestamp: receipt.timestamp,
    lines: receipt.cart.items.map(toReceiptLine),
    subtotal: cents(totals.subtotal + totals.modifiersTotal),
    discountTotal: cents(totals.discountTotal),
    taxTotal: cents(totals.taxTotal),
    grandTotal: cents(totals.grandTotal),
    tenders: receipt.exchange
      ? receipt.tenders.map((t) => ({ type: t.type, amount: cents(t.amount) }))
      : tendersAsHandedOver(receipt.tenders, totals.grandTotal, receipt.changeDue),
    changeDue: cents(receipt.changeDue),
    referenceSaleNumber: receipt.referenceSaleNumber,
    noReceipt: receipt.noReceipt,
    storeCreditBalance: receipt.storeCreditBalance,
    exchange: receipt.exchange && {
      saleNumber: receipt.exchange.saleNumber,
      lines: receipt.exchange.items.map(toReceiptLine),
      total: cents(receipt.exchange.total),
      paid: exchangeTendersAsHandedOver(receipt.exchange.tenders, receipt.changeDue),
    },
  };
}

/** The books hold what was paid on an exchange net of change, like any other sale. */
export function exchangeTendersAsHandedOver(paid: { type: string; amount: number }[], changeDue: number) {
  return tendersAsHandedOver(paid, cents(paid.reduce((sum, t) => sum + t.amount, 0)), changeDue);
}

/** The one amount the cashier has to act on, shown largest on the screen. */
export function receiptHeadline(r: PrintableReceipt): { label: string; amount: number } {
  if (r.kind === "sale") return { label: "Change due", amount: r.changeDue };
  if (!r.exchange) return { label: "Refund", amount: Math.abs(r.grandTotal) };
  if (r.changeDue > 0) return { label: "Change due", amount: r.changeDue };
  const total = (rows: { amount: number }[]) => cents(rows.reduce((sum, t) => sum + Math.abs(t.amount), 0));
  const refunded = total(r.tenders);
  if (refunded > 0) return { label: "Refund", amount: refunded };
  const paid = total(r.exchange.paid);
  return paid > 0 ? { label: "Customer paid", amount: paid } : { label: "Even exchange", amount: 0 };
}

/** The money rows under the totals, the same on screen, on paper and on a receipt printer. */
export function settlementRows(r: PrintableReceipt): { label: string; amount: number }[] {
  const rows = r.tenders.map((t) => ({
    label: r.kind === "return" ? `Refund, ${tenderName(t.type)}` : tenderName(t.type),
    amount: r.exchange ? Math.abs(t.amount) : t.amount,
  }));
  if (r.exchange) {
    rows.push(...r.exchange.paid.map((t) => ({ label: `Paid, ${tenderName(t.type)}`, amount: t.amount })));
    if (rows.length === 0) rows.push({ label: "Even exchange", amount: 0 });
  }
  if (r.changeDue > 0) rows.push({ label: "Change", amount: r.changeDue });
  return rows;
}

/** True when cash went in or out, so the cashier needs the drawer. */
export function touchesCash(receipt: Pick<PrintableReceipt, "tenders" | "changeDue" | "exchange">): boolean {
  return receipt.changeDue > 0
    || [...receipt.tenders, ...(receipt.exchange?.paid ?? [])].some((t) => t.type === "cash" && t.amount !== 0);
}
