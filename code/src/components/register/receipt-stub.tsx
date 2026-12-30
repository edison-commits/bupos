"use client";

/**
 * The screen after a sale or return: change due, then print, email or no
 * receipt, beside the receipt itself. Amounts come from the checkout result
 * snapshot in usePOSTerminal (`receipt`), never from client arithmetic.
 */

import { useEffect, useRef, useState } from "react";

import { BpButton } from "./bp-button";
import { ReceiptEmailForm } from "./receipt-email-form";
import { ReceiptPaper } from "./receipt-paper";
import type { ReceiptPrinter } from "./use-receipt-printer";
import type { ReceiptData } from "./usePOSTerminal";
import { formatCurrency } from "@/lib/format";
import { PRACTICE_RECEIPT_MARK } from "@/lib/practice/constants";
import { receiptHeadline, touchesCash, type PrintableReceipt } from "@/lib/receipt/printable-receipt";

import "./receipt-stub.css";

export interface ReceiptStubProps {
  receipt: ReceiptData;
  /** The same receipt in its printable form (preview, print and reprint). */
  printable: PrintableReceipt;
  printer: ReceiptPrinter;
  isOnline: boolean;
  isManager: boolean;
  onNewSale: () => void;
  /** WEB-8 G2: void the committed sale (approval-gated; store once-guard). */
  onVoid?: () => void;
  voiding?: boolean;
  /** Practice mode: the screen says so, and the real drawer stays shut. */
  practice?: boolean;
}

export function ReceiptStub({
  receipt, printable, printer, isOnline, isManager, onNewSale, onVoid, voiding, practice,
}: ReceiptStubProps) {
  // WEB-7 (t_77b2cd65): a return is visually distinct from a sale at a glance,
  // and names the sale it refunds (plus the exchange's sale leg, when paired).
  const isReturn = printable.kind === "return";
  const headline = receiptHeadline(printable);
  const [emailOpen, setEmailOpen] = useState(false);

  // ── Cash drawer ───────────────────────────────────────────────────────────
  // One opening belongs to this sale. After it, the button goes away, and any
  // further opening is a recorded no-sale from the register menu.
  const usesCash = touchesCash(printable);
  const [drawerOpened, setDrawerOpened] = useState(false);
  const autoOpenedRef = useRef(false);
  const { settings, loaded, openDrawer, print } = printer;
  const direct = settings.connection === "serial";
  const slip = {
    reason: printable.exchange ? `Exchange ${printable.saleNumber}` : isReturn ? "Cash refund" : `Cash sale ${printable.saleNumber ?? "saved offline"}`,
    cashierName: printable.cashierName,
  };
  const openForSale = async () => {
    if (await openDrawer(slip)) setDrawerOpened(true);
  };
  useEffect(() => {
    if (!loaded || autoOpenedRef.current) return;
    autoOpenedRef.current = true;
    if (usesCash && !practice && direct && settings.openDrawerOnCash) void openForSale();
    // Runs once, as soon as the printer settings are known.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded]);

  return (
    <div className="rs-backdrop" role="dialog" aria-modal="true" aria-label={isReturn ? "Return receipt" : "Sale receipt"} data-testid="receipt-stub">
      <div className="rs-panel">
        {practice && (
          <div className="rs-practice" data-testid="receipt-practice-marker">
            {PRACTICE_RECEIPT_MARK}
          </div>
        )}
        <div className="rs-actions">
          <div className="rs-done">
            <div className="rs-head">
              <span className="rs-title">{printable.exchange ? "Exchange complete" : isReturn ? "Return complete" : "Sale complete"}</span>
              <span className="rs-salenum" data-testid="receipt-sale-number">
                {printable.saleNumber ? `#${printable.saleNumber}` : "Not numbered yet"}
              </span>
            </div>
            <div className="rs-duelabel" data-testid="receipt-headline">{headline.label}</div>
            <div className="rs-due" data-testid={isReturn ? "receipt-refund" : "receipt-change"}>{formatCurrency(headline.amount)}</div>
            <div className="rs-totalrow">
              <span>{printable.exchange ? "Returned value" : isReturn ? "Refund total" : "Total"}</span>
              <span data-testid="receipt-total">{formatCurrency(printable.grandTotal)}</span>
            </div>
            {printable.exchange && (
              <div className="rs-totalrow">
                <span>New items</span>
                <span data-testid="receipt-exchange-total">{formatCurrency(printable.exchange.total)}</span>
              </div>
            )}
          </div>

          {isReturn && (
            <p className="rs-note" data-testid="receipt-return-marker">
              {printable.noReceipt ? "Return without a receipt" : `${printable.exchange ? "Exchange" : "Return"} against sale #${printable.referenceSaleNumber ?? "unknown"}`}
            </p>
          )}
          {/* WEB-9: this sale is durably in the offline outbox and awaits the
              reconciler's commit. Queued is NOT committed (ADR-0002 lesson 2). */}
          {!isReturn && receipt.queued && (
            <p className="rs-note rs-note--warn" data-testid="receipt-queued-marker">
              Saved offline. This sale will sync when the register reconnects.
            </p>
          )}

          <BpButton label="Print receipt" size="primary" isDisabled={printer.busy} onClick={() => { void print(printable); }} data-testid="receipt-print">
            Print receipt
          </BpButton>

          {usesCash && !drawerOpened && !practice && (
            <BpButton label="Open cash drawer" isDisabled={printer.busy} onClick={() => { void openForSale(); }} data-testid="receipt-open-drawer">
              Open cash drawer
            </BpButton>
          )}

          {printer.notice && (
            <p className={`rs-note rs-note--${printer.notice.tone}`} role={printer.notice.tone === "error" ? "alert" : "status"} data-testid="printer-notice">
              {printer.notice.text}
            </p>
          )}

          {!isReturn && (receipt.queued ? (
            <p className="rs-note">To email this receipt, open Reprint a receipt after the sale syncs.</p>
          ) : emailOpen ? (
            <ReceiptEmailForm transactionId={receipt.transactionId} isOnline={isOnline} isManager={isManager} />
          ) : (
            <BpButton label="Email receipt" onClick={() => setEmailOpen(true)} data-testid="receipt-email">
              Email receipt
            </BpButton>
          ))}

          <BpButton label="Start the next sale" onClick={onNewSale} data-testid="receipt-new-sale">
            Start a new sale
          </BpButton>

          {/* WEB-8 G2: void the committed sale (once, store-enforced). Only a
              sale offers it — a return is already a correction. */}
          {!isReturn && onVoid && (
            <button type="button" className="rs-void" onClick={onVoid} disabled={voiding} data-testid="void-sale">
              {voiding ? "Voiding…" : "Void sale"}
            </button>
          )}
        </div>

        <ReceiptPaper receipt={printable} />
      </div>
    </div>
  );
}
