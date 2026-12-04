"use client";

/**
 * OFF-2 (t_c83bcb8d) — the offline approval pad (ADR-0003 §Offline approvals,
 * ADR-0001 G8 amended: approvals MAY be taken offline).
 *
 * The pad consumes against the CACHED approval matrix (session-start snapshot)
 * and enqueues an `approval_consume` op; the sale that consumed it carries the
 * exception code and burns the server-side row on replay. The manager PIN is
 * verified at REPLAY against the live credential table — never cached
 * on-device. No cached matrix (device never synced as a register) = a loud,
 * honest refusal, never a silent stale-threshold approval.
 *
 * Mirror of approval-modal.tsx's UX grammar (PIN + reason + focus trap
 * stripped to the offline essentials); the online modal is untouched.
 */

import { useEffect, useRef, useState } from "react";
import { getCachedApprovalMatrix } from "@/lib/offline/idb-store";
import { enqueueApprovalConsumeOp } from "@/lib/offline/offline-ops";
import { formatCurrency } from "@/lib/format";
import type { ApprovalRequest, ApprovalResult } from "@/app/register/approval-action";

const ACTION_TO_EXCEPTION: Record<string, string> = {
  store_credit: "store_credit_threshold",
};

interface OfflineApprovalPadProps {
  request: ApprovalRequest;
  onApproved: (result: ApprovalResult) => void;
  onDenied: () => void;
}

export function OfflineApprovalPad({ request, onApproved, onDenied }: OfflineApprovalPadProps) {
  const [pin, setPin] = useState("");
  const [reasonCode, setReasonCode] = useState("customer_request");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [matrix, setMatrix] = useState<Awaited<ReturnType<typeof getCachedApprovalMatrix>>>(null);
  const [loaded, setLoaded] = useState(false);
  const submitInFlightRef = useRef(false);

  useEffect(() => {
    let alive = true;
    getCachedApprovalMatrix()
      .then((m) => {
        if (alive) {
          setMatrix(m);
          setLoaded(true);
        }
      })
      .catch(() => {
        if (alive) setLoaded(true);
      });
    return () => {
      alive = false;
    };
  }, []);

  async function handleSubmit() {
    if (pin.length < 4 || pin.length > 6) {
      setError("Enter a 4-6 digit manager PIN.");
      return;
    }
    if (!matrix) {
      setError("Approval rules are not cached on this device yet &mdash; reconnect once, then offline approvals unlock.");
      return;
    }
    if (submitInFlightRef.current) return;
    submitInFlightRef.current = true;
    setBusy(true);
    setError(null);
    try {
      const exceptionCode = ACTION_TO_EXCEPTION[request.actionType] ?? request.actionType;
      // Durable-put boundary: the approval exists when the op is in the
      // queue — ack-only-after-durable, no success state before it.
      const opId = await enqueueApprovalConsumeOp({
        exceptionCode,
        triggerAmount: request.triggerAmount,
        pin,
        reasonCode,
        cachedThresholds: matrix.thresholds,
      });
      onApproved({
        approved: true,
        exceptionId: opId,
        approverName: "Manager — verifies at sync",
      });
    } catch {
      setError("Could not record the approval locally. Try again.");
    } finally {
      submitInFlightRef.current = false;
      setBusy(false);
    }
  }

  return (
    <div role="dialog" aria-modal="true" aria-label="Manager approval (offline)" className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div className="w-full max-w-sm rounded-2xl bg-white p-5 shadow-xl" data-testid="offline-approval-pad">
        <div className="mb-1 text-sm font-black uppercase tracking-wide text-amber-700" data-testid="offline-approval-badge">
          Offline approval
        </div>
        <div className="mb-3 text-base font-semibold">{request.actionType.replace(/_/g, " ")} — {formatCurrency(request.triggerAmount)}</div>
        <p className="mb-3 text-xs text-gray-600">
          Recorded against the rules cached at session start
          {matrix ? ` (v ${matrix.version})` : ""} and queued for the register’s
          outbox. The manager PIN is verified when the queue syncs.
        </p>
        {!loaded ? (
          <div className="py-6 text-center text-sm text-gray-500">Checking cached rules…</div>
        ) : !matrix ? (
          <div className="mb-3 rounded-lg bg-amber-50 p-3 text-xs text-amber-800" data-testid="offline-approval-uncached">
            Approval rules are not cached on this device yet — reconnect once, then offline approvals unlock.
          </div>
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleSubmit();
            }}
          >
            <label className="mb-1 block text-xs font-semibold text-gray-700">Manager PIN</label>
            <input
              type="password"
              inputMode="numeric"
              autoComplete="off"
              value={pin}
              onChange={(e) => setPin(e.target.value.replace(/\D/g, "").slice(0, 6))}
              className="mb-3 w-full rounded-lg border border-gray-300 px-3 py-2 text-lg tracking-widest"
              data-testid="offline-approval-pin"
              autoFocus
            />
            <label className="mb-1 block text-xs font-semibold text-gray-700">Reason</label>
            <select
              value={reasonCode}
              onChange={(e) => setReasonCode(e.target.value)}
              className="mb-3 w-full rounded-lg border border-gray-300 px-3 py-2 text-sm"
              data-testid="offline-approval-reason"
            >
              <option value="customer_request">Customer request</option>
              <option value="pricing_correction">Pricing correction</option>
              <option value="manager_instruction">Manager instruction</option>
              <option value="damaged_item">Damaged item</option>
              <option value="other">Other</option>
            </select>
          </form>
        )}
        {error ? (
          <div className="mb-3 rounded-lg bg-red-50 p-2 text-xs font-medium text-red-700" data-testid="offline-approval-error">
            {error}
          </div>
        ) : null}
        <div className="flex gap-2">
          <button
            type="button"
            onClick={onDenied}
            className="min-h-[44px] flex-1 rounded-lg border border-gray-300 px-3 text-sm font-semibold"
            data-testid="offline-approval-cancel"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={!matrix || busy}
            onClick={() => void handleSubmit()}
            className="min-h-[44px] flex-1 rounded-lg bg-amber-600 px-3 text-sm font-bold text-white disabled:opacity-40"
            data-testid="offline-approval-approve"
          >
            {busy ? "Recording…" : "Approve offline"}
          </button>
        </div>
      </div>
    </div>
  );
}
