"use client";

/**
 * The fields the sale panels share. Amounts are typed on one keypad inside the
 * panel, so nothing pops up over the sale; text gets an on-screen keyboard for
 * registers without a real one.
 */

import { useState, type ReactNode } from "react";

import { VirtualKeyboard } from "@/components/ui/virtual-keyboard";
import { formatCurrency } from "@/lib/format";
import type { RegisterPaymentTender } from "@/lib/register/register-payments";

import { BpTouchInput } from "./bp-touch-input";

import "./sale-panels.css";

export const parseAmount = (text: string): number => {
  const n = Number(text);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
};

/** Digits, one point and two decimals at most. */
function cleanAmount(text: string): string {
  const [whole, ...rest] = text.replace(/[^0-9.]/g, "").split(".");
  const cents = rest.join("").slice(0, 2);
  return rest.length > 0 ? `${whole.slice(0, 7)}.${cents}` : whole.slice(0, 7);
}

type Setter = (value: string) => void;

/**
 * One keypad for all the amounts of a panel: it types into the field tapped
 * last. The first key after a tap replaces what was there, so a suggested
 * amount doesn't have to be cleared.
 */
export function useKeypad(fields: Record<string, readonly [value: string, set: Setter]>, first: string) {
  const [wanted, setWanted] = useState(first);
  const [replaceNext, setReplaceNext] = useState(true);
  // The field tapped last can go away, such as cash received after choosing card.
  const active = fields[wanted] ? wanted : first;

  const field = (id: string) => ({
    value: fields[id]?.[0] ?? "",
    isActive: active === id,
    onFocus: () => { setWanted(id); setReplaceNext(true); },
    onChange: (text: string) => { setReplaceNext(false); fields[id]?.[1](cleanAmount(text)); },
  });
  const press = (key: string) => {
    const [value, set] = fields[active];
    setReplaceNext(false);
    set(key === "back" ? value.slice(0, -1) : cleanAmount((replaceNext ? "" : value) + key));
  };
  return { field, press };
}

export type KeypadField = ReturnType<ReturnType<typeof useKeypad>["field"]>;

export function AmountField({ label, hint, field, "data-testid": testId }: {
  label: string;
  hint?: ReactNode;
  field: KeypadField;
  "data-testid"?: string;
}) {
  return (
    <div className="sp-field" onFocusCapture={field.onFocus} data-active={field.isActive}>
      <span className="sp-label" aria-hidden="true">{label}</span>
      <BpTouchInput
        label={label}
        value={field.value}
        onChange={field.onChange}
        placeholder="0.00"
        size="lg"
        width="100%"
        controlStyle={{ minHeight: 56 }}
        controlClassName="bp-amountcontrol"
        data-testid={testId}
      />
      {hint && <span className="sp-hint">{hint}</span>}
    </div>
  );
}

const KEYS = ["7", "8", "9", "4", "5", "6", "1", "2", "3", "0", ".", "back"];

export function Keypad({ onPress }: { onPress: (key: string) => void }) {
  return (
    <div className="sp-keypad" role="group" aria-label="Number keys">
      {KEYS.map((key) => (
        <button
          key={key}
          type="button"
          className="bp-btn sp-key"
          aria-label={key === "back" ? "Delete" : key === "." ? "Decimal point" : key}
          onClick={() => onPress(key)}
          data-testid={`key-${key === "." ? "dot" : key}`}
        >
          {key === "back" ? "⌫" : key}
        </button>
      ))}
    </div>
  );
}

export function TextField({ label, value, onChange, placeholder, onEnter, autoFocus, maxLength = 200, "data-testid": testId }: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  onEnter?: () => void;
  autoFocus?: boolean;
  maxLength?: number;
  "data-testid"?: string;
}) {
  const [keyboard, setKeyboard] = useState(false);
  return (
    <div className="sp-field">
      <span className="sp-label" aria-hidden="true">{label}</span>
      <div className="sp-textrow">
        <BpTouchInput
          label={label}
          value={value}
          onChange={(text: string) => onChange(text.slice(0, maxLength))}
          onEnter={onEnter}
          placeholder={placeholder}
          hasAutoFocus={autoFocus}
          size="lg"
          width="100%"
          controlStyle={{ minHeight: 56 }}
          controlClassName="bp-amountcontrol"
          data-testid={testId}
        />
        <button type="button" className="bp-btn" onClick={() => setKeyboard(true)}>Keyboard</button>
      </div>
      <VirtualKeyboard
        visible={keyboard}
        value={value}
        onChange={onChange}
        onEnter={() => { setKeyboard(false); onEnter?.(); }}
        onClose={() => setKeyboard(false)}
        label={label}
        maxLength={maxLength}
      />
    </div>
  );
}

/** One of a few choices, as buttons. */
export function Choice<T extends string>({ label, options, value, onChange }: {
  label: string;
  options: readonly { value: T; label: string }[];
  value: T | null;
  onChange: (value: T) => void;
}) {
  return (
    <div className="sp-field" role="group" aria-label={label}>
      <span className="sp-label" aria-hidden="true">{label}</span>
      <div className="sp-choices">
        {options.map((o) => (
          <button
            key={o.value}
            type="button"
            className="bp-btn sp-choice"
            aria-pressed={value === o.value}
            onClick={() => onChange(o.value)}
          >
            {o.label}
          </button>
        ))}
      </div>
    </div>
  );
}

export function PanelError({ children }: { children: ReactNode }) {
  return children ? <p className="sp-error" role="alert" data-testid="panel-error">{children}</p> : null;
}

/** What the cashier typed about how the money came in. */
export interface Money {
  tenderType: RegisterPaymentTender;
  cashText: string;
  slip: string;
}
export const NO_MONEY: Money = { tenderType: "cash", cashText: "", slip: "" };

/** The cash box as a keypad field, while cash is the choice. */
export function cashField(money: Money, onChange: (money: Money) => void): Record<string, readonly [string, Setter]> {
  return money.tenderType === "cash" ? { cash: [money.cashText, (cashText) => onChange({ ...money, cashText })] } : {};
}

/** Change to hand back. No cash amount typed means the exact amount was given. */
export function changeFor(money: Money, amount: number): number {
  if (money.tenderType !== "cash" || !money.cashText) return 0;
  return Math.max(0, Math.round((parseAmount(money.cashText) - amount) * 100) / 100);
}

/** Why the money doesn't add up yet, or null. */
export function moneyProblem(money: Money, amount: number): string | null {
  if (money.tenderType === "cash" && money.cashText && parseAmount(money.cashText) < amount) {
    return `The cash received is less than ${formatCurrency(amount)}.`;
  }
  return null;
}

/** Cash or card for money that isn't a sale. Card is charged on the separate terminal first. */
export function MoneyFields({ money, onChange, amount, keypad }: {
  money: Money;
  onChange: (money: Money) => void;
  amount: number;
  keypad: ReturnType<typeof useKeypad>;
}) {
  const change = changeFor(money, amount);
  return (
    <>
      <Choice
        label="Paid with"
        options={[{ value: "cash", label: "Cash" }, { value: "card", label: "Card" }] as const}
        value={money.tenderType}
        onChange={(tenderType) => onChange({ ...money, tenderType })}
      />
      {money.tenderType === "cash" ? (
        <AmountField
          label="Cash received"
          field={keypad.field("cash")}
          hint={change > 0 ? <strong>Give {formatCurrency(change)} change</strong> : "Leave empty for the exact amount."}
          data-testid="money-cash"
        />
      ) : (
        <>
          <p className="sp-note">Charge {formatCurrency(amount)} on the card terminal first.</p>
          <TextField
            label="Slip number (optional)"
            value={money.slip}
            onChange={(slip) => onChange({ ...money, slip })}
            maxLength={64}
            data-testid="money-slip"
          />
        </>
      )}
    </>
  );
}
