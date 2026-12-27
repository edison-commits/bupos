import { describe, expect, it } from "vitest";
import {
  DEFAULT_PRINTER_SETTINGS,
  PrinterError,
  SerialReceiptPrinter,
  drawerCommand,
  parsePrinterSettings,
  type SerialPortLike,
} from "@/lib/receipt/receipt-printer";

/** A port that behaves like Web Serial: closing it drops whatever is unflushed. */
function fakePort({ stuck = false, unplugged = false } = {}) {
  const received: number[] = [];
  const log: string[] = [];
  let isOpen = false;
  const port: SerialPortLike = {
    writable: null,
    async open() {
      if (unplugged) throw new Error("gone");
      if (isOpen) throw new Error("already open");
      isOpen = true;
      log.push("open");
      port.writable = new WritableStream<Uint8Array>({
        async write(chunk) {
          if (stuck) await new Promise(() => undefined);
          await new Promise((r) => setTimeout(r, 5));
          if (!isOpen) return;
          received.push(...chunk);
        },
      });
    },
    async close() { isOpen = false; log.push("close"); },
  };
  return { port, received, log };
}
const serialOf = (...ports: SerialPortLike[]) => () => ({ getPorts: async () => ports, requestPort: async () => ports[0] });

describe("printer settings", () => {
  it("falls back to the defaults for missing or damaged values", () => {
    expect(parsePrinterSettings(null)).toEqual(DEFAULT_PRINTER_SETTINGS);
    expect(parsePrinterSettings("{not json")).toEqual(DEFAULT_PRINTER_SETTINGS);
    expect(parsePrinterSettings('{"baudRate":1,"paperWidth":99,"drawerPin":7,"connection":"x"}')).toEqual(DEFAULT_PRINTER_SETTINGS);
  });
  it("keeps valid saved values", () => {
    const saved = { connection: "serial", paperWidth: 58, baudRate: 115200, drawerPin: 5, openDrawerOnCash: false };
    expect(parsePrinterSettings(JSON.stringify(saved))).toEqual(saved);
  });
});

describe("drawer command", () => {
  it("pulses the chosen pin", () => {
    expect([...drawerCommand(2)].slice(-5)).toEqual([0x1b, 0x70, 0, 0x19, 0x78]);
    expect([...drawerCommand(5)].slice(-5)).toEqual([0x1b, 0x70, 1, 0x19, 0x78]);
  });
});

describe("SerialReceiptPrinter", () => {
  it("delivers every byte before the port closes", async () => {
    const { port, received, log } = fakePort();
    await new SerialReceiptPrinter(serialOf(port)).send(new Uint8Array([1, 2, 3]), 9600);
    expect(received).toEqual([1, 2, 3]);
    expect(log).toEqual(["open", "close"]);
  });

  it("runs two jobs one after the other", async () => {
    const { port, received, log } = fakePort();
    const printer = new SerialReceiptPrinter(serialOf(port));
    await Promise.all([printer.send(new Uint8Array([1]), 9600), printer.send(new Uint8Array([2]), 9600)]);
    expect(received).toEqual([1, 2]);
    expect(log).toEqual(["open", "close", "open", "close"]);
  });

  it("gives up on a printer that stops accepting data, then takes the next job", async () => {
    const { port, log } = fakePort({ stuck: true });
    const printer = new SerialReceiptPrinter(serialOf(port), 20);
    await expect(printer.send(new Uint8Array([1]), 9600)).rejects.toThrow(/stopped responding/);
    await expect(printer.send(new Uint8Array([1]), 9600)).rejects.toThrow(/stopped responding/);
    expect(log).toEqual(["open", "close", "open", "close"]);
  });

  it("explains a missing, unplugged or unsupported printer", async () => {
    const send = (p: SerialReceiptPrinter) => p.send(new Uint8Array([1]), 9600);
    await expect(send(new SerialReceiptPrinter(serialOf()))).rejects.toThrow(/No printer is connected/);
    await expect(send(new SerialReceiptPrinter(serialOf(fakePort({ unplugged: true }).port)))).rejects.toThrow(/did not answer/);
    await expect(send(new SerialReceiptPrinter(() => null))).rejects.toBeInstanceOf(PrinterError);
    expect(await new SerialReceiptPrinter(() => null).isReady()).toBe(false);
    expect(await new SerialReceiptPrinter(serialOf()).isReady()).toBe(false);
  });

  it("treats closing the picker as a cancel, not a failure", async () => {
    const cancelled = Object.assign(new Error("none picked"), { name: "NotFoundError" });
    const printer = new SerialReceiptPrinter(() => ({ getPorts: async () => [], requestPort: async () => { throw cancelled; } }));
    expect(await printer.choose()).toBe(false);
  });
});
