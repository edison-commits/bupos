/**
 * Practice mode, the parts that need no database: the screen says so, the
 * offline queue is a separate database, and the register's own API calls are
 * marked so the server can't answer them for the real company.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IDBFactory } from "fake-indexeddb";
import { renderToStaticMarkup } from "react-dom/server";
import { displayMessageSchema } from "@/lib/validation/display-message";
import { PRACTICE_HEADER, PRACTICE_RECEIPT_MARK } from "@/lib/practice/constants";
import {
  isPracticeScope,
  realRegisterPath,
  registerFetch,
  rememberRealRegisterPath,
  setPracticeScope,
} from "@/lib/practice/practice-scope";

vi.mock("@/app/register/practice-action", () => ({ leavePracticeAction: async () => {} }));

beforeEach(() => {
  vi.stubGlobal("window", { dispatchEvent: () => true });
  vi.stubGlobal("requestAnimationFrame", () => 0);
  vi.stubGlobal("indexedDB", new IDBFactory());
});
afterEach(() => {
  setPracticeScope(false);
  vi.unstubAllGlobals();
});

describe("practice flag", () => {
  it("is never set on the server, where requests share modules", () => {
    vi.stubGlobal("window", undefined);
    setPracticeScope(true);
    expect(isPracticeScope()).toBe(false);
  });

  it("marks register API calls only while practicing", async () => {
    const calls: (RequestInit | undefined)[] = [];
    vi.stubGlobal("fetch", async (_url: string, init?: RequestInit) => {
      calls.push(init);
      return new Response("{}");
    });
    await registerFetch("/api/shift-close", { cache: "no-store" });
    setPracticeScope(true);
    await registerFetch("/api/offline-sync", { method: "POST", headers: { "Content-Type": "application/json" } });
    expect(new Headers(calls[0]?.headers).has(PRACTICE_HEADER)).toBe(false);
    const marked = new Headers(calls[1]?.headers);
    expect(marked.get(PRACTICE_HEADER)).toBe("1");
    expect(marked.get("content-type")).toBe("application/json");
    expect(calls[1]?.method).toBe("POST");
  });

  it("no register code calls the API around registerFetch", () => {
    const roots = ["src/components/register", "src/lib/offline", "src/app/register"];
    const offenders: string[] = [];
    for (const root of roots) {
      for (const file of readdirSync(root, { recursive: true, encoding: "utf8" })) {
        if (!/\.tsx?$/.test(file)) continue;
        const source = readFileSync(path.join(root, file), "utf8");
        for (const m of source.matchAll(/(?<![\w.])(?:fetch|authFetch)\(\s*["'`](\/api\/[^"'`?]*)/g)) {
          if (m[1] !== "/api/health") offenders.push(`${file}: ${m[1]}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it("only returns to a store link it recognises", () => {
    const store = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
    });
    expect(realRegisterPath()).toBeNull();
    rememberRealRegisterPath("rs1.11111111-1111-4111-8111-111111111111.abc_-DEF");
    expect(realRegisterPath()).toBe("/register?store=rs1.11111111-1111-4111-8111-111111111111.abc_-DEF");
    store.set("bupos_practice_return", "https://example.com/register?store=rs1.x.y");
    expect(realRegisterPath()).toBeNull();
  });
});

describe("offline storage", () => {
  const sale = (id: string) => ({
    id, cart: {}, tenders: [], approvedExceptions: [], totals: {}, timestamp: new Date().toISOString(), employeeName: "x", attempts: 0,
  });

  it("keeps practice sales and real sales in separate queues", async () => {
    vi.resetModules();
    const idb = await import("@/lib/offline/idb-store");
    const scope = await import("@/lib/practice/practice-scope");

    await idb.savePendingTransaction(sale("real-sale"));
    scope.setPracticeScope(true);
    expect(await idb.getPendingTransactions()).toEqual([]);
    await idb.savePendingTransaction(sale("practice-sale"));
    expect((await idb.getPendingTransactions()).map((t) => t.id)).toEqual(["practice-sale"]);

    // Leaving throws the practice queue away and keeps the real one.
    await idb.deletePracticeDatabase();
    expect(await idb.getPendingTransactions()).toEqual([]);
    scope.setPracticeScope(false);
    expect((await idb.getPendingTransactions()).map((t) => t.id)).toEqual(["real-sale"]);
  });
});

describe("what people see", () => {
  it("banner says practice and offers the way out", async () => {
    const { PracticeBanner } = await import("@/components/register/practice-banner");
    const html = renderToStaticMarkup(<PracticeBanner />);
    expect(html).toContain("PRACTICE MODE");
    expect(html).toContain("Nothing here is real");
    expect(html).toContain("Leave practice");
  });

  it("receipt is marked in practice and only in practice", async () => {
    const { ReceiptStub } = await import("@/components/register/receipt-stub");
    const props = {
      receipt: { transactionId: "11111111-1111-4111-8111-111111111111" },
      printable: {
        transactionId: "11111111-1111-4111-8111-111111111111", saleNumber: "11111111", kind: "sale", reprint: false,
        storeName: "Real Store", locationName: "Main", cashierName: "Practice Cashier 1", timestamp: new Date().toISOString(),
        lines: [], subtotal: 1, discountTotal: 0, taxTotal: 0, grandTotal: 1, tenders: [{ type: "cash", amount: 1 }], changeDue: 0,
      },
      printer: { settings: {}, busy: false, notice: null },
      onNewSale: () => {},
    } as unknown as React.ComponentProps<typeof ReceiptStub>;
    expect(renderToStaticMarkup(<ReceiptStub {...props} practice />)).toContain(PRACTICE_RECEIPT_MARK);
    expect(renderToStaticMarkup(<ReceiptStub {...props} />)).not.toContain("PRACTICE");
    // The drawer under a practicing register holds the store's real cash.
    expect(renderToStaticMarkup(<ReceiptStub {...props} practice />)).not.toContain("receipt-open-drawer");
    expect(renderToStaticMarkup(<ReceiptStub {...props} />)).toContain("receipt-open-drawer");
  });

  it("customer screen accepts the practice mark and shows it without the sign-up code", async () => {
    expect(displayMessageSchema.safeParse({ type: "cart_clear", practice: true }).success).toBe(true);
    expect(displayMessageSchema.safeParse({ type: "cart_clear" }).success).toBe(true);
    const { CustomerDisplay } = await import("@/components/register/customer-display");
    const { createCart } = await import("@/lib/cart/cart");
    const html = renderToStaticMarkup(
      <CustomerDisplay
        practice
        cart={createCart("", "", "")}
        totals={{ subtotal: 0, modifiersTotal: 0, discountTotal: 0, taxTotal: 0, grandTotal: 0, itemCount: 0 }}
        storeName="Store"
        customerSignupUrl="https://example.com/customer-signup"
      />,
    );
    expect(html).toContain("PRACTICE MODE - NOT A REAL SALE");
    expect(html).not.toContain("customer-signup");
  });
});
