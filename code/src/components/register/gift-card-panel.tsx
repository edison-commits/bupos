"use client";

/** Sell a gift card. The money is not a sale: there is no tax until the card is spent. */

import { useState } from "react";

import { sellGiftCardAction } from "@/app/register/gift-card-sale-action";
import { formatCurrency } from "@/lib/format";
import { OFFLINE_BLOCK_REASONS } from "@/lib/offline/degradation-matrix";
import type { PaymentReceipt } from "@/lib/receipt/printable-receipt";
import { GIFT_CARD_MAX, newGiftCardCode } from "@/lib/register/gift-card-code";

import {
  AmountField, Keypad, MoneyFields, NO_MONEY, PanelError, TextField, cashField, changeFor, moneyProblem, parseAmount, useKeypad,
} from "./panel-fields";
import { PaymentSlip, paymentReceipt, type SlipSetup } from "./payment-slip";
import { WorkPanel } from "./work-panel";

const AMOUNTS = [25, 50, 75, 100];

export function GiftCardPanel({ slip, isOnline, drawerOpen, customerId, onBack }: {
  slip: SlipSetup;
  isOnline: boolean;
  drawerOpen: boolean;
  customerId?: string;
  onBack: () => void;
}) {
  const [text, setText] = useState("");
  const [code, setCode] = useState("");
  const [money, setMoney] = useState(NO_MONEY);
  // One key for each card sold, kept across retries.
  const [idempotencyKey, setIdempotencyKey] = useState(() => crypto.randomUUID());
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [sold, setSold] = useState<{ code: string; amount: number; change: number; cash: boolean; receipt: PaymentReceipt } | null>(null);
  const keypad = useKeypad({ amount: [text, setText], ...cashField(money, setMoney) }, "amount");

  const amount = parseAmount(text);
  const blocked = !isOnline ? OFFLINE_BLOCK_REASONS.giftCardSale : !drawerOpen ? "Open the cash drawer first." : null;
  const problem =
    amount > GIFT_CARD_MAX ? `A gift card can hold up to ${formatCurrency(GIFT_CARD_MAX)}.` : amount > 0 ? moneyProblem(money, amount) : null;
  const ready = !blocked && !problem && amount > 0 && code.trim().length > 0 && !busy;

  const sell = async () => {
    if (!ready) return;
    setBusy(true);
    setRefusal(null);
    try {
      const result = await sellGiftCardAction({
        code, amount, tenderType: money.tenderType, cardReference: money.slip.trim() || undefined, customerId, idempotencyKey,
      });
      if (result.ok) {
        slip.printer.clearNotice();
        const cash = money.tenderType === "cash";
        setSold({
          code: result.code, amount: result.amount, change: changeFor(money, result.amount), cash,
          receipt: paymentReceipt(slip, {
            title: "GIFT CARD",
            details: [`Card ${result.code}`, "Keep this code. It is needed to pay with the card."],
            rows: [
              { label: cash ? "Paid, cash" : "Paid, card", amount: result.amount },
              { label: "On the card", amount: result.amount, strong: true },
            ],
          }),
        });
      } else setRefusal(result.error);
    } catch {
      setRefusal("The connection dropped. Try again: the card is only sold once.");
    } finally {
      setBusy(false);
    }
  };

  if (sold) {
    return (
      <WorkPanel title="Gift card sold" onBack={onBack} data-testid="gift-card-sold">
        <div className="sp-card" role="status">
          <span>The card is ready to use, with {formatCurrency(sold.amount)} on it.</span>
          <span className="sp-code" data-testid="gift-card-code">{sold.code}</span>
          <span>Give the customer this code. It is needed to pay with the card.</span>
          {sold.change > 0 && <span className="sp-card__title">Give {formatCurrency(sold.change)} change.</span>}
        </div>
        <PaymentSlip setup={slip} receipt={sold.receipt} cash={sold.cash} />
        <div className="sp-actions">
          <button type="button" className="bp-btn bp-btn--primary sp-main" onClick={onBack} data-testid="gift-card-done">Done</button>
          <button
            type="button"
            className="bp-btn"
            onClick={() => {
              setSold(null); setText(""); setCode(""); setMoney(NO_MONEY); setIdempotencyKey(crypto.randomUUID());
            }}
          >
            Sell another
          </button>
        </div>
      </WorkPanel>
    );
  }

  return (
    <WorkPanel title="Sell a gift card" onBack={onBack} data-testid="gift-card-panel">
      <form className="sp-cols" onSubmit={(e) => { e.preventDefault(); void sell(); }}>
        <div className="sp-fields">
          <div className="sp-choices" role="group" aria-label="Common amounts">
            {AMOUNTS.map((a) => (
              <button key={a} type="button" className="bp-btn sp-choice" aria-pressed={amount === a} onClick={() => setText(a.toFixed(2))}>
                ${a}
              </button>
            ))}
          </div>
          <AmountField label="Amount on the card" field={keypad.field("amount")} data-testid="gift-card-amount" />
          <TextField
            label="Card number"
            value={code}
            onChange={(v) => { setCode(v.toUpperCase()); setRefusal(null); }}
            placeholder="Scan or type the card"
            maxLength={32}
            data-testid="gift-card-number"
          />
          <div className="sp-actions">
            <button type="button" className="bp-btn" onClick={() => { setCode(newGiftCardCode()); setRefusal(null); }} data-testid="gift-card-make-code">
              No printed card? Make a code
            </button>
          </div>
          {amount > 0 && <MoneyFields money={money} onChange={setMoney} amount={amount} keypad={keypad} />}
          <PanelError>{blocked ?? refusal ?? problem}</PanelError>
          <div className="sp-actions">
            <button type="submit" className="bp-btn bp-btn--primary sp-main" disabled={!ready} data-testid="gift-card-sell">
              {busy ? "Saving" : amount > 0 ? `Take ${formatCurrency(amount)} and sell the card` : "Sell the card"}
            </button>
          </div>
        </div>
        <Keypad onPress={keypad.press} />
      </form>
    </WorkPanel>
  );
}
