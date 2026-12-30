/**
 * Two kinds of tender row stand for money that was paid some other way, and
 * their metadata says how (`paid_by`: cash, card, gift_card or store_credit):
 *
 * - `deposit`: a picked-up layaway or special order, settled with money taken
 *   on earlier days, which those drawers already counted.
 * - `store_credit` marked `exchange_credit`: the value of returned goods put
 *   towards the new ones in an exchange. No money moves for it.
 *
 * A later return follows `paid_by`, so it goes back the way the customer paid.
 */
export function settledTenderType(tenderType: string, metadata: Record<string, unknown> | null | undefined): string {
  const paidBy = typeof metadata?.paid_by === "string" ? metadata.paid_by : null;
  if (tenderType === "deposit") return paidBy ?? "cash";
  if (isExchangeCredit(tenderType, metadata)) return paidBy ?? tenderType;
  return tenderType;
}

export function isExchangeCredit(tenderType: string, metadata: Record<string, unknown> | null | undefined): boolean {
  return tenderType === "store_credit" && metadata?.exchange_credit === "true";
}

/** The same rule in SQL, for a `transaction_tenders` row aliased `tt`. */
export const SETTLED_TENDER_SQL =
  "(CASE WHEN tt.tender_type = 'deposit' THEN COALESCE(tt.metadata->>'paid_by', 'cash')"
  + " WHEN tt.tender_type = 'store_credit' AND tt.metadata->>'exchange_credit' = 'true' THEN COALESCE(tt.metadata->>'paid_by', 'store_credit')"
  + " ELSE tt.tender_type END)";

/** For reports of money taken: leaves out the two halves of an exchange credit. */
export const MONEY_TENDER_SQL =
  "NOT (tt.tender_type = 'store_credit' AND COALESCE(tt.metadata->>'exchange_credit', '') = 'true')";

/** Tender details sent by a register, without the marks only the server may set. */
export function withoutSettlementMarks<T extends Record<string, unknown>>(metadata: T | null | undefined): Partial<T> {
  const rest: Partial<T> = { ...(metadata ?? {}) } as Partial<T>;
  delete rest.paid_by;
  delete rest.exchange_credit;
  return rest;
}
