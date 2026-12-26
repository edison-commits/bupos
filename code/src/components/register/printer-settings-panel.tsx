"use client";

/** Receipt printer and drawer setup for this computer. */

import type { PrintableReceipt } from "@/lib/receipt/printable-receipt";
import { BAUD_RATES, browserSerial, type PrinterSettings } from "@/lib/receipt/receipt-printer";
import { BpButton } from "./bp-button";
import { usePanelKeys } from "./use-panel-keys";
import type { ReceiptPrinter } from "./use-receipt-printer";

import "./receipt-stub.css";

export interface PrinterSettingsPanelProps {
  printer: ReceiptPrinter;
  storeName: string;
  locationName: string;
  cashierName: string;
  onClose: () => void;
}

export function PrinterSettingsPanel({ printer, storeName, locationName, cashierName, onClose }: PrinterSettingsPanelProps) {
  const { settings, saveSettings, notice, busy } = printer;
  const direct = settings.connection === "serial";
  const set = (change: Partial<PrinterSettings>) => saveSettings({ ...settings, ...change });

  usePanelKeys(onClose);

  const testReceipt = (): PrintableReceipt => ({
    transactionId: "test", saleNumber: "TEST", kind: "sale", reprint: false,
    storeName, locationName, cashierName, timestamp: new Date().toISOString(),
    lines: [{ name: "Test item, not a sale", variant: "", quantity: 1, unitPrice: 0, lineTotal: 0, discount: 0 }],
    subtotal: 0, discountTotal: 0, taxTotal: 0, grandTotal: 0, tenders: [], changeDue: 0,
    footer: "If you can read this, the printer works.",
  });

  return (
    <div className="rs-backdrop" role="dialog" aria-modal="true" aria-label="Receipt printer" data-testid="printer-settings">
      <div className="rs-panel rs-panel--single">
        <h2 className="rs-heading">Receipt printer</h2>
        <p className="rs-note">These settings apply to this computer only.</p>

        <label className="rs-field">
          How the printer is connected
          <select value={settings.connection} onChange={(e) => set({ connection: e.target.value === "serial" ? "serial" : "windows" })} data-testid="printer-connection">
            <option value="windows">Installed in Windows</option>
            <option value="serial">Direct, on a COM port</option>
          </select>
        </label>

        <label className="rs-field">
          Paper width
          <select value={settings.paperWidth} onChange={(e) => set({ paperWidth: e.target.value === "58" ? 58 : 80 })}>
            <option value="80">80 mm (wide)</option>
            <option value="58">58 mm (narrow)</option>
          </select>
        </label>

        {direct ? (
          <>
            {!browserSerial() && (
              <p className="rs-note rs-note--error" role="alert">This browser cannot reach a COM port printer. Use Chrome, Edge or the BUPOS desktop app.</p>
            )}
            <label className="rs-field">
              Port speed
              <select value={settings.baudRate} onChange={(e) => set({ baudRate: Number(e.target.value) })}>
                {BAUD_RATES.map((b) => <option key={b} value={b}>{b}</option>)}
              </select>
            </label>
            <label className="rs-field">
              Drawer signal
              <select value={settings.drawerPin} onChange={(e) => set({ drawerPin: e.target.value === "5" ? 5 : 2 })}>
                <option value="2">Pin 2 (most drawers)</option>
                <option value="5">Pin 5</option>
              </select>
            </label>
            <label className="rs-check">
              <input type="checkbox" checked={settings.openDrawerOnCash} onChange={(e) => set({ openDrawerOnCash: e.target.checked })} />
              Open the drawer on cash sales and refunds
            </label>
            <BpButton label="Choose printer" isDisabled={busy} onClick={() => { void printer.connect(); }} data-testid="printer-connect">Choose printer</BpButton>
            <BpButton label="Test the drawer" isDisabled={busy} onClick={() => { void printer.openDrawer({ reason: "Printer setup test", cashierName }); }} data-testid="printer-test-drawer">Test the drawer</BpButton>
          </>
        ) : (
          <p className="rs-note">
            Receipts open the Windows print window. To open the cash drawer, turn on the drawer option in the
            printer&apos;s Windows settings, so it opens each time the printer prints.
          </p>
        )}

        <BpButton label="Print a test receipt" isDisabled={busy} onClick={() => { void printer.print(testReceipt()); }} data-testid="printer-test">Print a test receipt</BpButton>
        {notice && (
          <p className={`rs-note rs-note--${notice.tone}`} role={notice.tone === "error" ? "alert" : "status"} data-testid="printer-notice">{notice.text}</p>
        )}
        <BpButton label="Close" onClick={onClose} data-testid="printer-close">Close</BpButton>
      </div>
    </div>
  );
}
