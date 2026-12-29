import "server-only";

import type { orgTx } from "@/lib/supabase-rest";
import { barcodeKey } from "./barcode";
import type { ImportProblem } from "./product-csv";
import { isStandInSku, type ProductUpdateRow, type UpdateResponse } from "./product-update-csv";

type Client = Pick<Awaited<ReturnType<typeof orgTx>>, "query">;
interface Item { id: string; sku: string; barcode: string | null; cost: string | null; price: string }
interface Level { id: string; product_variant_id: string; on_hand: number; reorder_point: number; moved: boolean }

/**
 * Sets stock, cost, reorder point and item number on items BUPOS already has.
 *
 * Runs inside the caller's transaction. A count that BUPOS has changed since
 * it was loaded (a sale, a delivery, a stocktake) is newer than the file, so
 * it is kept unless `replaceMoved` is set.
 */
export async function updateItems(
  client: Client,
  scope: { orgId: string; locationId: string; employeeId: string },
  rows: ProductUpdateRow[],
  replaceMoved: boolean,
): Promise<Omit<UpdateResponse, "location_name" | "update_grant">> {
  const { orgId, locationId, employeeId } = scope;
  const notes: ImportProblem[] = [];

  const { rows: items } = await client.query<Item>(
    `SELECT id, sku, barcode, cost, price FROM product_variants WHERE organization_id = $1 AND is_active`,
    [orgId],
  );
  const bySku = new Map(items.map((i) => [i.sku.toLowerCase(), i]));
  // null: two items share the barcode, so it can't say which one is meant.
  const byBarcode = new Map<string, Item | null>();
  for (const item of items) {
    const key = barcodeKey(item.barcode);
    if (key) byBarcode.set(key, byBarcode.has(key) ? null : item);
  }

  const found = new Map<string, { item: Item; row: ProductUpdateRow; note: (message: string) => void }>();
  for (const row of rows) {
    const note = (message: string) => { notes.push({ row: row.row_number, name: row.name ?? row.sku ?? row.barcode ?? row.current_sku ?? "", message }); };
    const named = row.current_sku ? bySku.get(row.current_sku.toLowerCase()) : undefined;
    const scanned = row.barcode ? byBarcode.get(barcodeKey(row.barcode)) : undefined;
    const numbered = row.sku ? bySku.get(row.sku.toLowerCase()) : undefined;
    if (row.current_sku && !named) { note(`No item in BUPOS has the SKU "${row.current_sku}"`); continue; }
    if (scanned === null && !named) { note(`More than one item in BUPOS has the barcode "${row.barcode}"`); continue; }
    if (named && scanned && named !== scanned) { note("Its SKU and its barcode belong to two different items"); continue; }
    const item = named ?? scanned ?? numbered;
    if (!item) { note("Not in BUPOS yet. Add it with Import CSV"); continue; }
    // The number alone matched, but the item it found carries another barcode.
    if (item === numbered && !named && !scanned && row.barcode && item.barcode) {
      note(`Item number "${row.sku}" has a different barcode in BUPOS`); continue;
    }
    if (found.has(item.id)) { note("The same item is in the file more than once. Only the first row was used"); continue; }
    found.set(item.id, { item, row, note });
  }

  // Sales lock stock rows in this same order, so the two can't deadlock.
  const forStock = [...found.values()].filter(({ row }) => row.stock !== undefined || row.reorder_point !== undefined).map(({ item }) => item.id).sort();
  const levels = new Map<string, Level>();
  if (forStock.length > 0) {
    await client.query(
      `INSERT INTO inventory_levels (organization_id, location_id, product_variant_id, on_hand, reserved, reorder_point)
       SELECT $1, $2, t.id, 0, 0, 0 FROM unnest($3::uuid[]) WITH ORDINALITY AS t(id, n) ORDER BY t.n
       ON CONFLICT (product_variant_id, location_id) DO NOTHING`,
      [orgId, locationId, forStock],
    );
    await client.query(
      `SELECT id FROM inventory_levels
        WHERE organization_id = $1 AND location_id = $2 AND product_variant_id = ANY($3::uuid[])
        ORDER BY product_variant_id FOR UPDATE`,
      [orgId, locationId, forStock],
    );
    // Read after the lock, so a sale that was just finishing is seen.
    const { rows: locked } = await client.query<Level>(
      `SELECT il.id, il.product_variant_id, il.on_hand, il.reorder_point, moved.id IS NOT NULL AS moved
         FROM inventory_levels il
         LEFT JOIN (SELECT DISTINCT inventory_level_id AS id FROM inventory_adjustments
                     WHERE organization_id = $1 AND location_id = $2 AND reason <> 'opening_stock') moved ON moved.id = il.id
        WHERE il.organization_id = $1 AND il.location_id = $2 AND il.product_variant_id = ANY($3::uuid[])`,
      [orgId, locationId, forStock],
    );
    for (const level of locked) levels.set(level.product_variant_id, level);
  }

  const takenSkus = new Set(bySku.keys());
  const itemChanges: { id: string; sku: string; cost: string | null }[] = [];
  const levelChanges: { id: string; variantId: string; onHand: number; delta: number; reorder: number }[] = [];
  const count = { updated: 0, unchanged: 0, stock_changed: 0, cost_changed: 0, sku_changed: 0, reorder_changed: 0, price_differs: 0 };

  for (const { item, row, note } of found.values()) {
    let { sku, cost } = item;
    if (row.sku && row.sku.toLowerCase() !== item.sku.toLowerCase()) {
      if (!isStandInSku(item.sku)) note(`It keeps its SKU "${item.sku}". The file has item number "${row.sku}"`);
      else if (takenSkus.has(row.sku.toLowerCase())) note(`Item number "${row.sku}" is already used by another item`);
      else { sku = row.sku; takenSkus.add(sku.toLowerCase()); count.sku_changed++; }
    }
    // Costs are kept to the cent, so 6.254 in the file is the same as 6.25 here.
    if (row.cost !== undefined && (cost === null || row.cost.toFixed(2) !== Number(cost).toFixed(2))) {
      cost = row.cost.toFixed(2);
      count.cost_changed++;
    }
    if (row.price !== undefined && row.price.toFixed(2) !== Number(item.price).toFixed(2)) count.price_differs++;
    const itemChanged = sku !== item.sku || cost !== item.cost;
    if (itemChanged) itemChanges.push({ id: item.id, sku, cost });

    let levelChanged = false;
    const level = levels.get(item.id);
    if (level) {
      let onHand = level.on_hand;
      if (row.stock !== undefined && row.stock !== onHand) {
        if (level.moved && !replaceMoved) note(`Stock stays at ${onHand}, because it changed in BUPOS after it was loaded. The file has ${row.stock}`);
        else { onHand = row.stock; count.stock_changed++; }
      }
      const reorder = row.reorder_point ?? level.reorder_point;
      if (reorder !== level.reorder_point) count.reorder_changed++;
      levelChanged = onHand !== level.on_hand || reorder !== level.reorder_point;
      if (levelChanged) levelChanges.push({ id: level.id, variantId: item.id, onHand, delta: onHand - level.on_hand, reorder });
    }
    if (itemChanged || levelChanged) count.updated++;
    else count.unchanged++;
  }

  // Registers only ask for rows whose updated_at moved.
  if (levelChanges.length > 0) {
    await client.query(
      `WITH changed AS (
         UPDATE inventory_levels il SET on_hand = t.on_hand, reorder_point = t.reorder_point, updated_at = now()
           FROM unnest($4::uuid[], $5::int[], $6::int[]) AS t(id, on_hand, reorder_point)
          WHERE il.id = t.id AND il.organization_id = $1
       )
       INSERT INTO inventory_adjustments (organization_id, inventory_level_id, product_variant_id, location_id, employee_id, reason, delta, resulting_on_hand)
       SELECT $1, t.id, t.variant_id, $2, $3, 'opening_stock', t.delta, t.on_hand
         FROM unnest($4::uuid[], $7::uuid[], $5::int[], $8::int[]) AS t(id, variant_id, on_hand, delta)
        WHERE t.delta <> 0`,
      [
        orgId, locationId, employeeId, levelChanges.map((l) => l.id), levelChanges.map((l) => l.onHand),
        levelChanges.map((l) => l.reorder), levelChanges.map((l) => l.variantId), levelChanges.map((l) => l.delta),
      ],
    );
  }
  if (itemChanges.length > 0) {
    await client.query(
      `UPDATE product_variants v SET sku = t.sku, cost = t.cost, updated_at = now()
         FROM unnest($2::uuid[], $3::text[], $4::numeric[]) AS t(id, sku, cost)
        WHERE v.id = t.id AND v.organization_id = $1`,
      [orgId, itemChanges.map((i) => i.id), itemChanges.map((i) => i.sku), itemChanges.map((i) => i.cost)],
    );
  }
  return { ...count, notes };
}
