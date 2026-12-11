/**
 * OFF-4 (t_c2f4fd33) — banner render pins.
 *
 * Acceptance, made mechanical at the same server-render level the suite's
 * node env supports (no jsdom, react-dom/server — the OFF-1 pattern):
 *  - probe/degraded failure => the storage degraded banner is VISIBLE with
 *    the operator reasons (never a silent downgrade); the staleness banner
 *    renders the operator-language risk past threshold and blocks nothing;
 *  - current/unknown => no staleness banner (no invented freshness);
 *  - the probe path stays read-only: no deleteDatabase anywhere in the
 *    probe (an unexpected shape is REPORTED, never recreated) — source pin.
 */
import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";

import { StalenessBanner } from "@/components/register/staleness-banner";
import {
  StorageDegradedBanner,
  StorageProbeProvider,
  StorageProbeContext,
  type StorageProbeResult,
} from "@/components/register/storage-probe";
import type { ProjectionStampsView } from "@/lib/offline/idb-store";

const NOW = Date.parse("2026-12-03T12:00:00Z");
const HOUR = 3_600_000;
const at = (hoursAgo: number) => new Date(NOW - hoursAgo * HOUR).toISOString();

const stamps = (over: Partial<ProjectionStampsView> = {}): ProjectionStampsView => ({
  catalog: { capturedAt: at(2), sourceVersion: "v1;n=5;max=2026-12-03T10:00:00Z" },
  customer: { capturedAt: at(2), sourceVersion: "v1;n=3;max=2026-12-03T10:00:00Z" },
  customerDisplay: null,
  customerDisplayBranding: null,
  ...over,
});

describe("OFF-4 staleness banner render", () => {
  it("aging projection => VISIBLE banner, aging level, operator copy that reassures rather than blocks", () => {
    const html = renderToStaticMarkup(
      <StalenessBanner
        stamps={stamps({
          catalog: { capturedAt: at(30), sourceVersion: "v1;n=5;max=2026-12-03T10:00:00Z" },
          customer: { capturedAt: at(30), sourceVersion: "v1;n=3;max=2026-12-03T10:00:00Z" },
        })}
        nowMs={NOW}
      />);
    expect(html).toContain('data-testid="staleness-banner"');
    expect(html).toContain('data-level="aging"');
    expect(html).toContain("last refreshed");
    expect(html).toContain("re-checks");
    expect(html).toContain("no action needed");
    // per-section census with the source version visible
    expect(html).toContain('data-projection="catalog"');
    expect(html).toContain("v1;n=5;max=2026-12-03T10:00:00Z");
    expect(html).toContain("no local snapshot yet"); // unstamped section states its absence
  });

  it("stale projection => the risk in operator language (check prices on adjusted items), still informs only", () => {
    const html = renderToStaticMarkup(
      <StalenessBanner
        stamps={stamps({ catalog: { capturedAt: at(80), sourceVersion: "v1;n=5;max=x" } })}
        nowMs={NOW}
      />,
    );
    expect(html).toContain('data-level="stale"');
    expect(html).toContain("has not refreshed");
    expect(html).toContain("double-check prices");
    expect(html).toContain("Register data is stale");
  });

  it("current everywhere => renders nothing (no banner noise)", () => {
    const fresh = stamps({
      customer: { capturedAt: at(1), sourceVersion: "v1;n=3;max=x" },
    });
    expect(renderToStaticMarkup(<StalenessBanner stamps={fresh} nowMs={NOW} />)).toBe("");
  });

  it("unknown-only (no stamps at all) => silent — the banner never invents a freshness", () => {
    expect(renderToStaticMarkup(<StalenessBanner stamps={stamps({
      catalog: null,
      customer: null,
    })} nowMs={NOW} />)).toBe("");
  });

  it("no census at all => silent", () => {
    expect(renderToStaticMarkup(<StalenessBanner stamps={null} nowMs={NOW} />)).toBe("");
  });
});

describe("OFF-4 degraded-storage banner stays the probe-failure surface", () => {
  it("degraded probe => visible banner carrying the operator reasons (incl. the OFF-4 index reason)", () => {
    const degraded: StorageProbeResult = {
      state: "degraded",
      reasons: ['IndexedDB index "byOpType" on "pendingTransactions" is missing (op-log v3 shape)'],
      idbVersion: 3,
      idbStores: ["pendingTransactions", "catalog", "cartDrafts"],
      persistSupported: true,
      persistGranted: true,
      quotaBytes: 1_000_000,
      usageBytes: 1_000,
      byOpTypeIndex: false,
      projections: null,
    };
    const html = renderToStaticMarkup(
      <StorageProbeContext.Provider value={{ ...degraded, recheck: () => {} }}>
        <StorageDegradedBanner />
      </StorageProbeContext.Provider>,
    );
    expect(html).toContain('data-testid="storage-degraded-banner"');
    // UX-1 (t_34560e00): actionable-only copy — the routine degraded read
    // moved to the header status chip; the banner survives for hard failures.
    expect(html).toContain("Offline sales can’t be saved on this device");
    expect(html).toContain("notify a manager");
    expect(html).toContain("op-log v3 shape");
  });

  it("UX-1: degraded-but-substrate-ok => NO banner (the status chip carries it)", () => {
    const degradedOk: StorageProbeResult = {
      state: "degraded",
      reasons: ["Persistence not granted (advisory)"],
      idbVersion: 4,
      idbStores: ["pendingTransactions", "catalog", "cartDrafts", "ackedOps", "zMeta"],
      persistSupported: true,
      persistGranted: false,
      quotaBytes: 1_000_000,
      usageBytes: 1_000,
      byOpTypeIndex: true,
      projections: null,
    };
    const html = renderToStaticMarkup(
      <StorageProbeContext.Provider value={{ ...degradedOk, recheck: () => {} }}>
        <StorageDegradedBanner />
      </StorageProbeContext.Provider>,
    );
    expect(html).not.toContain("storage-degraded-banner");
  });

  it("provider shell still mounts the degraded banner slot (idle renders nothing, no crash)", () => {
    const html = renderToStaticMarkup(
      <StorageProbeProvider sessionKey={undefined}>
        <StorageDegradedBanner />
      </StorageProbeProvider>,
    );
    expect(html).not.toContain("storage-degraded-banner");
  });

  it("source pin: the probe never deletes/recreates the database (rule 1: report, never recreate)", () => {
    const src = readFileSync("src/components/register/storage-probe.tsx", "utf8");
    expect(src).not.toContain("deleteDatabase");
    // the only object-store creation is the canonical upgrade path
    expect(src.match(/createObjectStore/g)?.length).toBe(1);
  });
});
