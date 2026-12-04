/**
 * OFF-4 (t_c2f4fd33) — read-model freshness contract (pure layer).
 * ADR-0002 rule 1 as extended by ADR-0003 acceptance 5: stamps are honest,
 * thresholds are operator-legible, and the resync gate NEVER blocks.
 */
import { describe, it, expect } from "vitest";
import {
  sourceVersionFor,
  sourceVersionOfJson,
  classifyFreshness,
  worstLevel,
  gatePriceSensitiveResync,
  STALE_AFTER_HOURS,
  VERY_STALE_AFTER_HOURS,
} from "@/lib/offline/read-models";

const HOUR = 3_600_000;
const stampAt = (iso: string) => ({ capturedAt: iso, sourceVersion: "v1;n=1;max=x" });

describe("OFF-4 source versions", () => {
  it("entity version: deterministic, count + newest updatedAt, insensitive to order", () => {
    const a = [{ updatedAt: "2026-12-01T10:00:00Z" }, { updatedAt: "2026-12-02T10:00:00Z" }];
    const b = [{ updatedAt: "2026-12-02T10:00:00Z" }, { updatedAt: "2026-12-01T10:00:00Z" }];
    expect(sourceVersionFor(a)).toBe("v1;n=2;max=2026-12-02T10:00:00Z");
    expect(sourceVersionFor(a)).toBe(sourceVersionFor(b));
  });

  it("entity version moves when the source moves (a later edit = a new version)", () => {
    const before = sourceVersionFor([{ updatedAt: "2026-12-01T10:00:00Z" }]);
    const after = sourceVersionFor([{ updatedAt: "2026-12-03T10:00:00Z" }]);
    expect(before).not.toBe(after);
  });

  it("entity version: records without updatedAt count but leave max empty; empty set is legal", () => {
    expect(sourceVersionFor([{}, null])).toBe("v1;n=2;max=-");
    expect(sourceVersionFor([])).toBe("v1;n=0;max=-");
  });

  it("config version: content fingerprint — same bytes same version, any change new version", () => {
    const cfg = { welcomeText: "Welcome", idleMessage: "Ready" };
    expect(sourceVersionOfJson(cfg)).toBe(sourceVersionOfJson({ idleMessage: "Ready", welcomeText: "Welcome" }));
    expect(sourceVersionOfJson(cfg)).not.toBe(sourceVersionOfJson({ ...cfg, idleMessage: "Checkout here" }));
  });
});

describe("OFF-4 staleness classification (operator language)", () => {
  const now = Date.parse("2026-12-03T12:00:00Z");

  it("under STALE_AFTER_HOURS: current, no banner line", () => {
    const f = classifyFreshness(stampAt("2026-12-03T00:30:00Z"), now); // 11.5h
    expect(f.level).toBe("current");
    expect(f.operatorLine).toBe("");
  });

  it("boundary: STALE_AFTER_HOURS flips to aging with the re-assuring copy", () => {
    const f = classifyFreshness(stampAt(new Date(now - STALE_AFTER_HOURS * HOUR).toISOString()), now);
    expect(f.level).toBe("aging");
    expect(f.operatorLine).toContain("last refreshed");
    expect(f.operatorLine).toContain("re-checks");
    expect(f.operatorLine).toContain("no action needed");
  });

  it("past VERY_STALE_AFTER_HOURS: stale, names the concrete risk, still non-blocking in tone", () => {
    const f = classifyFreshness(stampAt(new Date(now - (VERY_STALE_AFTER_HOURS + 5) * HOUR).toISOString()), now);
    expect(f.level).toBe("stale");
    expect(f.operatorLine).toContain("has not refreshed");
    expect(f.operatorLine).toContain("double-check prices");
    expect(f.operatorLine).toContain("re-checks every price");
    expect(f.operatorLine).toContain("flags any difference");
  });

  it("no / unparseable stamp: unknown, silent (never invents a freshness)", () => {
    expect(classifyFreshness(null, now).level).toBe("unknown");
    expect(classifyFreshness({ capturedAt: "not-a-date", sourceVersion: "x" }, now).level).toBe("unknown");
    expect(classifyFreshness(undefined, now).operatorLine).toBe("");
  });
});

describe("OFF-4 worst-level reduction", () => {
  it("stale beats aging beats current beats unknown", () => {
    expect(worstLevel(["current", "stale", "aging"])).toBe("stale");
    expect(worstLevel(["unknown", "current"])).toBe("current");
    expect(worstLevel(["current", "aging"])).toBe("aging");
    expect(worstLevel([])).toBe("unknown");
  });
});

describe("OFF-4 forced-resync gate (price-sensitive flows) — proceeds ALWAYS", () => {
  it("stale/aging/unknown + online => attempt one resync, proceed", () => {
    for (const level of ["aging", "stale", "unknown"] as const) {
      const d = gatePriceSensitiveResync({ level, isOnline: true });
      expect(d.proceed).toBe(true);
      expect(d.attemptResync).toBe(true);
    }
  });

  it("current => no resync, proceed", () => {
    const d = gatePriceSensitiveResync({ level: "current", isOnline: true });
    expect(d).toMatchObject({ proceed: true, attemptResync: false });
  });

  it("offline => never a network attempt; the banner carries the risk instead", () => {
    for (const level of ["aging", "stale", "unknown", "current"] as const) {
      const d = gatePriceSensitiveResync({ level, isOnline: false });
      expect(d).toMatchObject({ proceed: true, attemptResync: false });
    }
  });
});
