"use client";

/**
 * Panels that change the sale on the screen: a price, a code, a discount, a
 * bundle, or which sale it is. They open in the work area, so the sale and its
 * total stay in view. All of them work with the connection down.
 */

import { useMemo, useState } from "react";

import type { Cart, CartLineItem, DiscountMode } from "@/lib/cart/types";
import { computeTotals } from "@/lib/cart/cart";
import type { InventoryLevel, ProductBundle, ProductVariant, PromoCode } from "@/lib/domain/types";
import { formatCurrency } from "@/lib/format";
import type { ParkedSale } from "@/lib/register/parked-sales";

import { useAuthBypass } from "@/components/auth/auth-bypass-context";
import { AmountField, Choice, Keypad, PanelError, TextField, parseAmount, useKeypad } from "./panel-fields";
import { WorkPanel } from "./work-panel";

const asOptions = (labels: string[]) => labels.map((label) => ({ value: label, label }));

// ── Change price ────────────────────────────────────────────────────────────

const PRICE_REASONS = asOptions(["Price match", "Damaged item", "Wrong shelf tag", "Other"]);

export function PricePanel({ item, onApply, onClear, onBack }: {
  item: CartLineItem;
  onApply: (price: number, reason: string) => void;
  onClear: () => void;
  onBack: () => void;
}) {
  const [text, setText] = useState(item.overridePrice?.toFixed(2) ?? "");
  const [reason, setReason] = useState<string | null>(item.overrideReason ?? null);
  const pinsOff = useAuthBypass();
  const keypad = useKeypad({ price: [text, setText] }, "price");
  const price = parseAmount(text);
  const ready = text !== "" && price !== item.unitPrice && reason !== null;
  return (
    <WorkPanel
      title={`Change price: ${item.productName}`}
      aside={<span>Regular price {formatCurrency(item.unitPrice)}</span>}
      onBack={onBack}
      data-testid="price-panel"
    >
      <form className="sp-cols" onSubmit={(e) => { e.preventDefault(); if (ready) onApply(price, reason); }}>
        <div className="sp-fields">
          <AmountField label="New price for each" field={keypad.field("price")} data-testid="price-new" />
          <Choice label="Why" options={PRICE_REASONS} value={reason} onChange={setReason} />
          {!pinsOff && <p className="sp-note">A manager&apos;s PIN is needed to change a price.</p>}
          <div className="sp-actions">
            <button type="submit" className="bp-btn bp-btn--primary sp-main" disabled={!ready} data-testid="price-apply">
              {text !== "" && price !== item.unitPrice && reason === null ? "Choose why first" : "Change price"}
            </button>
            {item.overridePrice !== undefined && (
              <button type="button" className="bp-btn" onClick={onClear} data-testid="price-clear">
                Back to {formatCurrency(item.unitPrice)}
              </button>
            )}
          </div>
        </div>
        <Keypad onPress={keypad.press} />
      </form>
    </WorkPanel>
  );
}

// ── Promo code ──────────────────────────────────────────────────────────────

export function PromoPanel({ promoCodes, applied, onApply, onClear, onBack }: {
  promoCodes: PromoCode[];
  applied: { code: string; discountAmount: number } | null;
  /** Returns why the code can't be used, or null when it is on the sale. */
  onApply: (promo: PromoCode) => string | null;
  onClear: () => void;
  onBack: () => void;
}) {
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const apply = () => {
    const wanted = code.trim().toLowerCase();
    if (!wanted) return;
    const promo = promoCodes.find((p) => p.code.toLowerCase() === wanted);
    const refusal = promo ? onApply(promo) : "No code with that name. Check the spelling.";
    if (refusal) setError(refusal);
    else onBack();
  };
  return (
    <WorkPanel title="Promo code" onBack={onBack} data-testid="promo-panel">
      {applied ? (
        <div className="sp-card">
          <div className="sp-card__text">
            <span className="sp-card__title">{applied.code} is on this sale</span>
            <span className="sp-soft">It takes off {formatCurrency(applied.discountAmount)}. A sale can have one code.</span>
          </div>
          <div className="sp-actions">
            <button type="button" className="bp-btn bp-btn--danger" onClick={onClear} data-testid="promo-clear">Remove code</button>
          </div>
        </div>
      ) : (
        <form className="sp-fields" onSubmit={(e) => { e.preventDefault(); apply(); }}>
          <TextField
            label="Code"
            value={code}
            onChange={(v) => { setCode(v); setError(null); }}
            autoFocus
            maxLength={64}
            data-testid="promo-code"
          />
          <PanelError>{error}</PanelError>
          <div className="sp-actions">
            <button type="submit" className="bp-btn bp-btn--primary sp-main" disabled={!code.trim()} data-testid="promo-apply">
              Use code
            </button>
          </div>
        </form>
      )}
    </WorkPanel>
  );
}

// ── Discount on the whole sale ──────────────────────────────────────────────

const DISCOUNT_REASONS = asOptions(["Regular customer", "Damaged item", "Manager's choice", "Other"]);
const PERCENTS = [5, 10, 15, 20, 25, 50];

export function DiscountPanel({ cart, approvalFrom, onApply, onBack }: {
  cart: Cart;
  /** Discounts from this amount up need a manager. */
  approvalFrom: number;
  /** A value of 0 removes the discount. */
  onApply: (mode: DiscountMode, value: number, reason?: string) => void;
  onBack: () => void;
}) {
  const current = cart.discountAmount > 0;
  const [mode, setMode] = useState<DiscountMode>(current ? cart.discountMode : "percent");
  const [text, setText] = useState(current ? String(cart.discountAmount) : "");
  const [reason, setReason] = useState<string | null>(cart.discountReason ?? null);
  const pinsOff = useAuthBypass();
  const keypad = useKeypad({ discount: [text, setText] }, "discount");

  const value = parseAmount(text);
  const without = computeTotals({ ...cart, discountAmount: 0 });
  const withIt = computeTotals({ ...cart, discountMode: mode, discountAmount: value });
  const takenOff = Math.round((withIt.discountTotal - without.discountTotal) * 100) / 100;
  const problem = mode === "percent" && value > 100 ? "A percentage can't be over 100." : null;
  const ready = value > 0 && !problem && reason !== null;

  return (
    <WorkPanel title="Discount the whole sale" onBack={onBack} data-testid="discount-panel">
      <form className="sp-cols" onSubmit={(e) => { e.preventDefault(); if (ready) onApply(mode, value, reason); }}>
        <div className="sp-fields">
          <Choice
            label="Take off"
            options={[{ value: "percent", label: "A percentage" }, { value: "fixed", label: "An amount" }] as const}
            value={mode}
            onChange={(next) => { setMode(next); setText(""); }}
          />
          {mode === "percent" && (
            <div className="sp-choices" role="group" aria-label="Common percentages">
              {PERCENTS.map((p) => (
                <button key={p} type="button" className="bp-btn" onClick={() => setText(String(p))}>{p}%</button>
              ))}
            </div>
          )}
          <AmountField
            label={mode === "percent" ? "Percent off" : "Dollars off"}
            field={keypad.field("discount")}
            hint={value > 0 && !problem ? <>Takes off {formatCurrency(takenOff)}. New total {formatCurrency(withIt.grandTotal)}.</> : undefined}
            data-testid="discount-value"
          />
          <Choice label="Why" options={DISCOUNT_REASONS} value={reason} onChange={setReason} />
          {!pinsOff && <p className="sp-note">Discounts of {formatCurrency(approvalFrom)} or more on one sale need a manager&apos;s PIN.</p>}
          <PanelError>{problem}</PanelError>
          <div className="sp-actions">
            <button type="submit" className="bp-btn bp-btn--primary sp-main" disabled={!ready} data-testid="discount-apply">
              {value > 0 && !problem && reason === null ? "Choose why first" : "Apply discount"}
            </button>
            {current && (
              <button type="button" className="bp-btn" onClick={() => onApply("fixed", 0)} data-testid="discount-clear">
                Remove discount
              </button>
            )}
          </div>
        </div>
        <Keypad onPress={keypad.press} />
      </form>
    </WorkPanel>
  );
}

// ── Bundles ─────────────────────────────────────────────────────────────────

export function BundlesPanel({ bundles, variants, inventory, locationId, onAdd, onBack }: {
  bundles: ProductBundle[];
  variants: ProductVariant[];
  inventory: InventoryLevel[];
  locationId: string;
  onAdd: (bundle: ProductBundle) => void;
  onBack: () => void;
}) {
  const variantById = useMemo(() => new Map(variants.map((v) => [v.id, v])), [variants]);
  const stock = useMemo(() => {
    const m = new Map<string, number>();
    for (const level of inventory) {
      if (level.locationId === locationId) m.set(level.productVariantId, (m.get(level.productVariantId) ?? 0) + level.onHand);
    }
    return m;
  }, [inventory, locationId]);
  return (
    <WorkPanel title="Bundles" onBack={onBack} data-testid="bundles-panel">
      <ul className="sp-rows">
        {bundles.map((bundle) => {
          const short = bundle.items.find((i) => (stock.get(i.productVariantId) ?? 0) < i.quantity);
          const saves = (bundle.compareAtPrice ?? 0) - bundle.bundlePrice;
          return (
            <li key={bundle.id} className="sp-card">
              <div className="sp-card__head">
                <div className="sp-card__text">
                  <span className="sp-card__title">{bundle.name}</span>
                  <span>
                    {bundle.items.map((i) => `${i.quantity} × ${variantById.get(i.productVariantId)?.name ?? "item"}`).join(", ")}
                  </span>
                  {short && <span className="sp-soft">Not enough {variantById.get(short.productVariantId)?.name ?? "stock"} in stock.</span>}
                </div>
                <div className="sp-card__text" style={{ flex: "none" }}>
                  <span className="sp-card__title">{formatCurrency(bundle.bundlePrice)}</span>
                  {saves > 0 && <span className="sp-soft">Saves {formatCurrency(saves)}</span>}
                </div>
                <button
                  type="button"
                  className="bp-btn bp-btn--primary"
                  disabled={!!short}
                  aria-label={`Add ${bundle.name}`}
                  onClick={() => onAdd(bundle)}
                  data-testid={`bundle-${bundle.id}`}
                >
                  Add
                </button>
              </div>
            </li>
          );
        })}
      </ul>
    </WorkPanel>
  );
}

// ── Parked sales ────────────────────────────────────────────────────────────

function parkedAgo(parkedAt: string, now: number): string {
  const minutes = Math.max(0, Math.round((now - Date.parse(parkedAt)) / 60_000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} ${hours === 1 ? "hour" : "hours"} ago`;
  const days = Math.floor(hours / 24);
  return `${days} ${days === 1 ? "day" : "days"} ago`;
}

export function ParkedPanel({ parked, saleOpen, onRetrieve, onDiscard, onBack }: {
  parked: ParkedSale[];
  /** A sale is on the screen, so retrieving parks it first. */
  saleOpen: boolean;
  onRetrieve: (key: string) => void;
  onDiscard: (key: string) => void;
  onBack: () => void;
}) {
  const [now] = useState(() => Date.now());
  const [discarding, setDiscarding] = useState<string | null>(null);
  return (
    <WorkPanel title="Parked sales" onBack={onBack} data-testid="parked-panel">
      <p className="sp-note">
        Sales parked on this register are kept here for 7 days.
        {saleOpen ? " The sale on the screen is parked when you retrieve another." : ""}
      </p>
      {parked.length === 0 ? (
        <p className="sp-note" data-testid="parked-empty">No parked sales.</p>
      ) : (
        <ul className="sp-rows">
          {parked.map((sale) => {
            const totals = computeTotals(sale.cart);
            const names = sale.cart.items.map((i) => i.productName).join(", ");
            return (
              <li key={sale.key} className="sp-card" data-testid="parked-sale">
                <div className="sp-card__head">
                  <div className="sp-card__text">
                    <span className="sp-card__title">{sale.cart.customerName ?? names}</span>
                    {sale.cart.customerName && <span>{names}</span>}
                    <span className="sp-soft">
                      {totals.itemCount} {totals.itemCount === 1 ? "item" : "items"}, parked {parkedAgo(sale.parkedAt, now)}
                    </span>
                  </div>
                  <span className="sp-card__title">{formatCurrency(totals.grandTotal)}</span>
                  <div className="sp-actions">
                    {discarding === sale.key ? (
                      <>
                        <button type="button" className="bp-btn bp-btn--danger" onClick={() => { setDiscarding(null); onDiscard(sale.key); }} data-testid="parked-discard-yes">
                          Yes, delete it
                        </button>
                        <button type="button" className="bp-btn" onClick={() => setDiscarding(null)}>Keep</button>
                      </>
                    ) : (
                      <>
                        <button type="button" className="bp-btn" onClick={() => setDiscarding(sale.key)} data-testid="parked-discard">Delete</button>
                        <button type="button" className="bp-btn bp-btn--primary" onClick={() => onRetrieve(sale.key)} data-testid="parked-retrieve">
                          Retrieve
                        </button>
                      </>
                    )}
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </WorkPanel>
  );
}
