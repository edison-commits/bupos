"use client";

import { useState, useEffect } from "react";
import type { Cart, CartTotals } from "@/lib/cart/types";
import { lineDiscountAmount } from "@/lib/cart/cart";
import { CustomerSignupQr } from "./customer-signup-qr";
import "./customer-display.css";
import "./practice.css";
import { formatCurrency } from "@/lib/format";

export interface CustomerDisplayBranding {
  displayName?: string;
  welcomeText?: string;
  idleMessage?: string;
  accentColor?: string;
}

interface CustomerDisplayProps {
  cart: Cart;
  totals: CartTotals;
  storeName: string;
  customerName?: string;
  appliedPromo?: string | null;
  exchangeCredit?: number | null;
  paymentStatus?: "pending" | "processing" | "complete";
  branding?: CustomerDisplayBranding;
  customerSignupUrl?: string;
  /** Practice mode: say so, and don't offer the real store's sign-up code. */
  practice?: boolean;
}

type DisplayMode = "idle" | "active" | "payment" | "receipt";

/**
 * Customer-facing display component.
 * Shows cart updates, totals, and payment status on a second screen
 * during checkout. Displays in a dark theme with teal accents.
 */
export function CustomerDisplay({
  cart,
  totals,
  storeName,
  customerName,
  appliedPromo,
  exchangeCredit,
  paymentStatus = "pending",
  branding,
  customerSignupUrl: signupUrl,
  practice = false,
}: CustomerDisplayProps) {
  const customerSignupUrl = practice ? undefined : signupUrl;
  const [displayMode, setDisplayMode] = useState<DisplayMode>("idle");

  // Auto-rotate between idle, active, and payment modes
  useEffect(() => {
    if (paymentStatus === "complete" && totals.itemCount > 0) {
      setDisplayMode("receipt");
    } else if (paymentStatus === "processing" && totals.itemCount > 0) {
      setDisplayMode("payment");
    } else if (totals.itemCount > 0) {
      setDisplayMode("active");
    } else {
      setDisplayMode("idle");
    }
  }, [totals.itemCount, paymentStatus]);

  return (
    <div className="flex flex-col h-screen w-full overflow-hidden"
      style={{ background: "var(--cd-bg)", color: "var(--cd-fg)" }}>
      {practice && (
        <div className="bp-practice-display" data-testid="practice-display">
          PRACTICE MODE - NOT A REAL SALE
        </div>
      )}
      {displayMode === "idle" && (
        <IdleScreen storeName={storeName} branding={branding} customerSignupUrl={customerSignupUrl} />
      )}

      {displayMode === "active" && (
        <ActiveCartScreen
          cart={cart}
          totals={totals}
          customerName={customerName}
          appliedPromo={appliedPromo}
          exchangeCredit={exchangeCredit}
        />
      )}

      {displayMode === "payment" && (
        <PaymentScreen totals={totals} />
      )}

      {displayMode === "receipt" && (
        <ReceiptScreen
          storeName={storeName}
          totals={totals}
          customerName={customerName}
          customerSignupUrl={customerSignupUrl}
        />
      )}
    </div>
  );
}

/**
 * Idle screen: shows branding and welcome message
 */
function IdleScreen({ storeName, branding, customerSignupUrl }: { storeName: string; branding?: CustomerDisplayBranding; customerSignupUrl?: string }) {
  const accentColor = branding?.accentColor || 'var(--cd-accent)';
  return (
    <div className="cd-hero flex-1 flex flex-col items-center justify-center px-8 text-center">
      <div className="mb-8">
        <div className="text-7xl font-bold mb-4" style={{ color: accentColor }}>
          ◆
        </div>
        <h1 className="text-6xl font-bold mb-4 tracking-tight" style={{ color: "var(--cd-fg)" }}>
          {branding?.displayName || storeName}
        </h1>
      </div>

      <div className="max-w-xl">
        <p className="text-4xl mb-6 font-light" style={{ color: "var(--cd-fg-soft)" }}>
          {branding?.welcomeText || 'Welcome'}
        </p>
        <p className="text-2xl" style={{ color: "var(--cd-fg-muted)" }}>
          {branding?.idleMessage || 'Ready to checkout'}
        </p>
      </div>

      {customerSignupUrl && (
        <div className="mt-8">
          <CustomerSignupQr url={customerSignupUrl} />
        </div>
      )}

      <div className="mt-10 flex gap-2" style={{ color: accentColor }}>
        <div className="w-3 h-3 rounded-full animate-pulse"></div>
        <div className="w-3 h-3 rounded-full animate-pulse delay-100"></div>
        <div className="w-3 h-3 rounded-full animate-pulse delay-200"></div>
      </div>
    </div>
  );
}

/**
 * Active cart screen: shows items and running totals
 */
interface ActiveCartScreenProps {
  cart: Cart;
  totals: CartTotals;
  customerName?: string;
  appliedPromo?: string | null;
  exchangeCredit?: number | null;
}

function ActiveCartScreen({
  cart,
  totals,
  customerName,
  appliedPromo,
  exchangeCredit,
}: ActiveCartScreenProps) {
  const formatCurr = (amount: number) => formatCurrency(amount);

  return (
    <div className="flex-1 flex flex-col overflow-hidden" style={{ background: "var(--cd-bg)" }}>
      {/* Header */}
      <div className="cd-header px-8 py-6 shadow-lg">
        <div className="text-3xl font-bold">
          {customerName ? `Customer: ${customerName}` : "Current Order"}
        </div>
      </div>

      {/* Line Items */}
      <div className="flex-1 overflow-y-auto px-8 py-6 space-y-4">
        {cart.items.length === 0 ? (
          <div className="h-full flex items-center justify-center text-3xl" style={{ color: "var(--cd-fg-muted)" }}>
            No items yet
          </div>
        ) : (
          cart.items.map((item) => (
            <div
              key={item.id}
              className="cd-item flex justify-between items-start rounded-lg p-6 border transition-colors"
            >
              <div className="flex-1">
                <div className="text-2xl font-semibold mb-2">
                  {item.productName}
                </div>
                <div className="text-lg" style={{ color: "var(--cd-fg-muted)" }}>
                  {item.variantName && item.variantName !== item.productName && (
                    <span>{item.variantName} • </span>
                  )}
                  <span>SKU: {item.sku}</span>
                </div>
              </div>

              <div className="text-right ml-6">
                <div className="text-2xl font-bold mb-2" style={{ color: "var(--cd-accent)" }}>
                  {formatCurr(item.quantity * (item.overridePrice ?? item.unitPrice))}
                </div>
                <div className="text-lg" style={{ color: "var(--cd-fg-muted)" }}>
                  Qty: {item.quantity} × {formatCurr(item.overridePrice ?? item.unitPrice)}
                </div>
                {item.modifierTotal > 0 && (
                  <div className="text-sm mt-1" style={{ color: "var(--cd-accent-soft)" }}>
                    +{formatCurr(item.modifierTotal)} modifiers
                  </div>
                )}
                {item.lineDiscount && (
                  <div className="text-sm mt-1" style={{ color: "var(--cd-discount)" }}>
                    -{formatCurr(lineDiscountAmount(item))}
                  </div>
                )}
              </div>
            </div>
          ))
        )}
      </div>

      {/* Totals Section */}
      <div className="border-t px-8 py-8 space-y-4" style={{ background: "var(--cd-card)", borderColor: "var(--cd-line)" }}>
        {/* Promos and credits */}
        <div className="space-y-2 text-lg">
          {appliedPromo && (
            <div className="flex justify-between" style={{ color: "var(--cd-accent-soft)" }}>
              <span>Promo Applied:</span>
              <span className="font-semibold">{appliedPromo}</span>
            </div>
          )}
          {exchangeCredit != null && exchangeCredit > 0 && (
            <div className="flex justify-between" style={{ color: "var(--cd-accent-soft)" }}>
              <span>Exchange Credit:</span>
              <span className="font-semibold">{formatCurr(exchangeCredit)}</span>
            </div>
          )}
        </div>

        {/* Main totals */}
        <div className="space-y-3 border-t pt-6 text-2xl" style={{ borderColor: "var(--cd-line)" }}>
          <div className="flex justify-between" style={{ color: "var(--cd-fg-soft)" }}>
            <span>Subtotal:</span>
            <span>{formatCurr(totals.subtotal)}</span>
          </div>

          {totals.discountTotal > 0 && (
            <div className="flex justify-between" style={{ color: "var(--cd-discount)" }}>
              <span>Discount:</span>
              <span>-{formatCurr(totals.discountTotal)}</span>
            </div>
          )}

          {totals.modifiersTotal > 0 && (
            <div className="flex justify-between" style={{ color: "var(--cd-fg-soft)" }}>
              <span>Modifiers:</span>
              <span>+{formatCurr(totals.modifiersTotal)}</span>
            </div>
          )}

          <div className="flex justify-between" style={{ color: "var(--cd-fg-soft)" }}>
            <span>Tax:</span>
            <span>{formatCurr(totals.taxTotal)}</span>
          </div>

          <div className="flex justify-between text-3xl font-bold border-t pt-4" style={{ color: "var(--cd-accent)", borderColor: "var(--cd-line)" }}>
            <span>Total:</span>
            <span>{formatCurr(totals.grandTotal)}</span>
          </div>
        </div>
      </div>
    </div>
  );
}

interface PaymentScreenProps {
  totals: CartTotals;
}

function PaymentScreen({ totals }: PaymentScreenProps) {
  const formatCurr = (amount: number) => formatCurrency(amount);
  return (
    <div className="cd-hero flex-1 flex flex-col items-center justify-center px-8 text-center">
      <p className="mb-6 text-2xl font-semibold uppercase tracking-[0.3em]" style={{ color: "var(--cd-accent-soft)" }}>Payment in progress</p>
      <h2 className="mb-10 text-6xl font-bold" style={{ color: "var(--cd-fg)" }}>Almost done</h2>
      <div className="w-full max-w-xl rounded-3xl border p-12 shadow-2xl" style={{ borderColor: "var(--cd-accent-border)", background: "var(--cd-card)" }}>
        <p className="text-2xl" style={{ color: "var(--cd-fg-soft)" }}>Amount due</p>
        <p className="mt-4 text-7xl font-black" style={{ color: "var(--cd-accent)" }}>{formatCurr(totals.grandTotal)}</p>
      </div>
      <p className="mt-10 text-2xl" style={{ color: "var(--cd-fg-muted)" }}>Please follow the cashier’s instructions.</p>
    </div>
  );
}

/**
 * Receipt screen: thank you message
 */
interface ReceiptScreenProps {
  storeName: string;
  totals: CartTotals;
  customerName?: string;
  customerSignupUrl?: string;
}

function ReceiptScreen({ storeName, totals, customerName, customerSignupUrl }: ReceiptScreenProps) {
  const formatCurr = (amount: number) => formatCurrency(amount);

  return (
    <div className="cd-hero-receipt flex-1 flex flex-col items-center justify-center px-8 text-center">
      <div className="mb-10">
        <div className="text-8xl mb-8 animate-bounce">
          ✓
        </div>
        <h1 className="text-6xl font-bold mb-4" style={{ color: "var(--cd-fg)" }}>
          {customerName ? `Thank you, ${customerName}!` : "Thank You!"}
        </h1>
        <p className="text-3xl font-semibold" style={{ color: "var(--cd-accent)" }}>
          Transaction Complete
        </p>
      </div>

      <div className="grid w-full max-w-5xl gap-6 md:grid-cols-[1fr_auto] md:items-center">
        <div className="rounded-3xl p-10 shadow-2xl" style={{ background: "var(--cd-card)" }}>
          <div className="text-4xl font-bold mb-6" style={{ color: "var(--cd-accent)" }}>
            {formatCurr(totals.grandTotal)}
          </div>
          <p className="text-2xl" style={{ color: "var(--cd-fg-soft)" }}>
            Thank you for shopping at {storeName}
          </p>
          <p className="mt-5 rounded-2xl px-4 py-3 text-xl font-semibold" style={{ background: "var(--cd-success-bg)", color: "var(--cd-success-fg)" }}>
            Receipt sent — please take your receipt.
          </p>
        </div>

        {customerSignupUrl && (
          <div className="rounded-3xl border p-4" style={{ borderColor: "var(--cd-glass-line)", background: "var(--cd-glass-bg)" }}>
            <p className="mb-3 text-lg font-bold">Save your sizes for next time</p>
            <CustomerSignupQr url={customerSignupUrl} />
          </div>
        )}
      </div>
    </div>
  );
}
