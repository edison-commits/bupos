/** What the register screen and the server agree on for a return with no receipt. */
export const RETURN_REASONS = ["Wrong size", "Changed mind", "Defective"] as const;
export type ReturnReason = (typeof RETURN_REASONS)[number];

/** Shelf goes back into stock. Damaged does not. */
export type ReturnDestination = "shelf" | "damaged";

/** Store credit is the default. Cash needs a manager's approval. */
export type NoReceiptRefundMethod = "store_credit" | "cash";

export interface NoReceiptReturnLine {
  productVariantId: string;
  quantity: number;
  reason: ReturnReason;
  destination: ReturnDestination;
}
