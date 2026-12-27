import type { PermissionKey } from "@/lib/domain/types";

/** Whoever may change a price at the register may also waive sales tax. */
export const TAX_EXEMPT_PERMISSION: PermissionKey = "approval.price_override";

/** Names the customer, so an approval for one can't be spent on another. */
export function taxExemptExceptionCode(customerId: string): string {
  return `tax_exempt:${customerId.toLowerCase()}`;
}
