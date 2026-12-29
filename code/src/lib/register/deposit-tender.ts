/**
 * A picked-up layaway or special order is settled with `deposit` tender rows
 * for the money taken on earlier days, which those drawers already counted.
 * Each row's metadata says how that part was paid (`paid_by`: cash, card or
 * store_credit), so a later return goes back the way the customer paid.
 */
export function settledTenderType(tenderType: string, metadata: Record<string, unknown> | null | undefined): string {
  if (tenderType !== "deposit") return tenderType;
  return typeof metadata?.paid_by === "string" ? metadata.paid_by : "cash";
}

/** The same rule in SQL, for a `transaction_tenders` row aliased `tt`. */
export const SETTLED_TENDER_SQL =
  "(CASE WHEN tt.tender_type = 'deposit' THEN COALESCE(tt.metadata->>'paid_by', 'cash') ELSE tt.tender_type END)";
