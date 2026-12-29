import { describe, expect, it, vi } from "vitest";

import type { CatalogCopyMeta } from "@/lib/offline/catalog-copy";
import { CATALOG_FORMAT, toCatalog, type CatalogPage, type CatalogRow } from "@/lib/register/catalog-rows";
import { createCatalogSync, FULL_REFRESH_MS, OVERLAP_MS, type CatalogState } from "@/lib/register/catalog-sync";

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
  const fetchPage = vi.fn<(r: { after?: string; since?: string }) => Promise<CatalogPage>>(async () => {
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
