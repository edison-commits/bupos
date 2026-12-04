/**
 * OFF-3 (t_0f3c3eee) — projection arithmetic property tests (ADR-0003
 * §Z-close acceptance: "pending+acked identity under injected op
 * orderings/shuffles").
 *
 * The day projection is a commutative fold over op contributions. These
 * tests pin the identity the reconciliation trust rests on:
 *
 *   fold(acked) + fold(pending)  is invariant under
 *     - permutation of either population (capture order, replay order,
 *       IDB getAll order — none may move money);
 *     - partition moves acked↔pending (an op acking between two reads);
 *     - regrouping (the delta fold associativity: baseline delta computed
 *       per-op or pre-folded per bucket is the same monoid element).
 */
import { describe, it, expect } from "vitest";
import {
  addContributions,
  contributionOf,
  foldContributions,
  projectDay,
  reconcileAgainstServerZ,
  toCents,
  Z_RECON_TOLERANCE,
  type OpContribution,
} from "@/lib/offline/z-day";

const EMPTY = {
  salesCount: 0, noSaleCount: 0, returnCount: 0, grossCents: 0, refundedCents: 0, tenderCents: {}, unknownCount: 0,
} as const;

/** Deterministic LCG — shuffled orders must be reproducible across runs. */
function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1_664_525 + 1_013_904_223) >>> 0;
    return s / 0x1_0000_0000;
  };
}

function shuffled<T>(xs: readonly T[], rnd: () => number): T[] {
  const out = [...xs];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/** A corpus of stored-entry shapes across EVERY op type + legacy + unknown. */
function corpus() {
  const sale = (grand: number, tenders: { type: string; amount: number }[], tag?: string) => ({
    opType: tag ?? "sale",
    totals: { grandTotal: grand },
    tenders,
  });
  return [
    sale(12.5, [{ type: "cash", amount: 12.5 }]),
    sale(20, [{ type: "card", amount: 20 }]),
    sale(3.33, [{ type: "cash", amount: 5 }, { type: "cash", amount: -1.67 }]),
    { opType: "no_sale" },
    { opType: "no_sale" },
    { opType: "return", opPayload: { returnTotal: -7.25 } },
    { opType: "return", opPayload: { returnTotal: 0.01 } },
    { opType: "approval_consume", opPayload: { approval: { id: "a" } } },
    { opType: "z_close_draft", opPayload: { draftTotals: {}, drawerCounted: { cash: 100 } } },
    { /* legacy row: no tag → sale by contract */ totals: { grandTotal: 9.99 }, tenders: [{ type: "card", amount: 9.99 }] },
    { opType: "mystery_tag", opPayload: {} },
  ];
}

describe("OFF-3 projection identity under injected orderings", () => {
  const entries = corpus();
  const contribs = entries.map((e) => contributionOf(e as never));

  const totalMoney = (c: OpContribution) =>
    c.grossCents + c.refundedCents + Object.values(c.tenderCents).reduce((s, v) => s + (v ?? 0), 0);

  it("the corpus folds to a fixed, hand-checked total", () => {
    const all = foldContriburesHelper(contribs);
    // sales 12.5+20+3.33+9.99 legacy; refunds 7.25+0.01; one unknown; counts.
    expect(all.salesCount).toBe(4);
    expect(all.noSaleCount).toBe(2);
    expect(all.returnCount).toBe(2);
    expect(all.grossCents).toBe(toCents(12.5 + 20 + 3.33 + 9.99));
    expect(all.refundedCents).toBe(toCents(7.26));
    expect(all.unknownCount).toBe(1);
    expect(all.tenderCents.cash).toBe(toCents(12.5 + 5 - 1.67));
    expect(all.tenderCents.card).toBe(toCents(20 + 9.99));
  });

  it("fold is invariant under 200 seeded shuffles of each population", () => {
    const baseline = foldContriburesHelper(contribs);
    for (let seed = 1; seed <= 200; seed++) {
      const rnd = lcg(seed * 7919);
      const a = shuffled(contribs, rnd);
      const b = shuffled(contribs, rnd);
      expect(foldContriburesHelper(a)).toEqual(baseline);
      expect(foldContriburesHelper(b)).toEqual(baseline);
    }
  });

  it("acked+pending partition moves never change the day total (ops acking between reads)", () => {
    for (let seed = 1; seed <= 200; seed++) {
      const rnd = lcg(seed * 104_729);
      const order = shuffled(contribs, rnd);
      const cut = Math.floor(rnd() * order.length);
      const pending = order.slice(0, cut);
      const acked = order.slice(cut);
      const dayA = projectDay({ baseline: null, ackedSince: acked, pending });
      // The same ops, a moment later: two more acked (partition moved right).
      const dayB = projectDay({
        baseline: null,
        ackedSince: [...acked, ...pending.slice(0, 2)],
        pending: pending.slice(2),
      });
      expect(dayB.totals).toEqual(dayA.totals);
      // ...and the raw fold of the whole corpus matches both.
      expect(dayA.totals).toEqual(foldContriburesHelper(contribs));
    }
  });

  it("regrouping is associative: per-bucket pre-folds equal the flat fold", () => {
    const rnd = lcg(42);
    const groups = [shuffled(contribs, rnd), shuffled(contribs, rnd), shuffled(contribs, rnd)];
    const flat = foldContriburesHelper(groups.flat());
    const nested = groups
      .map((g) => foldContriburesHelper(g))
      .reduce((a, b) => addContributions(a, b));
    expect(nested).toEqual(flat);
    expect(totalMoney(nested)).toBe(totalMoney(flat));
  });

  it("money never leaks: fold total equals the sum of per-entry contributions to the cent", () => {
    const perEntry = contribs.map(totalMoney).reduce((a, b) => a + b, 0);
    expect(totalMoney(foldContriburesHelper(contribs))).toBe(perEntry);
  });
});

/** helper alias keeping the long describe blocks readable */
function foldContriburesHelper(xs: readonly OpContribution[]): OpContribution {
  return foldContributions(xs);
}

describe("OFF-3 reconciliation both-directions rows", () => {
  const base = {
    basis: { baselineCapturedAt: null, ackedSinceCount: 0, pendingCount: 0 },
  };
  const proj = (totals: OpContribution) => ({ ...base, delta: totals, totals });
  const sale = (grand: number, kind = "cash") =>
    proj(contributionOf({ totals: { grandTotal: grand }, tenders: [{ type: kind, amount: grand }] }));

  it("clean books reconcile ok with zero blocking rows", () => {
    const res = reconcileAgainstServerZ({
      projection: sale(10),
      serverZ: { transactionCount: 1, gross: 10, refunded: 0, tenders: [{ type: "cash", count: 1, total: 10 }] },
    });
    expect(res.ok).toBe(true);
    expect(res.blockingCount).toBe(0);
  });

  it("server-side money the register cannot source is a blocking row (direction 2)", () => {
    const res = reconcileAgainstServerZ({
      projection: proj({ ...EMPTY, unknownCount: 0 }),
      serverZ: { transactionCount: 2, gross: 40, refunded: 0, tenders: [{ type: "card", count: 2, total: 40 }] },
    });
    expect(res.ok).toBe(false);
    const labels = res.rows.filter((r) => r.blocking).map((r) => r.label);
    expect(labels).toContain("transactions");
    expect(labels).toContain("gross sales");
    expect(labels).toContain("tender:card");
  });

  it("register-claimed money missing from the Z is a blocking row (direction 1)", () => {
    const res = reconcileAgainstServerZ({
      projection: sale(25),
      serverZ: { transactionCount: 0, gross: 0, refunded: 0, tenders: [] },
    });
    expect(res.ok).toBe(false);
    expect(res.rows.find((r) => r.label === "tender:cash")?.blocking).toBe(true);
  });

  it("sub-tolerance drift reconciles clean; over-tolerance blocks", () => {
    const z = (gross: number) => ({ transactionCount: 1, gross, refunded: 0, tenders: [{ type: "cash", count: 1, total: gross }] });
    // a sub-cent shadow dies in cent rounding; a whole cent is real drift
    expect(reconcileAgainstServerZ({ projection: sale(10), serverZ: z(10.004) }).ok).toBe(true);
    expect(reconcileAgainstServerZ({ projection: sale(10), serverZ: z(10.01) }).ok).toBe(false);
    expect(Z_RECON_TOLERANCE).toBe(0.005);
  });

  it("refunds tie the refunded line in both directions", () => {
    const res = reconcileAgainstServerZ({
      projection: proj(contributionOf({ opType: "return", opPayload: { returnTotal: -5 } })),
      serverZ: { transactionCount: 0, gross: 0, refunded: 5, tenders: [] },
    });
    expect(res.rows.find((r) => r.label === "refunded")?.blocking).toBe(false);
  });

  it("baseline + delta compose the day claim: a rebaselined register reconciles clean against the same Z", () => {
    // baseline captured with the sale already on it; the register's own delta
    // is empty -> the merged claim equals the Z, both directions.
    const z = { transactionCount: 1, gross: 10, refunded: 0, tenders: [{ type: "cash", count: 1, total: 10 }] };
    const res = reconcileAgainstServerZ({
      projection: projectDay({
        baseline: { capturedAt: "2026-12-03T10:00:00.000Z", lines: z },
        ackedSince: [],
        pending: [contributionOf({ opType: "z_close_draft", opPayload: {} })],
      }),
      serverZ: z,
    });
    expect(res.ok).toBe(true);
    expect(res.blockingCount).toBe(0);
    // ...and a NEW sale after the baseline shows as exactly one unit of drift
    const res2 = reconcileAgainstServerZ({
      projection: projectDay({
        baseline: { capturedAt: "2026-12-03T10:00:00.000Z", lines: z },
        ackedSince: [contributionOf({ totals: { grandTotal: 5 }, tenders: [{ type: "cash", amount: 5 }] })],
        pending: [],
      }),
      serverZ: z,
    });
    expect(res2.ok).toBe(false);
    expect(res2.rows.find((r) => r.label === "gross sales")?.diff).toBe(5);
  });
});
