"use client";

/**
 * OFF-2 (t_c83bcb8d) — the typed-op replay engine (ADR-0003 §Replay).
 *
 * Replaces the OFF-1 `op_replay_pending` hold-stubs for `return` and
 * `approval_consume`: the entry is serialized against the route contract
 * (op-log.ts, unchanged) and POSTed to /api/offline-sync, whose typed
 * branches revalidate everything from server state. The server's structured,
 * non-retryable refusals (`reason` + `retriable:false` — the dead-letter
 * reasons `approval_matrix_changed` / `stock_exhausted` / `return_window`,
 * exact strings, fixture-pinned) come back as `held`; anything else is a
 * retryable attempt for the caller's poison/attempt accounting.
 *
 * record-retry ≠ charge-retry: this module never mutates an entry and never
 * retries by itself — it performs ONE replay attempt and reports the outcome.
 * Committed/duplicate outcomes remove the entry (idempotent: the op id is
 * the server-side row id / idempotency key, so a crash between commit and
 * removal replays into the duplicate branch, never a double-commit).
 */

import { registerFetch } from "@/lib/practice/practice-scope";
import { serializeOpForReplay } from "./op-log";
import type { PendingTransaction } from "./idb-store";

export type TypedReplayOutcome =
  | { kind: "committed" }
  | { kind: "duplicate" }
  /** Structured server refusal — caller holds the entry with `reason` verbatim. */
  | { kind: "held"; reason: string }
  /** Retryable failure — caller bumps attempts (poison accounting unchanged). */
  | { kind: "retry"; error: string };

/** R34-D6 discipline: scrub server bodies before they land in IndexedDB. */
export function scrubTypedReplayError(text: string): string {
  return text
    .replace(/\s*DETAIL:.*$/is, "")
    .replace(/Key\s*\([^)]*\)\s*=\s*\([^)]*\)/gi, "Key (…)=(…)")
    .replace(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi, "[email]")
    .replace(/\+?\d[\d\s().-]{7,}\d/g, "[phone]")
    .slice(0, 200);
}

export async function replayTypedOp(entry: PendingTransaction): Promise<TypedReplayOutcome> {
  const serialized = serializeOpForReplay(entry);
  if (!serialized.ok) return { kind: "held", reason: serialized.reason };
  let res: Response;
  try {
    res = await registerFetch("/api/offline-sync", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(serialized.payload),
    });
  } catch {
    return { kind: "retry", error: "Network error" };
  }
  if (res.ok) {
    const body = (await res.json().catch(() => ({}))) as { duplicate?: boolean };
    return body.duplicate ? { kind: "duplicate" } : { kind: "committed" };
  }
  const body = (await res.json().catch(() => ({}))) as { error?: unknown; reason?: unknown; retriable?: unknown };
  const message = typeof body.error === "string" ? body.error : `Replay failed (${res.status})`;
  if (typeof body.reason === "string" && body.retriable === false) {
    return { kind: "held", reason: body.reason };
  }
  return { kind: "retry", error: scrubTypedReplayError(message) };
}

