"use client";

import type { ReactNode } from "react";

import type { SpecialOrderDone } from "./special-orders";
import type { ProductGridItem } from "./product-grid";

/**
 * What the wide left side of the sell screen shows. The current sale stays on
 * the right, so anything the cashier opens while ringing a sale belongs here, not
 * in a dialog over the sale. Jobs with their own money side (FULL_WIDTH_VIEWS)
 * take the whole screen, and the sale is waiting when they close.
 *
 * To add a screen: add a member here (with whatever data it needs) and a branch
 * in the sell screen's work area.
 */
export type WorkView =
  | { id: "items" }
  | { id: "size"; item: ProductGridItem }
  | { id: "customer" }
  | { id: "price"; lineId: string }
  | { id: "promo" }
  | { id: "discount" }
  | { id: "bundles" }
  | { id: "parked" }
  | { id: "layaway" }
  | { id: "layaways" }
  | { id: "gift-card" }
  | { id: "no-receipt-return" }
  | { id: "special-orders"; justDone?: SpecialOrderDone }
  | { id: "special-order"; variantId?: string };

export const FULL_WIDTH_VIEWS: ReadonlySet<WorkView["id"]> = new Set(["no-receipt-return", "special-orders", "special-order"]);

/** Frame for every work view except the item tiles: a way back, a title, the content. */
export function WorkPanel({
  title,
  aside,
  backLabel = "Back to items",
  onBack,
  children,
  "data-testid": testId,
}: {
  title: string;
  /** Sits opposite the title, such as a price. */
  aside?: ReactNode;
  backLabel?: string;
  onBack: () => void;
  children: ReactNode;
  "data-testid"?: string;
}) {
  return (
    <section className="bp-workpanel" aria-label={title} data-testid={testId}>
      <div>
        <button type="button" className="bp-btn" onClick={onBack} data-testid="work-back">
          {backLabel}
        </button>
      </div>
      <div className="bp-workpanel__head">
        <h1 className="bp-workpanel__title">{title}</h1>
        {aside}
      </div>
      {children}
    </section>
  );
}
