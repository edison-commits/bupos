"use client";

/**
 * Return items when the customer has no receipt.
 *
 * Self-contained so it can sit in any part of the register. Prices here are only a preview: the
 * server works the refund out again and refuses it if the total is different.
 */
import { useState } from "react";
import { verifyManagerApproval } from "@/app/register/approval-action";
import { commitNoReceiptReturnAction, type NoReceiptReturnResult } from "@/app/register/no-receipt-return-action";
import { useAuthBypass } from "@/components/auth/auth-bypass-context";
import { totalWithTax } from "@/lib/cart/total-with-tax";
import type { CartLineItem } from "@/lib/cart/types";
import { formatCurrency } from "@/lib/format";
import { DEGRADATION_MATRIX } from "@/lib/offline/degradation-matrix";
import {
  RETURN_REASONS,
  type NoReceiptRefundMethod,
  type NoReceiptReturnLine,
  type ReturnReason,
} from "@/lib/returns/no-receipt";
import { ItemFinder, type FindableItem } from "./item-finder";
import type { PanelCustomer, RenderCustomerPicker } from "./panel-customer";

import "./register-form.css";

export interface NoReceiptReturnProps {
  items: FindableItem[];
  /** Who the return is for, when the register already knows. */
  initialCustomer?: PanelCustomer | null;
  renderCustomerPicker: RenderCustomerPicker;
  taxRate: number;
  isOnline: boolean;
  /** The cashier, store and company the approval is recorded against. */
  approval: { cashierEmployeeId: string; locationId: string; organizationId: string };
  onClose: () => void;
  onDone: (result: Extract<NoReceiptReturnResult, { ok: true }>, customer: PanelCustomer, items: CartLineItem[]) => void;
}

type Line = NoReceiptReturnLine & { item: FindableItem };

export function NoReceiptReturn({
  items, initialCustomer = null, renderCustomerPicker, taxRate, isOnline, approval, onClose, onDone,
}: NoReceiptReturnProps) {
  const authBypass = useAuthBypass();
  const [intentId] = useState(() => crypto.randomUUID());
  const [customer, setCustomer] = useState<PanelCustomer | null>(initialCustomer);
  const [choosing, setChoosing] = useState(false);
  const [lines, setLines] = useState<Line[]>([]);
  const [refundAs, setRefundAs] = useState<NoReceiptRefundMethod>("store_credit");
  const [pin, setPin] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const refund = totalWithTax(
    lines.map((l) => ({ price: l.item.price, quantity: l.quantity })),
    customer?.taxExempt ? 0 : taxRate,
  );
  const units = lines.reduce((sum, l) => sum + l.quantity, 0);
  const ready =
    isOnline && !busy && customer !== null && refund.total > 0 && (refundAs === "store_credit" || authBypass || pin.length >= 4);

  const add = (item: FindableItem) => {
    setError(null);
    setLines((prev) =>
      prev.some((l) => l.productVariantId === item.productVariantId)
        ? prev.map((l) => (l.productVariantId === item.productVariantId ? { ...l, quantity: l.quantity + 1 } : l))
        : [...prev, { item, productVariantId: item.productVariantId, quantity: 1, reason: "Wrong size", destination: "shelf" }],
    );
  };
  const change = (id: string, patch: Partial<Line>) =>
    setLines((prev) => prev.map((l) => (l.productVariantId === id ? { ...l, ...patch } : l)).filter((l) => l.quantity > 0));

  const finish = async () => {
    if (!ready || !customer) return;
    setBusy(true);
    setError(null);
    try {
      let approvalId: string | undefined;
      if (refundAs === "cash") {
        const approved = await verifyManagerApproval(pin, {
          ...approval, actionType: "return_no_receipt", triggerAmount: refund.total, thresholdAmount: 0,
        });
        setPin("");
        if (!approved.approved) {
          setError(approved.reason ?? "The manager PIN was not accepted.");
          return;
        }
        approvalId = approved.exceptionId;
      }
      const result = await commitNoReceiptReturnAction({
        intentId,
        customerId: customer.id,
        lines: lines.map(({ productVariantId, quantity, reason, destination }) => ({ productVariantId, quantity, reason, destination })),
        expectedTotal: refund.total,
        refundAs,
        approvalId,
      });
      if (result.ok) {
        onDone(result, customer, lines.map((l) => ({
          id: l.productVariantId, productVariantId: l.productVariantId, productName: l.item.productName,
          variantName: l.item.variantName, sku: l.item.sku, unitPrice: l.item.price, quantity: l.quantity,
          modifierIds: [], modifierTotal: 0,
        })));
      }
      else setError(result.error);
    } catch {
      // The return may have been saved. Trying again reuses the same intent id,
      // so it can't be recorded twice.
      setError("The register could not reach the store. Check the connection and press the button again. It will not refund twice.");
    } finally {
      setBusy(false);
    }
  };

  if (choosing) {
    return renderCustomerPicker(
      (picked) => {
        setCustomer(picked);
        setError(null);
        setChoosing(false);
      },
      () => setChoosing(false),
    );
  }

  return (
    <section className="rf" aria-label="Return without a receipt" data-testid="no-receipt-return">
      <div className="rf-main">
        <div className="rf-head">
          <h2>Return without a receipt</h2>
          <button type="button" className="bp-btn" onClick={onClose} disabled={busy}>Close</button>
        </div>
        <ItemFinder label="Scan or search the items coming back" items={items} onPick={add} />

        <h3>Items coming back</h3>
        {lines.length === 0 && <p className="rf-note">Nothing added yet.</p>}
        <ul className="rf-lines">
          {lines.map((l) => (
            <li key={l.productVariantId} data-testid="nr-line">
              <div className="rf-name"><strong>{l.item.productName}</strong><br /><span>{l.item.variantName}</span></div>
              <div className="rf-field" role="group" aria-label={`Quantity of ${l.item.productName}`}>
                <span>Quantity</span>
                <div className="rf-pair">
                  <button type="button" aria-label="One less" onClick={() => change(l.productVariantId, { quantity: l.quantity - 1 })}>−</button>
                  <output>{l.quantity}</output>
                  <button type="button" aria-label="One more" onClick={() => change(l.productVariantId, { quantity: l.quantity + 1 })}>+</button>
                </div>
              </div>
              <label className="rf-field">
                Reason
                <select
                  value={l.reason}
                  onChange={(e) => {
                    const reason = e.target.value as ReturnReason;
                    change(l.productVariantId, { reason, destination: reason === "Defective" ? "damaged" : l.destination });
                  }}
                >
                  {RETURN_REASONS.map((r) => <option key={r}>{r}</option>)}
                </select>
              </label>
              <div className="rf-field" role="group" aria-label={`Where ${l.item.productName} goes`}>
                <span>Goes to</span>
                <div className="rf-pair">
                  <button type="button" aria-pressed={l.destination === "shelf"} onClick={() => change(l.productVariantId, { destination: "shelf" })}>Shelf</button>
                  <button type="button" className="rf-damaged" aria-pressed={l.destination === "damaged"} onClick={() => change(l.productVariantId, { destination: "damaged" })}>Damaged</button>
                </div>
              </div>
              <strong className="rf-price">{formatCurrency(l.item.price * l.quantity)}</strong>
            </li>
          ))}
        </ul>
        <p className="rf-note">
          Without a receipt, BUPOS refunds today&apos;s price and saves the customer&apos;s name with the return. Shelf items go back into stock. Damaged items do not.
        </p>
      </div>

      <aside className="rf-side" aria-label="Refund">
        <div className="rf-customer">
          {customer ? <strong>{customer.name}</strong> : <span>A return without a receipt needs a customer.</span>}
          <button type="button" className="bp-btn" onClick={() => setChoosing(true)} disabled={busy}>
            {customer ? "Change" : "Choose customer"}
          </button>
        </div>
        <div className="rf-total">
          <div><span>{units} {units === 1 ? "item" : "items"}</span><span>{formatCurrency(refund.subtotal)}</span></div>
          <div><span>{customer?.taxExempt ? "Tax (customer is tax exempt)" : `Tax ${(taxRate * 100).toFixed(2)}%`}</span><span>{formatCurrency(refund.tax)}</span></div>
          <div><strong>Refund</strong><strong className="rf-big" data-testid="nr-total">{formatCurrency(refund.total)}</strong></div>
        </div>
        <div className="rf-ways" role="group" aria-label="Give the refund as">
          <strong>Give the refund as</strong>
          <button type="button" aria-pressed={refundAs === "store_credit"} disabled={busy} onClick={() => { setRefundAs("store_credit"); setPin(""); }}>
            <strong>Store credit</strong>
            {customer && <span>Balance becomes {formatCurrency(customer.storeCreditBalance + refund.total)}</span>}
          </button>
          <button type="button" aria-pressed={refundAs === "cash"} disabled={busy} onClick={() => setRefundAs("cash")}>
            <strong>Cash</strong><span>Manager approval</span>
          </button>
        </div>
        {refundAs === "cash" && !authBypass && (
          <label className="rf-pin">
            Manager PIN for a cash refund with no receipt
            <input
              type="password" inputMode="numeric" autoComplete="off" maxLength={6} value={pin} disabled={busy}
              onChange={(e) => setPin(e.target.value.replace(/\D/g, ""))}
              data-testid="nr-pin"
            />
          </label>
        )}
        {!isOnline && <p className="rf-offline" role="status">{DEGRADATION_MATRIX.return_no_receipt.blockedReason}</p>}
        {error && <p className="rf-error" role="alert">{error}</p>}
        <button type="button" className="bp-btn bp-btn--primary rf-main-action" disabled={!ready} onClick={finish} data-testid="nr-finish">
          {busy ? "Saving…" : `Refund ${formatCurrency(refund.total)}`}
        </button>
      </aside>
    </section>
  );
}
