/**
 * Updates stock, cost, reorder point and item number of existing items from a
 * file (Products, Update from CSV). Adding items is PATCH /api/products.
 */
import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { checkImportGrant, IMPORT_GRANT_MS, mintImportGrant } from "@/lib/auth/import-grant";
import { requireStepUp } from "@/lib/auth/step-up";
import { withAdminAuth } from "@/lib/api/with-auth";
import { invalidateInventoryCache } from "@/lib/cache/inventory-cache";
import { refreshItemStatistics } from "@/lib/catalog/item-statistics";
import { locationLabel } from "@/lib/catalog/product-update-csv";
import { updateItems } from "@/lib/catalog/update-items";
import { hasPermission } from "@/lib/domain/permissions";
import { safeErr } from "@/lib/logging/safe-err";
import { invalidateProductsCache, invalidateVariantsCache } from "@/lib/persistence/postgres-store";
import { orgTx } from "@/lib/supabase-rest";
import { checkRateLimit } from "@/lib/auth/rate-limit";
import { productBulkUpdateSchema, validateBody } from "@/lib/validation/schemas";

const fail = (error: string, status: number) => NextResponse.json({ error }, { status });

export const POST = withAdminAuth("catalog.manage", async (request, ctx) => {
  const { orgId, employee } = ctx;
  if (!hasPermission(employee.roleKey, "pricing.manage") || !hasPermission(employee.roleKey, "inventory.adjust")) {
    return fail("Only an owner or manager can update stock and costs from a file.", 403);
  }
  if (!checkRateLimit(`products:bulk-update:${orgId}:${employee.id}`, { maxAttempts: 60, windowMs: 60_000 }).allowed) {
    return fail("Too many requests. Try again shortly.", 429);
  }
  const body = await request.json().catch(() => null);
  const input = validateBody(productBulkUpdateSchema, body);
  if (!input.success) return fail(input.error, 400);
  const { rows, rows_after: rowsAfter = 0, replace_moved: replaceMoved = false, update_grant: grant } = input.data;

  // Stock belongs to a location.
  const locationId = input.data.location_id ?? ctx.locationId;
  if (!locationId) return fail("Choose the store this stock belongs to. Nothing was changed.", 400);
  if (input.data.location_id && ctx.allowedLocations && !ctx.allowedLocations.includes(locationId)) {
    return fail("You are not assigned to that store. Nothing was changed.", 403);
  }

  // The first request checks the password; its answer covers the rest of the file.
  const holder = { orgId, employeeId: employee.id, sessionId: ctx.session.id, locationId, action: "update" as const };
  let expiresAt = grant ? await checkImportGrant(grant, holder, rows.length + rowsAfter) : null;
  if (!expiresAt) {
    const stepUp = await requireStepUp({
      actorId: employee.id, orgId, actorPassword: input.data.actorPassword, bucketKey: "variant-price-stepup",
    });
    if (!stepUp.ok) return fail(stepUp.error, stepUp.status);
    expiresAt = Date.now() + IMPORT_GRANT_MS;
  }
  const updateGrant = rowsAfter > 0 ? await mintImportGrant(holder, rowsAfter, expiresAt) : undefined;

  const client = await orgTx(orgId);
  try {
    const { rows: [location] } = await client.query(
      `SELECT name, city, code FROM locations WHERE id = $1 AND organization_id = $2 AND is_active = true`,
      [locationId, orgId],
    );
    if (!location) {
      await client.query("ROLLBACK");
      return fail("That store is not active. Nothing was changed.", 400);
    }
    const result = await updateItems(client, { orgId, locationId, employeeId: employee.id }, rows, replaceMoved);
    const { notes, ...counts } = result;
    await client.query(
      `INSERT INTO audit_events (id, organization_id, location_id, actor_employee_id, entity_type, entity_id, event_kind, payload, created_at)
       VALUES ($1, $2, $3, $4, 'product_catalog', $2, 'catalog_update', $5, now())`,
      [randomUUID(), orgId, locationId, employee.id, JSON.stringify({ total: rows.length, ...counts, notes: notes.length, replace_moved: replaceMoved })],
    );
    await client.query("COMMIT");
    if (counts.updated > 0) await refreshItemStatistics(client);
    invalidateProductsCache(orgId);
    invalidateVariantsCache(orgId);
    invalidateInventoryCache(orgId);
    return NextResponse.json({ ...result, location_name: locationLabel(location), update_grant: updateGrant });
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    if ((error as { code?: string })?.code === "23505") {
      return fail("The catalog changed while the update was running. Nothing from this batch was changed; try again.", 409);
    }
    console.error("Bulk item update failed:", safeErr(error));
    return fail("The update failed. Nothing from this batch was changed.", 500);
  } finally {
    client.release();
  }
});
