import "server-only";
import { getPool } from "@/lib/supabase-rest";

/**
 * Which store the live site runs, for the places where nobody has signed in:
 * the shared access code, customer sign-up and the customer screen.
 *
 * The deploy names it by its owner's address in SITE_ACCESS_OWNER_EMAIL.
 * BUPOS_ORG_ID is the private preview's store, which can be a different one,
 * so it only counts when no owner is named.
 */
export async function liveStoreOwner(): Promise<{ employeeId: string; organizationId: string } | null> {
  const ownerEmail = process.env.SITE_ACCESS_OWNER_EMAIL?.trim();
  const configuredOrgId = process.env.BUPOS_ORG_ID?.trim();
  if (!ownerEmail && !configuredOrgId) return null;

  const pool = await getPool();
  const { rows } = await pool.query(
    `SELECT id, organization_id FROM employees
      WHERE ${ownerEmail ? "lower(email) = lower($1)" : "organization_id = $1::uuid"}
        AND role_key = 'owner' AND is_active = true
      ORDER BY created_at, id LIMIT 1`,
    [ownerEmail || configuredOrgId],
  );
  const owner = rows[0] as { id: string; organization_id: string } | undefined;
  return owner ? { employeeId: owner.id, organizationId: owner.organization_id } : null;
}

/**
 * The store that public pages show and save to, or null if none is set up. A
 * named owner who can't be found is null too: saving a customer to some other
 * store would be worse than turning them away.
 */
export async function publicStoreOrgId(): Promise<string | null> {
  if (!process.env.SITE_ACCESS_OWNER_EMAIL?.trim()) return process.env.BUPOS_ORG_ID?.trim() || null;
  return (await liveStoreOwner())?.organizationId ?? null;
}
