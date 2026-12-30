"use client";

/**
 * Cash drawer desk: starting cash, cash in/out, closing count and cashier
 * switching on the live register.
 *
 * Cashiers share the drawer. It stays open when they swap, and the count at
 * the end covers everyone who used it (see @/lib/register/shared-drawer).
 *
 * With no drawer open this covers the register and asks for the starting cash.
 * With one open it renders nothing until the cashier menu asks for something:
 * the menu lives in the shell header, so it hands over with a window event,
 * the same way ManagerMenu does.
 */

import { useCallback, useEffect, useState, useTransition } from "react";
import { useFormStatus } from "react-dom";
import { openShiftAction, switchCashierAction } from "@/app/register/actions";
import {
  closeShiftEnhancedAction,
  getDrawerSummaryAction,
  joinDrawerAction,
  payInOutAction,
  type CloseShiftResult,
  type DrawerSummary,
} from "@/app/register/shift-actions";
import type { ApprovalRequest } from "@/app/register/approval-action";
import { DRAWER_FORGOTTEN_HOURS, type OpenDrawer } from "@/lib/register/shared-drawer";
import { useOnlineStatus } from "@/lib/offline/use-online-status";
import { getPendingTransactions } from "@/lib/offline/idb-store";
import { opTypeOf } from "@/lib/offline/op-log";
import { formatCurrency } from "@/lib/format";
import { formatDateTime } from "@/lib/utils/date";
import { ApprovalModal } from "./approval-modal";
import { NumpadInput } from "./numpad-input";
import { OfflineSurfaceGate } from "./offline-surface-gate";
import { PAY_LABELS, PayInOutModal, type PayDirection } from "./pay-in-out-modal";
import { ShiftCloseModal } from "./shift-close-modal";

export const DRAWER_EVENT = "bupos:cash-drawer";
export type DrawerRequest = PayDirection | "close" | "switch";

export function requestDrawer(detail: DrawerRequest) {
  window.dispatchEvent(new CustomEvent<DrawerRequest>(DRAWER_EVENT, { detail }));
}

const FORGOTTEN_AFTER_MS = DRAWER_FORGOTTEN_HOURS * 60 * 60 * 1000;

const CONNECTION_ERROR = "Could not reach the server. Check the connection and try again.";

const PRIMARY =
  "touch-button w-full rounded-xl bg-teal-700 px-4 text-base font-semibold text-white hover:bg-teal-800 disabled:cursor-not-allowed disabled:opacity-40";
const QUIET =
  "touch-button w-full rounded-xl bg-zinc-100 px-4 text-sm font-semibold text-zinc-700 hover:bg-zinc-200 disabled:cursor-not-allowed disabled:opacity-40";

/** The drawer that signing in just closed without a count. */
export interface AutoClosedDrawer {
  openedAt: string;
  expectedCash: number;
  locationName: string | null;
}

interface Props {
  employeeId: string;
  employeeName: string;
  organizationId: string;
  locationId: string;
  canCloseWithoutCount: boolean;
  activeShift: { id: string; openedAt: string; openingFloat: number } | null;
  /** Drawers left open at this store. Only loaded when none is active here. */
  availableDrawers: OpenDrawer[];
  autoClosed?: AutoClosedDrawer | null;
  timeZone: string;
  error?: string;
}

interface PendingPay {
  direction: PayDirection;
  amount: number;
  reason: string;
  note: string;
}

type View =
  | { kind: "idle" }
  | { kind: "pay"; direction: PayDirection; error?: string }
  | { kind: "approve"; pay: PendingPay; threshold: number }
  | { kind: "loading" }
  | { kind: "count"; summary: DrawerSummary; error?: string }
  | { kind: "closed"; result: CloseShiftResult }
  | { kind: "message"; tone: "ok" | "error"; text: string };

export function CashDrawerDesk({
  employeeId,
  employeeName,
  organizationId,
  locationId,
  canCloseWithoutCount,
  activeShift,
  availableDrawers,
  autoClosed,
  timeZone,
  error,
}: Props) {
  const { isOnline } = useOnlineStatus();
  const [view, setView] = useState<View>({ kind: "idle" });
  const [closing, setClosing] = useState(false);
  const [closedNoteRead, setClosedNoteRead] = useState(false);
  const [, startSwitch] = useTransition();
  const hasShift = activeShift !== null;
  const dismiss = useCallback(() => setView({ kind: "idle" }), []);

  const startClose = useCallback(async () => {
    setView({ kind: "loading" });
    try {
      // Sales rung up offline are in the drawer but not in the expected cash,
      // and they can only be sent while this drawer is open.
      const waiting = (await getPendingTransactions().catch(() => [])).filter(
        (op) => opTypeOf(op) !== "z_close_draft",
      );
      if (waiting.length > 0) {
        setView({
          kind: "message",
          tone: "error",
          text: `${waiting.length} offline ${waiting.length === 1 ? "entry hasn't" : "entries haven't"} been sent yet. Wait for ${waiting.length === 1 ? "it" : "them"} to sync, then close the drawer.`,
        });
        return;
      }
      const { summary, error: failed } = await getDrawerSummaryAction();
      setView(
        summary
          ? { kind: "count", summary }
          : { kind: "message", tone: "error", text: failed ?? "Could not load the drawer." },
      );
    } catch {
      setView({ kind: "message", tone: "error", text: CONNECTION_ERROR });
    }
  }, []);

  const switchCashier = useCallback(() => {
    startSwitch(async () => {
      await switchCashierAction();
    });
  }, []);

  useEffect(() => {
    const onRequest = (e: Event) => {
      const request = (e as CustomEvent<DrawerRequest>).detail;
      if (!isOnline) {
        setView({ kind: "message", tone: "error", text: "This needs a connection. Try again when the register is back online." });
      } else if (request === "switch") {
        switchCashier();
      } else if (hasShift) {
        if (request === "close") void startClose();
        else setView({ kind: "pay", direction: request });
      }
    };
    window.addEventListener(DRAWER_EVENT, onRequest);
    return () => window.removeEventListener(DRAWER_EVENT, onRequest);
  }, [hasShift, isOnline, startClose, switchCashier]);

  async function recordPay(pay: PendingPay, approvalId?: string) {
    const label = PAY_LABELS[pay.direction];
    try {
      const result = await payInOutAction({ ...pay, approvalId });
      if (result.success) {
        setView({ kind: "message", tone: "ok", text: `${label} recorded: ${formatCurrency(pay.amount)}` });
      } else if (result.approvalThreshold !== undefined && !approvalId) {
        setView({ kind: "approve", pay, threshold: result.approvalThreshold });
      } else {
        setView({ kind: "pay", direction: pay.direction, error: result.error ?? "Could not record it." });
      }
    } catch {
      // The reply was lost, so it may or may not have been saved.
      setView({
        kind: "message",
        tone: "error",
        text: `The connection dropped, so ${label.toLowerCase()} of ${formatCurrency(pay.amount)} may already be recorded. Check with a manager before entering it again.`,
      });
    }
  }

  async function close(summary: DrawerSummary, declaredCash: number, note: string, blindClose: boolean) {
    setClosing(true);
    try {
      const result = await closeShiftEnhancedAction({ declaredCash, expectedCash: summary.expectedCash, note, blindClose });
      setView(
        result.success
          ? { kind: "closed", result }
          : { kind: "message", tone: "error", text: result.error ?? "Could not close the drawer." },
      );
    } catch {
      setView({ kind: "message", tone: "error", text: CONNECTION_ERROR });
    } finally {
      setClosing(false);
    }
  }

  const closedNote = autoClosed ? autoClosedText(autoClosed, timeZone) : null;

  if (view.kind === "closed") {
    return <ClosedSummary result={view.result} onNext={dismiss} onSwitch={switchCashier} />;
  }

  if (!activeShift) {
    return (
      <StartDrawer
        employeeName={employeeName}
        drawers={availableDrawers}
        closedNote={closedNote}
        timeZone={timeZone}
        error={view.kind === "message" && view.tone === "error" ? view.text : error}
        onError={(text) => setView({ kind: "message", tone: "error", text })}
        onSwitch={switchCashier}
      />
    );
  }

  return (
    <>
      {view.kind === "idle" && closedNote && !closedNoteRead && (
        <Notice tone="info" text={closedNote} onDismiss={() => setClosedNoteRead(true)} />
      )}

      {view.kind === "idle" && <ForgottenDrawer key={activeShift.id} openedAt={activeShift.openedAt} timeZone={timeZone} onClose={startClose} />}

      {view.kind === "loading" && (
        <Overlay label="Close drawer">
          <p role="status" className="text-center text-base">Adding up the drawer…</p>
        </Overlay>
      )}

      {view.kind === "message" && (
        <Notice tone={view.tone} text={view.text} onDismiss={dismiss} />
      )}

      {view.kind === "pay" && (
        <PayInOutModal
          direction={view.direction}
          error={view.error}
          onConfirm={(amount, reason, note) => recordPay({ direction: view.direction, amount, reason, note })}
          onCancel={dismiss}
        />
      )}

      {view.kind === "approve" && (
        <ApprovalModal
          request={{
            actionType: "cash_payout",
            triggerAmount: view.pay.amount,
            thresholdAmount: view.threshold,
            cashierEmployeeId: employeeId,
            locationId,
            organizationId,
            details: `${view.pay.direction}: ${view.pay.reason}`,
          } satisfies ApprovalRequest}
          onApproved={(approval) => {
            const { pay } = view;
            setView({ kind: "loading" });
            void recordPay(pay, approval.exceptionId);
          }}
          onDenied={dismiss}
        />
      )}

      {view.kind === "count" && (
        <ShiftCloseModal
          expectedCash={view.summary.expectedCash}
          openingFloat={view.summary.openingFloat}
          shiftOpenedAt={activeShift.openedAt}
          cashierName={employeeName}
          transactionCount={view.summary.salesCount}
          salesTotal={view.summary.salesTotal}
          tenderBreakdown={view.summary.tenderBreakdown}
          registerPayments={view.summary.registerPayments}
          cardTotal={view.summary.cardTotal}
          allowBlindClose={canCloseWithoutCount}
          onConfirm={(declared, note, blind) => void close(view.summary, declared, note, blind)}
          onCancel={dismiss}
          processing={closing}
        />
      )}
    </>
  );
}

function Overlay({ label, testId, children }: { label: string; testId?: string; children: React.ReactNode }) {
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={label}
      data-testid={testId}
      className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/50 p-4 sm:items-center"
    >
      <div className="w-full max-w-md rounded-2xl bg-white p-6 text-zinc-900 shadow-2xl">{children}</div>
    </div>
  );
}

function autoClosedText(drawer: AutoClosedDrawer, timeZone: string): string {
  const opened = new Intl.DateTimeFormat("en-US", {
    timeZone, month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
  }).format(new Date(drawer.openedAt));
  const place = drawer.locationName ? ` at ${drawer.locationName}` : "";
  return `Your drawer from ${opened}${place} was still open, so it was closed without a count. It should have ${formatCurrency(drawer.expectedCash)} in it.`;
}

function StartDrawer({
  employeeName,
  drawers,
  closedNote,
  timeZone,
  error,
  onError,
  onSwitch,
}: {
  employeeName: string;
  drawers: OpenDrawer[];
  closedNote: string | null;
  timeZone: string;
  error?: string;
  onError: (text: string) => void;
  onSwitch: () => void;
}) {
  const [amount, setAmount] = useState("");
  const [joining, setJoining] = useState(false);
  // A drawer left open on this very register has to be used or closed first.
  const mustJoin = drawers.some((d) => d.onThisRegister);

  async function join(shiftId: string) {
    setJoining(true);
    try {
      const result = await joinDrawerAction(shiftId);
      if (!result.success) onError(result.error ?? "Could not use that drawer.");
    } catch {
      onError(CONNECTION_ERROR);
    } finally {
      setJoining(false);
    }
  }

  return (
    <Overlay label="Open the cash drawer" testId="start-drawer">
      <h2 className="text-xl font-bold">Open the cash drawer</h2>
      <p className="mt-1 text-sm text-zinc-600">
        {mustJoin
          ? "This register has a drawer that was left open."
          : `${employeeName}, count the cash in the drawer before the first sale.`}
      </p>

      {closedNote && (
        <p role="status" data-testid="auto-closed-note" className="mt-4 rounded-xl bg-amber-50 px-4 py-3 text-sm font-medium text-amber-900">
          {closedNote}
        </p>
      )}

      {error && (
        <p role="alert" className="mt-4 rounded-xl bg-red-50 px-4 py-3 text-sm font-medium text-red-700">
          {error}
        </p>
      )}

      <div className="mt-4 grid gap-4">
        <OfflineSurfaceGate surface="session_open">
          {!mustJoin && (
            <form action={openShiftAction} className="grid gap-3">
              <input type="hidden" name="openingFloat" value={amount} />
              <div className="grid gap-1">
                <span className="text-sm font-medium text-zinc-600">Starting cash</span>
                <div data-testid="starting-cash">
                  <NumpadInput value={amount} onChange={setAmount} label="Starting cash" prefix="$" />
                </div>
              </div>
              <OpenButton amount={amount} disabled={joining} />
            </form>
          )}

          {drawers.length > 0 && (
            <div className="grid gap-2">
              {!mustJoin && <p className="text-sm font-medium text-zinc-600">Or use a drawer that is still open</p>}
              {drawers.map((d) => (
                <button
                  key={d.shiftId}
                  type="button"
                  disabled={joining}
                  data-testid="join-drawer"
                  onClick={() => void join(d.shiftId)}
                  className="touch-button w-full rounded-xl border border-zinc-300 bg-white px-4 py-3 text-left hover:border-teal-600 disabled:opacity-40"
                >
                  <span className="block text-base font-semibold">
                    {d.employeeName ? `Continue ${d.employeeName}'s drawer` : "Continue this drawer"}
                  </span>
                  <span className="block text-sm text-zinc-600">
                    Opened {formatDateTime(d.openedAt, timeZone)} with {formatCurrency(d.openingFloat)}
                  </span>
                </button>
              ))}
            </div>
          )}
        </OfflineSurfaceGate>

        <button type="button" className={QUIET} onClick={onSwitch} data-testid="start-drawer-switch">
          Not {employeeName}? Switch cashier
        </button>
      </div>
    </Overlay>
  );
}

function OpenButton({ amount, disabled }: { amount: string; disabled: boolean }) {
  const { pending } = useFormStatus();
  const parsed = Number(amount);
  const ready = amount.trim() !== "" && Number.isFinite(parsed) && parsed >= 0;
  return (
    <button type="submit" disabled={!ready || pending || disabled} className={PRIMARY} data-testid="open-drawer">
      {pending ? "Opening…" : ready ? `Open drawer with ${formatCurrency(parsed)}` : "Open drawer"}
    </button>
  );
}

function ClosedSummary({
  result,
  onNext,
  onSwitch,
}: {
  result: CloseShiftResult;
  onNext: () => void;
  onSwitch: () => void;
}) {
  const variance = result.variance ?? 0;
  const verdict =
    variance === 0 ? "The drawer matches." : `${formatCurrency(Math.abs(variance))} ${variance > 0 ? "over" : "short"}`;
  return (
    <Overlay label="Drawer closed" testId="drawer-closed">
      <h2 className="text-xl font-bold">Drawer closed</h2>
      <p
        data-testid="drawer-verdict"
        className={`mt-3 rounded-xl px-4 py-3 text-lg font-bold ${variance === 0 ? "bg-emerald-50 text-emerald-700" : "bg-amber-50 text-amber-800"}`}
      >
        {verdict}
      </p>
      <dl className="mt-4 grid gap-2 text-base">
        <div className="flex justify-between">
          <dt className="text-zinc-600">Counted</dt>
          <dd className="font-semibold">{formatCurrency(result.declaredCash ?? 0)}</dd>
        </div>
        <div className="flex justify-between">
          <dt className="text-zinc-600">Expected</dt>
          <dd className="font-semibold">{formatCurrency(result.expectedCash ?? 0)}</dd>
        </div>
      </dl>
      <div className="mt-5 grid gap-2">
        <button type="button" className={PRIMARY} onClick={onSwitch} data-testid="closed-sign-out">
          Sign out
        </button>
        <button type="button" className={QUIET} onClick={onNext} data-testid="closed-next">
          Open a new drawer
        </button>
      </div>
    </Overlay>
  );
}

function Notice({ tone, text, onDismiss }: { tone: "ok" | "info" | "error"; text: string; onDismiss: () => void }) {
  // A confirmation clears itself; a problem stays until it is read.
  useEffect(() => {
    if (tone !== "ok") return;
    const t = setTimeout(onDismiss, 5000);
    return () => clearTimeout(t);
  }, [tone, onDismiss]);
  return (
    <div
      role={tone === "error" ? "alert" : "status"}
      data-testid="drawer-notice"
      className={`fixed inset-x-4 bottom-6 z-50 mx-auto flex max-w-lg items-center gap-3 rounded-2xl px-5 py-3 text-sm font-semibold text-white shadow-lg ${{ ok: "bg-emerald-700", info: "bg-amber-800", error: "bg-red-700" }[tone]}`}
    >
      <span className="flex-1">{text}</span>
      <button type="button" onClick={onDismiss} className="min-h-11 px-2 underline">
        Dismiss
      </button>
    </div>
  );
}

function ForgottenDrawer({ openedAt, timeZone, onClose }: { openedAt: string; timeZone: string; onClose: () => void }) {
  // Decided after mount, because the server and browser clocks can disagree.
  const [show, setShow] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setShow(Date.now() - new Date(openedAt).getTime() > FORGOTTEN_AFTER_MS), 0);
    return () => clearTimeout(t);
  }, [openedAt]);
  if (!show) return null;
  return (
    <Overlay label="This drawer was not closed" testId="forgotten-drawer">
      <h2 className="text-xl font-bold">This drawer was not closed</h2>
      <p className="mt-2 text-sm text-zinc-600">
        It has been open since {formatDateTime(openedAt, timeZone)}. Count and close it, then start a new one, so
        today&apos;s cash is counted on its own.
      </p>
      <div className="mt-5 grid gap-2">
        <button type="button" className={PRIMARY} onClick={onClose}>
          Count and close it
        </button>
        <button type="button" className={QUIET} onClick={() => setShow(false)}>
          Keep using it
        </button>
      </div>
    </Overlay>
  );
}
