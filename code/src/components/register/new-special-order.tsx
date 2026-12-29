"use client";

/** Take a special order: who it is for, what to order, and the deposit. */
import { useState } from "react";
import { startSpecialOrderAction } from "@/app/register/special-order-action";
import { totalWithTax } from "@/lib/cart/total-with-tax";
import { formatCurrency } from "@/lib/format";
import { DEGRADATION_MATRIX } from "@/lib/offline/degradation-matrix";
import type { RegisterPaymentTender } from "@/lib/register/register-payments";
import { ItemFinder, type FindableItem } from "./item-finder";
import type { PanelCustomer, RenderCustomerPicker } from "./panel-customer";
import { paymentReceipt, type SlipSetup } from "./payment-slip";
import type { SpecialOrderDone } from "./special-orders";
import { TenderChoice } from "./tender-choice";

import "./register-form.css";

export interface NewSpecialOrderProps {
  items: FindableItem[];
  /** The size the cashier was looking at when they chose to order it. */
  firstItem?: FindableItem;
  initialCustomer?: PanelCustomer | null;
  renderCustomerPicker: RenderCustomerPicker;
  taxRate: number;
  isOnline: boolean;
  onClose: () => void;
  slipSetup: SlipSetup;
  onDone: (done: SpecialOrderDone) => void;
}

export function NewSpecialOrder({
  items, firstItem, initialCustomer = null, renderCustomerPicker, taxRate, isOnline, slipSetup, onClose, onDone,
}: NewSpecialOrderProps) {
  const [intentId] = useState(() => crypto.randomUUID());
  const [customer, setCustomer] = useState(initialCustomer);
  const [choosing, setChoosing] = useState(false);
  const [lines, setLines] = useState<{ item: FindableItem; quantity: number }[]>(firstItem ? [{ item: firstItem, quantity: 1 }] : []);
  const [deposit, setDeposit] = useState("");
  const [tender, setTender] = useState<RegisterPaymentTender>("cash");
  const [slip, setSlip] = useState("");
  const [neededBy, setNeededBy] = useState("");
  const [notes, setNotes] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const { subtotal, tax, total } = totalWithTax(
    lines.map((l) => ({ price: l.item.price, quantity: l.quantity })),
    customer?.taxExempt ? 0 : taxRate,
  );
  const depositAmount = Number(deposit || 0);
  const depositOk = Number.isFinite(depositAmount) && depositAmount >= 0 && depositAmount <= total;
  const ready = isOnline && !busy && customer !== null && total > 0 && depositOk;

  if (choosing) {
    return renderCustomerPicker(
      (picked) => { setCustomer(picked); setError(null); setChoosing(false); },
      () => setChoosing(false),
    );
  }

  const add = (item: FindableItem) =>
    setLines((prev) =>
      prev.some((l) => l.item.productVariantId === item.productVariantId)
        ? prev.map((l) => (l.item.productVariantId === item.productVariantId ? { ...l, quantity: l.quantity + 1 } : l))
        : [...prev, { item, quantity: 1 }],
    );
  const setQuantity = (id: string, quantity: number) =>
    setLines((prev) => prev.map((l) => (l.item.productVariantId === id ? { ...l, quantity } : l)).filter((l) => l.quantity > 0));

  const save = async () => {
    if (!ready || !customer) return;
    setBusy(true);
    setError(null);
    try {
      const result = await startSpecialOrderAction({
        intentId,
        customerId: customer.id,
        lines: lines.map((l) => ({ productVariantId: l.item.productVariantId, quantity: l.quantity })),
        expectedTotal: total,
        deposit: depositAmount,
        tenderType: tender,
        cardReference: slip || undefined,
        neededBy: neededBy || undefined,
        notes: notes || undefined,
      });
      if (result.ok) {
        onDone({
          note: `Special order saved for ${customer.name}.`,
          ...(depositAmount > 0 && {
            cash: tender === "cash",
            receipt: paymentReceipt(slipSetup, {
              title: "SPECIAL ORDER DEPOSIT",
              customerName: customer.name,
              details: lines.map((l) => `${l.quantity} x ${[l.item.productName, l.item.variantName].filter(Boolean).join(", ")}`),
              rows: [
                { label: "Total with tax", amount: total },
                { label: `Paid today, ${tender}`, amount: depositAmount },
                { label: "Owed at pickup", amount: Math.round((total - depositAmount) * 100) / 100, strong: true },
              ],
            }),
          }),
        });
      }
      else setError(result.error);
    } catch {
      setError("The register could not reach the store. Check the connection and press the button again. It will not take the deposit twice.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="rf" aria-label="New special order" data-testid="new-special-order">
      <div className="rf-main">
        <div className="rf-head">
          <h2>New special order</h2>
          <button type="button" className="bp-btn" onClick={onClose} disabled={busy}>Close</button>
        </div>
        <ItemFinder label="Scan or search the items to order" items={items} onPick={add} />
        <h3>Items to order</h3>
        {lines.length === 0 && <p className="rf-note">Nothing added yet.</p>}
        <ul className="rf-lines">
          {lines.map(({ item, quantity }) => (
            <li key={item.productVariantId}>
              <div className="rf-name"><strong>{item.productName}</strong><br /><span>{item.variantName}</span></div>
              <div className="rf-pair" role="group" aria-label={`Quantity of ${item.productName}`}>
                <button type="button" aria-label="One less" onClick={() => setQuantity(item.productVariantId, quantity - 1)}>−</button>
                <output>{quantity}</output>
                <button type="button" aria-label="One more" onClick={() => setQuantity(item.productVariantId, quantity + 1)}>+</button>
              </div>
              <strong className="rf-price">{formatCurrency(item.price * quantity)}</strong>
            </li>
          ))}
        </ul>
        <div className="rf-pay">
          <label>Needed by (optional)<input type="date" value={neededBy} onChange={(e) => setNeededBy(e.target.value)} /></label>
          <label>Notes for the order (optional)<textarea value={notes} maxLength={500} rows={2} onChange={(e) => setNotes(e.target.value)} /></label>
        </div>
      </div>

      <aside className="rf-side" aria-label="Deposit">
        <div className="rf-customer">
          {customer ? <strong>{customer.name}</strong> : <span>A special order needs a customer.</span>}
          <button type="button" className="bp-btn" onClick={() => setChoosing(true)} disabled={busy}>
            {customer ? "Change" : "Choose customer"}
          </button>
        </div>
        <div className="rf-total">
          <div><span>Items</span><span>{formatCurrency(subtotal)}</span></div>
          <div><span>{customer?.taxExempt ? "Tax (customer is tax exempt)" : `Tax ${(taxRate * 100).toFixed(2)}%`}</span><span>{formatCurrency(tax)}</span></div>
          <div><strong>Total</strong><strong className="rf-big">{formatCurrency(total)}</strong></div>
          <div><span>Owed at pickup</span><span>{formatCurrency(depositOk ? total - depositAmount : total)}</span></div>
        </div>
        <div className="rf-pay">
          <label>
            Deposit today
            <input inputMode="decimal" value={deposit} placeholder="0.00" disabled={busy} data-testid="so-deposit"
              onChange={(e) => /^\d*\.?\d{0,2}$/.test(e.target.value) && setDeposit(e.target.value)} />
          </label>
          {depositAmount > 0 && (
            <TenderChoice label="Deposit paid by" tender={tender} onTender={setTender} slip={slip} onSlip={setSlip} disabled={busy} />
          )}
          {!depositOk && <p className="rf-error" role="alert">The deposit can&apos;t be more than the total.</p>}
        </div>
        {!isOnline && <p className="rf-offline" role="status">{DEGRADATION_MATRIX.special_orders.blockedReason}</p>}
        {error && <p className="rf-error" role="alert">{error}</p>}
        <button type="button" className="bp-btn bp-btn--primary rf-main-action" disabled={!ready} onClick={save} data-testid="so-save">
          {busy ? "Saving…" : depositAmount > 0 && depositOk ? `Take ${formatCurrency(depositAmount)} and save` : "Save with no deposit"}
        </button>
      </aside>
    </section>
  );
}
