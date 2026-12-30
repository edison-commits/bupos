"use client";

/**
 * Layaways at the register: start one from the sale on the screen, then find
 * it again to take payments and hand it over. Needs a connection, because the
 * goods are held for everyone and the balance is shared.
 */

import { useCallback, useEffect, useMemo, useState } from "react";

import { collectLayawayAction, listLayawaysAction, payLayawayAction } from "@/app/register/layaway-action";
import type { CartTotals } from "@/lib/cart/types";
import { formatCurrency } from "@/lib/format";
import { OFFLINE_BLOCK_REASONS } from "@/lib/offline/degradation-matrix";
import type { StockShortage } from "@/lib/inventory/stock-shortages";
import { LAYAWAY_CHECK_ITEMS, layawayMinimumDeposit } from "@/lib/register/layaway-rules";
import type { LayawaySummary } from "@/lib/register/layaway-service";
import type { PaymentReceipt } from "@/lib/receipt/printable-receipt";
import type { RegisterPaymentTender } from "@/lib/register/register-payments";

import {
  AmountField, Keypad, MoneyFields, NO_MONEY, PanelError, TextField, cashField, changeFor, moneyProblem, parseAmount, useKeypad,
} from "./panel-fields";
import { PaymentSlip, PickupReceipt, paymentReceipt, type SlipSetup } from "./payment-slip";
import { WorkPanel } from "./work-panel";
import { useStoreTime } from "@/components/system/store-time-zone";

const DROPPED = "The connection dropped. Try again: the payment is only taken once.";

const DUE_IN = [30, 60, 90];
function daysFromNow(days: number): string {
  const d = new Date();
  // Midday, so the date reads the same in every time zone nearby.
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + days, 12).toISOString();
}

export interface LayawayInput {
  deposit: number;
  tenderType: RegisterPaymentTender;
  cardReference?: string;
  dueDate?: string;
  notes?: string;
  itemsInHand?: boolean;
}

export function LayawayStartPanel({ totals, customerName, items, shortages, slip, isOnline, busy, onStart, onDone, onBack }: {
  totals: CartTotals;
  customerName: string;
  /** What is being set aside, one line each. */
  items: string[];
  /** Items the stock count says aren't here. */
  shortages: StockShortage[];
  slip: SlipSetup;
  isOnline: boolean;
  busy: boolean;
  /** Returns why it was refused, or null once the layaway is saved. */
  onStart: (input: LayawayInput) => Promise<string | null>;
  onDone: () => void;
  onBack: () => void;
}) {
  const time = useStoreTime();
  const minimum = layawayMinimumDeposit(totals.grandTotal);
  const [depositText, setDepositText] = useState(minimum.toFixed(2));
  const [dueIn, setDueIn] = useState(DUE_IN[0]);
  const [notes, setNotes] = useState("");
  const [money, setMoney] = useState(NO_MONEY);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [itemsInHand, setItemsInHand] = useState(false);
  // The server counts again, and can find one short that this register didn't.
  const countIsShort = shortages.length > 0 || refusal?.includes(LAYAWAY_CHECK_ITEMS) === true;
  const [saved, setSaved] = useState<{ customer: string; paid: number; owed: number; change: number; due: string; cash: boolean; receipt: PaymentReceipt } | null>(null);
  const keypad = useKeypad({ deposit: [depositText, setDepositText], ...cashField(money, setMoney) }, "deposit");

  const deposit = parseAmount(depositText);
  const problem =
    deposit < minimum ? `The first payment must be at least ${formatCurrency(minimum)}.`
    : deposit > totals.grandTotal ? `The first payment can't be more than ${formatCurrency(totals.grandTotal)}.`
    : moneyProblem(money, deposit);

  if (saved) {
    return (
      <WorkPanel title="Layaway started" onBack={onDone} data-testid="layaway-started">
        <div className="sp-card" role="status">
          <span className="sp-card__title">Set the items aside for {saved.customer}.</span>
          <Figures rows={[["Paid today", saved.paid], ["Still owed", saved.owed], ...(saved.change > 0 ? [["Give in change", saved.change] as const] : [])]} />
          <span>Due by {time.date(saved.due)}. Find it again under Layaways.</span>
        </div>
        <PaymentSlip setup={slip} receipt={saved.receipt} cash={saved.cash} />
        <div className="sp-actions">
          <button type="button" className="bp-btn bp-btn--primary sp-main" onClick={onDone} data-testid="layaway-done">Next sale</button>
        </div>
      </WorkPanel>
    );
  }

  const start = async () => {
    if (problem || busy || (countIsShort && !itemsInHand)) return;
    setRefusal(null);
    const due = daysFromNow(dueIn);
    const result = await onStart({
      deposit,
      tenderType: money.tenderType,
      cardReference: money.slip.trim() || undefined,
      dueDate: due,
      notes: notes.trim() || undefined,
      itemsInHand,
    });
    if (result) {
      setRefusal(result);
      return;
    }
    const owed = Math.round((totals.grandTotal - deposit) * 100) / 100;
    slip.printer.clearNotice();
    setSaved({
      customer: customerName, paid: deposit, change: changeFor(money, deposit), due, owed, cash: money.tenderType === "cash",
      receipt: paymentReceipt(slip, {
        title: "LAYAWAY",
        customerName,
        details: [...items, `Pay the rest by ${time.date(due)}.`],
        rows: [
          { label: "Total", amount: totals.grandTotal },
          { label: money.tenderType === "cash" ? "Paid today, cash" : "Paid today, card", amount: deposit },
          { label: "Still owed", amount: owed, strong: true },
        ],
      }),
    });
  };

  return (
    <WorkPanel
      title={`Layaway for ${customerName}`}
      aside={<span>Total {formatCurrency(totals.grandTotal)}</span>}
      onBack={onBack}
      data-testid="layaway-panel"
    >
      <form className="sp-cols" onSubmit={(e) => { e.preventDefault(); void start(); }}>
        <div className="sp-fields">
          <AmountField
            label="First payment"
            field={keypad.field("deposit")}
            hint={
              problem ? `At least ${formatCurrency(minimum)}.`
              : `At least ${formatCurrency(minimum)}. ${formatCurrency(totals.grandTotal - deposit)} will still be owed.`
            }
            data-testid="layaway-deposit"
          />
          <MoneyFields money={money} onChange={setMoney} amount={deposit} keypad={keypad} />
          <div className="sp-field" role="group" aria-label="Pay it off within">
            <span className="sp-label" aria-hidden="true">Pay it off within</span>
            <div className="sp-choices">
              {DUE_IN.map((d) => (
                <button key={d} type="button" className="bp-btn sp-choice" aria-pressed={dueIn === d} onClick={() => setDueIn(d)}>
                  {d} days
                </button>
              ))}
            </div>
            <span className="sp-hint">Due by {time.date(daysFromNow(dueIn))}.</span>
          </div>
          <TextField label="Note (optional)" value={notes} onChange={setNotes} maxLength={500} data-testid="layaway-note" />
          {(countIsShort || itemsInHand) && (
            <label className="sp-tick" data-testid="layaway-in-hand">
              <input type="checkbox" checked={itemsInHand} onChange={(e) => setItemsInHand(e.target.checked)} />
              <span>
                The items are here, ready to set aside. BUPOS shows too few in stock
                {shortages.length === 1 ? ` of ${shortages[0].label}` : shortages.length > 1 ? ` of ${shortages.length} items` : ""}.
              </span>
            </label>
          )}
          <PanelError>{!isOnline ? OFFLINE_BLOCK_REASONS.layaway : refusal ?? problem}</PanelError>
          <div className="sp-actions">
            <button type="submit" className="bp-btn bp-btn--primary sp-main" disabled={!isOnline || busy || problem !== null || (countIsShort && !itemsInHand)} data-testid="layaway-start">
              {busy ? "Saving" : `Take ${formatCurrency(deposit)} and start layaway`}
            </button>
          </div>
        </div>
        <Keypad onPress={keypad.press} />
      </form>
    </WorkPanel>
  );
}

function Figures({ rows }: { rows: (readonly [string, number])[] }) {
  return (
    <dl className="sp-figures">
      {rows.map(([label, amount]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{formatCurrency(amount)}</dd>
        </div>
      ))}
    </dl>
  );
}

// ── Open layaways ───────────────────────────────────────────────────────────

export function LayawaysPanel({ slip, isOnline, onBack }: { slip: SlipSetup; isOnline: boolean; onBack: () => void }) {
  const time = useStoreTime();
  const [layaways, setLayaways] = useState<LayawaySummary[] | null>(null);
  const [search, setSearch] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<Done | null>(null);
  const [payingId, setPayingId] = useState<string | null>(null);
  const [collectingId, setCollectingId] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const result = await listLayawaysAction();
      if (result.ok) {
        setLayaways(result.layaways);
        setError(null);
      } else setError(result.error);
    } catch {
      setError("Could not load the layaways. Check the connection and try again.");
    }
  }, []);
  useEffect(() => {
    if (isOnline) void Promise.resolve().then(load);
  }, [isOnline, load]);

  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return layaways ?? [];
    return (layaways ?? []).filter((l) =>
      l.customerName.toLowerCase().includes(q)
      || (l.customerPhone ?? "").replace(/\D/g, "").includes(q.replace(/\D/g, "") || "none")
      || l.items.some((i) => i.name.toLowerCase().includes(q)));
  }, [layaways, search]);

  const collect = async (layaway: LayawaySummary) => {
    slip.printer.clearNotice();
    setCollectingId(layaway.id);
    setError(null);
    try {
      const result = await collectLayawayAction(layaway.id);
      if (result.ok) setDone({ message: `Picked up. Hand the items to ${layaway.customerName}.`, transactionId: result.transactionId });
      else setError(result.error);
      await load();
    } catch {
      setError("The connection dropped. Reload the list to see if it was picked up.");
    } finally {
      setCollectingId(null);
    }
  };

  if (!isOnline) {
    return (
      <WorkPanel title="Layaways" onBack={onBack} data-testid="layaways-panel">
        <PanelError>{OFFLINE_BLOCK_REASONS.layaway}</PanelError>
      </WorkPanel>
    );
  }
  return (
    <WorkPanel title="Layaways" onBack={onBack} data-testid="layaways-panel">
      <TextField label="Find by name, phone or item" value={search} onChange={setSearch} data-testid="layaway-search" />
      {done && (
        <div className="sp-card">
          <p className="sp-card__title" role="status" data-testid="layaway-notice">{done.message}</p>
          {"receipt" in done
            ? <PaymentSlip key={done.receipt.timestamp} setup={slip} receipt={done.receipt} cash={done.cash} />
            : <PickupReceipt key={done.transactionId} setup={slip} transactionId={done.transactionId} />}
        </div>
      )}
      <PanelError>{error}</PanelError>
      {layaways === null && !error && <p className="sp-note">Loading.</p>}
      {layaways !== null && shown.length === 0 && (
        <p className="sp-note">{layaways.length === 0 ? "No open layaways at this store." : "No layaway matches."}</p>
      )}
      <ul className="sp-rows">
        {shown.map((l) => (
          <li key={l.id} className="sp-card" data-testid="layaway-row">
            <div className="sp-card__head">
              <div className="sp-card__text">
                <span className="sp-card__title">{l.customerName}</span>
                {l.customerPhone && <span>{l.customerPhone}</span>}
                <span>{l.items.map((i) => `${i.quantity} × ${i.name}`).join(", ")}</span>
                <span className="sp-soft">
                  Started {time.date(l.createdAt)}{l.dueDate ? `, due ${time.date(l.dueDate)}` : ""}{l.notes ? `. ${l.notes}` : ""}
                </span>
              </div>
              <Figures rows={[["Total", l.grandTotal], ["Paid", l.paid], ["Still owed", l.balanceDue]]} />
            </div>
            {payingId === l.id ? (
              <LayawayPayment
                layaway={l}
                slip={slip}
                onCancel={() => setPayingId(null)}
                onPaid={(paid) => { setPayingId(null); setDone(paid); void load(); }}
              />
            ) : (
              <div className="sp-actions">
                {l.status === "paid_in_full" ? (
                  <button type="button" className="bp-btn bp-btn--primary" disabled={collectingId !== null} onClick={() => void collect(l)} data-testid="layaway-collect">
                    {collectingId === l.id ? "Saving" : "Pick up"}
                  </button>
                ) : (
                  <button type="button" className="bp-btn bp-btn--primary" onClick={() => { setPayingId(l.id); setDone(null); setError(null); slip.printer.clearNotice(); }} data-testid="layaway-pay">
                    Take payment
                  </button>
                )}
              </div>
            )}
          </li>
        ))}
      </ul>
    </WorkPanel>
  );
}

type Done = { message: string } & ({ receipt: PaymentReceipt; cash: boolean } | { transactionId: string });

function LayawayPayment({ layaway, slip, onCancel, onPaid }: {
  layaway: LayawaySummary;
  slip: SlipSetup;
  onCancel: () => void;
  onPaid: (done: Done) => void;
}) {
  const [text, setText] = useState(layaway.balanceDue.toFixed(2));
  const [money, setMoney] = useState(NO_MONEY);
  // Kept while this form is open, so a second try can't take the money twice.
  const [idempotencyKey] = useState(() => crypto.randomUUID());
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const keypad = useKeypad({ amount: [text, setText], ...cashField(money, setMoney) }, "amount");
  const amount = parseAmount(text);
  const problem =
    amount <= 0 ? "Enter an amount."
    : amount > layaway.balanceDue ? `Only ${formatCurrency(layaway.balanceDue)} is still owed.`
    : moneyProblem(money, amount);

  const pay = async () => {
    if (problem || busy) return;
    setBusy(true);
    setRefusal(null);
    try {
      const result = await payLayawayAction({
        layawayId: layaway.id, amount, tenderType: money.tenderType,
        cardReference: money.slip.trim() || undefined, idempotencyKey,
      });
      if (!result.ok) {
        setRefusal(result.error);
        return;
      }
      const change = changeFor(money, amount);
      const message = [
        `${formatCurrency(amount)} taken from ${layaway.customerName}.`,
        change > 0 ? `Give ${formatCurrency(change)} change.` : "",
        result.balanceDue > 0 ? `${formatCurrency(result.balanceDue)} is still owed.` : "It is paid in full and ready to pick up.",
      ].filter(Boolean).join(" ");
      onPaid({
        message,
        cash: money.tenderType === "cash",
        receipt: paymentReceipt(slip, {
          title: "LAYAWAY PAYMENT",
          customerName: layaway.customerName,
          details: layaway.items.map((i) => `${i.quantity} x ${i.name}`),
          rows: [
            { label: "Total", amount: layaway.grandTotal },
            { label: money.tenderType === "cash" ? "Paid today, cash" : "Paid today, card", amount },
            { label: "Paid so far", amount: Math.round((layaway.grandTotal - result.balanceDue) * 100) / 100 },
            { label: "Still owed", amount: result.balanceDue, strong: true },
          ],
        }),
      });
    } catch {
      setRefusal(DROPPED);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="sp-cols" onSubmit={(e) => { e.preventDefault(); void pay(); }} data-testid="layaway-payment">
      <div className="sp-fields">
        <AmountField label="Payment" field={keypad.field("amount")} data-testid="layaway-amount" />
        <MoneyFields money={money} onChange={setMoney} amount={amount} keypad={keypad} />
        <PanelError>{refusal ?? problem}</PanelError>
        <div className="sp-actions">
          <button type="submit" className="bp-btn bp-btn--primary sp-main" disabled={busy || problem !== null} data-testid="layaway-pay-confirm">
            {busy ? "Saving" : `Take ${formatCurrency(amount)}`}
          </button>
          <button type="button" className="bp-btn" onClick={onCancel}>Cancel</button>
        </div>
      </div>
      <Keypad onPress={keypad.press} />
    </form>
  );
}
