"use client";

import type { RegisterPaymentTender } from "@/lib/register/register-payments";

/** Cash or card, with the card terminal's slip number. */
export function TenderChoice({ label, tender, onTender, slip, onSlip, disabled }: {
  label: string;
  tender: RegisterPaymentTender;
  onTender: (tender: RegisterPaymentTender) => void;
  slip: string;
  onSlip: (slip: string) => void;
  disabled: boolean;
}) {
  return (
    <>
      <div className="rf-pair" role="group" aria-label={label}>
        <button type="button" aria-pressed={tender === "cash"} disabled={disabled} onClick={() => onTender("cash")}>Cash</button>
        <button type="button" aria-pressed={tender === "card"} disabled={disabled} onClick={() => onTender("card")}>Card</button>
      </div>
      {tender === "card" && (
        <label>
          Slip number from the card terminal (optional)
          <input value={slip} maxLength={64} disabled={disabled} onChange={(e) => onSlip(e.target.value)} />
        </label>
      )}
    </>
  );
}
