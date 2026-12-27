import { beforeEach, describe, expect, it, vi } from "vitest";
import { IDBFactory } from "fake-indexeddb";

import { deleteCatalogCopy, readCatalogCopy, saveCatalogCopy, type CatalogCopyMeta } from "@/lib/offline/catalog-copy";
import { setPracticeScope } from "@/lib/practice/practice-scope";
import { CATALOG_FORMAT, type CatalogRow } from "@/lib/register/catalog-rows";

const SCOPE = { organizationId: "org", locationId: "store" };
const META: CatalogCopyMeta = { ...SCOPE, format: CATALOG_FORMAT, asOf: "2026-12-27T12:00:00Z", fullAt: 1, checkedAt: 1 };
const row = (id: string, price = 10): CatalogRow => [
  id, `p-${id}`, "Pant", "pant", "cat", true, false, null, id, null, "M", null, null, null, null, null, price, true, 1,
];

describe("saved copy of the items", () => {
  beforeEach(() => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    vi.stubGlobal("window", globalThis);
    setPracticeScope(false);
  });

  it("saves changes over the items already there", async () => {
    await saveCatalogCopy(META, [row("1"), row("2")], true);
    await saveCatalogCopy({ ...META, asOf: "2026-12-27T13:00:00Z" }, [row("2", 12)], false);
    const copy = await readCatalogCopy(SCOPE);
    expect(copy?.rows.map((r) => [r[0], r[16]])).toEqual([["1", 10], ["2", 12]]);
    expect(copy?.meta.asOf).toBe("2026-12-27T13:00:00Z");
  });

  it("a whole new list drops items that are gone", async () => {
    await saveCatalogCopy(META, [row("1"), row("2")], true);
    await saveCatalogCopy(META, [row("2")], true);
    expect((await readCatalogCopy(SCOPE))?.rows.map((r) => r[0])).toEqual(["2"]);
  });

  it("never hands one company's or store's items to another", async () => {
    await saveCatalogCopy(META, [row("1")], true);
    expect(await readCatalogCopy({ ...SCOPE, organizationId: "other" })).toBeNull();
    expect(await readCatalogCopy({ ...SCOPE, locationId: "other" })).toBeNull();
  });

  it("ignores a copy saved in an older format", async () => {
    await saveCatalogCopy({ ...META, format: CATALOG_FORMAT - 1 }, [row("1")], true);
    expect(await readCatalogCopy(SCOPE)).toBeNull();
  });

  it("keeps practice items apart, and deletes only those", async () => {
    await saveCatalogCopy(META, [row("1")], true);
    setPracticeScope(true);
    expect(await readCatalogCopy(SCOPE)).toBeNull();
    await saveCatalogCopy(META, [row("2")], true);
    await deleteCatalogCopy("practice");
    expect(await readCatalogCopy(SCOPE)).toBeNull();
    setPracticeScope(false);
    expect((await readCatalogCopy(SCOPE))?.rows).toHaveLength(1);
  });
});
