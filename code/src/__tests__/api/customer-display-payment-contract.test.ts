import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = process.cwd();
function read(path: string) {
  return readFileSync(join(root, path), "utf8");
}

describe("customer display payment status integration", () => {
  it("broadcast schema allows payment_started with a full cart, never scalar trusted totals", () => {
    const schema = read("src/lib/validation/display-message.ts");
    const paymentSchema = schema.slice(schema.indexOf('type: z.literal("payment_started")'), schema.indexOf('type: z.literal("receipt")'));
    expect(paymentSchema).toContain('type: z.literal("payment_started")');
    expect(paymentSchema).toContain("cart: cartSchema");
    expect(paymentSchema).not.toContain("totals: cartTotalsSchema");
  });

  it("POS terminal hook broadcasts payment_started when tender begins", () => {
    const src = read("src/components/register/usePOSTerminal.ts");
    expect(src).toContain('type: screen === "tender" ? "payment_started" : "cart_update"');
    expect(src).toContain("broadcastCustomerDisplay");
  });

  it("register customer display client turns payment_started into payment mode with recomputed totals", () => {
    const client = read("src/app/register/customer-display/customer-display-client.tsx");
    expect(client).toContain('data.type === "payment_started"');
    expect(client).toContain('setPaymentStatus("processing")');
    expect(client).toContain("computeTotals(cartData)");
    expect(client).toContain("paymentStatus={paymentStatus}");
  });

  it("public customer display page handles payment_started without trusting scalar totals", () => {
    const page = read("src/app/customer-display/page.tsx");
    expect(page).toContain('case "payment_started"');
    const paymentWindow = page.slice(page.indexOf('case "payment_started"'), page.indexOf('case "receipt"'));
    expect(paymentWindow).toContain("computeTotals");
    expect(paymentWindow).not.toContain("message.totals");
  });

  it("receipt broadcasts use the full cart and render a thank-you signup CTA", () => {
    const schema = read("src/lib/validation/display-message.ts");
    const terminal = read("src/components/register/usePOSTerminal.ts");
    const client = read("src/app/register/customer-display/customer-display-client.tsx");
    const page = read("src/app/customer-display/page.tsx");
    const component = read("src/components/register/customer-display.tsx");

    const receiptSchema = schema.slice(schema.indexOf('type: z.literal("receipt")'), schema.indexOf('type: z.literal("cart_clear")'));
    expect(receiptSchema).toContain("cart: cartSchema");
    expect(receiptSchema).not.toContain("totals: cartTotalsSchema");
    expect(terminal).toContain('type: "receipt"');
    expect(terminal).toContain("cart");
    expect(client).toContain('data.type === "receipt"');
    expect(client).toContain('setPaymentStatus("complete")');
    expect(page).toContain('case "receipt"');
    expect(page).toContain('setPaymentStatus("complete")');
    expect(component).toContain('paymentStatus?: "pending" | "processing" | "complete"');
    expect(component).toContain("Receipt sent");
    expect(read("src/components/register/customer-signup-qr.tsx")).toContain("Save your sizes for next time");
    expect(component).toContain("CustomerSignupQr");
  });

  it("customer display renders a customer-facing payment screen", () => {
    const component = read("src/components/register/customer-display.tsx");
    expect(component).toContain("paymentStatus?:");
    expect(component).toContain("PaymentScreen");
    expect(component).toContain("Payment in progress");
    expect(component).toContain("Amount due");
  });
});
