/**
 * OFF-4 (t_c2f4fd33) — read-model freshness contract.
 *
 * ADR-0002 rule 1 (storage honesty) as extended by ADR-0003 acceptance 5:
 * every read-model projection the register keeps in IndexedDB carries
 * `capturedAt` (when the snapshot was taken) and `sourceVersion` (which
 * server snapshot it came from), the session-open honesty probe sees all of
 * them, and staleness past threshold is stated in operator language — it
 * blocks nothing (the server re-prices at replay; ADR-0002 §matrix).
 *
 * This module is PURE: no IDB, no React, no network. `idb-store.ts` persists
 * the stamps, `storage-probe.tsx` surfaces them at session open, and
 * `staleness-banner.tsx` renders the operator copy.
 */

/** Freshness stamp carried by every projected section of the local snapshot. */
export interface ProjectionStamp {
  /** ISO timestamp of the moment the projection was captured from server props. */
  capturedAt: string;
  /** Which server snapshot it came from (sourceVersionFor / sourceVersionOfJson). */
  sourceVersion: string;
}

/**
 * Source version for ENTITY projections (products, variants, categories,
 * inventory, customers): a deterministic, human-readable fingerprint of the
 * captured set — entity count plus the newest `updatedAt` seen. Two captures
 * of the same server state produce the same string; any later server edit
 * (every domain record carries BaseRecord.updatedAt) moves the max and thus
 * the version. Format: `v1;n=<count>;max=<ISO|->`.
 */
export function sourceVersionFor(records: Iterable<unknown>): string {
  let count = 0;
  let max = "";
  for (const record of records) {
    count++;
    const updatedAt = (record as { updatedAt?: unknown } | null)?.updatedAt;
    if (typeof updatedAt === "string" && updatedAt > max) max = updatedAt;
  }
  return `v1;n=${count};max=${max || "-"}`;
}

/** FNV-1a (32-bit) hex over a string — tiny, dependency-free, deterministic. */
export function fnv1aHex(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

/**
 * Source version for CONFIG projections (customer-display branding — no
 * `updatedAt` of its own): a content fingerprint, `v1;h=<fnv1a(canonical json)>`.
 * The exact serialized config the register was handed, not a wall-clock.
 */
export function sourceVersionOfJson(value: unknown): string {
  const canonical = stableStringify(value);
  return `v1;h=${fnv1aHex(canonical)}`;
}

/** Key-order-insensitive JSON (recursive sort) — property order in a server
 * payload must not manufacture a phantom "new version". `undefined` drops
 * the same way JSON.stringify handles absent optionals in object literals. */
function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map((v) => stableStringify(v)).join(",")}]`;
  const keys = Object.keys(value as Record<string, unknown>).sort();
  const parts = keys
    .map((k) => {
      const v = (value as Record<string, unknown>)[k];
      if (v === undefined) return null;
      return `${JSON.stringify(k)}:${stableStringify(v)}`;
    })
    .filter((p): p is string => p !== null);
  return `{${parts.join(",")}}`;
}

// ─── Staleness classification (operator language, per ADR-0002 rule 1) ──────

/**
 * Thresholds, in hours, in operator terms:
 *  - < STALE_AFTER_HOURS: current. Nothing to say.
 *  - STALE_AFTER_HOURS..VERY_STALE_AFTER_HOURS: aging. Say what is stale and
 *    that the till re-checks prices at commit.
 *  - > VERY_STALE_AFTER_HOURS: stale. State the risk concretely (price
 *    override / high-value items) — still blocks nothing.
 */
export const STALE_AFTER_HOURS = 24;
export const VERY_STALE_AFTER_HOURS = 72;

export type FreshnessLevel = "current" | "aging" | "stale" | "unknown";

export interface Freshness {
  level: FreshnessLevel;
  /** Age in whole hours; null when the stamp is absent/unparseable. */
  ageHours: number | null;
  /** Operator-language line for the banner; empty when current. */
  operatorLine: string;
}

/** Human age phrase shared with the banner's per-section meta line. */
export function agePhrase(ageHours: number): string {
  if (ageHours < 1) return "less than an hour ago";
  if (ageHours < 48) return `${ageHours} hour${ageHours === 1 ? "" : "s"} ago`;
  const days = Math.floor(ageHours / 24);
  return `${days} day${days === 1 ? "" : "s"} ago`;
}

/**
 * Classify one projection's stamp against the thresholds. `nowMs` is
 * injectable for tests; callers pass Date.now().
 */
export function classifyFreshness(stamp: ProjectionStamp | null | undefined, nowMs: number): Freshness {
  const captured = stamp?.capturedAt ? Date.parse(stamp.capturedAt) : NaN;
  if (!Number.isFinite(captured)) {
    return {
      level: "unknown",
      ageHours: null,
      // unknown is NOT stale — the banner stays silent until there is a
      // capture to be stale (first session has no snapshot yet).
      operatorLine: "",
    };
  }
  const ageHours = Math.max(0, Math.floor((nowMs - captured) / 3_600_000));
  if (ageHours < STALE_AFTER_HOURS) {
    return { level: "current", ageHours, operatorLine: "" };
  }
  if (ageHours <= VERY_STALE_AFTER_HOURS) {
    return {
      level: "aging",
      ageHours,
      operatorLine: `Prices and customer details were last refreshed ${agePhrase(ageHours)}. The till re-checks them against the server when a sale commits — no action needed.`,
    };
  }
  return {
    level: "stale",
    ageHours,
    operatorLine: `This register has not refreshed prices or customer details for ${agePhrase(ageHours)}. Before selling, double-check prices on high-value or manually-adjusted items with the customer — the server re-checks every price when the sale commits and flags any difference for resolution.`,
  };
}

/** The worst level across a set (order: unknown < current < aging < stale). */
export function worstLevel(levels: FreshnessLevel[]): FreshnessLevel {
  const rank: Record<FreshnessLevel, number> = { unknown: 0, current: 1, aging: 2, stale: 3 };
  return levels.reduce<FreshnessLevel>((worst, l) => (rank[l] > rank[worst] ? l : worst), "unknown");
}

// ── Forced-resync gate (price-sensitive flows) ──────────────────────────────

export interface ResyncGateDecision {
  /** The flow ALWAYS proceeds — the gate never blocks (ADR-0002 §matrix). */
  proceed: boolean;
  /** True when the gate says to attempt a background revalidation first. */
  attemptResync: boolean;
  /** One-line reason, for logs/tests — never operator-facing UI copy. */
  why: string;
}

/** Minimum spacing between gate-triggered revalidations (caller enforced). */
export const RESYNC_COOLDOWN_MS = 60_000;

/**
 * The price-sensitive flows (price override, promo apply) consult this gate on
 * entry: with a stale-or-older projection AND a live link, they attempt one
 * background revalidation (router.refresh → fresh server props → the cache
 * effect re-stamps the snapshot) before continuing. Offline there is nothing
 * to reach — the staleness banner already states the risk; proceed. The
 * cooldown is the caller's duty (see useResyncGate in the POS hook): the gate
 * itself is pure and stateless.
 */
export function gatePriceSensitiveResync(args: {
  level: FreshnessLevel;
  isOnline: boolean;
}): ResyncGateDecision {
  const { level, isOnline } = args;
  if (!isOnline) {
    return { proceed: true, attemptResync: false, why: "offline — banner carries the risk note, nothing to reach" };
  }
  if (level === "current") {
    return { proceed: true, attemptResync: false, why: "projection current" };
  }
  return {
    proceed: true,
    attemptResync: true,
    why: level === "unknown" ? "no local snapshot yet — revalidate to seed one" : `projection ${level} — revalidate before a price-sensitive decision`,
  };
}
