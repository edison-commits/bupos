/**
 * OFF-1 (t_876665e6) — mixed-type queue render pin (ADR-0003: the operator
 * queue shows ALL pending ops with type, amount-if-any, and age; every
 * success state maps 1:1 to durable-put — the panel invents no state).
 *
 * Server-render (react-dom/server) over a mocked hook: no browser, no
 * jsdom — the same pattern level the suite's node env supports. The e2e
 * attrs contract (data-pending/held, strip copy) is pinned in e2e-web9.
 */
import { describe, it, expect, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const entries = [
  { id: "sale-1", opType: "sale", cart: {}, tenders: [], totals: { grandTotal: 12.5 }, timestamp: new Date(Date.now() - 30_000).toISOString(), employeeName: "A", attempts: 0 },
  { id: "ret-1", opType: "return", opPayload: { returnTotal: 3.25 }, cart: {}, tenders: [], totals: null, timestamp: new Date(Date.now() - 5 * 60_000).toISOString(), employeeName: "A", attempts: 1 },
  { id: "ap-1", opType: "approval_consume", opPayload: {}, cart: {}, tenders: [], totals: null, timestamp: new Date(Date.now() - 2 * 3600_000).toISOString(), employeeName: "A", attempts: 0, held: true },
];

vi.mock("@/lib/offline/use-outbox", () => ({
  useOutbox: () => ({ entries, lastResult: null, reconciling: false, refresh: async () => {}, syncNow: async () => {}, poisonAttempts: 3 }),
}));

describe("OFF-1 outbox panel renders the mixed-type queue", () => {
  it("every row carries its type badge, data-op-type, amount-if-any and age", async () => {
    const { OutboxPanel } = await import("@/components/register/outbox-panel");
    const html = renderToStaticMarkup(<OutboxPanel />);
    expect(html).toContain('data-op-type="sale"');
    expect(html).toContain('data-op-type="return"');
    expect(html).toContain('data-op-type="approval_consume"');
    expect(html).toContain("Return");
    expect(html).toContain("Approval");
    // amounts: sale grand total, return total, approval has none -> em-dash
    expect(html).toContain("$12.50");
    expect(html).toContain("$3.25");
    expect(html).toContain("—");
    // ages render (units, not blanks)
    expect(html).toMatch(/(\d+)s|(\d+)m|(\d+)h old/);
    expect(html).toContain("old");
  });

  it("held entries keep the HELD badge; strip counts reflect the mixed queue", async () => {
    const { OutboxPanel } = await import("@/components/register/outbox-panel");
    const html = renderToStaticMarkup(<OutboxPanel />);
    expect(html).toContain("outbox-held-badge");
    expect(html).toContain("NEED ATTENTION");
    expect(html).toContain('data-pending="2"'); // panel root: 2 non-held of 3
    expect(html).toContain('data-held="1"'); // panel root + the held approval row
  });
});
