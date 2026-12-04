/**
 * OFF-3 (t_0f3c3eee) — the z_close_draft replay handoff (ADR-0003 §Z-close).
 *
 * A draft op NEVER carries money through the replay path: the server Z is
 * the only close, so the replay engines' entire z_close_draft duty is the
 * handoff — park the draft in the operator-review state, visibly, once.
 * The Z reconciliation surface (z-draft-panel) takes it from there:
 * draft → operator review vs the live server Z → the EXISTING server close.
 *
 * The mark is idempotent: both engines (legacy sync-service + the WEB-9
 * reconciler) converge on the same state, and repeated triggers after a
 * reconnect re-write nothing and re-count nothing.
 */

import { savePendingTransaction, type PendingTransaction } from "./idb-store";

/** Exact operator-visible hold reason carrying a draft awaiting review. */
export const Z_DRAFT_REVIEW_REASON = "z_draft_awaiting_review";

/** True when this call moved the entry into the review state; false = already there. */
export async function markZDraftAwaitingReview(entry: PendingTransaction): Promise<boolean> {
  if (entry.held && entry.lastError === Z_DRAFT_REVIEW_REASON) return false;
  await savePendingTransaction({
    ...entry,
    held: true,
    lastError: Z_DRAFT_REVIEW_REASON,
    // attempts are NOT the review state's clock — a draft is not retried,
    // it is resolved by the operator; leave the counter as captured.
    attempts: entry.attempts,
  });
  return true;
}
