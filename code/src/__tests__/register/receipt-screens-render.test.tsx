/** What the after-sale screens offer in each state (server render, node env). */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("@/app/register/receipt-lookup-action", () => ({ findReceipt: vi.fn(), listRecentReceipts: vi.fn() }));

import { NoSalePanel } from "@/components/register/no-sale-panel";
import { PrinterSettingsPanel } from "@/components/register/printer-settings-panel";
import { ReceiptEmailForm } from "@/components/register/receipt-email-form";
import { ReceiptStub } from "@/components/register/receipt-stub";
import type { ReceiptPrinter } from "@/components/register/use-receipt-printer";
import type { ReceiptData } from "@/components/register/usePOSTerminal";
import { OFFLINE_BLOCK_REASONS } from "@/lib/offline/degradation-matrix";
import type { PrintableReceipt } from "@/lib/receipt/printable-receipt";
import { DEFAULT_PRINTER_SETTINGS, type PrinterSettings } from "@/lib/receipt/receipt-printer";

const printerWith = (settings: Partial<PrinterSettings> = {}) => ({
  settings: { ...DEFAULT_PRINTER_SETTINGS, ...settings }, loaded: true, busy: false, notice: null, portal: null,
  saveSettings: vi.fn(), clearNotice: vi.fn(), print: vi.fn(), openDrawer: vi.fn(), connect: vi.fn(), checkReady: vi.fn(),
}) as unknown as ReceiptPrinter;

const printable = (over: Partial<PrintableReceipt> = {}): PrintableReceipt => ({
  transactionId: "a1b2c3d4-0000-4000-8000-000000000001", saleNumber: "A1B2C3D4", kind: "sale", reprint: false,
  storeName: "Casualwear", locationName: "Main St", cashierName: "Casey C.", timestamp: "2026-12-26T20:00:00.000Z",
  lines: [{ name: "Polo", variant: "Navy M", quantity: 1, unitPrice: 10, lineTotal: 10, discount: 0 }],
  subtotal: 10, discountTotal: 0, taxTotal: 0.8, grandTotal: 10.8, tenders: [{ type: "cash", amount: 20 }], changeDue: 9.2,
  ...over,
});

const stub = (p: PrintableReceipt, receipt: Partial<ReceiptData> = {}) => renderToStaticMarkup(
  <ReceiptStub
    receipt={{ transactionId: p.transactionId, ...receipt } as ReceiptData}
    printable={p}
    printer={printerWith()}
    isOnline
    isManager={false}
    onNewSale={() => undefined}
    onVoid={() => undefined}
  />,
);
const has = (html: string, id: string) => html.includes(`data-testid="${id}"`);

describe("after a sale", () => {
  it("offers print, email, drawer and void on a cash sale, with the change due", () => {
    const html = stub(printable());
    for (const id of ["receipt-print", "receipt-email", "receipt-open-drawer", "receipt-new-sale", "void-sale"]) {
      expect(has(html, id), id).toBe(true);
    }
    expect(html).toMatch(/data-testid="receipt-change">\$9\.20</);
    expect(html).toMatch(/data-testid="receipt-total">\$10\.80</);
  });

  it("does not offer the drawer when no cash moved", () => {
    expect(has(stub(printable({ tenders: [{ type: "card", amount: 10.8 }], changeDue: 0 })), "receipt-open-drawer")).toBe(false);
  });

  it("holds email back until an offline sale has synced", () => {
    const html = stub(printable({ saleNumber: null }), { queued: true });
    expect(has(html, "receipt-queued-marker")).toBe(true);
    expect(has(html, "receipt-email")).toBe(false);
    expect(has(html, "receipt-print")).toBe(true);
  });

  it("offers no email or void on a return", () => {
    const html = stub(printable({ kind: "return", grandTotal: -10.8, changeDue: 0, tenders: [{ type: "cash", amount: -10.8 }], referenceSaleNumber: "FFFF0000" }), { variant: "return" });
    expect(html).toContain("Return against sale #FFFF0000");
    expect(html).toMatch(/data-testid="receipt-refund">\$10\.80</);
    expect(has(html, "receipt-open-drawer")).toBe(true);
    expect(has(html, "receipt-email")).toBe(false);
    expect(has(html, "void-sale")).toBe(false);
  });
});

describe("offline and setup states", () => {
  it("gives the matrix reason instead of an email form while offline", () => {
    const html = renderToStaticMarkup(<ReceiptEmailForm transactionId="x" isOnline={false} isManager={false} />);
    expect(html).toContain(OFFLINE_BLOCK_REASONS.emailReceipt.replace(/'/g, "&#x27;"));
    expect(has(html, "email-form")).toBe(false);
  });

  it.each([
    ["offline", false, "shift-1", "offline"],
    ["without a shift", true, null, "No shift is open"],
  ])("refuses a no-sale opening %s", (_name, isOnline, shiftId, reason) => {
    const html = renderToStaticMarkup(
      <NoSalePanel printer={printerWith()} shiftId={shiftId} isOnline={isOnline} cashierName="Casey" onClose={() => undefined} />,
    );
    expect(html).toContain(reason);
    expect(has(html, "no-sale-reason")).toBe(false);
  });

  it("shows the COM port options only for a direct printer", () => {
    const panel = (s: Partial<PrinterSettings>) => renderToStaticMarkup(
      <PrinterSettingsPanel printer={printerWith(s)} storeName="S" locationName="L" cashierName="C" onClose={() => undefined} />,
    );
    expect(has(panel({}), "printer-connect")).toBe(false);
    expect(panel({})).toContain("turn on the drawer option");
    expect(has(panel({ connection: "serial" }), "printer-connect")).toBe(true);
  });
});
