"use client";

/**
 * OFF-2 (t_c83bcb8d) — the offline return desk, on the op-log (ADR-0003
 * §Returns). Sale picker over CACHED RECEIPTS (server-committed sales this
 * device has a receipt for); totals shown VERBATIM from the receipt data —
 * never locally re-priced. Restock, refund caps and the final refund amount
 * are computed at REPLAY from server authority; the queued op carries intent
 * + the receipt's own figures and the structured preconditions.
 *
 * Refund methods bounded to what an offline desk can honestly do: `cash`
 * (physical cash from the drawer — drawer parity is enforced at replay) and
 * `original_tender` (record-only). Store-credit refunds stay online: issuing
 * store credit offline would need customer-balance projections (OFF-4).
 */

import { useEffect, useMemo, useState } from "react";
import { getCachedReceipts, type CachedReceipt } from "@/lib/offline/idb-store";
import { enqueueReturnOp } from "@/lib/offline/offline-ops";
import { formatCurrency } from "@/lib/format";
import { useStoreTime } from "@/components/system/store-time-zone";

const RETURN_REASONS = [
  { value: "defective", label: "Defective / damaged" },
  { value: "wrong_size", label: "Wrong size" },
  { value: "wrong_item", label: "Wrong item" },
  { value: "changed_mind", label: "Changed mind" },
  { value: "other", label: "Other" },
];

interface OfflineReturnModalProps {
  /** Manager/owner cashiers process any size; other roles pad-verify over the cached threshold. */
  isManagerRole: boolean;
  onQueued: (opId: string, summary: string) => void;
  onCancel: () => void;
}

interface LineState {
  variantId: string;
  name: string;
  unitPrice: number;
  maxQty: number;
  qty: number;
}

export function OfflineReturnModal({ isManagerRole, onQueued, onCancel }: OfflineReturnModalProps) {
  const time = useStoreTime();
  const [receipts, setReceipts] = useState<CachedReceipt[] | null>(null);
  const [selected, setSelected] = useState<CachedReceipt | null>(null);
  const [lines, setLines] = useState<LineState[]>([]);
  const [refundMethod, setRefundMethod] = useState<"cash" | "original_tender">("original_tender");
  const [reason, setReason] = useState("defective");
  const [managerPin, setManagerPin] = useState("");
  const [needPin, setNeedPin] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [threshold, setThreshold] = useState<number | null>(null);

  useEffect(() => {
    let alive = true;
    Promise.all([getCachedReceipts(), import("@/lib/offline/idb-store").then((m) => m.getCachedApprovalMatrix())])
      .then(([rs, matrix]) => {
        if (!alive) return;
        setReceipts(rs);
        const t = matrix?.thresholds?.returnWithoutManagerOver;
        setThreshold(typeof t === "number" ? t : null);
      })
      .catch(() => {
        if (alive) setReceipts([]);
      });
    return () => {
      alive = false;
    };
  }, []);

  const claimTotal = useMemo(
    () => Number(lines.reduce((s, l) => s + l.qty * l.unitPrice, 0).toFixed(2)),
    [lines],
  );

  function pickReceipt(r: CachedReceipt) {
    setSelected(r);
    setLines(
      r.lines
        .filter((l) => (l.variantId ?? l.bundleId) && l.quantity > 0)
        .map((l) => ({
          variantId: (l.variantId ?? l.bundleId) as string,
          name: l.name,
          unitPrice: l.unitPrice,
          maxQty: l.quantity,
          qty: l.quantity, // default: full line, the common desk case
        })),
    );
    setNeedPin(false);
  }

  /** Verbatim-receipt estimate — the claim, never the final number (server recomputes at replay). */
  const needsManager = !isManagerRole && threshold !== null && claimTotal >= threshold;

  async function handleConfirm() {
    if (!selected) return;
    const items = lines.filter((l) => l.qty > 0).map((l) => ({ variantId: l.variantId, quantity: l.qty }));
    if (items.length === 0) {
      setError("Select at least one unit to return.");
      return;
    }
    if (needsManager && !managerPin) {
      setNeedPin(true);
      setError(`Returns of ${formatCurrency(threshold ?? 0)}+ need a manager — enter a manager PIN to queue this return.`);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      // Durable-put boundary: ack-only-after-durable — the queue entry lands,
      // then (and only then) the operator sees success.
      const opId = await enqueueReturnOp({
        originSaleId: selected.transactionId,
        returnTotal: claimTotal,
        items,
        refundMethod,
        reason,
        managerPin: needsManager ? managerPin : undefined,
      });
      onQueued(opId, `Return of ${formatCurrency(claimTotal)} queued for sale #${selected.transactionId.slice(-6)}`);
    } catch {
      setError("Could not queue the return locally. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div role="dialog" aria-modal="true" aria-label="Offline return" className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div className="flex max-h-[85vh] w-full max-w-lg flex-col rounded-2xl bg-white p-5 shadow-xl" data-testid="offline-return-modal">
        <div className="mb-1 text-sm font-black uppercase tracking-wide text-amber-700" data-testid="offline-return-badge">
          Offline return
        </div>
        <p className="mb-3 text-xs text-gray-600">
          Queued against the sale’s cached receipt and replayed through the
          register’s outbox — stock and the final refund amount are computed
          from the sale record at sync. Refunds over {threshold !== null ? formatCurrency(threshold) : "the threshold"} need a manager.
        </p>

        {receipts === null ? (
          <div className="py-8 text-center text-sm text-gray-500">Loading cached receipts…</div>
        ) : !selected ? (
          <div className="mb-3 flex-1 overflow-y-auto rounded-lg border border-gray-200" data-testid="offline-return-sale-picker">
            {receipts.length === 0 ? (
              <div className="p-6 text-center text-sm text-gray-500">
                No cached receipts on this device yet — receipts appear here after this register’s sales sync.
              </div>
            ) : (
              receipts.map((r) => (
                <button
                  key={r.transactionId}
                  type="button"
                  onClick={() => pickReceipt(r)}
                  className="flex w-full items-center justify-between border-b border-gray-100 px-3 py-2.5 text-left text-sm hover:bg-amber-50"
                  data-testid={`offline-return-sale-${r.transactionId.slice(-6)}`}
                >
                  <span>
                    <span className="font-semibold">#{r.transactionId.slice(-6)}</span>
                    <span className="ml-2 text-xs text-gray-500">{time.dateTime(r.soldAt)}</span>
                  </span>
                  <span className="font-bold">{formatCurrency(r.total)}</span>
                </button>
              ))
            )}
          </div>
        ) : (
          <div className="mb-3 flex-1 overflow-y-auto">
            <div className="mb-2 flex items-center justify-between text-sm">
              <button type="button" onClick={() => setSelected(null)} className="text-xs font-semibold text-blue-700 underline" data-testid="offline-return-back">
                ← different sale
              </button>
              <span className="text-xs text-gray-500">#{selected.transactionId.slice(-6)} · {formatCurrency(selected.total)}</span>
            </div>
            {lines.map((l, i) => (
              <div key={l.variantId + i} className="mb-1.5 flex items-center justify-between rounded-lg border border-gray-100 px-3 py-2 text-sm">
                <span className="min-w-0 flex-1 truncate pr-2">
                  {l.name} <span className="text-xs text-gray-500">@ {formatCurrency(l.unitPrice)}</span>
                </span>
                <span className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setLines((prev) => prev.map((x, xi) => (xi === i ? { ...x, qty: Math.max(0, x.qty - 1) } : x)))}
                    className="h-8 w-8 rounded bg-gray-100 font-bold"
                    aria-label={`Decrease ${l.name}`}
                  >
                    −
                  </button>
                  <span className="w-6 text-center font-bold" data-testid={`offline-return-qty-${i}`}>{l.qty}</span>
                  <button
                    type="button"
                    onClick={() => setLines((prev) => prev.map((x, xi) => (xi === i ? { ...x, qty: Math.min(x.maxQty, x.qty + 1) } : x)))}
                    className="h-8 w-8 rounded bg-gray-100 font-bold"
                    aria-label={`Increase ${l.name}`}
                  >
                    +
                  </button>
                </span>
              </div>
            ))}
            <div className="mt-2 grid grid-cols-2 gap-2">
              <label className="text-xs font-semibold text-gray-700">
                Refund
                <select
                  value={refundMethod}
                  onChange={(e) => setRefundMethod(e.target.value as "cash" | "original_tender")}
                  className="mt-1 w-full rounded-lg border border-gray-300 px-2 py-2 text-sm"
                  data-testid="offline-return-method"
                >
                  <option value="original_tender">Original tender (record)</option>
                  <option value="cash">Cash from drawer</option>
                </select>
              </label>
              <label className="text-xs font-semibold text-gray-700">
                Reason
                <select
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-gray-300 px-2 py-2 text-sm"
                  data-testid="offline-return-reason"
                >
                  {RETURN_REASONS.map((r) => (
                    <option key={r.value} value={r.value}>{r.label}</option>
                  ))}
                </select>
              </label>
            </div>
            {needPin || (!isManagerRole && threshold !== null) ? (
              <label className="mt-2 block text-xs font-semibold text-gray-700">
                Manager PIN {isManagerRole ? "(optional)" : `(required ≥ ${formatCurrency(threshold ?? 0)})`}
                <input
                  type="password"
                  inputMode="numeric"
                  value={managerPin}
                  onChange={(e) => setManagerPin(e.target.value.replace(/\D/g, "").slice(0, 6))}
                  className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2 text-lg tracking-widest"
                  data-testid="offline-return-manager-pin"
                />
              </label>
            ) : null}
            <div className="mt-3 flex items-baseline justify-between rounded-lg bg-amber-50 px-3 py-2">
              <span className="text-xs font-semibold text-amber-800">Estimated from receipt (final set at sync)</span>
              <span className="text-lg font-black text-amber-900" data-testid="offline-return-total">{formatCurrency(claimTotal)}</span>
            </div>
          </div>
        )}

        {error ? (
          <div className="mb-3 rounded-lg bg-red-50 p-2 text-xs font-medium text-red-700" data-testid="offline-return-error">{error}</div>
        ) : null}

        <div className="flex gap-2">
          <button type="button" onClick={onCancel} className="min-h-[44px] flex-1 rounded-lg border border-gray-300 px-3 text-sm font-semibold" data-testid="offline-return-cancel">
            Close
          </button>
          <button
            type="button"
            disabled={!selected || busy}
            onClick={() => void handleConfirm()}
            className="min-h-[44px] flex-1 rounded-lg bg-amber-600 px-3 text-sm font-bold text-white disabled:opacity-40"
            data-testid="offline-return-confirm"
          >
            {busy ? "Queueing…" : "Queue return"}
          </button>
        </div>
      </div>
    </div>
  );
}
