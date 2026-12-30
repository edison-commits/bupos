/**
 * Take sold items out of stock. Every register sale goes through here: online
 * checkout, the new items in an exchange, sales replayed after being offline, and
 * items set aside for a layaway.
 *
 * A sale is never refused because of the count. The customer has the item in
 * hand, so the count is wrong, and the register has already warned the cashier.
 * The count goes below zero so a delivery that is received late still adds up.
 *
 * Runs inside the caller's transaction.
 */
type Queryable = { query: (text: string, values?: unknown[]) => Promise<unknown> };

export async function takeSoldStock(
  client: Queryable,
  sale: {
    organizationId: string;
    locationId: string;
    employeeId: string;
    /** Units sold per variant. Add up repeated lines first. */
    quantities: Map<string, number>;
    reason?: "sale" | "layaway_hold";
  },
): Promise<void> {
  // One fixed order, so two sales of the same items can't deadlock.
  const variantIds = [...sale.quantities.keys()].sort();
  if (variantIds.length === 0) return;
  const deltas = variantIds.map((id) => -sale.quantities.get(id)!);

  // An item never stocked at this store has no row yet, so this inserts one.
  await client.query(
    `WITH sold AS (
       INSERT INTO inventory_levels AS il (organization_id, product_variant_id, location_id, on_hand)
       SELECT $1, pv.id, $2, delta.qty
         FROM unnest($4::uuid[], $5::int[]) WITH ORDINALITY AS delta(variant_id, qty, n)
         JOIN product_variants pv ON pv.id = delta.variant_id AND pv.organization_id = $1
        ORDER BY delta.n
       ON CONFLICT (product_variant_id, location_id)
       DO UPDATE SET on_hand = il.on_hand + EXCLUDED.on_hand, updated_at = now()
         WHERE il.organization_id = $1
       RETURNING il.id, il.product_variant_id, il.on_hand
     )
     INSERT INTO inventory_adjustments
       (organization_id, inventory_level_id, product_variant_id, location_id, employee_id, reason, delta, resulting_on_hand)
     SELECT $1, sold.id, sold.product_variant_id, $2, $3, $6, delta.qty, sold.on_hand
       FROM sold
       JOIN unnest($4::uuid[], $5::int[]) AS delta(variant_id, qty) ON delta.variant_id = sold.product_variant_id`,
    [sale.organizationId, sale.locationId, sale.employeeId, variantIds, deltas, sale.reason ?? "sale"],
  );
}
