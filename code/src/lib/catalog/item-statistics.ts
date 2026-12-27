import "server-only";

import { safeErr } from "@/lib/logging/safe-err";

/**
 * Tells Postgres how many items there are now. Call it after a commit that
 * added many. Postgres catches up by itself within a minute or so, but until
 * then it plans as if a store with a full catalog had one item, and loading
 * the register ran past the 30-second statement limit. If this fails the items
 * are still saved, so it only logs.
 */
export async function refreshItemStatistics(client: { query: (sql: string) => Promise<unknown> }): Promise<void> {
  try {
    await client.query("ANALYZE products, product_variants, inventory_levels");
  } catch (error) {
    console.error("Item statistics were not refreshed:", safeErr(error));
  }
}
