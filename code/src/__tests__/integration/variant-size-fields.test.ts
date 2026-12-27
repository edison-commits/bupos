/** Waist, inseam and fit from the product API to what the register reads, on a real Postgres. */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { Pool } from "pg";

process.env.DATABASE_URL ??= "postgresql://postgres:postgres@localhost:54329/bupos_test";

const ORG = randomUUID();
const LOC = randomUUID();
const OWNER = randomUUID();
const CATEGORY = randomUUID();
const PRODUCT = randomUUID();
const actor = { id: OWNER, organizationId: ORG, roleKey: "owner", locationIds: [LOC] as string[] };

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/session", () => ({
  getAdminSession: async () => ({ session: { id: "s" }, employee: actor }),
  getRegisterSession: async () => null,
}));
vi.mock("@/lib/auth/step-up", () => ({ requireStepUp: async () => ({ ok: true }) }));

vi.mock("@/lib/authz", async (original) => ({
  ...(await original<object>()),
  requireAdminPermission: async () => ({ employee: actor }),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Error(`redirect ${to}`); } }));
process.env.USE_POSTGRES = "true";

const { editVariantAction } = await import("@/app/admin/actions");
const { POST } = await import("@/app/api/products/route");
const { pgReadVariants } = await import("@/lib/persistence/postgres-store");
let pool: Pool;

async function addVariant(variant: object) {
  const res = await POST(new NextRequest("http://localhost/api/products", {
    method: "POST",
    headers: { origin: "http://localhost", "content-type": "application/json" },
    body: JSON.stringify({ product_id: PRODUCT, variant: { price: 34.99, ...variant }, actorPassword: "x" }),
  }));
  expect(res.status, await res.clone().text()).toBe(201);
}

beforeAll(async () => {
  pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
  await pool.query(`INSERT INTO organizations (id, name, slug, legal_name, timezone, currency_code) VALUES ($1, 'Size Org', $2, 'Size LLC', 'America/New_York', 'USD')`, [ORG, `size-${ORG}`]);
  await pool.query(`INSERT INTO locations (id, organization_id, name, code, address1, city, region, postal_code, tax_rate) VALUES ($1, $2, 'Size Main', 'SIZ', '1 St', 'NY', 'NY', '10001', 0)`, [LOC, ORG]);
  await pool.query(`INSERT INTO employees (id, organization_id, role_key, first_name, last_name, display_name, email, pin_hint, is_active, location_ids) VALUES ($1, $2, 'owner', 'S', 'O', 'S O', $3, '', true, ARRAY[$4]::uuid[])`, [OWNER, ORG, `${OWNER}@size.test`, LOC]);
  await pool.query(`INSERT INTO categories (id, organization_id, name, slug, sort_order) VALUES ($1, $2, 'Pants', 'pants', 0)`, [CATEGORY, ORG]);
  await pool.query(`INSERT INTO products (id, organization_id, category_id, name, slug, is_active, is_touch_favorite) VALUES ($1, $2, $3, 'Work pant', 'work-pant', true, false)`, [PRODUCT, ORG, CATEGORY]);
});
afterAll(async () => { await pool.end(); });

it("stores the parts of a size and hands them to the register", async () => {
  await addVariant({ sku: "A", name: "typed", size_label: "32 x 30", fit: "Relaxed" });
  await addVariant({ sku: "B", name: "columns", waist: "34", inseam: "32" });
  await addVariant({ sku: "C", name: "plain", size_label: "M" });

  const expected = {
    A: { sizeLabel: "32 x 30 Relaxed", waist: "32", inseam: "30", fit: "Relaxed" },
    B: { sizeLabel: "34x32", waist: "34", inseam: "32", fit: undefined },
    C: { sizeLabel: "M", waist: undefined, inseam: undefined, fit: undefined },
  };
  for (const v of await pgReadVariants(ORG)) expect(v).toMatchObject(expected[v.sku as keyof typeof expected]);

  // The register loads its catalog through this function.
  const { rows } = await pool.query(`SELECT get_full_store($1::uuid) AS store`, [ORG]);
  const a = rows[0].store.variants.find((v: { sku: string }) => v.sku === "A");
  expect(a).toMatchObject({ size_label: "32 x 30 Relaxed", waist: "32", inseam: "30", fit: "Relaxed" });
});

it("editing a size keeps its parts in step and never drops an imported inseam", async () => {
  await addVariant({ sku: "U", name: "unhemmed", waist: "36", inseam: "Unhemmed" });
  const saved = async () => (await pool.query(
    `SELECT id, name, size_label, waist, inseam, fit FROM product_variants WHERE organization_id = $1 AND sku = 'U'`, [ORG])).rows[0];
  const edit = async (fields: Record<string, string>) => {
    const before = await saved();
    const form = new FormData();
    for (const [k, value] of Object.entries({
      variantId: before.id, name: "unhemmed", sku: "U", price: "34.99", isActive: "on",
      sizeLabel: "36xUnhemmed", sizeLabelBefore: "36xUnhemmed", waistBefore: "36", inseamBefore: "Unhemmed", ...fields,
    })) form.set(k, value);
    await expect(editVariantAction(form)).rejects.toThrow(/redirect \/admin\?notice/);
    return saved();
  };
  expect(await edit({ name: "renamed", fit: "Slim" })).toMatchObject({ name: "renamed", size_label: "36xUnhemmed Slim", waist: "36", inseam: "Unhemmed", fit: "Slim" });
  expect(await edit({ sizeLabel: "38x32" })).toMatchObject({ size_label: "38x32", waist: "38", inseam: "32", fit: null });
  expect(await edit({ sizeLabel: "L", fit: "Tall" })).toMatchObject({ size_label: "L Tall", waist: null, inseam: null, fit: "Tall" });
});
