/**
 * OFF-3 (t_0f3c3eee) — Z draft surface render pin (ADR-0003 acceptance 2
 * shape: every UI success state maps 1:1 to a durable put; the draft is
 * labeled DRAFT and never invents a server-closed state).
 *
 * Server-render over mocked hooks — no browser, node env (OFF-1 pattern).
 */
import { describe, it, expect, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

/** Module-level mock state (vi.mock factories may only close over `mock*`). */
const mockState: { entries: unknown[]; online: boolean } = { entries: [], online: true };

vi.mock("@/lib/offline/use-outbox", () => ({
  useOutbox: () => ({
    entries: mockState.entries,
    lastResult: null,
    reconciling: false,
    refresh: async () => {},
    syncNow: async () => {},
    poisonAttempts: 3,
  }),
}));
vi.mock("@/lib/offline/use-online-status", () => ({
  useOnlineStatus: () => ({ isOnline: mockState.online, checkConnectivity: async () => true }),
}));
vi.mock("@/lib/offline/idb-store", () => ({
  enqueueTypedOp: async () => {},
  getAckedOps: async () => [],
  getDayBaseline: async () => null,
  ackPendingOp: async () => "acked",
  saveDayBaseline: async () => {},
}));

const PROPS = {
  cashierName: "London",
  openingFloat: 100,
  onCloseDay: async () => {},
  onCancel: () => {},
};

const draftEntry = {
  id: "z1", opType: "z_close_draft", cart: {}, tenders: [], totals: null,
  timestamp: new Date().toISOString(), employeeName: "L", attempts: 0,
  held: true, lastError: "z_draft_awaiting_review",
  opPayload: { draftTotals: {}, drawerCounted: { cash: 42 } },
};

describe("OFF-3 Z draft panel render", () => {
  it("composer mode: DRAFT label present, never a server-closed claim; record gated on empty input", async () => {
    mockState.entries = [];
    mockState.online = true;
    const { ZDraftPanel } = await import("@/components/register/z-draft-panel");
    const html = renderToStaticMarkup(<ZDraftPanel {...PROPS} />);
    expect(html).toContain('data-testid="z-draft-panel"');
    expect(html).toContain('data-mode="composer"');
    expect(html).toContain("Z DRAFT — NOT SUBMITTED");
    expect(html).toContain("the day closes on the server only");
    expect(html).toContain('data-testid="z-record-draft"');
    expect(html).toContain("disabled");
    // the composer renders no close-day button (that lives in reconciliation)
    expect(html).not.toContain('data-testid="z-close-day"');
  });

  it("reconciliation mode: drafts listed, offline says reconnect, no close CTA before the server Z lands", async () => {
    mockState.entries = [draftEntry];
    mockState.online = false;
    vi.resetModules();
    const { ZDraftPanel } = await import("@/components/register/z-draft-panel");
    const html = renderToStaticMarkup(<ZDraftPanel {...PROPS} />);
    expect(html).toContain('data-mode="reconciliation"');
    expect(html).toContain("awaiting reconciliation");
    expect(html).toContain("reconnect to reconcile");
    expect(html).not.toContain('data-testid="z-close-day"');
  });

  it("draft ops never render as money queue rows in the projection's pending money count — drafts are counts-free", async () => {
    mockState.entries = [
      draftEntry,
      { id: "s1", opType: "sale", cart: {}, tenders: [{ type: "cash", amount: 12.5 }], totals: { grandTotal: 12.5 }, timestamp: new Date().toISOString(), employeeName: "L", attempts: 0 },
    ];
    mockState.online = false;
    vi.resetModules();
    const { ZDraftPanel } = await import("@/components/register/z-draft-panel");
    const html = renderToStaticMarkup(<ZDraftPanel {...PROPS} />);
    // the sale's money shows in the projection lines; the draft contributes none
    expect(html).toContain("$12.50");
    expect(html).toContain('data-testid="z-projection-lines"');
  });
});
