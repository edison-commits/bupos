"use client";

/**
 * Find an earlier receipt and print or email it again. Online the list comes
 * from the store; offline it is the copies this register kept when it sold.
 */

import { useCallback, useEffect, useState, type FormEvent } from "react";

import { findReceipt, listRecentReceipts } from "@/app/register/receipt-lookup-action";
import { formatCurrency } from "@/lib/format";
import { DEGRADATION_MATRIX } from "@/lib/offline/degradation-matrix";
import { getCachedReceipts } from "@/lib/offline/idb-store";
import type { PrintableReceipt } from "@/lib/receipt/printable-receipt";
import { BpButton } from "./bp-button";
import { BpTouchInput } from "./bp-touch-input";
import { ReceiptEmailForm } from "./receipt-email-form";
import { ReceiptPaper } from "./receipt-paper";
import { usePanelKeys } from "./use-panel-keys";
import type { ReceiptPrinter } from "./use-receipt-printer";

import "./receipt-stub.css";
import { useStoreTime } from "@/components/system/store-time-zone";

/** Offline, every saved copy can be looked up, but only the newest are listed. */
const LIST_LENGTH = 20;

interface ReceiptChoice {
  transactionId: string;
  saleNumber: string;
  timestamp: string;
  grandTotal: number;
  cashierName: string;
  kind: "sale" | "return";
  /** Present for this register's own copies, which open without the store. */
  copy?: PrintableReceipt;
}

export interface ReprintPanelProps {
  printer: ReceiptPrinter;
  isOnline: boolean;
  isManager: boolean;
  onClose: () => void;
}

/** This register's own copies, as issued. Copies saved before this feature have none. */
async function cachedChoices(): Promise<ReceiptChoice[]> {
  const cached = await getCachedReceipts();
  return cached.flatMap(({ printable }) => (printable?.saleNumber ? [{
    transactionId: printable.transactionId,
    saleNumber: printable.saleNumber,
    timestamp: printable.timestamp,
    grandTotal: printable.grandTotal,
    cashierName: printable.cashierName,
    kind: printable.kind,
    copy: { ...printable, reprint: true },
  }] : []));
}

export function ReprintPanel({ printer, isOnline, isManager, onClose }: ReprintPanelProps) {
  const time = useStoreTime();
  const [choices, setChoices] = useState<ReceiptChoice[] | null>(null);
  const [selected, setSelected] = useState<PrintableReceipt | null>(null);
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    setError(null);
    (isOnline ? listRecentReceipts() : cachedChoices())
      .then((rows) => { if (current) setChoices(rows); })
      .catch(() => {
        if (!current) return;
        setChoices([]);
        setError("Recent receipts could not be loaded. Close this and try again.");
      });
    return () => { current = false; };
  }, [isOnline]);

  usePanelKeys(onClose);

  const open = useCallback(async (reference: string) => {
    const wanted = reference.trim().replace(/^#/, "").toUpperCase();
    if (!wanted) return;
    setError(null);
    printer.clearNotice();
    const copy = choices?.find((c) => c.saleNumber === wanted || c.transactionId.toUpperCase() === wanted)?.copy;
    if (copy) { setSelected(copy); return; }
    if (!isOnline) {
      setError("That receipt is not saved on this register. Reconnect to look it up.");
      return;
    }
    setBusy(true);
    try {
      const result = await findReceipt(wanted);
      if (result.ok) setSelected(result.receipt);
      else setError(result.error);
    } catch {
      setError("The receipt could not be loaded. Check the connection and try again.");
    } finally {
      setBusy(false);
    }
  }, [choices, isOnline, printer]);

  const search = (e: FormEvent) => {
    e.preventDefault();
    void open(query);
  };

  return (
    <div className="rs-backdrop" role="dialog" aria-modal="true" aria-label="Reprint a receipt" data-testid="reprint-panel">
      {selected ? (
        <div className="rs-panel">
          <div className="rs-actions">
            <h2 className="rs-heading">Receipt #{selected.saleNumber}</h2>
            <BpButton label="Print receipt" size="primary" isDisabled={printer.busy} onClick={() => { void printer.print(selected); }} data-testid="reprint-print">
              Print receipt
            </BpButton>
            {printer.notice && (
              <p className={`rs-note rs-note--${printer.notice.tone}`} role={printer.notice.tone === "error" ? "alert" : "status"}>{printer.notice.text}</p>
            )}
            {selected.kind === "sale" && (
              <ReceiptEmailForm key={selected.transactionId} transactionId={selected.transactionId} isOnline={isOnline} isManager={isManager} />
            )}
            <BpButton label="Back to the list" onClick={() => setSelected(null)}>Back to the list</BpButton>
            <BpButton label="Close" onClick={onClose}>Close</BpButton>
          </div>
          <ReceiptPaper receipt={selected} />
        </div>
      ) : (
        <div className="rs-panel rs-panel--single">
          <h2 className="rs-heading">Reprint a receipt</h2>
          {!isOnline && <p className="rs-note" role="status" data-testid="reprint-offline">{DEGRADATION_MATRIX.receipt_reprint.degradedNote}</p>}
          <form className="rs-search" onSubmit={search}>
            <BpTouchInput
              label="Sale number"
              isLabelHidden={false}
              value={query}
              onChange={(v: string) => setQuery(v)}
              width="100%"
              hasAutoFocus
              data-testid="reprint-query"
            />
            <BpButton label="Find" type="submit" isDisabled={!query.trim() || busy} data-testid="reprint-find">Find</BpButton>
          </form>
          {error && <p className="rs-note rs-note--error" role="alert" data-testid="reprint-error">{error}</p>}
          {choices === null ? (
            <p className="rs-note" role="status">Loading recent receipts…</p>
          ) : choices.length === 0 ? (
            !error && <p className="rs-note">No recent receipts.</p>
          ) : (
            <ul className="rs-list" aria-label="Recent receipts">
              {choices.slice(0, LIST_LENGTH).map((c) => (
                <li key={c.transactionId}>
                  <button type="button" className="rs-listbtn" disabled={busy} onClick={() => { void open(c.transactionId); }} data-testid="reprint-choice">
                    <span>
                      <strong>{c.kind === "return" ? "Return " : ""}#{c.saleNumber}</strong>
                      <span className="rs-listsub">{time.dateTime(c.timestamp)}, {c.cashierName}</span>
                    </span>
                    <span className="rs-listamount">{formatCurrency(c.grandTotal)}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          <BpButton label="Close" onClick={onClose} data-testid="reprint-close">Close</BpButton>
        </div>
      )}
    </div>
  );
}
