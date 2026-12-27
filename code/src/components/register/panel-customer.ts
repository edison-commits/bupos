import type { ReactNode } from "react";
import type { Customer } from "@/lib/domain/types";

/** A customer chosen for something that is not the current sale. */
export interface PanelCustomer {
  id: string;
  name: string;
  storeCreditBalance: number;
  taxExempt?: boolean;
}

/** The register's customer finder. What the cashier has entered stays in place while it is open. */
export type RenderCustomerPicker = (onPick: (customer: PanelCustomer) => void, onCancel: () => void) => ReactNode;

export const toPanelCustomer = (c: Customer): PanelCustomer => ({
  id: c.id,
  name: `${c.firstName} ${c.lastName}`.trim(),
  storeCreditBalance: c.storeCreditBalance,
  taxExempt: c.taxExempt,
});
