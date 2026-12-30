import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";

import { getRegisterSession } from "@/lib/auth/session";
import { hasPermission } from "@/lib/domain/permissions";
import { safeErr } from "@/lib/logging/safe-err";
import { readCatalogPage } from "@/lib/register/catalog-query";

const querySchema = z.object({
  // Any 128 bits: where the register splits the list is not always a real item.
  after: z.guid().optional(),
  until: z.guid().optional(),
  since: z.iso.datetime({ offset: true }).optional(),
});

/**
 * The register's items, prices and stock, one part at a time.
 *
 * Uses the register sign-in alone, not withDualAuth: a manager's back office
 * sign-in on the same computer would pick another store's stock. The answer
 * names its company and store, so a tab left open across a sign-in change can
 * tell that it is not for it.
 */
export async function GET(request: NextRequest): Promise<Response> {
  const headers = { "Cache-Control": "no-store, private" };
  const session = await getRegisterSession();
  if (!session?.employee) return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers });
  if (!hasPermission(session.employee.roleKey, "register.open")) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403, headers });
  }
  const query = querySchema.safeParse(Object.fromEntries(request.nextUrl.searchParams));
  if (!query.success) return NextResponse.json({ error: "Invalid request" }, { status: 400, headers });

  try {
    const page = await readCatalogPage({
      organizationId: session.employee.organizationId,
      locationId: session.location.id,
      ...query.data,
    });
    return new Response(page, { headers: { ...headers, "Content-Type": "application/json" } });
  } catch (e: unknown) {
    console.error("[api/register/catalog] failed:", safeErr(e));
    return NextResponse.json({ error: "Could not load the items" }, { status: 500, headers });
  }
}
