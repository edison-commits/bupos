"use client";

/**
 * The register's receipt printer and cash drawer, for the sell screen. Picks
 * the route saved for this computer (see receipt-printer.ts) and turns every
 * outcome into one short notice. Printing never affects the sale itself.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { createPortal, flushSync } from "react-dom";

import { formatPaymentReceipt, formatPrintableReceipt } from "@/lib/receipt/escpos-receipt";
import type { PaymentReceipt, PrintableReceipt } from "@/lib/receipt/printable-receipt";
import {
  DEFAULT_PRINTER_SETTINGS,
  PRINTER_SETTINGS_KEY,
  PrinterError,
  SerialReceiptPrinter,
  drawerCommand,
  parsePrinterSettings,
  type PrinterSettings,
} from "@/lib/receipt/receipt-printer";
import { PaymentPaper, ReceiptPaper } from "./receipt-paper";
import { useStoreTime } from "@/components/system/store-time-zone";

export interface PrinterNotice {
  tone: "ok" | "error";
  text: string;
}

/** What Windows prints when the drawer is opened without a receipt. */
interface DrawerSlip {
  reason: string;
  cashierName: string;
}

type PrintJob = { receipt: PrintableReceipt } | { payment: PaymentReceipt } | { slip: DrawerSlip; at: string };

/** Printable width of each paper size, inside the printer's own margins. */
const PRINT_WIDTH = { 80: "72mm", 58: "48mm" } as const;
const PRINTING_CLASS = "rp-printing";

export function useReceiptPrinter({ practice = false }: { practice?: boolean } = {}) {
  const time = useStoreTime();
  const [settings, setSettings] = useState<PrinterSettings>(DEFAULT_PRINTER_SETTINGS);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<PrinterNotice | null>(null);
  const [job, setJob] = useState<PrintJob | null>(null);
  const [serial] = useState(() => new SerialReceiptPrinter());

  useEffect(() => {
    let raw: string | null = null;
    try { raw = window.localStorage.getItem(PRINTER_SETTINGS_KEY); } catch { /* storage blocked: use defaults */ }
    setSettings(parsePrinterSettings(raw));
    setLoaded(true);
  }, []);

  useEffect(() => {
    const done = () => document.body.classList.remove(PRINTING_CLASS);
    window.addEventListener("afterprint", done);
    return () => { window.removeEventListener("afterprint", done); done(); };
  }, []);

  const saveSettings = useCallback((next: PrinterSettings) => {
    setSettings(next);
    try {
      window.localStorage.setItem(PRINTER_SETTINGS_KEY, JSON.stringify(next));
    } catch {
      setNotice({ tone: "error", text: "These printer settings could not be saved and will reset when the page reloads." });
    }
  }, []);

  const printInWindows = useCallback((next: PrintJob) => {
    flushSync(() => setJob(next));
    document.body.classList.add(PRINTING_CLASS);
    window.print();
  }, []);

  /** Runs one printer action. Returns true when the printer accepted it. */
  const run = useCallback(async (action: () => Promise<void> | void, done: string | null): Promise<boolean> => {
    setBusy(true);
    setNotice(null);
    try {
      await action();
      if (done) setNotice({ tone: "ok", text: done });
      return true;
    } catch (e) {
      setNotice({
        tone: "error",
        text: e instanceof PrinterError ? e.message : "The printer did not respond. Check it and try again.",
      });
      return false;
    } finally {
      setBusy(false);
    }
  }, []);

  const print = useCallback((receipt: PrintableReceipt) => (
    settings.connection === "serial"
      ? run(() => serial.send(formatPrintableReceipt(receipt, settings.paperWidth), settings.baudRate), "Receipt sent to the printer.")
      : run(() => printInWindows({ receipt }), null)
  ), [settings, run, serial, printInWindows]);

  const printPayment = useCallback((payment: PaymentReceipt) => (
    settings.connection === "serial"
      ? run(() => serial.send(formatPaymentReceipt(payment, settings.paperWidth), settings.baudRate), "Receipt sent to the printer.")
      : run(() => printInWindows({ payment }), null)
  ), [settings, run, serial, printInWindows]);

  const openDrawer = useCallback((slip: DrawerSlip) => {
    // The drawer under a practicing register holds the store's real cash.
    if (practice) return run(() => undefined, "Practice mode does not open the real drawer.");
    return settings.connection === "serial"
      ? run(() => serial.send(drawerCommand(settings.drawerPin), settings.baudRate), "Open command sent to the drawer.")
      : run(() => printInWindows({ slip, at: new Date().toISOString() }), null);
  }, [practice, settings, run, serial, printInWindows]);

  const connect = useCallback(async () => {
    let chosen = false;
    const ok = await run(async () => { chosen = await serial.choose(); }, null);
    if (ok && chosen) setNotice({ tone: "ok", text: "Printer selected. Print a test receipt to check it." });
  }, [run, serial]);

  /** Fails with a notice when a direct printer has not been picked yet. */
  const checkReady = useCallback(() => run(async () => {
    if (!practice && settings.connection === "serial" && !(await serial.isReady())) {
      throw new PrinterError("No printer is connected. Open Receipt printer in the register menu and connect it.");
    }
  }, null), [practice, run, serial, settings.connection]);

  const clearNotice = useCallback(() => setNotice(null), []);

  const portal = job && createPortal(
    <div className="rp-print-root" style={{ "--rp-width": PRINT_WIDTH[settings.paperWidth] } as React.CSSProperties}>
      {"receipt" in job ? (
        <ReceiptPaper receipt={job.receipt} />
      ) : "payment" in job ? (
        <PaymentPaper receipt={job.payment} />
      ) : (
        <div className="rp-paper">
          <strong>Cash drawer opened</strong>
          <div>{time.dateTime(job.at)}</div>
          <div>{job.slip.cashierName}</div>
          <div>{job.slip.reason}</div>
        </div>
      )}
    </div>,
    document.body,
  );

  return useMemo(() => ({
    settings, loaded, saveSettings, busy, notice, clearNotice, print, printPayment, openDrawer, connect, checkReady, portal,
  }), [settings, loaded, saveSettings, busy, notice, clearNotice, print, printPayment, openDrawer, connect, checkReady, portal]);
}

export type ReceiptPrinter = ReturnType<typeof useReceiptPrinter>;
