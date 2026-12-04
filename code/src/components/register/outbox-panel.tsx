"use client";

/**
 * WEB-9 (t_02cbceea): the register's outbox status — the operator-visible
 * half of the offline contract (ADR-0002: queue entries are "device-bound,
 * operator-visible in the queue UI"; poison letters are held + visible,
 * never silently dropped).
 *
 * Collapsed: one slim strip — queue depth, held count, reconcile activity.
 * Expanded (details/summary): every pending entry with capture time, total,
 * idempotency key, per-tender slip refs (card `terminal_ref` metadata), the
 * running attempt count and the last server refusal verbatim, plus the
 * operator's sync-now (the explicit trigger that also retries held entries).
 *
 * Plain elements + existing utility classes only: this strip lives inside the
 * WEB-5-locked sell geometry and must not drag Astryx button floors into a
 * 40px row (house rule: register buttons import via Bp* — raw elements are
 * the established pattern in this tree's chrome).
 */

import { useMemo } from "react";
import { useOutbox } from "@/lib/offline/use-outbox";
import { formatCurrency } from "@/lib/format";
import type { PendingTransaction } from "@/lib/offline/idb-store";
import { opAmount, opTypeOf, OP_LABELS } from "@/lib/offline/op-log";

/**
 * OFF-1 (t_876665e6): the queue is mixed-type now (ADR-0003: one queue, one
 * truth — the panel shows ALL pending ops with type, amount-if-any, and age).
 * Amount-if-any: approvals carry no money and render "—", never a fabricated 0.
 */
function entryTotals(entry: PendingTransaction): string {
  const n = opAmount(entry);
  return Number.isFinite(n) ? formatCurrency(n as number) : "—";
}

function entryAge(iso: string, now = Date.now()): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return "age?";
  const s = Math.max(0, Math.round((now - ts) / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h}h`;
  return `${Math.round(h / 24)}d`;
}

function entryOpLabel(entry: PendingTransaction): string {
  const t = opTypeOf(entry);
  return t === null ? `${OP_LABELS.unknown} (${String(entry.opType)})` : OP_LABELS[t];
}

function entryOpTypeAttr(entry: PendingTransaction): string {
  const t = opTypeOf(entry);
  return t === null ? "unknown" : t;
}

function entrySlipRefs(entry: PendingTransaction): string[] {
  const refs: string[] = [];
    for (const t of (entry.tenders as Array<{ metadata?: Record<string, string> }> | undefined) ?? []) {
    const ref = t?.metadata?.terminal_ref;
    if (ref) refs.push(ref);
  }
  return refs;
}

export function OutboxPanel() {
  const { entries, lastResult, reconciling, syncNow } = useOutbox();

  const pending = entries.filter((e) => !e.held).length;
  const held = entries.filter((e) => e.held).length;
  const quiet = pending === 0 && held === 0 && !reconciling && !lastResult;

  const stateTone = held > 0
    ? { border: "border-amber-300 bg-amber-50 text-amber-900", dot: "bg-amber-500" }
    : pending > 0 || reconciling
      ? { border: "border-blue-300 bg-blue-50 text-blue-900", dot: "bg-blue-500" }
      : { border: "border-emerald-200 bg-emerald-50/60 text-emerald-800", dot: "bg-emerald-500" };

  const confirmedNote = useMemo(() => {
    if (!lastResult) return null;
    const parts: string[] = [];
    if (lastResult.committed > 0) parts.push(`${lastResult.committed} committed`);
    if (lastResult.resolved > 0) parts.push(`${lastResult.resolved} confirmed${lastResult.committed > 0 ? " (already in the books)" : ""}`);
    if (lastResult.held > 0) parts.push(`${lastResult.held} held — see below`);
    if (lastResult.failed > 0) parts.push(`${lastResult.failed} failed — will retry`);
    return parts.length > 0 ? parts.join(" · ") : null;
  }, [lastResult]);

  return (
    <details
      data-testid="outbox-panel"
      data-pending={pending}
      data-held={held}
      className={`rounded-xl border px-4 py-1 ${stateTone.border}`}
    >
      <summary className="flex min-h-[40px] cursor-pointer list-none items-center gap-2 py-1 text-sm font-semibold outline-none focus-visible:ring-2 focus-visible:ring-current">
        <span className={`relative flex h-2.5 w-2.5 shrink-0`}>
          {reconciling ? (
            <span className={`absolute inline-flex h-full w-full animate-ping rounded-full ${stateTone.dot} opacity-60`} />
          ) : null}
          <span className={`relative inline-flex h-2.5 w-2.5 rounded-full ${held > 0 ? "bg-amber-500" : pending > 0 ? "bg-blue-500" : "bg-emerald-500"}`} />
        </span>
        <span data-testid="outbox-strip">
          {reconciling
            ? "Syncing queued sales…"
            : held > 0
              ? `${held} queued sale${held === 1 ? "" : "s"} NEED ATTENTION${pending > 0 ? ` · ${pending} more queued` : ""}`
              : pending > 0
                ? `${pending} queued sale${pending === 1 ? "" : "s"} — replays automatically`
                : "Offline queue ready — nothing pending"}
        </span>
        {confirmedNote ? <span className="text-xs font-medium opacity-80" data-testid="outbox-confirmed">{confirmedNote}</span> : null}
        {!quiet ? <span className="ml-auto text-xs font-medium opacity-60">details</span> : null}
      </summary>

      <div className="flex flex-col gap-2 pb-2 pt-1">
        {entries.length === 0 ? (
          <p className="text-xs opacity-70">
            No queued sales. Offline commits land here and replay FIFO through the
            checkout path under their own idempotency key — once each, never a
            double charge.
          </p>
        ) : (
          entries.map((e) => (
            <div
              key={e.id}
              data-testid="outbox-entry"
              data-held={e.held ? "true" : "false"}
              className="rounded-lg border border-current/20 bg-white/70 px-3 py-2 text-xs"
            >
              <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 font-semibold">
                <span>{new Date(e.timestamp).toLocaleTimeString()}</span>
                <span
                  data-testid="outbox-entry-type"
                  data-op-type={entryOpTypeAttr(e)}
                  className="rounded bg-black/10 px-1.5 py-0.5 text-[10px] font-black uppercase tracking-wide"
                >
                  {entryOpLabel(e)}
                </span>
                <span data-testid="outbox-entry-age" className="font-normal opacity-60">{entryAge(e.timestamp)} old</span>
                <span>{entryTotals(e)}</span>
                <span className="opacity-70">#{e.id.slice(-6)}</span>
                {e.idempotencyKey ? <span className="opacity-60">key {e.idempotencyKey.slice(-12)}</span> : null}
                {e.held ? (
                  <span className="rounded bg-amber-200 px-1.5 py-0.5 font-bold text-amber-900" data-testid="outbox-held-badge">
                    HELD — needs attention
                  </span>
                ) : (
                  <span className="opacity-60">attempt {e.attempts + 1}</span>
                )}
              </div>
              {entrySlipRefs(e).length > 0 ? (
                <div className="mt-0.5 opacity-80">slip ref: {entrySlipRefs(e).join(", ")}</div>
              ) : null}
              {e.employeeName ? <div className="opacity-60">cashier {e.employeeName}</div> : null}
              {e.lastError ? (
                <div className="mt-0.5 font-medium text-red-700" data-testid="outbox-entry-error">
                  {e.held ? "held: " : "last error: "}{e.lastError}
                </div>
              ) : null}
            </div>
          ))
        )}

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={syncNow}
            disabled={reconciling}
            data-testid="outbox-sync-now"
            className="min-h-[44px] rounded-lg border border-current/30 bg-white px-3 py-1.5 text-xs font-black shadow-sm transition-colors hover:bg-black/5 disabled:opacity-40"
          >
            {reconciling ? "Syncing…" : "Sync now"}
          </button>
          <span className="text-xs opacity-60">
            Reconnect and tab focus also sync. Held sales retry on those — or release them here once the cause is fixed.
          </span>
        </div>
      </div>
    </details>
  );
}
