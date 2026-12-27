"use client";

/**
 * WEB-6 payment pad (card t_406ef922) — the tender surface that turns the
 * WEB-5 sell screen into a till. Spike tender-strip grammar (row 27 /
 * SellScreen.tsx :287-343) on Bp* primitives only:
 *
 *   CASH AMOUNT numpad + Clear · CREDIT (external terminal — fact-of-payment
 *   capture only, no integration, no card data) · GIFT CARD (code lookup +
 *   amount, debits the stored card) · applied-tender chips · balance due ·
 *   undo last payment · TAKE PAYMENT 72px.
 *
 * Money rules enforced HERE (client) and re-checked server-side by
 * checkout-action (defence in depth — the browser is never trusted):
 *   - a CREDIT/GIFT amount may not exceed the balance still due;
 *   - cash may overpay (the only tender that generates change; server
 *     computes change from the cash portion);
 *   - commit is refused while a balance remains or the tender mix is empty;
 *   - cash is appended LAST so the server stamps change_due on it.
 *
 * The commit itself goes through the EXISTING checkoutAction server action
 * with a per-cart idempotency key — see usePOSTerminal.handleTenderConfirm.
 */

import { useCallback, useEffect, useMemo, useState } from "react";

import { BpButton } from "./bp-button";
import { BpTouchInput } from "./bp-touch-input";
import type { CartTotals, TenderLine } from "@/lib/cart/types";
import { formatCurrency } from "@/lib/format";
import { getCustomerBalancesAction, type CustomerBalances } from "@/app/register/customer-balance-action";
import { lookupGiftCardAction, type GiftCardLookup } from "@/app/register/gift-card-lookup-action";

import "./payment-pad.css";

type EntryMode = "cash" | "credit" | "gift" | "store_credit" | "points";

export interface PaymentPadProps {
  totals: CartTotals;
  processing: boolean;
  /**
   * WEB-9 (t_02cbceea): offline the CREDIT tender becomes slip-first — the
   * terminal charge is paper; its reference is the queued sale's
   * reconciliation key (ADR-0002). Online the field stays optional/hidden.
   */
  isOnline?: boolean;
  /** The customer on the sale, who may have store credit or points to spend. */
  customerId?: string;
  customerName?: string;
  /** A manager is being asked for a PIN on top, so the keyboard isn't for the pad. */
  paused?: boolean;
  /** Esc / Back — return to the sell screen without committing. */
  onBack: () => void;
  onConfirm: (tenders: TenderLine[]) => void;
}

const round2 = (n: number) => Number((Number.isFinite(n) ? n : 0).toFixed(2));
const parseAmount = (text: string) => {
  const n = Number(text);
  return Number.isFinite(n) ? n : 0;
};

function sanitizeAmount(text: string): string {
  // digits + at most one decimal point, max 9 chars — the same shape the
  // spike's CASH AMOUNT control accepts.
  const cleaned = text.replace(/[^0-9.]/g, "");
  const firstDot = cleaned.indexOf(".");
  const single = firstDot === -1 ? cleaned : cleaned.slice(0, firstDot + 1) + cleaned.slice(firstDot + 1).replace(/\./g, "");
  return single.slice(0, 9);
}

function tenderLabel(t: TenderLine): string {
  switch (t.type) {
    case "cash": return "CASH";
    case "card": return "CREDIT";
    case "gift_card": return "GIFT CARD";
    case "store_credit": return "STORE CREDIT";
    case "loyalty": return "POINTS";
    default: return String(t.type).toUpperCase();
  }
}

/** The most this customer can pay with points: whole points only. */
function pointsWorth(balances: CustomerBalances, cap: number): { points: number; dollars: number } {
  const { points, pointValue } = balances;
  if (!(pointValue > 0)) return { points: 0, dollars: 0 };
  // The small nudge keeps 1.15 / 0.01 from landing on 114.
  const usable = Math.min(points, Math.floor(cap / pointValue + 1e-6));
  return { points: usable, dollars: round2(Math.floor(usable * pointValue * 100 + 1e-6) / 100) };
}

export function PaymentPad({ totals, processing, isOnline = true, customerId, customerName, paused = false, onBack, onConfirm }: PaymentPadProps) {
  const due = round2(totals.grandTotal);

  const [applied, setApplied] = useState<TenderLine[]>([]);
  const [mode, setMode] = useState<EntryMode>("cash");
  const [cashText, setCashText] = useState("");
  const [creditText, setCreditText] = useState("");
  const [slipRef, setSlipRef] = useState("");
  const slipRefRequired = !isOnline;
  const [giftText, setGiftText] = useState("");
  const [giftCode, setGiftCode] = useState("");
  const [giftLookup, setGiftLookup] = useState<GiftCardLookup | null>(null);
  const [giftLooking, setGiftLooking] = useState(false);
  const [giftError, setGiftError] = useState<string | null>(null);
  const [balances, setBalances] = useState<{ customerId: string; value: CustomerBalances | null } | null>(null);
  const [balanceText, setBalanceText] = useState("");
  useEffect(() => {
    if (!customerId || !isOnline) return;
    let live = true;
    getCustomerBalancesAction(customerId)
      .then((value) => { if (live) setBalances({ customerId, value }); })
      .catch(() => { if (live) setBalances({ customerId, value: null }); });
    return () => { live = false; };
  }, [customerId, isOnline]);
  const credit = isOnline && balances?.customerId === customerId ? balances?.value ?? null : null;
  const [entryError, setEntryError] = useState<string | null>(null);

  const recorded = useMemo(() => round2(applied.reduce((s, t) => s + t.amount, 0)), [applied]);
  const cashEntered = round2(parseAmount(cashText));
  const creditEntered = round2(parseAmount(creditText));
  const giftEntered = round2(parseAmount(giftText));
  const paid = round2(recorded + cashEntered);
  const balance = round2(Math.max(0, due - paid));
  const changeDue = round2(Math.max(0, paid - due));
  // What a non-cash tender may take: the balance after everything already
  // applied AND after the cash the cashier has typed (cash is committed with
  // the sale, so a credit recorded on top of it must not push the non-cash
  // total past the sale).
  const nonCashCap = round2(Math.max(0, due - recorded - cashEntered));
  const cashCap = round2(Math.max(0, due - recorded));

  const giftCard = giftLookup;

  const lookUpGiftCard = useCallback(async () => {
    const code = giftCode.trim();
    if (!code) {
      setGiftError("Enter a gift card code.");
      return;
    }
    setGiftLooking(true);
    setGiftError(null);
    try {
      const found = await lookupGiftCardAction(code);
      if (!found) {
        setGiftLookup(null);
        setGiftError("Card not found, inactive, or expired.");
        return;
      }
      setGiftLookup(found);
      const cap = round2(Math.max(0, due - recorded - cashEntered));
      setGiftText(round2(Math.min(found.balance, cap)).toFixed(2));
    } catch {
      setGiftLookup(null);
      setGiftError("Gift card lookup failed. Try again.");
    } finally {
      setGiftLooking(false);
    }
  }, [giftCode, due, recorded, cashEntered]);

  const usesBalance = mode === "store_credit" || mode === "points";
  const activeText = mode === "cash" ? cashText : mode === "credit" ? creditText : usesBalance ? balanceText : giftText;
  const setActiveText = useCallback((next: string) => {
    const clean = sanitizeAmount(next);
    if (mode === "cash") setCashText(clean);
    else if (mode === "credit") setCreditText(clean);
    else if (mode === "store_credit" || mode === "points") setBalanceText(clean);
    else setGiftText(clean);
  }, [mode]);

  const pressKey = useCallback((key: string) => {
    setEntryError(null);
    if (key === "backspace") {
      setActiveText(activeText.slice(0, -1));
      return;
    }
    if (key === ".") {
      if (activeText.includes(".")) return;
      setActiveText(activeText + ".");
      return;
    }
    if (activeText.length >= 9) return;
    setActiveText(activeText + key);
  }, [activeText, setActiveText]);

  const quickAmounts = useMemo(() => {
    const out: number[] = [];
    const exact = round2(cashCap);
    if (exact > 0) out.push(exact);
    for (const step of [1, 5, 10, 20]) {
      const next = Number((Math.ceil(cashCap / step) * step).toFixed(2));
      if (next > exact && !out.includes(next)) out.push(next);
      if (out.length >= 4) break;
    }
    return out.slice(0, 4);
  }, [cashCap]);

  const switchMode = useCallback((next: EntryMode) => {
    setEntryError(null);
    setGiftError(null);
    if (next === "credit") {
      const cap = round2(Math.max(0, due - recorded - cashEntered));
      if (cap <= 0) {
        setEntryError("Nothing left to record — the balance is already covered.");
        return;
      }
      setCreditText(cap.toFixed(2));
    }
    if (next === "gift") {
      setGiftText("");
      setGiftLookup(null);
      setGiftCode("");
    }
    if (next === "store_credit" && credit) setBalanceText(Math.min(credit.storeCredit, nonCashCap).toFixed(2));
    if (next === "points" && credit) setBalanceText(pointsWorth(credit, nonCashCap).dollars.toFixed(2));
    setMode(next);
  }, [due, recorded, cashEntered, credit, nonCashCap]);

  const recordCredit = useCallback(() => {
    if (creditEntered <= 0) {
      setEntryError("Enter the amount the terminal charged.");
      return;
    }
    if (creditEntered > nonCashCap + 0.005) {
      setEntryError(`Credit cannot exceed the balance due (${formatCurrency(nonCashCap)}).`);
      return;
    }
    // WEB-9: offline, the paper slip IS the reconciliation key for this queued
    // tender — a card tender without a slip reference must not exist (the
    // replayed row reconciles against the slip by construction).
    const slip = slipRef.trim();
    if (slipRefRequired && !slip) {
      setEntryError("Slip reference required — enter the terminal slip's reference before recording.");
      return;
    }
    setApplied((prev) => [
      ...prev,
      slipRefRequired
        ? { type: "card" as const, amount: round2(creditEntered), metadata: { terminal_ref: slip } }
        : { type: "card" as const, amount: round2(creditEntered) },
    ]);
    setCreditText("");
    setSlipRef("");
    setMode("cash");
    setEntryError(null);
  }, [creditEntered, nonCashCap, slipRef, slipRefRequired]);

  const recordGiftCard = useCallback(() => {
    if (!giftCard) {
      setEntryError("Look up a gift card first.");
      return;
    }
    if (giftEntered <= 0) {
      setEntryError("Enter the amount to redeem.");
      return;
    }
    if (giftEntered > giftCard.balance + 0.005) {
      setEntryError(`Gift card balance is ${formatCurrency(giftCard.balance)}.`);
      return;
    }
    if (giftEntered > nonCashCap + 0.005) {
      setEntryError(`Gift card cannot exceed the balance due (${formatCurrency(nonCashCap)}).`);
      return;
    }
    setApplied((prev) => [...prev, {
      type: "gift_card",
      amount: round2(giftEntered),
      metadata: { gift_card_id: giftCard.id, gift_card_code: giftCard.code },
    }]);
    setGiftText("");
    setGiftCode("");
    setGiftLookup(null);
    setMode("cash");
    setEntryError(null);
  }, [giftCard, giftEntered, nonCashCap]);

  const recordBalance = useCallback(() => {
    if (!credit) return;
    const amount = round2(parseAmount(balanceText));
    if (amount <= 0) {
      setEntryError("Enter an amount.");
      return;
    }
    if (amount > nonCashCap + 0.005) {
      setEntryError(`Only ${formatCurrency(nonCashCap)} is still due.`);
      return;
    }
    if (mode === "store_credit") {
      if (amount > credit.storeCredit + 0.005) {
        setEntryError(`This customer has ${formatCurrency(credit.storeCredit)} in store credit.`);
        return;
      }
      setApplied((prev) => [...prev, { type: "store_credit", amount }]);
    } else {
      const points = Math.round(amount / credit.pointValue);
      if (points > credit.points) {
        setEntryError(`This customer has ${credit.points} points, worth ${formatCurrency(pointsWorth(credit, Infinity).dollars)}.`);
        return;
      }
      if (points < credit.minimumPoints) {
        setEntryError(`At least ${credit.minimumPoints} points have to be used at once, worth ${formatCurrency(credit.minimumPoints * credit.pointValue)}.`);
        return;
      }
      setApplied((prev) => [...prev, { type: "loyalty", amount, metadata: { points: String(points) } }]);
    }
    setBalanceText("");
    setMode("cash");
    setEntryError(null);
  }, [credit, balanceText, nonCashCap, mode]);

  const undoLast = useCallback(() => {
    if (applied.length > 0) {
      setApplied((prev) => prev.slice(0, -1));
      setEntryError(null);
      return;
    }
    if (cashEntered > 0) {
      setCashText("");
      setEntryError(null);
    }
  }, [applied.length, cashEntered]);

  const tenders = useMemo<TenderLine[]>(() => {
    const list = [...applied];
    if (cashEntered > 0) list.push({ type: "cash", amount: round2(cashEntered) });
    return list;
  }, [applied, cashEntered]);

  const canConfirm = !processing
    && tenders.length > 0
    && balance <= 0.005
    && paid >= due - 0.005
    && recorded <= due + 0.005;

  const confirm = useCallback(() => {
    if (!canConfirm) return;
    setEntryError(null);
    onConfirm(tenders);
  }, [canConfirm, onConfirm, tenders]);

  // WPF keyboard skeleton (full pass is WEB-7): Enter commits, Esc backs out.
  useEffect(() => {
    if (paused) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onBack();
        return;
      }
      if (e.key === "Enter") {
        const target = e.target as HTMLElement | null;
        // Enter inside the gift-code field belongs to the lookup path, and a
        // non-cash entry mode is mid-tender — commit only from the cash mode.
        if (mode !== "cash") return;
        if (target?.dataset?.padGiftCode === "true") return;
        e.preventDefault();
        confirm();
      }
    };
    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  }, [confirm, onBack, mode, paused]);

  /** Why a balance can't be used, or how much there is. */
  const balanceHint = (available: string | null) =>
    !isOnline ? "needs a connection"
    : !customerId ? "attach a customer first"
    : balances?.customerId !== customerId ? "checking the balance"
    : available ?? "could not be checked";

  const entryLabel = mode === "cash" ? "CASH AMOUNT" : mode === "credit" ? "CREDIT AMOUNT — what the terminal charged" : mode === "store_credit" ? "STORE CREDIT AMOUNT" : mode === "points" ? "PAY WITH POINTS, IN DOLLARS" : "GIFT CARD AMOUNT";
  const keypadRows: string[][] = [["7", "8", "9"], ["4", "5", "6"], ["1", "2", "3"], ["0", ".", "backspace"]];

  return (
    <div className="pp-backdrop" data-testid="payment-pad" role="dialog" aria-modal="true" aria-label="Payment pad">
      <div className="pp-pad">
        <div className="pp-main">
          <div className="pp-top">
            <div className="pp-due">
              <span className="pp-due-label">AMOUNT DUE</span>
              <span className="pp-due-amount" data-testid="pad-due">{formatCurrency(due)}</span>
            </div>
            <BpButton label="Back to the sale" variant="secondary" onClick={onBack} isDisabled={processing} data-testid="pad-back">
              ← Back
            </BpButton>
          </div>

          <div className="pp-entrylabel">{entryLabel}</div>
          <div className="pp-entryrow">
            <BpTouchInput
              label={entryLabel}
              value={activeText}
              onChange={setActiveText}
              placeholder="0.00"
              size="lg"
              width="100%"
              controlStyle={{ height: 64, fontSize: "var(--text-large-size)", textAlign: "right" }}
              controlClassName="pp-amountcontrol"
              data-testid="pad-amount-input"
            />
            <BpButton
              label="Clear the amount"
              variant="secondary"
              onClick={() => setActiveText("")}
              style={{ minWidth: 96 }}
              data-testid="pad-clear"
            >
              Clear
            </BpButton>
          </div>

          <div className="pp-keypad">
            {keypadRows.map((row) => (
              <div className="pp-keyrow" key={row.join("")}>
                {row.map((key) => (
                  <BpButton
                    key={key}
                    label={key === "backspace" ? "Backspace" : key === "." ? "Decimal point" : `Key ${key}`}
                    variant="secondary"
                    onClick={() => pressKey(key)}
                    className="pp-key"
                    data-testid={`pad-key-${key === "backspace" ? "back" : key === "." ? "dot" : key}`}
                  >
                    <span className="pp-keytext">{key === "backspace" ? "⌫" : key}</span>
                  </BpButton>
                ))}
              </div>
            ))}
          </div>

          {mode === "cash" && quickAmounts.length > 0 && (
            <div className="pp-quick">
              {quickAmounts.map((amt, i) => (
                <BpButton
                  key={amt}
                  label={`Cash ${formatCurrency(amt)}`}
                  variant="secondary"
                  onClick={() => { setMode("cash"); setCashText(amt.toFixed(2)); }}
                  className="pp-quickbtn"
                  data-testid={`pad-quick-${i}`}
                >
                  {formatCurrency(amt)}
                </BpButton>
              ))}
            </div>
          )}

          {mode === "gift" && (
            <div className="pp-gift">
              <div className="pp-giftrow">
                <BpTouchInput
                  label="Gift card code"
                  value={giftCode}
                  onChange={(v) => { setGiftCode(v); setGiftError(null); }}
                  placeholder="GC-…"
                  width="100%"
                  controlStyle={{ height: 56 }}
                  data-testid="pad-gift-code"
                  data-pad-gift-code="true"
                />
                <BpButton label="Look up gift card" variant="secondary" onClick={lookUpGiftCard} isDisabled={giftLooking} style={{ minWidth: 120 }} data-testid="pad-gift-lookup">
                  {giftLooking ? "Looking…" : "Look up"}
                </BpButton>
              </div>
              {giftCard && (
                <div className="pp-giftbal" data-testid="pad-gift-balance">
                  Balance {formatCurrency(giftCard.balance)}
                </div>
              )}
              {giftError && <div className="pp-error" role="alert">{giftError}</div>}
              <div className="pp-giftrow">
                <BpButton label="Record gift card" variant="secondary" onClick={recordGiftCard} data-testid="pad-record-gift">
                  Record gift card
                </BpButton>
                <BpButton label="Cancel gift card entry" variant="secondary" onClick={() => switchMode("cash")} data-testid="pad-gift-cancel">
                  Cancel
                </BpButton>
              </div>
            </div>
          )}

          {usesBalance && credit && (
            <div className="pp-gift">
              <div className="pp-giftbal" data-testid="pad-balance-available">
                {mode === "store_credit"
                  ? `${customerName ?? "This customer"} has ${formatCurrency(credit.storeCredit)} in store credit.`
                  : `${customerName ?? "This customer"} has ${credit.points} points, worth ${formatCurrency(pointsWorth(credit, Infinity).dollars)}.`}
              </div>
              <div className="pp-giftrow">
                <BpButton label="Use this amount" variant="secondary" onClick={recordBalance} data-testid="pad-record-balance">
                  {mode === "store_credit" ? "Use store credit" : "Use points"}
                </BpButton>
                <BpButton label="Cancel" variant="secondary" onClick={() => switchMode("cash")} data-testid="pad-balance-cancel">
                  Cancel
                </BpButton>
              </div>
            </div>
          )}

          {mode === "credit" && (
            <div className="pp-creditrow pp-creditrow--col">
              {slipRefRequired && (
                <div className="pp-slipnotice" data-testid="offline-card-notice">
                  <p className="pp-slipnotice-title">OFFLINE — SLIP FIRST, then record</p>
                  <p className="pp-slipnotice-hint">
                    The terminal is standalone: charge it, KEEP the paper slip, enter its reference below.
                    The slip is this queued sale&apos;s reconciliation key — a card tender without a slip must not exist.
                  </p>
                  <BpTouchInput
                    label="Card slip reference"
                    value={slipRef}
                    onChange={(v: string) => setSlipRef(v)}
                    placeholder="Slip reference (e.g. SBX-001)"
                    size="lg"
                    width="100%"
                    controlStyle={{ height: 48 }}
                    data-testid="pad-slip-ref"
                  />
                </div>
              )}
              <div className="pp-creditrow">
                <BpButton label="Record the terminal charge" variant="secondary" onClick={recordCredit} data-testid="pad-record-credit">
                  Record credit
                </BpButton>
                <BpButton label="Cancel credit entry" variant="secondary" onClick={() => switchMode("cash")} data-testid="pad-credit-cancel">
                  Cancel
                </BpButton>
              </div>
            </div>
          )}

          {entryError && <div className="pp-error" role="alert" data-testid="pad-error">{entryError}</div>}
        </div>

        <div className="pp-side">
          <div className="pp-chips" data-testid="pad-tender-chips">
            {applied.map((t, i) => (
              <div className="pp-chip" key={`${t.type}-${i}`} data-testid="pad-chip">
                {`${tenderLabel(t)} ${formatCurrency(t.amount)}`}
              </div>
            ))}
            {cashEntered > 0 && (
              <div className="pp-chip pp-chip--cash" data-testid="pad-chip-cash">
                {`CASH ${formatCurrency(cashEntered)}`}
              </div>
            )}
            {applied.length === 0 && cashEntered <= 0 && (
              <div className="pp-chip pp-chip--empty">No payments recorded yet</div>
            )}
          </div>

          <div className="pp-balancerow">
            <span>Balance due</span>
            <span className="pp-balance" data-testid="pad-balance">{formatCurrency(balance)}</span>
          </div>
          <div className="pp-changerow" data-testid="pad-change-row">
            <span>Change due</span>
            <span className={changeDue > 0 ? "pp-change pp-change--due" : "pp-change"} data-testid="pad-change">
              {formatCurrency(changeDue)}
            </span>
          </div>

          <div className="pp-tenderbtns">
            <BpButton
              label="Credit tender, external terminal"
              variant="secondary"
              onClick={() => switchMode("credit")}
              className="pp-tenderbtn"
              isDisabled={mode === "credit" || nonCashCap <= 0 || processing}
              data-testid="pad-credit-btn"
            >
              <span className="pp-tendertext">
                <span className="pp-tenderlabel">CREDIT</span>
                <span className="pp-tenderhint">external terminal</span>
              </span>
            </BpButton>
            <BpButton
              label="Gift card tender, redeem a card"
              variant="secondary"
              onClick={() => switchMode("gift")}
              className="pp-tenderbtn"
              isDisabled={!isOnline || mode === "gift" || nonCashCap <= 0 || processing}
              data-testid="pad-gift-btn"
            >
              <span className="pp-tendertext">
                <span className="pp-tenderlabel">GIFT CARD</span>
                <span className="pp-tenderhint">{isOnline ? "redeem a card" : "needs a connection"}</span>
              </span>
            </BpButton>
            <BpButton
              label="Pay with store credit"
              variant="secondary"
              onClick={() => switchMode("store_credit")}
              className="pp-tenderbtn"
              isDisabled={
                !credit || credit.storeCredit <= 0 || mode === "store_credit" || nonCashCap <= 0 || processing
                || applied.some((t) => t.type === "store_credit")
              }
              data-testid="pad-store-credit-btn"
            >
              <span className="pp-tendertext">
                <span className="pp-tenderlabel">STORE CREDIT</span>
                <span className="pp-tenderhint">{balanceHint(credit && (credit.storeCredit > 0 ? `${formatCurrency(credit.storeCredit)} available` : "none to use"))}</span>
              </span>
            </BpButton>
            <BpButton
              label="Pay with points"
              variant="secondary"
              onClick={() => switchMode("points")}
              className="pp-tenderbtn"
              isDisabled={
                !credit || credit.points <= 0 || credit.points < credit.minimumPoints || mode === "points" || nonCashCap <= 0 || processing
                || applied.some((t) => t.type === "loyalty")
              }
              data-testid="pad-points-btn"
            >
              <span className="pp-tendertext">
                <span className="pp-tenderlabel">POINTS</span>
                <span className="pp-tenderhint">
                  {balanceHint(credit && (
                    credit.points <= 0 ? "none to use"
                    : credit.points < credit.minimumPoints ? `${credit.points} of the ${credit.minimumPoints} needed`
                    : `${credit.points} points, worth ${formatCurrency(pointsWorth(credit, Infinity).dollars)}`
                  ))}
                </span>
              </span>
            </BpButton>
            <BpButton
              label="Remove last payment"
              variant="secondary"
              onClick={undoLast}
              isDisabled={applied.length === 0 && cashEntered <= 0}
              style={{ width: "100%", justifyContent: "flex-start" }}
              data-testid="pad-undo"
            >
              Undo last payment
            </BpButton>
          </div>

          <div className="pp-footer">
            <BpButton
              label="Take payment and complete the sale"
              size="primary"
              onClick={confirm}
              isDisabled={!canConfirm}
              className="pp-paybtn"
              style={{ width: "100%", borderRadius: 4 }}
              data-testid="pad-confirm"
            >
              <span className="pp-paytext">
                <span className="pp-paylabel">TAKE PAYMENT</span>
                <span className="pp-payhint">
                  {processing ? "committing…" : balance > 0.005 ? `${formatCurrency(balance)} still due` : changeDue > 0 ? `change ${formatCurrency(changeDue)}` : "ready to commit"}
                </span>
              </span>
            </BpButton>
          </div>
        </div>
      </div>
    </div>
  );
}
