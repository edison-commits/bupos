import "server-only";

import { cache } from "react";
import { STOCK_ALERT_LIMIT, type CustomerDisplayBrandingData, type LocalStoreData, type StoreOverview } from "@/lib/persistence/types";

const isPg = () => !!process.env.USE_POSTGRES;

async function loadJsonStore() {
  return import(/* turbopackIgnore: true */ "@/lib/persistence/json-store");
}

/**
 * The whole JSON-file store used in development without a database. With a
 * database there is no "read everything": use readStoreOverview, or a query for
 * the items a page needs.
 */
export async function readStore(): Promise<LocalStoreData> {
  if (isPg()) throw new Error("readStore is only for the JSON-file store; use readStoreOverview");
  const { readJsonStore } = await loadJsonStore();
  return readJsonStore();
}

// cache() deduplicates calls within a single React server request, so several
// reads in one page render only hit the DB once.
export const readStoreOverview = cache(async function readStoreOverview(orgId: string): Promise<StoreOverview> {
  if (isPg()) {
    const { readStoreFromPg } = await import("@/lib/persistence/postgres-read-store");
    return readStoreFromPg(orgId);
  }
  return overviewOf(await readStore());
});

/** The same totals the database adds up, for the JSON-file store. */
export function overviewOf(store: LocalStoreData): StoreOverview {
  const { products, variants, inventory, stocktakes: _s, stocktakeLines: _sl, transfers: _t, transferLines: _tl, ...rest } = store;
  const variantById = new Map(variants.map((v) => [v.id, v]));
  const productById = new Map(products.map((p) => [p.id, p]));
  const known = inventory.flatMap((level) => {
    const variant = variantById.get(level.productVariantId);
    return variant ? [{ level, variant, free: level.onHand - level.reserved }] : [];
  });
  return {
    ...rest,
    stock: [...new Set(known.map(({ level }) => level.locationId))].map((locationId) => {
      const here = known.filter(({ level }) => level.locationId === locationId);
      return {
        locationId,
        lowStock: here.filter(({ level }) => level.onHand > 0 && level.onHand <= level.reorderPoint).length,
        outOfStock: here.filter(({ level }) => level.onHand <= 0).length,
        atOrBelowReorder: here.filter(({ level }) => level.onHand <= level.reorderPoint).length,
        lowAfterReserved: here.filter(({ level, free }) => free <= level.reorderPoint).length,
        retailValue: here.reduce((sum, { variant, free }) => sum + free * variant.price, 0),
        costValue: here.reduce((sum, { variant, free }) => sum + free * (variant.cost ?? 0), 0),
      };
    }),
    stockAlerts: known
      .filter(({ level }) => level.onHand <= 0 || level.onHand < level.reorderPoint)
      .sort((a, b) => Number(b.level.reorderPoint > 0) - Number(a.level.reorderPoint > 0) || a.level.onHand - b.level.onHand)
      .slice(0, STOCK_ALERT_LIMIT)
      .map(({ level, variant }) => ({
        inventoryLevelId: level.id,
        productName: productById.get(variant.productId)?.name ?? "Unknown",
        variantName: variant.name,
        alertType: level.onHand <= 0 ? "out_of_stock" as const : "below_reorder" as const,
        onHand: level.onHand,
        reorderPoint: level.reorderPoint,
      })),
  };
}

export const readCustomerDisplayBranding = cache(async function readCustomerDisplayBranding(orgId: string): Promise<CustomerDisplayBrandingData> {
  if (isPg()) {
    const { readCustomerDisplayBrandingFromPg } = await import("@/lib/persistence/postgres-read-store");
    return readCustomerDisplayBrandingFromPg(orgId);
  }
  const store = await readStore();
  const location = store.locations.find((entry) => entry.isActive) ?? store.locations[0];
  const storeName = store.organization.name;
  return {
    storeName,
    locationName: location?.name ?? "",
    displayName: store.organization.customerDisplayDisplayName || storeName,
    welcomeText: store.organization.customerDisplayWelcomeText || "Welcome",
    idleMessage: store.organization.customerDisplayIdleMessage || "Ready to checkout",
    accentColor: store.organization.customerDisplayAccentColor || "#14b8a6",
  };
});

export async function writeStore(store: LocalStoreData) {
  if (isPg()) {
    // In PG mode, writes go through individual server-action PG functions.
    // This is a no-op to avoid filesystem access.
    return;
  }
  const { writeJsonStore } = await loadJsonStore();
  await writeJsonStore(store);
}

export async function mutateStore<T>(updater: (store: LocalStoreData) => Promise<T> | T): Promise<T> {
  const store = await readStore();
  const result = await updater(store);
  await writeStore(store);
  return result;
}

export async function getStorePath() {
  const { getJsonStorePath } = await loadJsonStore();
  return getJsonStorePath();
}
