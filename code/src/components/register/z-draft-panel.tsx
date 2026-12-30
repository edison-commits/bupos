"use client";

/**
 * OFF-3 (t_0f3c3eee) — the offline Z draft + reconciliation surface
 * (ADR-0003 §Z-close).
 *
 * Two modes, one truth source:
 *  - COMPOSER: the day-so-far projection (server baseline + acked census +
 *    pending ops) labeled **Z DRAFT — NOT SUBMITTED**. Recording a draft
 *    enqueues a `z_close_draft` op (durably put, ack-only-after-durable) —
 *    it NEVER closes the day server-side.
 *  - RECONCILIATION (online, draft awaiting review): the register's
 *    acked+pending claim vs the LIVE server Z (the same WEB-10 tie-out query
 *    the close certifies), both directions. Variance beyond tolerance BLOCKS
 *    the server close and lists the blocking rows; the operator resolves by
 *    re-baselining from the server or by an explicit, noted variance — then
 *    the EXISTING server close runs (closeShiftEnhancedAction). The server Z
 *    remains the only close; resolving a draft acks the op out of the queue
 *    through the same atomic census boundary every op uses.
 *
 * Plain elements + utility classes per the register-chrome house rule.
 */

import { registerFetch } from "@/lib/practice/practice-scope";
import { useCallback, useEffect, useMemo, useState } from "react";
import { NumpadInput } from "./numpad-input";
import { formatCurrency } from "@/lib/format";
import { useOutbox } from "@/lib/offline/use-outbox";
import { useOnlineStatus } from "@/lib/offline/use-online-status";
import {
  enqueueTypedOp,
  getAckedOps,
  getDayBaseline,
  ackPendingOp,
  saveDayBaseline,
  type AckedOpRow,
} from "@/lib/offline/idb-store";
import {
  contributionOf,
  projectDay,
  reconcileAgainstServerZ,
  toCents,
  Z_RECON_TOLERANCE,
  type DayBaseline,
  type ServerZLines,
  type ZReconRow,
} from "@/lib/offline/z-day";
import { opTypeOf } from "@/lib/offline/op-log";
import { closeShiftEnhancedAction } from "@/app/register/shift-actions";
import { useStoreTime } from "@/components/system/store-time-zone";

interface ZDraftPanelProps {
  cashierName: string;
  openingFloat: number;
  onCancel: () => void;
}

/** Adapt a live `GET /api/shift-close` report into the recon's server lines. */
export function serverZFromReport(report: {
  salesCount: number;
  salesAmount: number;
  refundsCount: number;
  refundsAmount: number;
  tenderBreakdown: { type: string; count: number; amount: number }[];
}): ServerZLines {
  return {
    transactionCount: report.salesCount,
    gross: report.salesAmount,
    refunded: report.refundsAmount,
    tenders: report.tenderBreakdown.map((t) => ({ type: t.type, count: t.count, total: t.amount })),
  };
}

export function ZDraftPanel({ cashierName, openingFloat, onCancel }: ZDraftPanelProps) {
  const time = useStoreTime();
  const { entries } = useOutbox();
  const { isOnline } = useOnlineStatus();
  const [acked, setAcked] = useState<AckedOpRow[]>([]);
  const [baseline, setBaseline] = useState<DayBaseline | null>(null);
  const [declaredCash, setDeclaredCash] = useState<string>("");
  const [recording, setRecording] = useState(false);
  const [recorded, setRecorded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [serverZ, setServerZ] = useState<ServerZLines | null>(null);
    const [lastReport, setLastReport] = useState<
    { expectedCash?: number; salesCount: number; salesAmount: number; refundsCount: number; refundsAmount: number; tenderBreakdown: { type: string; count: number; amount: number }[] } | null
  >(null);
  const [zFetchError, setZFetchError] = useState<string | null>(null);
  const [varianceNote, setVarianceNote] = useState("");
  const [closing, setClosing] = useState(false);

  const draftOps = useMemo(() => entries.filter((e) => opTypeOf(e) === "z_close_draft"), [entries]);
  const moneyOps = useMemo(() => entries.filter((e) => opTypeOf(e) !== "z_close_draft"), [entries]);

  const refreshProjectionInputs = useCallback(async () => {
    try {
      setAcked(await getAckedOps());
      setBaseline(await getDayBaseline());
    } catch {
      // IDB unavailable: the probe banner carries the storage truth; the
      // panel shows an empty projection rather than inventing one.
    }
  }, []);

  useEffect(() => {
    void refreshProjectionInputs();
  }, [refreshProjectionInputs, entries.length]);

  // Baseline-relative acked delta: rows acked AFTER the baseline capture (an
  // op acked before it is already inside the server lines it baselines).
  const baselineTs = useMemo(() => (baseline ? Date.parse(baseline.capturedAt) : 0), [baseline]);
  const ackedSince = useMemo(
    () => acked.filter((a) => Date.parse(a.ackedAt) >= baselineTs && Number.isFinite(Date.parse(a.ackedAt))).map((a) => a.contribution),
    [acked, baselineTs],
  );

  const projection = useMemo(
    () =>
      projectDay({
        baseline,
        ackedSince,
        pending: [...moneyOps, ...draftOps].map((e) => contributionOf(e)),
      }),
    [baseline, ackedSince, moneyOps, draftOps],
  );

  const recon = useMemo(
    () => (serverZ ? reconcileAgainstServerZ({ projection, serverZ }) : null),
    [serverZ, projection],
  );
  const blockingRows: ZReconRow[] = recon?.rows.filter((r) => r.blocking) ?? [];

  // Live server Z whenever online and a draft awaits review.
  useEffect(() => {
    if (!isOnline || draftOps.length === 0) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await registerFetch("/api/shift-close", { cache: "no-store" });
        if (!res.ok) throw new Error(`shift-close ${res.status}`);
        const body = (await res.json()) as { report?: Parameters<typeof serverZFromReport>[0] };
        if (!body.report) throw new Error("no Z report in response");
        if (!cancelled) {
          setServerZ(serverZFromReport(body.report));
          setLastReport(body.report);
          setZFetchError(null);
        }
      } catch (e) {
        if (!cancelled) setZFetchError(e instanceof Error ? e.message : "Failed to load server Z");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [isOnline, draftOps.length, entries.length]);

  const projectedCashDelta = (projection.totals.tenderCents.cash ?? 0) / 100;
  const drawerVariance = (Number(declaredCash) || 0) - projectedCashDelta;

  const recordDraft = async () => {
    if (recording) return;
    setRecording(true);
    setError(null);
    try {
      // Durability boundary: the enqueue put MUST resolve before any UI
      // success state (ack-only-after-durable, ADR-0002 rule).
      await enqueueTypedOp({
        id: `zdraft-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        cart: {},
        tenders: [],
        approvedExceptions: [],
        totals: null,
        timestamp: new Date().toISOString(),
        employeeName: cashierName,
        attempts: 0,
        opType: "z_close_draft",
        opPayload: {
          draftTotals: projection.totals,
          drawerCounted: { cash: Number(declaredCash) || 0 },
          projectedCashDelta,
          openingFloatAtDraft: openingFloat,
        },
        preconditionStamps: {
          stamps: {
            baselineCapturedAt: baseline?.capturedAt ?? "none",
            pendingOps: moneyOps.length,
            ackedSince: ackedSince.length,
          },
        },
      });
      setRecorded(true);
      setDeclaredCash("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to record the draft");
    } finally {
      setRecording(false);
    }
  };

  const rebaseline = async () => {
    if (!serverZ) return;
    await saveDayBaseline({ capturedAt: new Date().toISOString(), lines: serverZ });
    await refreshProjectionInputs();
  };

  const closeDayOnServer = async () => {
    const latest = draftOps[draftOps.length - 1];
    const counted = (latest?.opPayload?.drawerCounted as { cash?: number } | null)?.cash;
    if (typeof counted !== "number") {
      setError("Draft is missing its drawer count");
      return;
    }
    setClosing(true);
    setError(null);
    try {
      if (!serverZ) throw new Error("Server Z not loaded");
      const expectedCash = lastReport?.expectedCash;
      if (typeof expectedCash !== "number") throw new Error("Server Z missing expected cash");
      const noteTail = blockingRows
        .map((r) => `${r.label}: reg ${r.projected?.toFixed(2) ?? "—"} vs z ${r.server?.toFixed(2) ?? "—"}`)
        .join("; ");
      const note = varianceNote.trim()
        ? `${varianceNote.trim()} [off3 recon: ${noteTail || "none"}]`
        : `Reconciled with server Z [off3: ${noteTail || "clean"}]`;
      // The production server close — the ONLY close path (the existing
      // closeShiftEnhancedAction; the recon gate lives purely in this UI).
      const result = await closeShiftEnhancedAction({
        declaredCash: counted,
        expectedCash,
        note,
        blindClose: false,
      });
      if (!result.success) throw new Error(result.error ?? "Failed to close shift");
      // The server close is the only close; resolving the draft acks the ops
      // out of the queue through the atomic census boundary (their money
      // contribution is nil — the sales they summarize already acked).
      for (const op of draftOps) await ackPendingOp(op.id, contributionOf(op));
      setServerZ(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Server close failed");
    } finally {
      setClosing(false);
    }
  };

  const canProceedPastBlocking = varianceNote.trim().length > 0;
  const blocked = recon !== null && !recon.ok;

  return (
    <div role="dialog" aria-modal="true" aria-label="Z draft" data-testid="z-draft-panel" data-mode={draftOps.length > 0 ? "reconciliation" : "composer"} className="fixed inset-0 z-50 flex items-center justify-center p-4" style={{ background: "var(--bp-overlay)" }}>
      <div className="w-full max-w-2xl rounded-2xl shadow-2xl" style={{ background: "var(--color-background-card)", color: "var(--color-text-primary)" }}>
        <div className="border-b px-6 py-5" style={{ borderColor: "var(--bp-panel-line)", background: "linear-gradient(to right, var(--bp-headergrad-from), var(--bp-headergrad-to))", color: "var(--bp-header-fg)" }}>
          <h2 className="text-2xl font-bold">Z draft — end of day</h2>
          <p style={{ color: "var(--bp-header-fg-muted)" }} data-testid="z-draft-label">
            Z DRAFT — NOT SUBMITTED · the day closes on the server only
          </p>
        </div>

        <div className="max-h-[70vh] space-y-4 overflow-y-auto p-6">
          {/* Day-so-far projection */}
          <div className="rounded-2xl border px-4 py-4" style={{ borderColor: "var(--bp-panel-line)", background: "var(--bp-panel-muted)" }} data-testid="z-projection">
            <p className="text-sm font-semibold">Day so far — projection (display only)</p>
            <p className="mt-1 text-xs" style={{ color: "var(--color-text-secondary)" }}>
              server baseline {baseline ? `captured ${time.time(baseline.capturedAt)}` : "none yet"} ·{" "}
              {projection.basis.ackedSinceCount} acked since · {projection.basis.pendingCount} pending
            </p>
            <dl className="mt-3 grid grid-cols-2 gap-2 text-sm" data-testid="z-projection-lines">
              <div><dt style={{ color: "var(--color-text-secondary)" }}>Sales</dt><dd className="font-semibold">{projection.totals.salesCount}</dd></div>
              <div><dt style={{ color: "var(--color-text-secondary)" }}>Gross</dt><dd className="font-semibold">{formatCurrency(projection.totals.grossCents / 100)}</dd></div>
              <div><dt style={{ color: "var(--color-text-secondary)" }}>Refunded</dt><dd className="font-semibold">{formatCurrency(projection.totals.refundedCents / 100)}</dd></div>
              <div><dt style={{ color: "var(--color-text-secondary)" }}>No-sales</dt><dd className="font-semibold">{projection.totals.noSaleCount}</dd></div>
              {Object.entries(projection.totals.tenderCents).map(([kind, cents]) => (
                <div key={kind}><dt style={{ color: "var(--color-text-secondary)" }}>Tender {kind}</dt><dd className="font-semibold">{formatCurrency((cents ?? 0) / 100)}</dd></div>
              ))}
            </dl>
          </div>

          {/* The durable-put receipt: the enqueue put resolved (ack-only-after-
              durable); it renders in BOTH modes because the outbox event flips
              the panel to reconciliation the moment the draft is durably queued. */}
          {recorded && (
            <p className="rounded-2xl px-4 py-3 text-sm font-medium bp-tone-ok" data-testid="z-draft-recorded">
              Draft recorded — it will wait for reconciliation once you&apos;re back online.
            </p>
          )}

          {/* COMPOSER */}
          {draftOps.length === 0 && (
            <div className="space-y-3" data-testid="z-draft-composer">
              <p className="text-sm" style={{ color: "var(--color-text-secondary)" }}>
                Cash seen in today&apos;s ops: <strong>{formatCurrency(projectedCashDelta)}</strong> (opening float{" "}
                {formatCurrency(openingFloat)} is added by the server close)
              </p>
              <NumpadInput
                value={declaredCash}
                onChange={(v) => setDeclaredCash(v)}
                placeholder="0.00"
                label="Counted drawer cash"
                prefix="$"
              />
              <p className="text-sm" style={{ color: "var(--color-text-secondary)" }}>
                Vs ops cash:{" "}
                <span className="font-semibold" style={{ color: Math.abs(toCents(drawerVariance)) > 0 ? "var(--bp-tone-warn-fg-muted)" : "var(--bp-tone-ok-fg)" }} data-testid="z-draft-variance">
                  {drawerVariance >= 0 ? "+" : ""}
                  {formatCurrency(drawerVariance)}
                </span>
              </p>
              {error && <p className="rounded-2xl px-4 py-3 text-sm" style={{ background: "var(--bp-tone-error-bg)", color: "var(--bp-tone-error-fg)" }}>{error}</p>}
              <button
                type="button"
                onClick={recordDraft}
                disabled={recording || declaredCash === ""}
                data-testid="z-record-draft"
                className="touch-button bp-btn-brand w-full rounded-2xl px-4 py-3 text-sm font-semibold disabled:opacity-50"
              >
                {recording ? "Recording…" : "Record Z draft"}
              </button>
            </div>
          )}

          {/* RECONCILIATION */}
          {draftOps.length > 0 && (
            <div className="space-y-3" data-testid="z-reconciliation">
              <p className="text-sm font-semibold">
                {draftOps.length} draft{draftOps.length > 1 ? "s" : ""} awaiting reconciliation
                {!isOnline && " — reconnect to reconcile"}
              </p>
              {isOnline && zFetchError && <p className="rounded-2xl px-4 py-3 text-sm bp-tone-warn">{zFetchError}</p>}
              {recon && (
                <>
                  <div className="overflow-hidden rounded-2xl border" style={{ borderColor: "var(--bp-panel-line)" }}>
                    <table className="w-full">
                      <thead className="border-b" style={{ background: "var(--bp-panel-muted)", borderColor: "var(--bp-panel-line)" }}>
                        <tr>
                          <th className="px-3 py-2 text-left text-xs font-semibold">Z line</th>
                          <th className="px-3 py-2 text-right text-xs font-semibold">Register</th>
                          <th className="px-3 py-2 text-right text-xs font-semibold">Server Z</th>
                          <th className="px-3 py-2 text-right text-xs font-semibold">Diff</th>
                        </tr>
                      </thead>
                      <tbody>
                        {recon.rows.map((r) => (
                          <tr
                            key={r.label}
                            data-testid="z-recon-row"
                            data-blocking={r.blocking ? "true" : "false"}
                            className={`border-b text-sm ${r.blocking ? "bp-tone-error-row" : ""}`} style={{ borderColor: "var(--bp-line-faint)" }}
                          >
                            <td className="px-3 py-2 font-medium">{r.label}</td>
                            <td className="px-3 py-2 text-right">{r.projected === null ? "—" : formatCurrency(r.projected)}</td>
                            <td className="px-3 py-2 text-right">{r.server === null ? "—" : formatCurrency(r.server)}</td>
                            <td className="px-3 py-2 text-right" style={r.blocking ? { fontWeight: 700, color: "var(--bp-tone-error-fg)" } : { color: "var(--color-text-secondary)" }}>
                              {r.diff >= 0 ? "+" : ""}
                              {formatCurrency(r.diff)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  {blocked && (
                    <div className="rounded-2xl border-2 bp-tone-warn px-4 py-3" style={{ borderColor: "var(--bp-tone-warn-border)" }} data-testid="z-recon-blocking">
                      <p className="text-sm font-bold">
                        Server close BLOCKED — {blockingRows.length} variance row{blockingRows.length > 1 ? "s" : ""} beyond tolerance (
                        {formatCurrency(Z_RECON_TOLERANCE)}). Resolve below.
                      </p>
                      <ul className="mt-1 list-disc pl-5 text-xs">
                        {blockingRows.map((r) => (
                          <li key={r.label}>{r.label}: register {r.projected?.toFixed(2) ?? "—"} vs Z {r.server?.toFixed(2) ?? "—"}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={rebaseline}
                      disabled={!serverZ}
                      data-testid="z-rebaseline"
                      className="touch-button bp-btn-neutral flex-1 rounded-2xl px-3 py-2 text-sm font-semibold disabled:opacity-50"
                    >
                      Adopt server Z as baseline
                    </button>
                  </div>
                  {blocked && (
                    <textarea
                      value={varianceNote}
                      onChange={(e) => setVarianceNote(e.target.value)}
                      placeholder="Explain the variance to proceed (required to close over a blocking row)…"
                      data-testid="z-variance-note"
                      className="min-h-20 w-full rounded-2xl border px-3 py-2 text-sm" style={{ borderColor: "var(--bp-panel-line)", background: "var(--color-background-card)", color: "var(--color-text-primary)" }}
                    />
                  )}
                  <button
                    type="button"
                    onClick={closeDayOnServer}
                    disabled={closing || (blocked && !canProceedPastBlocking)}
                    data-testid="z-close-day"
                    className="touch-button bp-btn-brand w-full rounded-2xl px-4 py-3 text-sm font-semibold disabled:opacity-50"
                  >
                    {closing ? "Closing…" : blocked ? "Resolve & close day on server" : "Close day on server"}
                  </button>
                  {error && <p className="rounded-2xl px-4 py-3 text-sm" style={{ background: "var(--bp-tone-error-bg)", color: "var(--bp-tone-error-fg)" }}>{error}</p>}
                </>
              )}
            </div>
          )}
        </div>

        <div className="flex gap-3 border-t px-6 py-4" style={{ borderColor: "var(--bp-panel-line)", background: "var(--bp-panel-muted)" }}>
          <button
            type="button"
            onClick={onCancel}
            data-testid="z-draft-close"
            className="touch-button bp-btn-neutral flex-1 rounded-2xl px-4 py-3 text-sm font-semibold"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
