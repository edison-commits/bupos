"use client";

/**
 * Choosing who the sale is for, in the work area. Without a customer it is a
 * search with a new-customer form; with one it is their card: past purchases,
 * sizes, tax exemption, and taking them off the sale.
 *
 * Offline, anyone already on this register can be put on a sale. Everything
 * that has to be saved or fetched waits for the link and says so.
 */

import { useEffect, useMemo, useState, type FormEvent } from "react";

import {
  addCustomerAction,
  customerHistoryAction,
  setCustomerTaxExemptAction,
  type CustomerHistoryResult,
} from "@/app/register/customer-actions";
import type { Customer } from "@/lib/domain/types";
import { formatCurrency } from "@/lib/format";
import { OFFLINE_BLOCK_REASONS } from "@/lib/offline/degradation-matrix";
import { customerFromQuery, searchCustomers } from "@/lib/register/customer-search";

import { ApprovalModal } from "./approval-modal";
import { WorkPanel } from "./work-panel";
import { useStoreTime } from "@/components/system/store-time-zone";

const SHOWN = 50;
const CONNECTION_LOST = "The store server didn't answer. Check the connection and try again.";

interface CustomerPanelProps {
  customers: Customer[];
  /** Who is on the sale now. */
  attached: Customer | null;
  isOnline: boolean;
  /** Managers and owners waive tax themselves; a cashier needs a manager's PIN. */
  canWaiveTax: boolean;
  approvalContext: { cashierEmployeeId: string; locationId: string; organizationId: string };
  onAttach: (customer: Customer) => void;
  /** A customer was added or changed on the server. */
  onChanged: (customer: Customer) => void;
  onRemove: () => void;
  onBack: () => void;
}

export function CustomerPanel(props: CustomerPanelProps) {
  const { customers, attached, isOnline, onAttach, onChanged, onBack } = props;
  const [choosing, setChoosing] = useState(!attached);

  if (attached && !choosing) {
    return <CustomerCard {...props} customer={attached} onChooseOther={() => setChoosing(true)} />;
  }
  return (
    <CustomerFinder customers={customers} isOnline={isOnline} onSelect={onAttach} onAdded={onChanged} onBack={onBack} />
  );
}

/** Search for a customer, or add one. Works on its own, wherever one is needed. */
export function CustomerFinder({
  customers,
  isOnline,
  onSelect,
  onAdded,
  onBack,
}: {
  customers: Customer[];
  isOnline: boolean;
  /** Called with a found customer, and with a new one right after `onAdded`. */
  onSelect: (customer: Customer) => void;
  /** A new customer was saved: remember them so later searches find them. */
  onAdded: (customer: Customer) => void;
  onBack: () => void;
}) {
  const [adding, setAdding] = useState(false);
  const [query, setQuery] = useState("");

  if (adding) {
    return (
      <WorkPanel title="New customer" backLabel="Back to search" onBack={() => setAdding(false)} data-testid="customer-panel">
        <NewCustomerForm
          start={customerFromQuery(query)}
          isOnline={isOnline}
          onAdded={(customer) => {
            onAdded(customer);
            onSelect(customer);
          }}
        />
      </WorkPanel>
    );
  }

  return (
    <WorkPanel title="Choose a customer" onBack={onBack} data-testid="customer-panel">
      <CustomerSearch
        customers={customers}
        query={query}
        onQuery={setQuery}
        onPick={onSelect}
        onNew={() => setAdding(true)}
      />
      {!isOnline && <p className="bp-custnote">Showing the customers from the last sync.</p>}
    </WorkPanel>
  );
}

function CustomerSearch({
  customers,
  query,
  onQuery,
  onPick,
  onNew,
}: {
  customers: Customer[];
  query: string;
  onQuery: (query: string) => void;
  onPick: (customer: Customer) => void;
  onNew: () => void;
}) {
  const found = useMemo(() => searchCustomers(customers, query), [customers, query]);
  return (
    <>
      <div className="bp-itembar">
        <input
          autoFocus
          type="search"
          className="bp-input bp-custsearch"
          aria-label="Name, phone or email"
          placeholder="Name, phone or email"
          autoComplete="off"
          value={query}
          onChange={(e) => onQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && query.trim() && found.length === 1) onPick(found[0]);
          }}
          data-testid="customer-search"
        />
        <button type="button" className="bp-btn" onClick={onNew} data-testid="customer-new">
          New customer
        </button>
      </div>
      {found.length === 0 ? (
        <p className="bp-custnote" role="status">
          {query.trim() ? "Nobody matches. Check the spelling, or add a new customer." : "No customers yet."}
        </p>
      ) : (
        <ul className="bp-custlist" data-testid="customer-results">
          {found.slice(0, SHOWN).map((c) => (
            <li key={c.id}>
              <button type="button" className="bp-custrow" onClick={() => onPick(c)} data-testid="customer-result">
                <span className="bp-custrow__name">{fullName(c)}</span>
                <span className="bp-custrow__contact">{[c.phone, c.email].filter(Boolean).join(" · ")}</span>
                {c.taxExempt && <span className="bp-badge">Tax-exempt</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
      {found.length > SHOWN && (
        <p className="bp-custnote">
          Showing {SHOWN} of {found.length.toLocaleString()}. Type more to narrow it down.
        </p>
      )}
    </>
  );
}

function NewCustomerForm({
  start,
  isOnline,
  onAdded,
}: {
  start: { firstName: string; lastName: string; phone: string; email: string };
  isOnline: boolean;
  onAdded: (customer: Customer) => void;
}) {
  const [form, setForm] = useState(start);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(e: FormEvent) {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      const result = await addCustomerAction(form);
      if (result.ok) return onAdded(result.customer);
      setError(result.error);
    } catch {
      setError(CONNECTION_LOST);
    }
    setSaving(false);
  }

  const field = (key: keyof typeof form, label: string, type = "text") => (
    <label className="bp-field">
      <span>{label}</span>
      <input
        className="bp-input"
        type={type}
        autoComplete="off"
        autoFocus={key === "firstName"}
        value={form[key]}
        onChange={(e) => setForm({ ...form, [key]: e.target.value })}
        data-testid={`customer-${key}`}
      />
    </label>
  );

  return (
    <form className="bp-custform" onSubmit={save} noValidate>
      {field("firstName", "First name")}
      {field("lastName", "Last name")}
      {field("phone", "Phone (optional)", "tel")}
      {field("email", "Email (optional)", "email")}
      {!isOnline && <p className="bp-custnote" role="status">{OFFLINE_BLOCK_REASONS.customerEdits}</p>}
      {error && <p className="bp-custerror" role="alert">{error}</p>}
      <button
        type="submit"
        className="bp-btn bp-btn--primary"
        disabled={!isOnline || saving || !form.firstName.trim() || !form.lastName.trim()}
        data-testid="customer-save"
      >
        {saving ? "Saving" : "Save customer"}
      </button>
    </form>
  );
}

function CustomerCard({
  customer,
  isOnline,
  canWaiveTax,
  approvalContext,
  onChanged,
  onRemove,
  onBack,
  onChooseOther,
}: CustomerPanelProps & { customer: Customer; onChooseOther: () => void }) {
  return (
    <WorkPanel title={fullName(customer)} onBack={onBack} data-testid="customer-panel">
      <p className="bp-custfacts">
        {[
          customer.phone,
          customer.email,
          `${customer.loyaltyPoints.toLocaleString()} points`,
          `${formatCurrency(customer.storeCreditBalance)} store credit`,
        ].filter(Boolean).join(" · ")}
      </p>
      <div className="bp-itembar">
        <button type="button" className="bp-btn" onClick={onChooseOther} data-testid="customer-other">
          Choose someone else
        </button>
        <button type="button" className="bp-btn bp-btn--danger" onClick={onRemove} data-testid="customer-remove">
          Take off this sale
        </button>
      </div>
      <TaxExemption
        customer={customer}
        isOnline={isOnline}
        canWaiveTax={canWaiveTax}
        approvalContext={approvalContext}
        onChanged={onChanged}
      />
      <History key={customer.id} customerId={customer.id} isOnline={isOnline} />
    </WorkPanel>
  );
}

function TaxExemption({
  customer,
  isOnline,
  canWaiveTax,
  approvalContext,
  onChanged,
}: Pick<CustomerPanelProps, "isOnline" | "canWaiveTax" | "approvalContext" | "onChanged"> & { customer: Customer }) {
  const [step, setStep] = useState<"idle" | "reason" | "approve" | "saving">("idle");
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);

  async function save(exempt: boolean, approvalId?: string) {
    setStep("saving");
    setError(null);
    try {
      const result = await setCustomerTaxExemptAction({ customerId: customer.id, exempt, reason, approvalId });
      if (result.ok) {
        onChanged(result.customer);
        setReason("");
        return setStep("idle");
      }
      setError(result.error);
    } catch {
      setError(CONNECTION_LOST);
    }
    setStep(exempt ? "reason" : "idle");
  }

  const editing = step !== "idle" && !customer.taxExempt;
  return (
    <section className="bp-custcard" aria-label="Sales tax">
      <div className="bp-custcard__row">
        <div>
          <h2 className="bp-custcard__title">{customer.taxExempt ? "Tax-exempt" : "Pays sales tax"}</h2>
          <p className="bp-custnote">
            {customer.taxExempt
              ? "No sales tax on this sale or later ones."
              : "Mark tax-exempt only with a certificate or another valid reason."}
          </p>
        </div>
        {!editing && (
          <button
            type="button"
            className="bp-btn"
            disabled={!isOnline || step === "saving"}
            onClick={() => (customer.taxExempt ? void save(false) : setStep("reason"))}
            data-testid="tax-exempt-toggle"
          >
            {customer.taxExempt ? "Charge tax again" : "Mark tax-exempt"}
          </button>
        )}
      </div>
      {editing && (
        <form
          className="bp-custform"
          onSubmit={(e) => {
            e.preventDefault();
            if (!reason.trim()) return;
            if (canWaiveTax) void save(true);
            else setStep("approve");
          }}
        >
          <label className="bp-field">
            <span>Certificate number or reason</span>
            <input
              autoFocus
              className="bp-input"
              maxLength={200}
              autoComplete="off"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              data-testid="tax-exempt-reason"
            />
          </label>
          <div className="bp-itembar">
            <button
              type="submit"
              className="bp-btn bp-btn--primary"
              disabled={!isOnline || !reason.trim() || step === "saving"}
              data-testid="tax-exempt-save"
            >
              {canWaiveTax ? "Mark tax-exempt" : "Ask a manager"}
            </button>
            <button type="button" className="bp-btn" onClick={() => setStep("idle")}>Cancel</button>
          </div>
        </form>
      )}
      {!isOnline && <p className="bp-custnote" role="status">{OFFLINE_BLOCK_REASONS.customerEdits}</p>}
      {error && <p className="bp-custerror" role="alert">{error}</p>}
      {step === "approve" && (
        <ApprovalModal
          request={{
            actionType: "tax_exempt",
            customerId: customer.id,
            triggerAmount: 0,
            thresholdAmount: 0,
            ...approvalContext,
            details: `Stop charging sales tax to ${fullName(customer)}. Reason given: ${reason.trim()}`,
          }}
          onApproved={(approval) => void save(true, approval.exceptionId)}
          onDenied={() => setStep("reason")}
        />
      )}
    </section>
  );
}

function History({ customerId, isOnline }: { customerId: string; isOnline: boolean }) {
  const time = useStoreTime();
  const [history, setHistory] = useState<CustomerHistoryResult | null>(null);

  useEffect(() => {
    if (!isOnline) return;
    let stale = false;
    customerHistoryAction(customerId)
      .catch((): CustomerHistoryResult => ({ ok: false, error: "Past purchases didn't load." }))
      .then((result) => { if (!stale) setHistory(result); });
    return () => { stale = true; };
  }, [customerId, isOnline]);

  return (
    <section className="bp-custcard" aria-label="Past purchases">
      <h2 className="bp-custcard__title">Past purchases</h2>
      {history?.ok && history.sizes.length > 0 && (
        <p className="bp-custnote" data-testid="customer-sizes">
          Saved sizes: {history.sizes.map((s) => `${s.category} ${s.size}`).join(", ")}
        </p>
      )}
      {!history ? (
        <p className="bp-custnote" role="status">
          {isOnline ? "Loading" : "Past purchases show again when the connection is back."}
        </p>
      ) : !history.ok ? (
        <p className="bp-custerror" role="alert">{history.error}</p>
      ) : history.purchases.length === 0 ? (
        <p className="bp-custnote">Nothing yet.</p>
      ) : (
        <ul className="bp-histlist" data-testid="customer-history">
          {history.purchases.map((p) => (
            <li key={p.id} className="bp-histrow">
              <span className="bp-histrow__date">{time.date(p.createdAt)}</span>
              <span className="bp-histrow__items">
                {p.items.map((i) => (i.quantity > 1 ? `${i.quantity} × ${i.name}` : i.name)).join("; ")}
                {STATUS_NOTE[p.status] && <strong> ({STATUS_NOTE[p.status]})</strong>}
              </span>
              <span className="bp-histrow__total">{formatCurrency(p.total)}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

const STATUS_NOTE: Record<string, string | undefined> = {
  voided: "voided",
  refunded: "returned",
  partial_refund: "partly returned",
};

function fullName(c: Customer): string {
  return `${c.firstName} ${c.lastName}`.trim();
}
