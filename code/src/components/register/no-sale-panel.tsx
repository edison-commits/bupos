"use client";

/**
 * Open the cash drawer without a sale. The store records who, when and why
 * first; the drawer opens only after that record is saved.
 */

import { useState } from "react";

import { registerFetch } from "@/lib/practice/practice-scope";
import { BpButton } from "./bp-button";
import { usePanelKeys } from "./use-panel-keys";
import type { ReceiptPrinter } from "./use-receipt-printer";

import "./receipt-stub.css";

export const NO_SALE_REASONS = ["Make change", "Check the drawer", "Other"] as const;

export interface NoSalePanelProps {
  printer: ReceiptPrinter;
  shiftId: string | null;
  isOnline: boolean;
  cashierName: string;
  onClose: () => void;
}

export function NoSalePanel({ printer, shiftId, isOnline, cashierName, onClose }: NoSalePanelProps) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** The opening already on record, so a failed drawer can be retried without a second one. */
  const [recorded, setRecorded] = useState<string | null>(null);
  usePanelKeys(onClose);

  const blocked = !isOnline
    ? "The register is offline, so this opening cannot be recorded. Reconnect and try again."
    : !shiftId
      ? "No shift is open. Open a shift before opening the drawer."
      : null;

  const open = (reason: string) => printer.openDrawer({ reason: `No sale: ${reason}`, cashierName });

  const recordAndOpen = async (reason: string) => {
    if (saving || !shiftId) return;
    setSaving(true);
    setError(null);
    try {
      // Nothing goes on record for a printer that is not set up.
      if (!(await printer.checkReady())) return;
      const res = await registerFetch("/api/cash-drawer", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "no_sale", shift_id: shiftId, reason }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => null)) as { error?: string } | null;
        setError(data?.error ?? "The opening could not be recorded, so the drawer stayed closed.");
        return;
      }
      setRecorded(reason);
      await open(reason);
    } catch {
      setError("The opening could not be recorded, so the drawer stayed closed. Check the connection and try again.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="rs-backdrop" role="dialog" aria-modal="true" aria-label="Open drawer, no sale" data-testid="no-sale-panel">
      <div className="rs-panel rs-panel--single">
        <h2 className="rs-heading">Open drawer, no sale</h2>
        {blocked && !recorded ? (
          <p className="rs-note rs-note--warn" role="status" data-testid="no-sale-blocked">{blocked}</p>
        ) : recorded ? (
          <>
            <p className="rs-note" role="status" data-testid="no-sale-recorded">Recorded: {recorded}.</p>
            {printer.notice?.tone === "error" && (
              <BpButton label="Try the drawer again" size="primary" isDisabled={printer.busy} onClick={() => { void open(recorded); }}>
                Try the drawer again
              </BpButton>
            )}
          </>
        ) : (
          <>
            <p className="rs-note">Choose a reason. Your name, the time and the reason are recorded.</p>
            {NO_SALE_REASONS.map((reason) => (
              <BpButton key={reason} label={reason} isDisabled={saving || printer.busy} onClick={() => { void recordAndOpen(reason); }} data-testid="no-sale-reason">
                {reason}
              </BpButton>
            ))}
          </>
        )}
        {error && <p className="rs-note rs-note--error" role="alert" data-testid="no-sale-error">{error}</p>}
        {printer.notice && (
          <p className={`rs-note rs-note--${printer.notice.tone}`} role={printer.notice.tone === "error" ? "alert" : "status"}>{printer.notice.text}</p>
        )}
        <BpButton label="Close" onClick={onClose} data-testid="no-sale-close">Close</BpButton>
      </div>
    </div>
  );
}
