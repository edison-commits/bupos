/**
 * OFF-2 (t_c83bcb8d) — return-window policy (ADR-0003 §Returns).
 *
 * The offline return flow stamps `returnWindowPolicyVersion` + the enqueue
 * instant as preconditions (op-log.ts); the replay re-derives eligibility
 * from server truth (the original sale's created_at) against THIS policy.
 * The version stamp is provenance for the operator resolution UI — the
 * server's current policy is always the authority at replay (single writer;
 * conflicts are precondition failures, never merges).
 *
 * Pure constants + a pure evaluator: shared client/server, no IO, so the
 * exact `return_window` dead-letter path is fixture-testable both sides.
 */

/** Returns accepted within N days of the original sale; older returns dead-letter `return_window` at replay. */
export const RETURN_WINDOW_DAYS = 30;

/** Bumped whenever the window semantics change; surfaced in the resolution UI. */
export const RETURN_POLICY_VERSION = "rp1";

/** Pure eligibility check against the policy window (ms clock; ISO sale stamp). */
export function isWithinReturnWindow(saleCreatedAtIso: string | null | undefined, nowMs: number): boolean {
  if (!saleCreatedAtIso) return false;
    const t = Date.parse(saleCreatedAtIso);
  if (!Number.isFinite(t)) return false;
  return nowMs - t <= RETURN_WINDOW_DAYS * 86_400_000;
}
