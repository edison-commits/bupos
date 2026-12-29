"use client";

/**
 * Printing and the cash drawer after money that isn't a sale: a layaway payment
 * or a gift card. The money is already saved, so nothing here can undo it.
 */

import { useEffect, useRef, useState } from "react";

import { findReceipt } from "@/app/register/receipt-lookup-action";
import type { PaymentReceipt, ReceiptStoreInfo } from "@/lib/receipt/printable-receipt";

import type { ReceiptPrinter } from "./use-receipt-printer";

export interface SlipSetup {
  printer: ReceiptPrinter;
  practice?: boolean;
  info: ReceiptStoreInfo & { cashierName: string };
}

export function paymentReceipt(
  setup: SlipSetup,
  payment: Pick<PaymentReceipt, "title" | "details" | "rows" | "customerName">,
): PaymentReceipt {
  const { info } = setup;
  return {
    ...payment,
    storeName: info.storeName || info.locationName,
    locationName: info.locationName,
    header: info.receiptHeader || undefined,
    footer: info.receiptFooter || undefined,
    cashierName: info.cashierName,
    timestamp: new Date().toISOString(),
  };
}

function Notice({ printer }: { printer: ReceiptPrinter }) {
  if (!printer.notice) return null;
  return (
    <p className={printer.notice.tone === "error" ? "sp-error" : "sp-note"} role={printer.notice.tone === "error" ? "alert" : "status"} data-testid="printer-notice">
      {printer.notice.text}
    </p>
  );
}

/** Mount it once per payment: a direct printer opens the drawer for cash by itself. */
function CashDrawerButton({ setup, reason }: { setup: SlipSetup; reason: string }) {
  const { printer, practice, info } = setup;
  const { settings, loaded, openDrawer } = printer;
  const [opened, setOpened] = useState(false);
  const autoOpenedRef = useRef(false);
  const open = async () => {
    if (await openDrawer({ reason, cashierName: info.cashierName })) setOpened(true);
  };
  useEffect(() => {
    if (!loaded || autoOpenedRef.current) return;
    autoOpenedRef.current = true;
    if (!practice && settings.connection === "serial" && settings.openDrawerOnCash) void open();
    // Runs once, as soon as the printer settings are known.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded]);

  if (opened || practice) return null;
  return (
    <button type="button" className="bp-btn" disabled={printer.busy} onClick={() => void open()} data-testid="payment-open-drawer">
      Open cash drawer
    </button>
  );
}

/** The receipt for money that isn't a sale, and the drawer when it was cash. */
export function PaymentSlip({ setup, receipt, cash }: { setup: SlipSetup; receipt: PaymentReceipt; cash: boolean }) {
  const { printer } = setup;
  return (
    <>
      <div className="sp-actions">
        <button type="button" className="bp-btn" disabled={printer.busy} onClick={() => void printer.printPayment(receipt)} data-testid="payment-print">
          Print receipt
        </button>
        {cash && <CashDrawerButton setup={setup} reason={receipt.title} />}
      </div>
      <Notice printer={printer} />
    </>
  );
}

/** The sale receipt for a layaway or special order that was just picked up. */
export function PickupReceipt({ setup, transactionId, cash = false }: { setup: SlipSetup; transactionId: string; cash?: boolean }) {
  const { printer } = setup;
  const [error, setError] = useState<string | null>(null);
  const print = async () => {
    setError(null);
    try {
      const found = await findReceipt(transactionId);
      if (found.ok) await printer.print({ ...found.receipt, reprint: false });
      else setError(found.error);
    } catch {
      setError("Could not load the receipt. Try again, or use Reprint a receipt in the register menu.");
    }
  };
  return (
    <>
      <div className="sp-actions">
        <button type="button" className="bp-btn" disabled={printer.busy} onClick={() => void print()} data-testid="payment-print">
          Print receipt
        </button>
        {cash && <CashDrawerButton setup={setup} reason="Balance paid at pickup" />}
      </div>
      {error && <p className="sp-error" role="alert">{error}</p>}
      <Notice printer={printer} />
    </>
  );
}
