"use client";

/**
 * The current sale: customer on top, items in the middle, totals and Take
 * payment at the bottom. It stays on screen while the cashier picks a size,
 * finds a customer or takes payment.
 */

import { useEffect, useRef, type ReactNode } from "react";

import type { Cart, CartLineItem, CartTotals } from "@/lib/cart/types";
import { lineDiscountAmount, manualDiscountTotal, scheduledDiscountTotal } from "@/lib/cart/cart";
import { formatCurrency } from "@/lib/format";
import { variantLabel } from "@/lib/inventory/variant-label";

import { BpButton } from "./bp-button";

export interface SalePanelProps {
  cart: Cart;
  totals: CartTotals;
  /** "Tax 11.00%" or "Tax-exempt". */
  taxLabel: string;
  /** The line whose controls are open. */
  openLineId: string | null;
  onToggleLine: (lineItemId: string) => void;
  onQuantity: (lineItemId: string, quantity: number) => void;
  onRemove: (lineItemId: string) => void;
  /** Extra buttons for the open line, between the quantity buttons and Remove. */
  lineActions?: (item: CartLineItem) => ReactNode;
  /** Top of the panel: who the sale is for. */
  customer: ReactNode;
  /** The promo code on the sale. `needs` is the minimum it no longer meets. */
  promo?: { code: string; needs?: number } | null;
  /** Above the totals: undo and other short messages about this sale. */
  notice?: ReactNode;
  /** Buttons that act on the whole sale, three to a row above Take payment. */
  saleActions: ReactNode;
  /** While payment is being taken the sale can be read but not changed. */
  locked: boolean;
  payHint: string | null;
  onPay: () => void;
}

export function SalePanel({
  cart,
  totals,
  taxLabel,
  openLineId,
  onToggleLine,
  onQuantity,
  onRemove,
  lineActions,
  customer,
  promo,
  notice,
  saleActions,
  locked,
  payHint,
  onPay,
}: SalePanelProps) {
  const manualDiscount = manualDiscountTotal(cart);
  const scheduledDiscount = scheduledDiscountTotal(cart);
  const openRef = useRef<HTMLLIElement | null>(null);
  useEffect(() => {
    openRef.current?.scrollIntoView({ block: "nearest" });
  }, [openLineId, cart.items.length]);

  return (
    <aside className="bp-sale" aria-label="Current sale" data-testid="aside">
      <div className="bp-sale__customer">{customer}</div>

      <div className="bp-sale__lines" data-testid="cart-box">
        {cart.items.length === 0 ? (
          <p className="bp-sale__empty" data-testid="cart-empty">
            Scan an item or tap a product to start.
          </p>
        ) : (
          <ul className="bp-lines">
            {cart.items.map((item) => {
              const price = item.overridePrice ?? item.unitPrice;
              const discount = lineDiscountAmount(item);
              const open = !locked && item.id === openLineId;
              return (
                <li
                  key={item.id}
                  ref={open ? openRef : undefined}
                  className="bp-line"
                  data-testid="cart-row"
                  data-selected={open ? "true" : "false"}
                >
                  <button
                    type="button"
                    className="bp-line__main"
                    aria-expanded={open}
                    disabled={locked}
                    onClick={() => onToggleLine(item.id)}
                    data-testid="cart-line"
                  >
                    <span className="bp-line__qty" data-testid="qty-value">{item.quantity}</span>
                    <span className="bp-line__text">
                      <span className="bp-line__name">{item.productName}</span>
                      <span className="bp-line__detail">
                        {lineVariant(item)}
                        {item.quantity > 1 || item.overridePrice !== undefined ? ` · ${formatCurrency(price)} each` : ""}
                      </span>
                      {item.overridePrice !== undefined && !item.promoCodeId && (
                        <span className="bp-line__detail" data-testid="row-price">
                          Price changed from {formatCurrency(item.unitPrice)}{item.overrideReason ? `, ${item.overrideReason.toLowerCase()}` : ""}
                        </span>
                      )}
                      {item.promoCodeId && <span className="bp-line__detail">Free with {promo?.code ?? "a code"}</span>}
                      {discount > 0 && (
                        <span className="bp-line__detail" data-testid="row-disc">
                          {item.lineDiscount?.scheduledId ? item.lineDiscount.reason : "Discount"} −{formatCurrency(discount)}
                        </span>
                      )}
                    </span>
                    <span className="bp-line__total">
                      {formatCurrency(Number(((price + item.modifierTotal) * item.quantity - discount).toFixed(2)))}
                    </span>
                  </button>
                  {open && (
                    <div className="bp-line__actions" data-testid="line-actions">
                      {!item.promoCodeId && (
                        <>
                          <button
                            type="button"
                            className="bp-btn bp-btn--square"
                            aria-label="One fewer"
                            disabled={item.quantity <= 1}
                            onClick={() => onQuantity(item.id, item.quantity - 1)}
                            data-testid="qty-less"
                          >
                            −
                          </button>
                          <button
                            type="button"
                            className="bp-btn bp-btn--square"
                            aria-label="One more"
                            onClick={() => onQuantity(item.id, item.quantity + 1)}
                            data-testid="qty-more"
                          >
                            +
                          </button>
                        </>
                      )}
                      {lineActions?.(item)}
                      <button
                        type="button"
                        className="bp-btn bp-btn--danger"
                        onClick={() => onRemove(item.id)}
                        data-testid="remove-line"
                      >
                        Remove
                      </button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {notice}

      <div className="bp-sale__totals">
        <div className="bp-trow">
          <span>Subtotal</span>
          <span data-testid="subtotal">{formatCurrency(totals.subtotal + totals.modifiersTotal)}</span>
        </div>
        {scheduledDiscount > 0 && (
          <div className="bp-trow bp-trow--discount">
            <span>Scheduled discounts</span>
            <span data-testid="scheduled-total">−{formatCurrency(scheduledDiscount)}</span>
          </div>
        )}
        {promo && (
          <div className="bp-trow bp-trow--discount" data-testid="promo-row">
            <span>Code {promo.code}{promo.needs ? ` (needs ${formatCurrency(promo.needs)})` : ""}</span>
            {totals.promoDiscount !== undefined && <span>−{formatCurrency(totals.promoDiscount)}</span>}
          </div>
        )}
        {manualDiscount > 0 && (
          <div className="bp-trow bp-trow--discount">
            <span>Discount{cart.discountAmount > 0 && cart.discountReason ? `: ${cart.discountReason.toLowerCase()}` : ""}</span>
            <span data-testid="discount-total">−{formatCurrency(manualDiscount)}</span>
          </div>
        )}
        <div className="bp-trow">
          <span data-testid="tax-rate">{taxLabel}</span>
          <span data-testid="tax">{formatCurrency(totals.taxTotal)}</span>
        </div>
        <div className="bp-trow bp-trow--total">
          <span>Total</span>
          <span className="bp-totalamount" data-testid="total">{formatCurrency(totals.grandTotal)}</span>
        </div>
      </div>

      {!locked && (
        <div className="bp-sale__foot">
          <div className="bp-saleactions" data-testid="cart-actions">{saleActions}</div>
          <BpButton
            label="Take payment"
            variant="primary"
            isDisabled={payHint !== null}
            onClick={onPay}
            className="bp-paybtn"
            data-testid="take-payment"
          >
            <span className="bp-paybtn__stack">
              <span className="bp-paybtn__title">Take payment</span>
              {payHint && <span className="bp-paybtn__hint">{payHint}</span>}
            </span>
          </BpButton>
        </div>
      )}
    </aside>
  );
}

const lineVariant = (item: CartLineItem) => variantLabel(item.productName, item.variantName) || item.sku;
