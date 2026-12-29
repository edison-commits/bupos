import "server-only";

import type { Cart } from "@/lib/cart/types";
import { promoSaleTime } from "./promo-rules";
import type { DbClient } from "./register-payments";
import { covers, isRunning, lineDiscountFrom, type DiscountSchedule, type ScheduledDiscount } from "./scheduled-discounts";

type Row = Record<string, unknown>;

const COLUMNS = `sd.id, sd.name, sd.mode, sd.value::float8 AS value, sd.scope, sd.category_id, sd.product_ids,
  sd.weekdays, to_char(sd.start_time, 'HH24:MI') AS start_time, to_char(sd.end_time, 'HH24:MI') AS end_time,
  sd.start_date::text AS start_date, sd.end_date::text AS end_date, sd.is_active`;

function fromRow(r: Row): ScheduledDiscount {
  const schedule: DiscountSchedule = r.weekdays
    ? { type: "weekly", days: (r.weekdays as (number | string)[]).map(Number), from: r.start_time as string, to: r.end_time as string }
    : { type: "dates", from: r.start_date as string, to: r.end_date as string };
  return {
    id: r.id as string,
    name: r.name as string,
    mode: r.mode as ScheduledDiscount["mode"],
    value: Number(r.value),
    scope: r.scope as ScheduledDiscount["scope"],
    categoryId: (r.category_id as string | null) ?? null,
    productIds: (r.product_ids as string[] | null) ?? [],
    schedule,
    isActive: r.is_active as boolean,
  };
}

/** The store's current scheduled discounts, paused ones included, newest first. */
export async function readScheduledDiscounts(orgId: string): Promise<ScheduledDiscount[]> {
  if (!process.env.USE_POSTGRES) return [];
  const { orgQuery } = await import("@/lib/supabase-rest");
  const { rows } = await orgQuery(
    orgId,
    `SELECT ${COLUMNS} FROM scheduled_discounts sd
      WHERE sd.organization_id = $1 AND sd.retired_at IS NULL ORDER BY sd.created_at DESC, sd.id`,
    [orgId],
  );
  return (rows as Row[]).map(fromRow);
}

/** Clocks differ a little, and a sale can be paid for minutes after it was rung up. */
const LEEWAY_MS = 10 * 60 * 1000;

/**
 * Replaces every scheduled discount on the sale with its saved terms. Returns
 * why the sale can't go through, or null. This has to run before the total or
 * the manager check, which leaves scheduled discounts out.
 */
export async function settleScheduledDiscounts(client: DbClient, orgId: string, cart: Cart, now: number): Promise<string | null> {
  const lines = cart.items.filter((i) => i.lineDiscount?.scheduledId !== undefined);
  if (lines.length === 0) return null;
  const ids = [...new Set(lines.map((i) => String(i.lineDiscount!.scheduledId)))];
  const uuid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
  if (!ids.every((id) => uuid.test(id))) return "One of the discounts on this sale isn't valid.";

  const { rows } = await client.query(
    `SELECT ${COLUMNS}, sd.retired_at, o.timezone
       FROM scheduled_discounts sd JOIN organizations o ON o.id = sd.organization_id
      WHERE sd.id = ANY($1::uuid[]) AND sd.organization_id = $2`,
    [ids, orgId],
  );
  const { rows: products } = await client.query(
    `SELECT v.id, v.product_id, p.category_id
       FROM product_variants v JOIN products p ON p.id = v.product_id AND p.organization_id = $2
      WHERE v.id = ANY($1::uuid[]) AND v.organization_id = $2`,
    [lines.map((i) => i.productVariantId), orgId],
  );
  const rowById = new Map(rows.map((r) => [r.id as string, r as Row]));
  const productByVariant = new Map(products.map((p) => [p.id as string, { productId: p.product_id as string, categoryId: p.category_id as string }]));

  const soldAt = promoSaleTime(cart.updatedAt, now);
  for (const item of lines) {
    const row = rowById.get(String(item.lineDiscount!.scheduledId));
    const product = productByVariant.get(item.productVariantId);
    if (!row || !product || item.overridePrice !== undefined || item.bundleId || item.promoCodeId) {
      return `The discount on ${item.productName} can't be used. Remove the item and add it again.`;
    }
    const discount = fromRow(row);
    const retired = row.retired_at !== null && new Date(row.retired_at as string).getTime() + LEEWAY_MS < soldAt;
    const running = [soldAt, soldAt - LEEWAY_MS, soldAt + LEEWAY_MS]
      .some((at) => isRunning(discount, at, (row.timezone as string) || "UTC"));
    if (retired || !running || !covers(discount, product)) {
      return `"${discount.name}" has changed or isn't running now. Check the new total and try again.`;
    }
    item.lineDiscount = lineDiscountFrom(discount, item.quantity);
  }
  return null;
}

export interface ScheduledDiscountList {
  discounts: ScheduledDiscount[];
  /** Names of the products the discounts are limited to. */
  productNames: Record<string, string>;
}

/** For the back office, which has no product list loaded. */
export async function readScheduledDiscountList(orgId: string): Promise<ScheduledDiscountList> {
  const discounts = await readScheduledDiscounts(orgId);
  const ids = [...new Set(discounts.flatMap((d) => d.productIds))];
  if (ids.length === 0) return { discounts, productNames: {} };
  const { orgQuery } = await import("@/lib/supabase-rest");
  const { rows } = await orgQuery(orgId, `SELECT id, name FROM products WHERE id = ANY($1::uuid[]) AND organization_id = $2`, [ids, orgId]);
  return { discounts, productNames: Object.fromEntries((rows as Row[]).map((r) => [r.id as string, r.name as string])) };
}
