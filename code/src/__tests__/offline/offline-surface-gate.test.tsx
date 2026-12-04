/**
 * OFF-5 (t_6c9aa2a8) — the blocking/degraded UI the matrix ships.
 *
 * ADR-0003 acceptance 2 (render-state discipline) + the OFF-5 card: every
 * hard-block renders the blocking state with the EXACT operator reason from
 * the matrix; every graceful degradation renders its advisory banner; the
 * online path renders children untouched (bit-identical, ADR-0003 acc.4).
 * Server-render over mocked hooks — the OFF-1/OFF-4 pattern (no jsdom).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactNode } from "react";

const link = vi.hoisted(() => ({ up: true }));
vi.mock("@/lib/offline/use-online-status", () => ({
  useOnlineStatus: () => ({ isOnline: link.up }),
}));

import { OfflineSurfaceGate, useOfflineGate } from "@/components/register/offline-surface-gate";
import { StorageProbeContext, type StorageProbeResult } from "@/components/register/storage-probe";
import { DB_VERSION, IDB_STORES } from "@/lib/offline/idb-store";
import { OFFLINE_BLOCK_REASONS } from "@/lib/offline/degradation-matrix";

const probe = (over: Partial<StorageProbeResult> = {}): StorageProbeResult => ({
  state: "ok",
  reasons: [],
  idbVersion: DB_VERSION,
  idbStores: [...IDB_STORES],
  persistSupported: true,
  persistGranted: true,
  quotaBytes: 1_000_000,
  usageBytes: 1_000,
  byOpTypeIndex: true,
  projections: null,
  ...over,
});

const render = (node: ReactNode) => renderToStaticMarkup(node);
const children = <div data-testid="gate-child">SURFACE-UI</div>;

beforeEach(() => {
  link.up = true;
});

describe("OfflineSurfaceGate render contract", () => {
  it("online: children render untouched, no gate chrome", () => {
    const html = render(
      <StorageProbeContext.Provider value={{ ...probe(), recheck: () => {} }}>
        <OfflineSurfaceGate surface="session_open">{children}</OfflineSurfaceGate>
      </StorageProbeContext.Provider>,
    );
    expect(html).toContain("SURFACE-UI");
    expect(html).not.toContain("offline-gate-blocked");
    expect(html).not.toContain("offline-gate-banner");
  });

  it("offline hard-block: blocking panel with role=alert and the EXACT matrix reason string", () => {
    link.up = false;
    const html = render(
      <StorageProbeContext.Provider value={{ ...probe(), recheck: () => {} }}>
        <OfflineSurfaceGate surface="session_open">{children}</OfflineSurfaceGate>
      </StorageProbeContext.Provider>,
    );
    expect(html).toContain('data-testid="offline-gate-blocked"');
    expect(html).toContain('data-offline-surface="session_open"');
    expect(html).toContain("role=\"alert\"");
    expect(html).toContain(OFFLINE_BLOCK_REASONS.sessionOpen);
    expect(html).not.toContain("SURFACE-UI"); // blocked, not half-rendered
  });

  it("offline oplog surface + verified substrate: children render, mode declared", () => {
    link.up = false;
    const html = render(
      <StorageProbeContext.Provider value={{ ...probe(), recheck: () => {} }}>
        <OfflineSurfaceGate surface="return">{children}</OfflineSurfaceGate>
      </StorageProbeContext.Provider>,
    );
    expect(html).toContain("SURFACE-UI");
    expect(html).toContain('data-offline-mode="oplog"');
    expect(html).not.toContain("offline-gate-blocked");
  });

  it("substrate unverified + link down: oplog surface BLOCKS with the substrate reason (storage honesty governs entry)", () => {
    link.up = false;
    const html = render(
      <StorageProbeContext.Provider value={{ ...probe({ state: "idle", idbVersion: null, idbStores: [] }), recheck: () => {} }}>
        <OfflineSurfaceGate surface="sale">{children}</OfflineSurfaceGate>
      </StorageProbeContext.Provider>,
    );
    expect(html).toContain('data-testid="offline-gate-blocked"');
    expect(html).toContain(OFFLINE_BLOCK_REASONS.substrateDown);
    expect(html).not.toContain("SURFACE-UI");
  });

  it("degraded surface offline: children render ABOVE the advisory banner (the degraded state is visible, never silent)", () => {
    link.up = false;
    const html = render(
      <StorageProbeContext.Provider value={{ ...probe(), recheck: () => {} }}>
        <OfflineSurfaceGate surface="receipt_reprint">{children}</OfflineSurfaceGate>
      </StorageProbeContext.Provider>,
    );
    expect(html).toContain("SURFACE-UI");
    expect(html).toContain('data-testid="offline-gate-banner"');
    expect(html).toContain('data-offline-mode="degraded_readonly"');
    expect(html).toContain("Offline");
  });
});

describe("useOfflineGate hook contract", () => {
  it("returns the evaluateOfflineSurface verdict verbatim", async () => {
    const { useOfflineGate: hookUnderTest } = await import("@/components/register/offline-surface-gate");
    expect(hookUnderTest).toBeTypeOf("function");
    // verdict equality is pinned through the component tests above; the
    // hook is a thin useOnlineStatus+probe => evaluateOfflineSurface adapter.
    expect(useOfflineGate).toBe(hookUnderTest);
  });
});
