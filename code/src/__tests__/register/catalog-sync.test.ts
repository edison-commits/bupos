import { randomUUID } from "node:crypto";

import { describe, expect, it, vi } from "vitest";

import type { CatalogCopyMeta } from "@/lib/offline/catalog-copy";
import { CATALOG_FORMAT, toCatalog, type CatalogPage, type CatalogRow } from "@/lib/register/catalog-rows";
import { createCatalogSync, FULL_REFRESH_MS, OVERLAP_MS, PARALLEL_PARTS, splitRemaining, type CatalogRequest, type CatalogState } from "@/lib/register/catalog-sync";

const SCOPE = { organizationId: "org", locationId: "store" };
const NOW = Date.parse("2026-12-27T12:00:00Z");

const row = (id: string, change: { name?: string; price?: number; onHand?: number | null; favorite?: boolean } = {}): CatalogRow => [
  id, `p-${id}`, change.name ?? `Item ${id}`, `item-${id}`, "cat", true, change.favorite ?? false, null,
  `SKU-${id}`, `0${id}`, "M", "M", null, null, null, null, change.price ?? 10, true, change.onHand === undefined ? 5 : change.onHand,
];
const page = (rows: CatalogRow[], total: number, more: Partial<CatalogPage> = {}): CatalogPage => ({
  ...SCOPE, rows, next: null, total, asOf: new Date(NOW).toISOString(), ...more,
});
const meta = (change: Partial<CatalogCopyMeta> = {}): CatalogCopyMeta => ({
  ...SCOPE, format: CATALOG_FORMAT, asOf: new Date(NOW - 60_000).toISOString(), fullAt: NOW - 60_000, checkedAt: NOW - 60_000, ...change,
});

function setup(answers: (CatalogPage | Error)[], copy: { meta: CatalogCopyMeta; rows: CatalogRow[] } | null = null) {
  const states: CatalogState[] = [];
  const fetchPage = vi.fn<(r: CatalogRequest) => Promise<CatalogPage>>(async () => {
    const answer = answers.shift();
    if (!answer) throw new Error("No more answers");
    if (answer instanceof Error) throw answer;
    return answer;
  });
  const saveCopy = vi.fn(async (_meta: CatalogCopyMeta, _rows: Iterable<CatalogRow>, _replace: boolean) => undefined);
  const catalog = createCatalogSync(SCOPE, {
    fetchPage, saveCopy, readCopy: async () => copy, now: () => NOW, onChange: (s) => states.push(s),
  });
  return { catalog, fetchPage, saveCopy, states, last: () => states[states.length - 1] };
}

describe("register item sync", () => {
  it("fetches every part, and only calls the list complete at the end", async () => {
    const t = setup([page([row("1"), row("2")], 3, { next: "2" }), page([row("3")], 3)]);
    await t.catalog.sync();
    expect(t.fetchPage.mock.calls.map(([r]) => r.after)).toEqual([undefined, "2"]);
    expect(t.states.map((s) => [s.loaded, s.complete])).toEqual([[2, false], [3, false], [3, true]]);
    expect(t.states[0].variants).toHaveLength(2);
    expect(t.last().variants).toHaveLength(3);
    expect(t.saveCopy).toHaveBeenCalledWith(expect.objectContaining(SCOPE), expect.anything(), true);
  });

  /** A store of random ids that answers like the server does, `size` items at a time. */
  function bigStore(count: number, size: number, idOf: (i: number) => string = () => randomUUID()) {
    const all = Array.from({ length: count }, (_, i) => row(idOf(i))).sort((a, b) => (a[0] < b[0] ? -1 : 1));
    let open = 0;
    let most = 0;
    const answer = vi.fn(async ({ after, until }: CatalogRequest) => {
      most = Math.max(most, ++open);
      await new Promise((done) => setTimeout(done, 1));
      open--;
      const rows = all.filter((r) => (!after || r[0] > after) && (!until || r[0] <= until)).slice(0, size);
      return page(rows, count, { next: rows.length === size ? rows[size - 1][0] : null });
    });
    return { all, answer, most: () => most };
  }

  it("fetches a long list side by side, every item once and in order", async () => {
    const s = bigStore(3000, 400);
    const t = setup([]);
    t.fetchPage.mockImplementation(s.answer);
    await t.catalog.sync();
    expect(t.last()).toMatchObject({ complete: true, loaded: 3000 });
    expect(t.last().variants.map((v) => v.id)).toEqual(s.all.map((r) => r[0]));
    expect(s.most()).toBe(PARALLEL_PARTS);
    const loaded = t.states.map((x) => x.loaded);
    expect(loaded).toEqual([...loaded].sort((a, b) => a - b));
  });

  it("still gets every item when the ids are bunched together", async () => {
    const s = bigStore(500, 50, (i) => `00000001-0000-4000-8000-${i.toString(16).padStart(12, "0")}`);
    const t = setup([]);
    t.fetchPage.mockImplementation(s.answer);
    await t.catalog.sync();
    expect(t.last().variants.map((v) => v.id)).toEqual(s.all.map((r) => r[0]));
  });

  it("stops asking when one of the parts fails", async () => {
    const s = bigStore(4000, 100);
    const t = setup([]);
    t.fetchPage.mockImplementation(async (r) => {
      if (t.fetchPage.mock.calls.length === 3) throw new Error("cut off");
      return s.answer(r);
    });
    await t.catalog.sync();
    await new Promise((done) => setTimeout(done, 20));
    expect(t.last()).toMatchObject({ complete: false, failed: true });
    expect(t.fetchPage.mock.calls.length).toBeLessThanOrEqual(1 + PARALLEL_PARTS);
  });

  it("splits what is left into ranges that touch and don't overlap", () => {
    const from = "1fffffff-0000-4000-8000-000000000000";
    const ranges = splitRemaining(from, 27_479, 4000);
    expect(ranges).toHaveLength(8);
    expect(ranges[0].after).toBe(from);
    expect(ranges[7].until).toBeUndefined();
    for (let i = 1; i < 8; i++) expect(ranges[i].after).toBe(ranges[i - 1].until);
    expect(splitRemaining("ffffffff-0000-4000-8000-000000000000", 9000, 4000)).toHaveLength(1);
  });

  it("opens from the saved copy, then asks only for changes", async () => {
    const t = setup([page([row("2", { price: 12, onHand: 4 })], 2)], { meta: meta(), rows: [row("1"), row("2")] });
    await t.catalog.sync();
    expect(t.states[0]).toMatchObject({ complete: true, loaded: 2 });
    expect(t.fetchPage).toHaveBeenCalledTimes(1);
    expect(t.fetchPage.mock.calls[0][0].since).toBe(new Date(NOW - 60_000 - OVERLAP_MS).toISOString());
    expect(t.last().variants.find((v) => v.id === "2")?.price).toBe(12);
    expect(t.last().inventory.find((i) => i.productVariantId === "2")?.onHand).toBe(4);
    const [, saved, replace] = t.saveCopy.mock.calls[0];
    expect([...saved]).toHaveLength(1);
    expect(replace).toBe(false);
  });

  it("keeps the same list when an answer repeats what is already here", async () => {
    const t = setup([page([row("1")], 1)], { meta: meta(), rows: [row("1")] });
    await t.catalog.sync();
    expect(t.last().variants).toBe(t.states[0].variants);
    expect(t.last().checkedAt).toBe(NOW);
  });

  it("fetches everything again when an item was deleted", async () => {
    const t = setup([page([], 1), page([row("1")], 1)], { meta: meta(), rows: [row("1"), row("2")] });
    await t.catalog.sync();
    expect(t.fetchPage.mock.calls[1][0].since).toBeUndefined();
    expect(t.last().variants.map((v) => v.id)).toEqual(["1"]);
  });

  it("fetches everything again when the copy is old, and keeps selling from it meanwhile", async () => {
    const t = setup([page([row("1", { price: 20 })], 1)], { meta: meta({ fullAt: NOW - FULL_REFRESH_MS }), rows: [row("1")] });
    await t.catalog.sync();
    expect(t.fetchPage.mock.calls[0][0].since).toBeUndefined();
    expect(t.states.every((s) => s.complete)).toBe(true);
    expect(t.last().variants[0].price).toBe(20);
  });

  it("keeps selling from the copy when the server can't be reached", async () => {
    const t = setup([new Error("offline")], { meta: meta(), rows: [row("1")] });
    await t.catalog.sync();
    expect(t.last()).toMatchObject({ complete: true, failed: false, checkedAt: NOW - 60_000 });
  });

  it("says so when the first download fails, and can try again", async () => {
    const t = setup([page([row("1")], 2, { next: "1" }), new Error("cut off"), page([row("1"), row("2")], 2)]);
    await t.catalog.sync();
    expect(t.last()).toMatchObject({ complete: false, failed: true });
    expect(t.saveCopy).not.toHaveBeenCalled();
    await t.catalog.sync();
    expect(t.last()).toMatchObject({ complete: true, failed: false, loaded: 2 });
  });

  it("refuses items of another store", async () => {
    const t = setup([page([row("1")], 1, { locationId: "other" })]);
    await t.catalog.sync();
    expect(t.last()).toMatchObject({ complete: false, failed: true });
    expect(t.last().variants).toHaveLength(0);
  });

  it("syncs once more when a sale lands during a sync", async () => {
    const t = setup([page([row("1")], 1), page([row("1", { onHand: 4 })], 1)]);
    await Promise.all([t.catalog.sync(), t.catalog.sync(), t.catalog.sync()]);
    expect(t.fetchPage).toHaveBeenCalledTimes(2);
    expect(t.last().inventory[0].onHand).toBe(4);
  });

  it("puts favorites first, then names, and leaves uncounted stock out", () => {
    const catalog = toCatalog(
      [row("1", { name: "Pant 10" }), row("2", { name: "Pant 9", onHand: null }), row("3", { name: "Zip", favorite: true })],
      SCOPE,
    );
    expect(catalog.products.map((p) => p.name)).toEqual(["Zip", "Pant 9", "Pant 10"]);
    expect(catalog.inventory.map((i) => i.productVariantId)).toEqual(["1", "3"]);
  });
});
