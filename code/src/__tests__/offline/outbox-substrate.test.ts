import { describe, it, expect } from "vitest";
import { outboxSubstrateOk, type StorageProbeResult } from "@/components/register/storage-probe";

/**
 * WEB-9 (t_02cbceea) — the offline-queue substrate gate (ADR-0002 "no durable
 * queue => no offline promises"). The queue refuses ONLY on a broken IndexedDB
 * substrate; probe advisories (persist grant, quota estimate) stay
 * banner-only, and unasserted states (idle/checking) never promise.
 */

const okProbe = (over: Partial<StorageProbeResult> = {}): StorageProbeResult => ({
  state: "ok",
  reasons: [],
  // OFF-1 re-anchor (t_876665e6): 2→3 typed op-log. OFF-3 re-anchor
  // (t_0f3c3eee): 3→4 day-projection substrate. The expected shape moves WITH
  // the store (schema knowledge, not a loosened oracle — a wrong version
  // still refuses the queue below).
  idbVersion: 4,
  idbStores: ["pendingTransactions", "catalog", "cartDrafts", "ackedOps", "zMeta"],
  persistSupported: true,
  persistGranted: true,
  quotaBytes: 1_000_000,
  usageBytes: 1_000,
  // OFF-4 (t_c2f4fd33) re-anchor: the probe result grew two recorded fields
  // (op-log index census + projection stamps). The gate semantics below are
  // UNCHANGED — version + stores decide; the new fields ride along.
  byOpTypeIndex: true,
  projections: null,
  ...over,
});

describe("WEB-9 outbox substrate gate", () => {
  it("healthy probe => queue may promise", () => {
    expect(outboxSubstrateOk(okProbe())).toBe(true);
  });

  it("degraded by persist-advisory ONLY => queue still promises (banner, not refusal)", () => {
    const p = okProbe({
      state: "degraded",
      reasons: ["Persistent storage not granted — the browser may evict register data under quota pressure"],
      persistGranted: false,
    });
    expect(outboxSubstrateOk(p)).toBe(true);
  });

  it("degraded by quota-estimate hiccup ONLY => queue still promises", () => {
    const p = okProbe({ state: "degraded", reasons: ["storage.estimate() threw"], quotaBytes: null });
    expect(outboxSubstrateOk(p)).toBe(true);
  });

  it("wrong IDB version => no queue (schema the queue code does not understand) — re-anchored OFF-3: expected is now 4", () => {
    expect(outboxSubstrateOk(okProbe({ idbVersion: 5, state: "degraded", reasons: ["IndexedDB version is 5, expected 4"] }))).toBe(false);
  });

  it("missing object store => no queue", () => {
    expect(
      outboxSubstrateOk(
        okProbe({
          state: "degraded",
          reasons: ['IndexedDB object store "catalog" is missing'],
          idbStores: ["pendingTransactions", "cartDrafts"],
        }),
      ),
    ).toBe(false);
  });

  it("IDB unopenable (null version) => no queue", () => {
    expect(outboxSubstrateOk(okProbe({ idbVersion: null, idbStores: [], state: "degraded", reasons: ["idb open failed"] }))).toBe(false);
  });

  it("forced-unavailable lab fixture => no queue (leg 10's probe_force path)", () => {
    expect(
      outboxSubstrateOk({
        state: "degraded",
        reasons: ["Forced unavailable fixture (storage lab) — this is the degraded banner"],
        idbVersion: null,
        idbStores: [],
        persistSupported: false,
        persistGranted: false,
        quotaBytes: null,
        usageBytes: null,
        byOpTypeIndex: null,
        projections: null,
      }),
    ).toBe(false);
  });

  it("unasserted (idle/checking) => no queue — never promise without the assertion", () => {
    expect(
      outboxSubstrateOk({
        state: "idle",
        reasons: [],
        idbVersion: null,
        idbStores: [],
        persistSupported: false,
        persistGranted: null,
        quotaBytes: null,
        usageBytes: null,
        byOpTypeIndex: null,
        projections: null,
      }),
    ).toBe(false);
  });
});
