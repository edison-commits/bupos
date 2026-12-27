import { NextResponse } from "next/server";
import { z } from "zod";
import { withAdminAuth } from "@/lib/api/with-auth";
import { checkRateLimit } from "@/lib/auth/rate-limit";
import { invalidateStoreCache } from "@/lib/persistence/postgres-read-store";
import { createPracticeCompany, getPracticeCompanyStatus } from "@/lib/practice/practice-company";

const bodySchema = z.object({ action: z.enum(["create", "reset"]) }).strict();

// Same permission as the register terminal link: whoever may set up a register
// may set up practice on it.
export const GET = withAdminAuth("employee.manage", async (_req, ctx) => {
  return NextResponse.json({ practice: await getPracticeCompanyStatus(ctx.orgId) });
});

export const POST = withAdminAuth("employee.manage", async (req, ctx) => {
  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid request" }, { status: 400 });

  // Each copy adds a full catalog to the database.
  if (!checkRateLimit(`practice-company:${ctx.orgId}`).allowed) {
    return NextResponse.json({ error: "Too many tries. Wait a minute and try again." }, { status: 429 });
  }

  const result = await createPracticeCompany({
    realOrgId: ctx.orgId,
    actorEmployeeId: ctx.employee.id,
    replaceExisting: parsed.data.action === "reset",
  });
  if (!result.ok) {
    return NextResponse.json(
      {
        error:
          result.reason === "already_exists"
            ? "Practice mode is already set up. Reload this page."
            : "Practice mode can't be set up for this company.",
      },
      { status: 409 },
    );
  }
  for (const id of result.retiredOrgIds) invalidateStoreCache(id);
  return NextResponse.json({ practice: await getPracticeCompanyStatus(ctx.orgId) });
});
