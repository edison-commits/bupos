"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { ActionError, answer, type ActionResult } from "@/lib/admin/action-result";
import { requireAdminPermission } from "@/lib/authz";
import { clearKvRateLimit } from "@/lib/auth/kv-rate-limit";
import { clearRateLimit } from "@/lib/auth/rate-limit";
import { requireStepUp } from "@/lib/auth/step-up";
import type { DbClient } from "@/lib/register/register-payments";
import { orgTx } from "@/lib/supabase-rest";
import { randomUUID } from "@/lib/uuid";

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Enter the start and end times.");
const date = z.iso.date("Enter the first and last dates.");

const discountSchema = z.object({
  name: z.string().trim().min(1, "Give the discount a name.").max(80, "Use a shorter name."),
  mode: z.enum(["percent", "fixed"]),
  value: z.number("Enter how much to take off.").positive("Enter how much to take off.").max(10_000, "That is too much to take off.")
    .refine((n) => Math.abs(n * 100 - Math.round(n * 100)) < 1e-6, "Use at most two decimals."),
  scope: z.enum(["all", "category", "products"]),
  categoryId: z.uuid().nullable(),
  productIds: z.array(z.uuid()).max(500, "Choose at most 500 products, or use a category."),
  schedule: z.discriminatedUnion("type", [
    z.object({ type: z.literal("weekly"), days: z.array(z.number().int().min(0).max(6)).min(1, "Choose at least one day."), from: time, to: time })
      .refine((s) => s.to > s.from, "The end time must be after the start time."),
    z.object({ type: z.literal("dates"), from: date, to: date })
      .refine((s) => s.to >= s.from, "The last date can't be before the first."),
  ]),
  isActive: z.boolean(),
}).refine((d) => d.mode === "fixed" || d.value <= 100, "A percentage can't be more than 100.")
  .refine((d) => d.scope !== "category" || d.categoryId, "Choose a category.")
  .refine((d) => d.scope !== "products" || d.productIds.length > 0, "Choose at least one product.");

export type ScheduledDiscountInput = z.input<typeof discountSchema>;

const STEP_UP = "scheduled-discount-stepup";

interface Actor { orgId: string; employeeId: string }

/** Every scheduled discount works on any number of sales, so turning one on asks for a password, like an unlimited promo code. */
async function requirePricing(actorPassword: string | undefined, askPassword: boolean): Promise<Actor> {
  const { employee } = await requireAdminPermission("pricing.manage");
  if (askPassword) {
    const stepUp = await requireStepUp({
      actorId: employee.id, orgId: employee.organizationId, actorPassword: actorPassword ?? "",
      bucketKey: STEP_UP,
    });
    if (!stepUp.ok) throw new ActionError(stepUp.error);
    // The limit is for guessing. Someone setting up a season's sales gives the right password many times.
    clearRateLimit(`${STEP_UP}:${employee.id}`);
    await clearKvRateLimit(`${STEP_UP}:${employee.id}`).catch(() => {});
  }
  return { orgId: employee.organizationId, employeeId: employee.id };
}

async function inTransaction(actor: Actor, work: (client: DbClient) => Promise<void>) {
  const client = await orgTx(actor.orgId);
  try {
    await work(client);
    await client.query("COMMIT");
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
  revalidatePath("/admin");
  revalidatePath("/register");
}

/** Sales already rung up keep the old terms, so a change retires the row instead of editing it. */
async function retire(client: DbClient, actor: Actor, id: string) {
  const { rows } = await client.query(
    `UPDATE scheduled_discounts SET retired_at = now()
      WHERE id = $1 AND organization_id = $2 AND retired_at IS NULL RETURNING id`,
    [id, actor.orgId],
  );
  if (rows.length === 0) throw new ActionError("Someone else changed this discount. Reload the page to see it.");
}

async function audit(client: DbClient, actor: Actor, id: string, kind: string, payload: Record<string, unknown>) {
  await client.query(
    `INSERT INTO audit_events (id, organization_id, location_id, actor_employee_id, entity_type, entity_id, event_kind, payload, created_at)
     VALUES ($1, $2, NULL, $3, 'scheduled_discount', $4, $5, $6, now())`,
    [randomUUID(), actor.orgId, actor.employeeId, id, kind, JSON.stringify(payload)],
  );
}

/** Adds a discount, or replaces the one with `replacesId`. */
export async function saveScheduledDiscountAction(
  input: ScheduledDiscountInput,
  replacesId: string | null,
  actorPassword?: string,
): Promise<ActionResult> {
  return answer("saveScheduledDiscountAction", async () => {
    const parsed = discountSchema.safeParse(input);
    if (!parsed.success) throw new ActionError(parsed.error.issues[0].message);
    if (replacesId !== null && !z.uuid().safeParse(replacesId).success) throw new ActionError("That discount was not found.");
    const d = parsed.data;
    const actor = await requirePricing(actorPassword, true);

    await inTransaction(actor, async (client) => {
      if (d.scope === "category") {
        const { rows } = await client.query(`SELECT 1 FROM categories WHERE id = $1 AND organization_id = $2`, [d.categoryId, actor.orgId]);
        if (rows.length === 0) throw new ActionError("That category was not found.");
      }
      const productIds = d.scope === "products" ? [...new Set(d.productIds)] : [];
      if (productIds.length > 0) {
        const { rows } = await client.query(
          `SELECT count(*)::int AS n FROM products WHERE id = ANY($1::uuid[]) AND organization_id = $2`, [productIds, actor.orgId],
        );
        if (rows[0].n !== productIds.length) throw new ActionError("One of the products was not found.");
      }
      if (replacesId) await retire(client, actor, replacesId);

      const id = randomUUID();
      const weekly = d.schedule.type === "weekly" ? d.schedule : null;
      const dates = d.schedule.type === "dates" ? d.schedule : null;
      await client.query(
        `INSERT INTO scheduled_discounts
           (id, organization_id, name, mode, value, scope, category_id, product_ids,
            weekdays, start_time, end_time, start_date, end_date, is_active, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8::uuid[], $9::smallint[], $10::time, $11::time, $12::date, $13::date, $14, $15)`,
        [
          id, actor.orgId, d.name, d.mode, d.value, d.scope, d.scope === "category" ? d.categoryId : null, productIds,
          weekly ? [...new Set(weekly.days)].sort() : null, weekly?.from ?? null, weekly?.to ?? null,
          dates?.from ?? null, dates?.to ?? null, d.isActive, actor.employeeId,
        ],
      );
      await audit(client, actor, id, "scheduled_discount_saved", { ...d, replaces: replacesId });
    });
  });
}

export async function deleteScheduledDiscountAction(id: string): Promise<ActionResult> {
  return answer("deleteScheduledDiscountAction", async () => {
    if (!z.uuid().safeParse(id).success) throw new ActionError("That discount was not found.");
    const actor = await requirePricing(undefined, false);
    await inTransaction(actor, async (client) => {
      await retire(client, actor, id);
      await audit(client, actor, id, "scheduled_discount_deleted", {});
    });
  });
}

/** Pausing takes effect without a password; turning one back on needs it. */
export async function setScheduledDiscountActiveAction(id: string, isActive: boolean, actorPassword?: string): Promise<ActionResult> {
  return answer("setScheduledDiscountActiveAction", async () => {
    if (!z.uuid().safeParse(id).success) throw new ActionError("That discount was not found.");
    const actor = await requirePricing(actorPassword, isActive);
    await inTransaction(actor, async (client) => {
      await retire(client, actor, id);
      const { rows } = await client.query(
        `INSERT INTO scheduled_discounts
           (organization_id, name, mode, value, scope, category_id, product_ids,
            weekdays, start_time, end_time, start_date, end_date, is_active, created_by)
         SELECT organization_id, name, mode, value, scope, category_id, product_ids,
                weekdays, start_time, end_time, start_date, end_date, $3, $4
           FROM scheduled_discounts WHERE id = $1 AND organization_id = $2
         RETURNING id`,
        [id, actor.orgId, isActive, actor.employeeId],
      );
      await audit(client, actor, rows[0].id, isActive ? "scheduled_discount_resumed" : "scheduled_discount_paused", { replaces: id });
    });
  });
}
