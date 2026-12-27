"use client";

/**
 * WEB-6 minimal receipt stub (card t_406ef922).
 *
 * Scope is deliberately small: sale number + totals + tenders + change due.
 * The full receipt surface (printing, mark sections, email, reprint) is
 * out of this card; this view only proves the committed sale reads back to
 * the cashier. Amounts come from the checkout result snapshot in
 * usePOSTerminal (`receipt`), never from client arithmetic.
 */

import { BpButton } from "./bp-button";
import type { ReceiptData } from "./usePOSTerminal";
import { formatCurrency } from "@/lib/format";
import { PRACTICE_RECEIPT_MARK } from "@/lib/practice/constants";

import "./receipt-stub.css";

export interface ReceiptStubProps {
  receipt: ReceiptData;
  employeeName: string;
  locationName: string;
  storeName?: string;
  onNewSale: () => void;
  /** WEB-8 G2: void the committed sale (approval-gated; store once-guard). */
  onVoid?: () => void;
  voiding?: boolean;
  /** Practice mode: the receipt says so. */
  practice?: boolean;
}

function tenderLabel(type: string): string {
  switch (type) {
    case "cash": return "CASH";
    case "card": return "CREDIT";
    case "gift_card": return "GIFT CARD";
    case "store_credit": return "STORE CREDIT";
    case "loyalty": return "LOYALTY";
    case "deposit": return "PAID EARLIER";
    default: return type.toUpperCase();
  }
}

export function ReceiptStub({ receipt, employeeName, locationName, storeName, onNewSale, onVoid, voiding, practice }: ReceiptStubProps) {
  const saleNumber = receipt.transactionId.replace(/-/g, "").slice(0, 8).toUpperCase();
  const t = receipt.totals;
  // WEB-7 (t_77b2cd65): the RETURN marker mirrors the WPF COPY-mark convention —
  // a return stub is visually distinct from a sale stub at a glance, and names
  // the sale it refunds (plus the exchange's sale leg, when paired).
  const isReturn = receipt.variant === "return";

  return (
    <div className="rs-backdrop" role="dialog" aria-modal="true" aria-label={isReturn ? "Return receipt" : "Sale receipt"} data-testid="receipt-stub">
      <div className="rs-panel">
        {practice && (
          <div className="rs-practice" data-testid="receipt-practice-marker">
            {PRACTICE_RECEIPT_MARK}
          </div>
        )}
        <div className="rs-head">
          <span className="rs-title">{isReturn ? "RETURN COMPLETE" : "SALE COMPLETE"}</span>
          <span className="rs-salenum" data-testid="receipt-sale-number">#{saleNumber}</span>
        </div>
        <div className="rs-meta">
          {storeName ? <span>{storeName}</span> : null}
          <span>{locationName}</span>
          <span>{employeeName}</span>
          <span>{new Date(receipt.timestamp).toLocaleString()}</span>
        </div>
        {isReturn && (
          <div className="rs-returnref" data-testid="receipt-return-marker">
            RETURN — against sale #{receipt.referenceSaleNumber ?? "?????????"}
          </div>
        )}
        {/* WEB-9: the QUEUED marker — this sale is durably in the offline
          outbox (IndexedDB put resolved) and awaits the reconciler's commit.
          Honest state naming per ADR-0002 lesson 2: queued is NOT committed. */}
        {!isReturn && receipt.queued && (
          <div className="rs-queued" data-testid="receipt-queued-marker">
            QUEUED — WILL SYNC WHEN ONLINE
          </div>
        )}

        <div className="rs-body">
          <div className="rs-row">
            <span>Subtotal</span>
            <span className="rs-money">{formatCurrency(t.subtotal + t.modifiersTotal)}</span>
          </div>
          {t.discountTotal > 0 && (
            <div className="rs-row">
              <span>Discount</span>
              <span className="rs-money">−{formatCurrency(t.discountTotal)}</span>
            </div>
          )}
          <div className="rs-row">
            <span>Tax</span>
            <span className="rs-money">{formatCurrency(t.taxTotal)}</span>
          </div>
          <div className="rs-totalrow">
            <span className="rs-totallabel">{isReturn ? "REFUND TOTAL" : "TOTAL"}</span>
            <span className="rs-total" data-testid="receipt-total">{formatCurrency(t.grandTotal)}</span>
          </div>

          <div className="rs-tenders" data-testid="receipt-tenders">
            {receipt.tenders.map((tender, i) => (
              <div className="rs-row rs-tenderrow" key={`${tender.type}-${i}`} data-testid="receipt-tender-row">
                <span>{isReturn ? `REFUND · ${tenderLabel(tender.type)}` : tenderLabel(tender.type)}</span>
                <span className="rs-money">{formatCurrency(tender.amount)}</span>
              </div>
            ))}
          </div>
          {isReturn && receipt.exchangeSaleNumber && (
            <div className="rs-row" data-testid="receipt-exchange-row">
              <span>EXCHANGE SALE #{receipt.exchangeSaleNumber}</span>
              <span className="rs-money">{formatCurrency(receipt.exchangeTotal ?? 0)}</span>
            </div>
          )}
          {!isReturn && (
            <div className="rs-row rs-changerow">
              <span>Change due</span>
              <span className="rs-change" data-testid="receipt-change">{formatCurrency(receipt.changeDue)}</span>
            </div>
          )}
        </div>

        {/* WEB-8 G2: void the committed sale (once, store-enforced). Only a
            sale stub offers it — a return stub is already a correction. */}
        {!isReturn && onVoid && (
          <button
            type="button"
            onClick={onVoid}
            disabled={voiding}
            data-testid="void-sale"
            style={{ width: "100%", marginBottom: 8, borderRadius: 4, border: "1px solid #fca5a5", background: "#fff", color: "#b91c1c", padding: "10px 12px", fontWeight: 700, fontSize: 14, cursor: voiding ? "default" : "pointer", opacity: voiding ? 0.5 : 1 }}
          >
            {voiding ? "VOIDING…" : "VOID SALE"}
          </button>
        )}

        <BpButton
          label="Start the next sale"
          size="primary"
          onClick={onNewSale}
          className="rs-newbtn"
          style={{ width: "100%", borderRadius: 4 }}
          data-testid="receipt-new-sale"
        >
          NEW SALE
        </BpButton>
      </div>
    </div>
  );
}
