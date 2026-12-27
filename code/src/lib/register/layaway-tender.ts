/**
 * A picked-up layaway is settled with `layaway` tender rows, because the money
 * was taken on earlier days. Each row's metadata says how that part was paid
 * (`paid_by`), so a later return goes back the same way the customer paid.
 */
export function settledTenderType(tenderType: string, metadata: Record<string, unknown> | null | undefined): string {
  if (tenderType !== "layaway") return tenderType;
  return typeof metadata?.paid_by === "string" ? metadata.paid_by : "cash";
}

/** The same rule in SQL, for a `transaction_tenders` row aliased `tt`. */
export const SETTLED_TENDER_SQL =
  "(CASE WHEN tt.tender_type = 'layaway' THEN COALESCE(tt.metadata->>'paid_by', 'cash') ELSE tt.tender_type END)";
