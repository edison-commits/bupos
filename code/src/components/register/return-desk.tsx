"use client";

/**
 * WEB-7 (t_77b2cd65): the return / exchange desk.
 *
 * Flow: sale-number (or scanned) lookup → per-line return quantities capped by
 * the SERVER-computed remaining count → confirm (reason required) → commit
 * through return-commit-action (once-guarded, idempotent, refund per original
 * tender). Exchange mode settles the current sale cart against the return
 * credit; the difference is captured on the mini pad (cash numpad / card).
 *
 * Reload parity (acceptance 5): the in-flight selection persists in
 * sessionStorage under the register session+employee scope; resuming re-runs
 * the lookup so the remaining counts come back fresh from the server, and the
 * commit re-verifies the once-guard under the advisory lock regardless.
 *
 * Focus parity (WPF return-focus fix, 29794a3): the lookup input takes focus
 * on open via autoFocus-after-mount (deferred to an effect, the same
 * focus-after-layout lesson) so scanner input lands on the field, not void.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { BpButton } from "./bp-button";
import { BpTouchInput } from "./bp-touch-input";
import { formatCurrency } from "@/lib/format";
import type { CartLineItem, CartTotals } from "@/lib/cart/types";
import {
  lookupSaleForReturn,
  type ReturnLookupResult,
} from "@/app/register/return-lookup-action";
import {
  commitReturnAction,
  type ReturnCommitResult,
} from "@/app/register/return-commit-action";

import "./return-desk.css";
import { useStoreTime } from "@/components/system/store-time-zone";

export interface ReturnDeskProps {
  open: boolean;
  onClose: () => void;
  /** sessionStorage scope: the in-flight return survives reloads per session+employee. */
  scopeKey: string;
  /** The current sale cart — the exchange side. */
  cartItems: CartLineItem[];
  cartTotals: CartTotals;
  /** The customer on the current sale, who gets the exchange. */
  customerId?: string;
  /** False when the cart carries discounts or promos (exchange v1 refuses those). */
  cartExchangeable: boolean;
  /** Opens the return for a customer who has no receipt. */
  onNoReceipt?: () => void;
  onCommitted: (result: Extract<ReturnCommitResult, { ok: true }>, exchanged: boolean) => void;
}

interface DeskState {
  intentId: string;
  transactionId: string;
  quantities: number[];
  reason: string;
  note: string;
  exchange: boolean;
  cash: string;
  card: string;
  savedAt: string;
}

const STATE_KEY = "bp7:return-desk-state";

function tenderLabel(type: string): string {
  switch (type) {
    case "cash": return "CASH";
    case "card": return "CREDIT";
    case "gift_card": return "GIFT CARD";
    case "store_credit": return "STORE CREDIT";
    case "deposit": return "PAID EARLIER";
    default: return type.toUpperCase();
  }
}

export function ReturnDesk({
  open,
  onClose,
  scopeKey,
  cartItems,
  cartTotals,
  customerId,
  cartExchangeable,
  onNoReceipt,
  onCommitted,
}: ReturnDeskProps) {
  const time = useStoreTime();
  const [phase, setPhase] = useState<"lookup" | "items" | "confirm">("lookup");
  const [query, setQuery] = useState("");
  const [lookup, setLookup] = useState<Extract<ReturnLookupResult, { ok: true }> | null>(null);
  const [quantities, setQuantities] = useState<number[]>([]);
  const [reason, setReason] = useState("");
  const [note, setNote] = useState("");
  const [exchange, setExchange] = useState(false);
  const [cash, setCash] = useState("");
  const [card, setCard] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [resume, setResume] = useState<DeskState | null>(null);
  const [focusTick, setFocusTick] = useState(0);
  // WEB-6 checkoutKeyFor semantics: the intent id is STABLE React state —
  // minted once per return intent (new lookup / adopted from the saved
  // draft), never re-derived per render, so a double-confirm replays the
  // SAME idempotency key and the server answers with the winner.
  const [intentId, setIntentId] = useState(() => crypto.randomUUID());
  const panelRef = useRef<HTMLDivElement | null>(null);

  const savedStateKey = `${STATE_KEY}:${scopeKey}`;

    // Deferred focus — never synchronously during the open mount (WPF
  // return-focus lesson: focus races layout and eats keystrokes). Astryx does
  // not forward input refs, so target the panel's first input.
  useEffect(() => {
    if (!open) return;
    const t = window.setTimeout(() => {
      panelRef.current?.querySelector<HTMLInputElement>("input")?.focus();
    }, 50);
    return () => window.clearTimeout(t);
  }, [open, focusTick]);

  // Offer the saved in-flight return when the desk opens.
  useEffect(() => {
    if (!open) return;
    setResume(null);
    try {
      const raw = window.sessionStorage.getItem(savedStateKey);
      if (!raw) return;
      const parsed = JSON.parse(raw) as DeskState;
      if (parsed && parsed.intentId && parsed.transactionId && Array.isArray(parsed.quantities)) {
        setResume(parsed);
      }
    } catch {
      /* best-effort */
    }
  }, [open, savedStateKey]);

  const persist = useMemo(
    () => (state: DeskState | null) => {
      try {
        if (!state) window.sessionStorage.removeItem(savedStateKey);
        else window.sessionStorage.setItem(savedStateKey, JSON.stringify({ ...state, savedAt: new Date().toISOString() }));
      } catch {
        /* best-effort */
      }
    },
    [savedStateKey],
  );

  if (!open) return null;

  const current: DeskState = {
    intentId,
    transactionId: lookup?.transactionId ?? "",
    quantities,
    reason,
    note,
    exchange,
    cash,
    card,
    savedAt: new Date().toISOString(),
  };

  const resetReturnFields = () => {
    setReason("");
    setNote("");
    setExchange(false);
    setCash("");
    setCard("");
  };

  const runLookup = async (raw?: string) => {
    const q = (raw ?? query).trim();
    if (!q) return;
    setBusy(true);
    setError(null);
    try {
      const result = await lookupSaleForReturn(q);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setIntentId(crypto.randomUUID());
      resetReturnFields();
      setLookup(result);
      setQuantities(result.lines.map(() => 0));
      setPhase("items");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Lookup failed.");
    } finally {
      setBusy(false);
    }
  };

  const resumeSaved = async () => {
    if (!resume) return;
    const saved = resume;
    setBusy(true);
    setError(null);
    try {
      const result = await lookupSaleForReturn(saved.transactionId);
      if (!result.ok) {
        setError(`Saved return can no longer be loaded: ${result.error}`);
        setResume(null);
        return;
      }
      setIntentId(saved.intentId);
      setLookup(result);
      // Fresh server remainders; clamp the restored quantities to them.
      setQuantities(
        result.lines.map((line, i) => Math.min(line.remaining, Number(saved.quantities[i] ?? 0) || 0)),
      );
      setReason(saved.reason ?? "");
      setNote(saved.note ?? "");
      setExchange(Boolean(saved.exchange) && cartItems.length > 0 && cartExchangeable);
      setCash(saved.cash ?? "");
      setCard(saved.card ?? "");
      setPhase(saved.reason ? "confirm" : "items");
      setResume(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not resume the saved return.");
    } finally {
      setBusy(false);
    }
  };

  const setQty = (index: number, qty: number) => {
    if (!lookup) return;
    const line = lookup.lines[index];
    const capped = Math.max(0, Math.min(line.remaining, qty));
    setQuantities((prev) => {
      const next = [...prev];
      next[index] = capped;
      return next;
    });
  };

  const totalUnits = quantities.reduce((s, q) => s + q, 0);
  // Mirror the server's refund grand: line subtotal share + its proportional
  // slice of the sale's tax (the commit path computes refundGrand the same
  // way), so a like-for-like exchange nets to $0.00. Display-only still —
  // the server's numbers are the truth at commit.
  const refundEstimate = lookup
    ? Number(
        (
          lookup.lines.reduce((s, line, i) => s + (quantities[i] ?? 0) * (line.overridePrice ?? line.unitPrice), 0) *
          (1 + (lookup.subtotal > 0 ? lookup.taxTotal / lookup.subtotal : 0))
        ).toFixed(2),
      )
    : 0;
  // Display-only estimate; taxes/discount-factors are the server's word.
  const exchangeSaleTotal = cartTotals.grandTotal;
  const exchangeNet = Number((exchangeSaleTotal - refundEstimate).toFixed(2));
  const cashCents = Math.round(Number(cash || "0") * 100);
  const cardAmount = Number(card ? Number(card).toFixed(2) : 0);

  const pushDigit = (d: string) => {
    setCash((prev) => {
      const next = (prev + d).replace(/^0+(?=\d)/, "");
      return next.slice(0, 8);
    });
  };
  const cashDiffDue = exchange && exchangeNet > 0 ? exchangeNet : 0;

  const commit = async () => {
    if (!lookup || !current.intentId) return;
    const items = lookup.lines
      .map((line, i) => ({
        productVariantId: line.bundleId ? line.productVariantId : line.productVariantId,
        bundleId: line.bundleId,
        promoCodeId: line.promoCodeId,
        quantity: quantities[i] ?? 0,
      }))
      .filter((it) => it.quantity > 0)
      .map((it) => ({
        productVariantId: it.productVariantId,
        quantity: it.quantity,
        ...(it.bundleId ? { bundleId: it.bundleId } : {}),
        ...(it.promoCodeId ? { promoCodeId: it.promoCodeId } : {}),
      }));
    if (items.length === 0) {
      setError("Choose at least one unit to return.");
      return;
    }
    if (!reason.trim()) {
      setError("A reason is required.");
      return;
    }
    const differenceTenders: { type: "cash" | "card"; amount: number }[] = [];
    if (exchange && exchangeNet > 0) {
      if (cardAmount > 0) differenceTenders.push({ type: "card", amount: cardAmount });
      if (cashCents > 0) differenceTenders.push({ type: "cash", amount: Number((cashCents / 100).toFixed(2)) });
    }
    setBusy(true);
    setError(null);
    try {
      const result = await commitReturnAction({
        originalTransactionId: lookup.transactionId,
        intentId: current.intentId,
        items,
        reason: reason.trim(),
        ...(note.trim() ? { note: note.trim() } : {}),
        ...(exchange && cartItems.length > 0
          ? {
              exchangeItems: cartItems.map((i) => ({
                productVariantId: i.productVariantId,
                productName: i.productName,
                variantName: i.variantName,
                sku: i.sku,
                unitPrice: i.unitPrice,
                overridePrice: i.overridePrice,
                quantity: i.quantity,
                modifierIds: i.modifierIds,
                modifierTotal: i.modifierTotal,
                lineDiscount: i.lineDiscount,
                bundleId: i.bundleId,
                bundleComponents: i.bundleComponents,
                promoCodeId: i.promoCodeId,
              })),
              ...(customerId ? { exchangeCustomerId: customerId } : {}),
            }
          : {}),
        ...(differenceTenders.length > 0 ? { differenceTenders } : {}),
      });
      if (!result.ok) {
        setError(result.error);
        return;
      }
      persist(null);
      onCommitted(result, Boolean(result.exchange));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Return commit failed.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="rd-backdrop" role="dialog" aria-modal="true" aria-label="Returns and exchanges" data-testid="return-desk">
      <div className="rd-panel" ref={panelRef}>
        <div className="rd-head">
          <span className="rd-title">RETURNS / EXCHANGE</span>
          <BpButton label="Close returns desk" variant="secondary" isIconOnly icon="✕" onClick={onClose} data-testid="return-close" />
        </div>

        {resume && phase === "lookup" && (
          <div className="rd-resume" data-testid="return-resume">
            <span>
              Unfinished return from {time.time(resume.savedAt)} — sale #
              {resume.transactionId.replace(/-/g, "").slice(0, 8).toUpperCase()}.
            </span>
            <span className="rd-resume__actions">
              <BpButton label="Resume saved return" onClick={resumeSaved} data-testid="return-resume-yes">
                Resume
              </BpButton>
              <BpButton
                label="Discard saved return"
                variant="secondary"
                onClick={() => {
                  persist(null);
                  setResume(null);
                }}
                data-testid="return-resume-no"
              >
                Discard
              </BpButton>
            </span>
          </div>
        )}

        {phase === "lookup" && (
          <div className="rd-lookup" data-testid="return-lookup">
            <div className="rd-label">SALE NUMBER — from the receipt (or scan)</div>
            <div className="rd-lookuprow">
              <BpTouchInput
                label="Sale number"
                value={query}
                onChange={(v: string) => setQuery(v.replace(/[^0-9a-zA-Z-]/g, ""))}
                onEnter={() => runLookup()}
                placeholder="########"
                size="lg"
                width="100%"
                style={{ minHeight: 64, fontSize: 24, letterSpacing: 2 }}
                className="rd-query"
                data-testid="return-query"
              />
              <BpButton label="Look up sale" variant="primary" isDisabled={busy || !query.trim()} onClick={() => runLookup()} data-testid="return-lookup-btn">
                LOOK UP
              </BpButton>
            </div>
            <p className="rd-hint">
              The 8-character number under the receipt’s barcode, or a full transaction id. The refund goes back on the
              sale’s ORIGINAL tenders — cash to cash, credit to the card, gift to the same gift card.
            </p>
            {onNoReceipt && (
              <BpButton label="Return without a receipt" variant="secondary" onClick={onNoReceipt} data-testid="return-no-receipt">
                The customer has no receipt
              </BpButton>
            )}
          </div>
        )}

        {phase === "items" && lookup && (
          <div className="rd-items" data-testid="return-items">
            <div className="rd-meta" data-testid="return-sale-meta">
              Sale #{lookup.saleNumber} · {time.date(lookup.createdAt)} ·{" "}
              {formatCurrency(lookup.grandTotal)} · paid {lookup.tenders.map((t) => `${tenderLabel(t.type)} ${formatCurrency(t.amount)}`).join(" + ")}
            </div>
            <div className="rd-cols rd-headrow">
              <span>ITEM</span>
              <span style={{ textAlign: "center" }}>SOLD</span>
              <span style={{ textAlign: "center" }}>RETURNED</span>
              <span style={{ textAlign: "center" }}>LEFT</span>
              <span style={{ textAlign: "right" }}>RETURN QTY</span>
            </div>
            {lookup.lines.map((line, i) => (
              <div className="rd-line" key={`${line.productVariantId}-${i}`} data-testid={`return-line-${i}`}>
                <span className="rd-linedesc">
                  {line.productName} {line.variantName ? `— ${line.variantName}` : ""}{" "}
                  <span className="rd-linesku">{line.sku}</span>
                </span>
                <span className="rd-cellnum">{line.quantity}</span>
                <span className="rd-cellnum">{line.alreadyReturned}</span>
                <span className="rd-cellnum" data-testid={`return-remaining-${i}`}>
                  {line.remaining}
                </span>
                <span className="rd-stepper">
                  <BpButton
                    label={`Decrease return quantity line ${i + 1}`}
                    variant="secondary"
                    isIconOnly
                    icon="−"
                    isDisabled={(quantities[i] ?? 0) <= 0}
                    onClick={() => setQty(i, (quantities[i] ?? 0) - 1)}
                    data-testid={`return-qty-minus-${i}`}
                  />
                  <span className="rd-qtybox" data-testid={`return-qty-${i}`}>{String(quantities[i] ?? 0)}</span>
                  <BpButton
                    label={`Increase return quantity line ${i + 1}`}
                    variant="secondary"
                    isIconOnly
                    icon="+"
                    isDisabled={(quantities[i] ?? 0) >= line.remaining}
                    onClick={() => setQty(i, (quantities[i] ?? 0) + 1)}
                    data-testid={`return-qty-plus-${i}`}
                  />
                </span>
              </div>
            ))}

            <div className="rd-exchange" data-testid="return-exchange-row">
              <label className="rd-switch">
                <input
                  type="checkbox"
                  checked={exchange}
                  disabled={!cartExchangeable || cartItems.length === 0}
                  onChange={(e) => setExchange(e.target.checked)}
                  data-testid="return-exchange-toggle"
                />
                <span>
                  EXCHANGE against the current sale{" "}
                  {cartItems.length > 0
                    ? `(${cartItems.length} item${cartItems.length > 1 ? "s" : ""}, ${formatCurrency(exchangeSaleTotal)})`
                    : "(ring the new items on the sale first)"}
                  {!cartExchangeable && " — clear discounts or promos to exchange"}
                </span>
              </label>
            </div>

            <div className="rd-actions">
              <BpButton label="Back to sale lookup" variant="secondary" onClick={() => { setPhase("lookup"); setLookup(null); }}>
                BACK
              </BpButton>
              <BpButton
                label="Continue to confirmation"
                variant="primary"
                isDisabled={totalUnits === 0}
                onClick={() => {
                  persist({ ...current, transactionId: lookup.transactionId });
                  setPhase("confirm");
                }}
                data-testid="return-continue"
              >
                CONTINUE · {totalUnits} unit{totalUnits === 1 ? "" : "s"} · ≈{formatCurrency(refundEstimate)}
              </BpButton>
            </div>
          </div>
        )}

        {phase === "confirm" && lookup && (
          <div className="rd-confirm" data-testid="return-confirm">
            <div className="rd-meta">
              Sale #{lookup.saleNumber} · returning {totalUnits} unit{totalUnits === 1 ? "" : "s"} · refund ≈
              {formatCurrency(refundEstimate)} to {lookup.tenders.map((t) => tenderLabel(t.type)).join(" / ")}
            </div>
            {exchange && (
              <div className="rd-excalc" data-testid="exchange-calc">
                <div className="rd-exrow">
                  <span>Return credit (est.)</span>
                  <span>−{formatCurrency(refundEstimate)}</span>
                </div>
                <div className="rd-exrow">
                  <span>New sale total</span>
                  <span>{formatCurrency(exchangeSaleTotal)}</span>
                </div>
                <div className="rd-exrow rd-exnet" data-testid="exchange-net">
                  <span>{exchangeNet > 0 ? "CUSTOMER PAYS" : exchangeNet < 0 ? "REFUND NET" : "BALANCED"}</span>
                  <span>{formatCurrency(Math.abs(exchangeNet))}</span>
                </div>
                {exchangeNet > 0 && (
                  <div className="rd-pad" data-testid="difference-pad">
                    <div className="rd-padhead">DIFFERENCE — cash exact or card</div>
                    <div className="rd-padmain">
                      <div className="rd-amount" data-testid="cash-amount">{formatCurrency(cashCents / 100)}</div>
                      <div className="rd-padkeys">
                        {["1", "2", "3", "4", "5", "6", "7", "8", "9", "0", "00", "."].map((k) => (
                          <BpButton
                            key={k}
                            label={`Pad ${k}`}
                            variant="secondary"
                            onClick={() => pushDigit(k === "00" ? "0" : k)}
                            data-testid={`pad-${k}`}
                          >
                            {k}
                          </BpButton>
                        ))}
                      </div>
                      <div className="rd-padside">
                        <BpButton label="Clear cash amount" variant="secondary" onClick={() => setCash("")} data-testid="pad-clear">
                          CLR
                        </BpButton>
                        <BpButton
                          label="Exact difference in cash"
                          variant="secondary"
                          onClick={() => setCash(cashDiffDue.toFixed(2))}
                          data-testid="pad-exact"
                        >
                          EXACT
                        </BpButton>
                        <BpButton
                          label="Card the remaining difference"
                          variant="secondary"
                          isDisabled={exchangeNet - cashCents / 100 <= 0}
                          onClick={() => {
                            const rest = Number((exchangeNet - cashCents / 100).toFixed(2));
                            setCard(rest.toFixed(2));
                          }}
                          data-testid="pad-card"
                        >
                          CARD REST
                        </BpButton>
                      </div>
                    </div>
                    {cardAmount > 0 && (
                      <div className="rd-applied" data-testid="applied-card">
                        CREDIT {formatCurrency(cardAmount)}
                        <button type="button" className="rd-applied__x" onClick={() => setCard("")} aria-label="Remove card tender">✕</button>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            <div className="rd-reasonrow">
              <div>
                <div className="rd-label">REASON — required</div>
                <BpTouchInput
                  label="Reason"
                  value={reason}
                  onChange={setReason}
                  placeholder="customer changed mind / defect / …"
                  width="100%"
                  style={{ minHeight: 48 }}
                  data-testid="return-reason"
                />
              </div>
              <div>
                <div className="rd-label">NOTE — optional</div>
                <BpTouchInput
                  label="Note"
                  value={note}
                  onChange={setNote}
                  width="100%"
                  style={{ minHeight: 48 }}
                  data-testid="return-note"
                />
              </div>
            </div>

            <div className="rd-actions">
              <BpButton label="Back to items" variant="secondary" onClick={() => setPhase("items")}>BACK</BpButton>
              <BpButton
                label={exchange ? "Commit exchange" : "Commit return"}
                variant="primary"
                isDisabled={busy}
                onClick={commit}
                data-testid="return-commit"
              >
                {busy ? "COMMITTING…" : exchange ? "COMMIT EXCHANGE" : "COMMIT RETURN"}
              </BpButton>
            </div>
          </div>
        )}

        {error && (
          <div className="rd-error" role="alert" data-testid="return-error">
            {error}
            <button
              type="button"
              className="rd-error__x"
              onClick={() => {
                setError(null);
                setFocusTick((n) => n + 1);
              }}
            >
              Dismiss
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
