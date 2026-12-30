"use client";

/** Open special orders: where each one is, what is owed, and picking it up. */
import { useCallback, useEffect, useState } from "react";
import {
  advanceSpecialOrderAction,
  cancelSpecialOrderAction,
  listSpecialOrdersAction,
  pickUpSpecialOrderAction,
} from "@/app/register/special-order-action";
import type { ApprovalRequest } from "@/app/register/approval-action";
import { formatCurrency } from "@/lib/format";
import { variantLabel } from "@/lib/inventory/variant-label";
import { DEGRADATION_MATRIX } from "@/lib/offline/degradation-matrix";
import type { PaymentReceipt } from "@/lib/receipt/printable-receipt";
import type { RegisterPaymentTender } from "@/lib/register/register-payments";
import type { SpecialOrderStatus, SpecialOrderSummary } from "@/lib/register/special-order-service";
import { ApprovalModal } from "./approval-modal";
import { PaymentSlip, PickupReceipt, paymentReceipt, type SlipSetup } from "./payment-slip";
import { TenderChoice } from "./tender-choice";

import "./register-form.css";
import { useStoreTime } from "@/components/system/store-time-zone";
import { formatDay } from "@/lib/utils/store-time";

const STATUS: Record<SpecialOrderStatus, string> = {
  requested: "Not ordered yet",
  ordered: "Ordered from vendor",
  received: "Arrived, tell the customer",
  ready: "Ready for pickup",
  fulfilled: "Picked up",
  cancelled: "Cancelled",
};

const LONG_DAY: Intl.DateTimeFormatOptions = { month: "long", day: "numeric" };
type OrderItem = SpecialOrderSummary["items"][number];
const itemName = (i: OrderItem) => [i.name, variantLabel(i.name, i.variant)].filter(Boolean).join(", ");
const itemText = (i: OrderItem) => `${i.quantity} x ${itemName(i)}`;

/** What just happened, with whatever there is to print and whether cash moved. */
export interface SpecialOrderDone {
  note: string;
  cash?: boolean;
  receipt?: PaymentReceipt;
  /** Set after a pickup, which is a normal sale with a sale receipt. */
  transactionId?: string;
}

export interface SpecialOrdersProps {
  /** Shown first, after a new order was saved. */
  justDone?: SpecialOrderDone;
  slipSetup: SlipSetup;
  isOnline: boolean;
  approval: { cashierEmployeeId: string; locationId: string; organizationId: string };
  onNew: () => void;
  onClose: () => void;
}

export function SpecialOrders({ justDone, slipSetup, isOnline, approval, onNew, onClose }: SpecialOrdersProps) {
  const time = useStoreTime();
  const day = (value: string | null) => (value ? time.date(value, LONG_DAY) : "");
  const [orders, setOrders] = useState<SpecialOrderSummary[] | null>(null);
  const [pickedId, setPickedId] = useState<string | null>(null);
  const [tender, setTender] = useState<RegisterPaymentTender>("cash");
  const [slip, setSlip] = useState("");
  const [cashGiven, setCashGiven] = useState("");
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [approvalRequest, setApprovalRequest] = useState<ApprovalRequest | null>(null);
  const [done, setDone] = useState<SpecialOrderDone | null>(justDone ?? null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const result = await listSpecialOrdersAction();
      if (result.ok) setOrders(result.orders);
      else setError(result.error);
    } catch {
      setError("Could not load the special orders. Check the connection and try again.");
    }
  }, []);
  useEffect(() => {
    if (isOnline) void load();
  }, [isOnline, load]);

  const order = orders?.find((o) => o.id === pickedId) ?? orders?.[0];
  const pick = (id: string) => {
    setPickedId(id);
    setTender("cash");
    setSlip("");
    setCashGiven("");
    setConfirmCancel(false);
    setError(null);
  };

  const act = async <T extends object>(
    work: () => Promise<({ ok: true } & T) | { ok: false; error: string }>,
    after: (result: T) => SpecialOrderDone,
  ) => {
    setBusy(true);
    setError(null);
    setDone(null);
    slipSetup.printer.clearNotice();
    try {
      const result = await work();
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setDone(after(result));
      setConfirmCancel(false);
      setCashGiven("");
      await load();
    } catch {
      setError("The register could not reach the store. Check the connection and press the button again. It will not count the money twice.");
    } finally {
      setBusy(false);
    }
  };

  const cancel = async (approvalId?: string) => {
    if (!order) return;
    const back = order.payments.map((p) => `${formatCurrency(p.amount)} ${p.tenderType === "cash" ? "in cash" : "on the card terminal"}`).join(" and ");
    await act(() => cancelSpecialOrderAction({ orderId: order.id, approvalId }), () => ({
      note: back ? `Order cancelled. Give back ${back}.` : "Order cancelled.",
      ...(order.payments.length > 0 && {
        cash: cashBack > 0,
        receipt: paymentReceipt(slipSetup, {
          title: "SPECIAL ORDER CANCELLED",
          customerName: order.customerName,
          details: order.items.map(itemText),
          rows: order.payments.map((p) => ({ label: `Deposit given back, ${p.tenderType}`, amount: -p.amount })),
        }),
      }),
    }));
  };
  const cashBack = order?.payments.filter((p) => p.tenderType === "cash").reduce((sum, p) => sum + p.amount, 0) ?? 0;

  const arrived = order?.status === "received" || order?.status === "ready";
  const change = order && tender === "cash" && Number(cashGiven) > order.balanceDue ? Number(cashGiven) - order.balanceDue : 0;
  const steps = order
    ? [
        { name: "Ordered from vendor", when: day(order.orderedAt), done: order.orderedAt !== null || arrived },
        { name: "Arrived in store", when: order.receivedAt ? day(order.receivedAt) : order.expectedAt ? `Expected ${formatDay(order.expectedAt, LONG_DAY)}` : "", done: arrived },
        { name: "Customer told", when: day(order.customerToldAt), done: order.status === "ready" },
        { name: "Picked up", when: "", done: false },
      ]
    : [];
  const next = steps.findIndex((s) => !s.done);

  return (
    <section className="rf" aria-label="Special orders" data-testid="special-orders">
      <div className="rf-main">
        <div className="rf-head">
          <h2>Special orders</h2>
          <div className="rf-pay" style={{ flexDirection: "row" }}>
            <button type="button" className="bp-btn bp-btn--primary" onClick={onNew} disabled={busy || !isOnline}>New special order</button>
            <button type="button" className="bp-btn" onClick={onClose} disabled={busy}>Close</button>
          </div>
        </div>
        {!isOnline && <p className="rf-offline" role="status">{DEGRADATION_MATRIX.special_orders.blockedReason}</p>}
        {done && (
          <div className="rf-done">
            <p role="status" data-testid="so-note"><strong>{done.note}</strong></p>
            {done.receipt && <PaymentSlip key={done.receipt.timestamp} setup={slipSetup} receipt={done.receipt} cash={done.cash === true} />}
            {done.transactionId && <PickupReceipt key={done.transactionId} setup={slipSetup} transactionId={done.transactionId} cash={done.cash} />}
          </div>
        )}
        {orders === null && !error && isOnline && <p className="rf-note">Loading…</p>}
        {orders?.length === 0 && <p className="rf-note">No open special orders.</p>}
        {orders && orders.length > 0 && (
          <ul className="rf-orders" aria-label="Open special orders">
            {orders.map((o) => (
              <li key={o.id}>
                <button type="button" aria-pressed={o.id === order?.id} onClick={() => pick(o.id)} disabled={busy} data-testid="special-order-row">
                  <span><strong>{o.customerName}</strong><br /><small>{o.customerPhone}</small></span>
                  <span>
                    {o.items[0] && `${o.items[0].quantity} × ${o.items[0].name}`}
                    <br /><small>{o.items.length > 1 ? `and ${o.items.length - 1} more` : o.items[0] && variantLabel(o.items[0].name, o.items[0].variant)}</small>
                  </span>
                  <span><span className="rf-badge" data-status={o.status}>{STATUS[o.status]}</span><br /><small>{o.neededBy ? `Needed by ${formatDay(o.neededBy, LONG_DAY)}` : `Taken ${day(o.createdAt)}`}</small></span>
                  <span><strong>{formatCurrency(o.balanceDue)}</strong><br /><small>still owed</small></span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      <aside className="rf-side" aria-label="Order details">
        {order && (
          <>
            <div>
              <h2>{order.customerName}</h2>
              <ul>{order.items.map((i, n) => <li key={n}>{i.quantity} × {itemName(i)}</li>)}</ul>
              {order.notes && <p className="rf-note">{order.notes}</p>}
            </div>
            <ol className="rf-steps" style={{ margin: 0, padding: 0, listStyle: "none" }}>
              {steps.map((s, i) => (
                <li key={s.name} data-done={s.done} data-next={i === next}><span>{s.name}</span><span>{s.when}</span></li>
              ))}
            </ol>
            <div className="rf-total">
              <div><span>Total with tax</span><span>{formatCurrency(order.total)}</span></div>
              {order.payments.map((p) => (
                <div key={p.id}><span>Deposit, {p.tenderType}, {day(p.createdAt)}</span><span>−{formatCurrency(p.amount)}</span></div>
              ))}
              <div><strong>Still owed</strong><strong className="rf-big" data-testid="so-owed">{formatCurrency(order.balanceDue)}</strong></div>
            </div>
          </>
        )}
        {error && <p className="rf-error" role="alert">{error}</p>}
        {order && !arrived && (
          <button type="button" className="bp-btn bp-btn--primary rf-main-action" disabled={busy || !isOnline} data-testid="so-arrived"
            onClick={() => act(() => advanceSpecialOrderAction(order.id, "received"), () => ({ note: "Marked as arrived. Tell the customer it is here." }))}>
            Mark as arrived
          </button>
        )}
        {order?.status === "received" && (
          <button type="button" className="bp-btn" disabled={busy || !isOnline} data-testid="so-told"
            onClick={() => act(() => advanceSpecialOrderAction(order.id, "ready"), () => ({ note: `${order.customerName} marked as told.` }))}>
            Mark customer as told
          </button>
        )}
        {order && arrived && (
          <div className="rf-pay">
            {order.balanceDue > 0 && (
              <TenderChoice label="Balance paid by" tender={tender} onTender={setTender} slip={slip} onSlip={setSlip} disabled={busy} />
            )}
            {order.balanceDue > 0 && tender === "cash" && (
              <label>
                Cash from the customer (optional)
                <input inputMode="decimal" value={cashGiven} placeholder={order.balanceDue.toFixed(2)} disabled={busy}
                  onChange={(e) => /^\d*\.?\d{0,2}$/.test(e.target.value) && setCashGiven(e.target.value)} />
              </label>
            )}
            {change > 0 && <p><strong>Change to give: {formatCurrency(change)}</strong></p>}
            <button type="button" className="bp-btn bp-btn--primary rf-main-action" disabled={busy || !isOnline} data-testid="so-pickup"
              onClick={() =>
                act(
                  () => pickUpSpecialOrderAction({ orderId: order.id, expectedBalance: order.balanceDue, tenderType: tender, cardReference: slip || undefined }),
                  ({ transactionId }) => ({
                    note: `Picked up by ${order.customerName}.${change > 0 ? ` Give ${formatCurrency(change)} change.` : ""}`,
                    transactionId,
                    cash: order.balanceDue > 0 && tender === "cash",
                  }),
                )}>
              {busy ? "Saving…" : order.balanceDue > 0 ? `Collect ${formatCurrency(order.balanceDue)} and hand over` : "Hand over"}
            </button>
          </div>
        )}
        {order && (confirmCancel ? (
          <div className="rf-pay" role="group" aria-label="Cancel this order">
            <p>{order.payments.length > 0 ? "Cancel this order and give the deposit back?" : "Cancel this order?"}</p>
            <button type="button" className="bp-btn" disabled={busy || !isOnline} data-testid="so-cancel-yes" onClick={() => cancel()}>
              Yes, cancel the order
            </button>
            {error?.startsWith("A manager must approve") && (
              <button type="button" className="bp-btn bp-btn--primary" disabled={busy}
                onClick={() => setApprovalRequest({ ...approval, actionType: "cash_payout", triggerAmount: cashBack, thresholdAmount: 0 })}>
                Ask a manager
              </button>
            )}
            <button type="button" className="bp-btn" disabled={busy} onClick={() => setConfirmCancel(false)}>Keep the order</button>
          </div>
        ) : (
          <button type="button" className="bp-btn" disabled={busy || !isOnline} data-testid="so-cancel" onClick={() => setConfirmCancel(true)}>
            Cancel order
          </button>
        ))}
      </aside>
      {approvalRequest && (
        <ApprovalModal
          request={approvalRequest}
          onDenied={() => setApprovalRequest(null)}
          onApproved={(result) => {
            setApprovalRequest(null);
            void cancel(result.exceptionId);
          }}
        />
      )}
    </section>
  );
}
