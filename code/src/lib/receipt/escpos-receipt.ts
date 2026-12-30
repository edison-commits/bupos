import { formatCurrency, formatDateTime } from "@/lib/format";
import { ESCPOSBuilder } from "./escpos";
import { DEFAULT_RECEIPT_FOOTER, settlementRows, type PaymentReceipt, type PrintableReceipt, type PrintableReceiptLine } from "./printable-receipt";

export type PaperWidth = 80 | 58;

const CHARS_PER_LINE: Record<PaperWidth, number> = { 80: 48, 58: 32 };

/** Break text at spaces so a long name or footer never runs off the paper. */
export function wrapText(text: string, width: number): string[] {
  const out: string[] = [];
  for (const paragraph of text.split(/\r?\n/)) {
    let line = "";
    for (let word of paragraph.split(/\s+/).filter(Boolean)) {
      while (word.length > width) {
        if (line) { out.push(line); line = ""; }
        out.push(word.slice(0, width));
        word = word.slice(width);
      }
      if (!word) continue;
      if (line && line.length + 1 + word.length > width) { out.push(line); line = word; }
      else line = line ? `${line} ${word}` : word;
    }
    out.push(line);
  }
  return out;
}

/** A layaway or gift card payment as commands for an ESC/POS printer. */
export function formatPaymentReceipt(r: PaymentReceipt, paper: PaperWidth = 80): Uint8Array {
  const width = CHARS_PER_LINE[paper];
  const b = new ESCPOSBuilder(width);
  const wrapped = (text: string) => { for (const line of wrapText(text, width)) b.line(line); };

  b.init().align("center");
  if (r.header) wrapped(r.header);
  b.doubleHeight(true).bold(true);
  wrapped(r.storeName);
  b.doubleHeight(false).bold(false);
  if (r.locationName !== r.storeName) wrapped(r.locationName);
  b.line(formatDateTime(r.timestamp));
  wrapped(`Cashier: ${r.cashierName}`);
  if (r.customerName) wrapped(`Customer: ${r.customerName}`);
  b.bold(true);
  wrapped(r.title);
  b.bold(false).align("left").separator();
  for (const detail of r.details) wrapped(detail);
  b.separator();
  for (const row of r.rows) b.bold(row.strong === true).columns(row.label, formatCurrency(row.amount));
  b.bold(false).feed().align("center");
  wrapped(r.footer || DEFAULT_RECEIPT_FOOTER);
  return b.cut().build();
}

/** The receipt as commands for an ESC/POS printer. */
export function formatPrintableReceipt(r: PrintableReceipt, paper: PaperWidth = 80): Uint8Array {
  const width = CHARS_PER_LINE[paper];
  const b = new ESCPOSBuilder(width);
  const wrapped = (text: string) => { for (const line of wrapText(text, width)) b.line(line); };

  b.init().align("center");
  if (r.header) wrapped(r.header);
  b.doubleHeight(true).bold(true);
  wrapped(r.storeName);
  b.doubleHeight(false).bold(false);
  if (r.locationName !== r.storeName) wrapped(r.locationName);
  b.line(formatDateTime(r.timestamp));
  wrapped(`Cashier: ${r.cashierName}`);
  if (r.customerName) wrapped(`Customer: ${r.customerName}`);
  if (r.reprint) b.bold(true).line("*** REPRINT ***").bold(false);
  if (r.kind === "return") {
    b.bold(true).line(r.exchange ? "EXCHANGE" : "RETURN").bold(false);
    if (r.noReceipt) b.line("Without a receipt");
    if (r.referenceSaleNumber) b.line(`Against sale ${r.referenceSaleNumber}`);
  }
  b.align("left").separator();

  const items = (lines: PrintableReceiptLine[]) => {
    for (const line of lines) {
      wrapped(line.variant ? `${line.name}, ${line.variant}` : line.name);
      b.columns(`  ${line.quantity} x ${formatCurrency(line.unitPrice)}`, formatCurrency(line.lineTotal));
      if (line.discount > 0) b.line(`  ${formatCurrency(line.discount)} off this item`);
    }
  };
  if (r.exchange) b.line("Returned items");
  items(r.lines);
  if (r.lines.length > 0) b.separator();

  b.columns("Subtotal", formatCurrency(r.subtotal));
  if (r.discountTotal > 0) b.columns("Discount", formatCurrency(-r.discountTotal));
  b.columns("Tax", formatCurrency(r.taxTotal));
  b.bold(true).columns(r.exchange ? "Returned value" : r.kind === "return" ? "Refund total" : "Total", formatCurrency(r.grandTotal)).bold(false);
  b.separator();

  if (r.exchange) {
    b.line(`New items, sale ${r.exchange.saleNumber}`);
    items(r.exchange.lines);
    b.separator();
    b.bold(true).columns("New items with tax", formatCurrency(r.exchange.total)).bold(false);
    b.separator();
  }

  for (const row of settlementRows(r)) b.columns(row.label, formatCurrency(row.amount));
  if (r.storeCreditBalance !== undefined) b.columns("Store credit balance", formatCurrency(r.storeCreditBalance));

  b.feed().align("center");
  if (r.saleNumber) b.line(`Sale ${r.saleNumber}`);
  else wrapped("Saved offline. The sale number is added when the register reconnects.");
  b.feed();
  wrapped(r.footer || DEFAULT_RECEIPT_FOOTER);
  return b.cut().build();
}
