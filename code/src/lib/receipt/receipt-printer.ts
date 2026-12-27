/**
 * How this register reaches its receipt printer. Two routes, because on
 * Windows the printer's own driver decides which one can work:
 *
 *   windows — the printer is installed in Windows. Receipts go through the
 *             normal print window. The browser cannot send raw commands on this
 *             route, so the printer driver opens the drawer when it prints
 *             (a setting in the Epson and Star drivers, among others).
 *   serial  — the printer shows up as a COM port (serial, some USB models and
 *             Bluetooth). Receipts and the drawer command are sent directly,
 *             with no print window.
 *
 * Settings are per computer, so they live in localStorage, not in the store.
 */

import { ESCPOSBuilder } from "./escpos";
import type { PaperWidth } from "./escpos-receipt";

export const PRINTER_SETTINGS_KEY = "bupos_receipt_printer";

export const BAUD_RATES = [9600, 19200, 38400, 57600, 115200] as const;

export interface PrinterSettings {
  connection: "windows" | "serial";
  paperWidth: PaperWidth;
  baudRate: number;
  drawerPin: 2 | 5;
  /** Open the drawer as soon as a sale or refund uses cash (serial only). */
  openDrawerOnCash: boolean;
}

export const DEFAULT_PRINTER_SETTINGS: PrinterSettings = {
  connection: "windows",
  paperWidth: 80,
  baudRate: 9600,
  drawerPin: 2,
  openDrawerOnCash: true,
};

/** Read saved settings, replacing anything missing or damaged with the default. */
export function parsePrinterSettings(raw: string | null): PrinterSettings {
  let saved: Partial<PrinterSettings> = {};
  try {
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    if (parsed && typeof parsed === "object") saved = parsed as Partial<PrinterSettings>;
  } catch {
    /* damaged entry: fall back to the defaults */
  }
  const d = DEFAULT_PRINTER_SETTINGS;
  return {
    connection: saved.connection === "serial" ? "serial" : d.connection,
    paperWidth: saved.paperWidth === 58 ? 58 : d.paperWidth,
    baudRate: BAUD_RATES.some((b) => b === saved.baudRate) ? (saved.baudRate as number) : d.baudRate,
    drawerPin: saved.drawerPin === 5 ? 5 : d.drawerPin,
    openDrawerOnCash: typeof saved.openDrawerOnCash === "boolean" ? saved.openDrawerOnCash : d.openDrawerOnCash,
  };
}

/** The part of the Web Serial API used here (not in TypeScript's DOM types). */
export interface SerialPortLike {
  open(options: { baudRate: number }): Promise<void>;
  close(): Promise<void>;
  writable: WritableStream<Uint8Array> | null;
}
export interface SerialLike {
  requestPort(): Promise<SerialPortLike>;
  getPorts(): Promise<SerialPortLike[]>;
}

export function browserSerial(): SerialLike | null {
  if (typeof navigator === "undefined" || !("serial" in navigator)) return null;
  return (navigator as unknown as { serial: SerialLike }).serial;
}

/** A failure whose message is written for the cashier. */
export class PrinterError extends Error {}

/** Time to spare on top of what the data itself needs at the port's speed. */
const WRITE_GRACE_MS = 5_000;

/**
 * Sends bytes to the serial printer. The port is opened for each job and closed
 * after it, so a printer that was switched off and on again recovers by itself.
 * Jobs run one at a time: a receipt and a drawer command cannot collide.
 */
export class SerialReceiptPrinter {
  private queue: Promise<unknown> = Promise.resolve();
  private port: SerialPortLike | null = null;

  constructor(
    private readonly serial: () => SerialLike | null = browserSerial,
    private readonly graceMs = WRITE_GRACE_MS,
  ) {}

  /** Let the cashier pick the port. Must run from a click. False if cancelled. */
  async choose(): Promise<boolean> {
    const api = this.api();
    try {
      this.port = await api.requestPort();
      return true;
    } catch (e) {
      if ((e as { name?: string })?.name === "NotFoundError") return false;
      throw new PrinterError("The printer could not be selected. Check that it is on and plugged in.");
    }
  }

  /** True when a port was picked before, on this visit or an earlier one. */
  async isReady(): Promise<boolean> {
    if (!this.serial()) return false;
    return (await this.findPort()) !== null;
  }

  send(data: Uint8Array, baudRate: number): Promise<void> {
    const job = this.queue.then(() => this.write(data, baudRate));
    this.queue = job.catch(() => undefined);
    return job;
  }

  private api(): SerialLike {
    const api = this.serial();
    if (!api) throw new PrinterError("This browser cannot reach a COM port printer. Use Chrome, Edge or the BUPOS desktop app.");
    return api;
  }

  private async findPort(): Promise<SerialPortLike | null> {
    if (!this.port) this.port = (await this.api().getPorts())[0] ?? null;
    return this.port;
  }

  private async write(data: Uint8Array, baudRate: number): Promise<void> {
    const port = await this.findPort();
    if (!port) throw new PrinterError("No printer is connected. Open Receipt printer in the register menu and connect it.");
    try {
      await port.open({ baudRate });
    } catch {
      // Unplugged, or held by another program. Look the port up again next time.
      this.port = null;
      throw new PrinterError("The printer did not answer. Check that it is on, plugged in and not used by another program.");
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const writer = port.writable?.getWriter();
    try {
      if (!writer) throw new Error("port not writable");
      // Closing the writer waits until everything is sent. Closing only the port
      // would throw away whatever is still buffered and cut the receipt short.
      const sent = writer.write(data).then(() => writer.close());
      sent.catch(() => undefined);
      // A printer that is out of paper stops accepting data, so never wait forever.
      const sendMs = (data.length * 10 * 1000) / baudRate;
      await Promise.race([
        sent,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("timeout")), sendMs * 1.5 + this.graceMs);
        }),
      ]);
    } catch {
      writer?.abort().catch(() => undefined);
      throw new PrinterError("The printer stopped responding. Check the paper and the cover, then try again.");
    } finally {
      clearTimeout(timer);
      try { writer?.releaseLock(); } catch { /* already released */ }
      await port.close().catch(() => undefined);
    }
  }
}

export function drawerCommand(pin: 2 | 5): Uint8Array {
  return new ESCPOSBuilder().init().openDrawer(pin).build();
}
