"use client";

/**
 * The receipt as it looks on paper. The same markup is the preview on screen
 * and the page Windows prints, so what the cashier sees is what comes out.
 */

import { formatCurrency } from "@/lib/format";
import { DEFAULT_RECEIPT_FOOTER, settlementRows, type PaymentReceipt, type PrintableReceipt, type PrintableReceiptLine } from "@/lib/receipt/printable-receipt";

import "./receipt-paper.css";
import { useStoreTime } from "@/components/system/store-time-zone";

function Row({ label, amount, strong, testId }: { label: string; amount: number; strong?: boolean; testId?: string }) {
  return (
    <div className={`rp-row${strong ? " rp-row--strong" : ""}`} data-testid={testId}>
      <span>{label}</span>
      <span>{formatCurrency(amount)}</span>
    </div>
  );
}

/** Proof of money taken for a layaway or a gift card. */
export function PaymentPaper({ receipt: r }: { receipt: PaymentReceipt }) {
  const time = useStoreTime();
  return (
    <div className="rp-paper" data-testid="payment-paper">
      <div className="rp-center">
        {r.header && <div className="rp-text">{r.header}</div>}
        <strong className="rp-store">{r.storeName}</strong>
        {r.locationName !== r.storeName && <div>{r.locationName}</div>}
        <div>{time.dateTime(r.timestamp)}</div>
        <div>Cashier: {r.cashierName}</div>
        {r.customerName && <div>Customer: {r.customerName}</div>}
        <strong className="rp-mark">{r.title}</strong>
      </div>
      <div className="rp-section">
        {r.details.map((detail, i) => <div key={i}>{detail}</div>)}
      </div>
      <div className="rp-section">
        {r.rows.map((row) => <Row key={row.label} label={row.label} amount={row.amount} strong={row.strong} />)}
      </div>
      <div className="rp-center rp-section">
        <div className="rp-text">{r.footer || DEFAULT_RECEIPT_FOOTER}</div>
      </div>
    </div>
  );
}

function Lines({ lines }: { lines: PrintableReceiptLine[] }) {
  return lines.map((line, i) => (
    <div key={i} data-testid="receipt-line">
      <div>{line.name}{line.variant ? `, ${line.variant}` : ""}</div>
      <Row label={`${line.quantity} x ${formatCurrency(line.unitPrice)}`} amount={line.lineTotal} />
      {line.discount > 0 && <div>{formatCurrency(line.discount)} off this item</div>}
    </div>
  ));
}

export function ReceiptPaper({ receipt: r }: { receipt: PrintableReceipt }) {
  const time = useStoreTime();
  const isReturn = r.kind === "return";
  return (
    <div className="rp-paper" data-testid="receipt-paper">
      <div className="rp-center">
        {r.header && <div className="rp-text">{r.header}</div>}
        <strong className="rp-store">{r.storeName}</strong>
        {r.locationName !== r.storeName && <div>{r.locationName}</div>}
        <div>{time.dateTime(r.timestamp)}</div>
        <div>Cashier: {r.cashierName}</div>
        {r.customerName && <div>Customer: {r.customerName}</div>}
        {r.reprint && <strong className="rp-mark">REPRINT</strong>}
        {isReturn && <strong className="rp-mark">{r.exchange ? "EXCHANGE" : "RETURN"}</strong>}
        {r.noReceipt && <div>Without a receipt</div>}
        {isReturn && r.referenceSaleNumber && <div>Against sale {r.referenceSaleNumber}</div>}
      </div>

      {r.lines.length > 0 && (
        <div className="rp-section">
          {r.exchange && <strong>Returned items</strong>}
          <Lines lines={r.lines} />
        </div>
      )}

      <div className="rp-section">
        <Row label="Subtotal" amount={r.subtotal} />
        {r.discountTotal > 0 && <Row label="Discount" amount={-r.discountTotal} />}
        <Row label="Tax" amount={r.taxTotal} />
        <Row label={r.exchange ? "Returned value" : isReturn ? "Refund total" : "Total"} amount={r.grandTotal} strong />
      </div>

      {r.exchange && (
        <div className="rp-section" data-testid="receipt-exchange">
          <strong>New items, sale {r.exchange.saleNumber}</strong>
          <Lines lines={r.exchange.lines} />
          <Row label="New items with tax" amount={r.exchange.total} strong testId="receipt-exchange-row" />
        </div>
      )}

      <div className="rp-section" data-testid="receipt-tenders">
        {settlementRows(r).map((row, i) => (
          <Row key={i} label={row.label} amount={row.amount} testId={row.label === "Change" ? undefined : "receipt-tender-row"} />
        ))}
        {r.storeCreditBalance !== undefined && (
          <Row label="Store credit balance" amount={r.storeCreditBalance} testId="receipt-store-credit" />
        )}
      </div>

      <div className="rp-center rp-section">
        <div>
          {r.saleNumber
            ? `Sale ${r.saleNumber}`
            : "Saved offline. The sale number is added when the register reconnects."}
        </div>
        <div className="rp-text">{r.footer || DEFAULT_RECEIPT_FOOTER}</div>
      </div>
    </div>
  );
}
