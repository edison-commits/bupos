/**
 * OFF-2 (t_c83bcb8d) — approval-matrix identity (ADR-0003 §Offline approvals).
 *
 * The register caches the approval matrix at session start together with a
 * deterministic version stamp; an offline `approval_consume` op carries the
 * stamp it consumed against, and the replay re-derives the stamp from the
 * server's CURRENT thresholds. Any change since capture (threshold raised,
 * values edited) mismatches ⇒ the op dead-letters `approval_matrix_changed`
 * and the operator re-decides with the link up — an offline approval never
 * silently applies a stale threshold.
 *
 * Pure + dependency-free (stable JSON → FNV-1a 32-bit): identical on the
 * register client and in the Worker route, no async crypto, no deps.
 */

export interface ApprovalMatrixShape {
  discountOver: number;
  storeCreditIssuanceOver: number;
  manualPriceOverrideOver: number;
  returnWithoutManagerOver: number;
  itemVoidOver: number;
  transactionVoidOver: number;
}

/** Field order pinned — the stamp is the identity of the VALUES, not the key order. */
const FIELDS: readonly (keyof ApprovalMatrixShape)[] = [
  "discountOver",
  "storeCreditIssuanceOver",
  "manualPriceOverrideOver",
  "returnWithoutManagerOver",
  "itemVoidOver",
  "transactionVoidOver",
];

function fnv1a(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

/** Version stamp for an approval matrix; `am1:<fnv1a>` — deterministic across client and server. */
export function approvalMatrixVersionOf(thresholds: ApprovalMatrixShape | null | undefined): string {
  if (!thresholds) return "am1:none";
  const canonical = FIELDS.map((f) => `${f}=${Number(thresholds[f])}`).join("|");
  return `am1:${fnv1a(canonical)}`;
}
