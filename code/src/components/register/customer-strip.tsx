"use client";

import type { Customer } from "@/lib/domain/types";
import { formatCurrency } from "@/lib/format";

/** Top of the current sale: who it is for, or the button to choose someone. */
export function CustomerStrip({
  name,
  customer,
  open,
  locked,
  onOpen,
}: {
  /** Null when nobody is on the sale. */
  name: string | null;
  /** Null when this register doesn't have the customer's record. */
  customer: Customer | null;
  open: boolean;
  locked: boolean;
  onOpen: () => void;
}) {
  if (!name) {
    if (locked) return <p className="bp-custstrip__none">No customer on this sale</p>;
    return (
      <button type="button" className="bp-custadd" aria-pressed={open} onClick={onOpen} data-testid="customer-add">
        Add a customer
      </button>
    );
  }

  const facts = [
    customer && customer.loyaltyPoints > 0 && `${customer.loyaltyPoints.toLocaleString()} points`,
    customer && customer.storeCreditBalance > 0 && `${formatCurrency(customer.storeCreditBalance)} store credit`,
    !customer?.loyaltyPoints && !customer?.storeCreditBalance && customer?.phone,
  ].filter(Boolean);

  return (
    <div className="bp-custstrip" data-testid="customer-strip">
      <div className="bp-custstrip__who">
        <span className="bp-custstrip__name" data-testid="customer-name">{name}</span>
        {(customer?.taxExempt || facts.length > 0) && (
          <span className="bp-custstrip__facts">
            {customer?.taxExempt && <span className="bp-badge" data-testid="customer-exempt">Tax-exempt</span>}
            {facts.length > 0 && <span>{facts.join(" · ")}</span>}
          </span>
        )}
      </div>
      {!locked && (
        <button type="button" className="bp-btn" aria-pressed={open} onClick={onOpen} data-testid="customer-change">
          Change
        </button>
      )}
    </div>
  );
}
