/**
 * Picking sizes at the live register: pants by waist and inseam, one color at
 * a time, with the last unit, an empty size, and the network off.
 */
import { expect, test } from "@playwright/test";
import { Pool } from "pg";
import { SEED } from "./global-setup";

const DATABASE_URL =
  process.env.DATABASE_URL ?? "postgresql://postgres:postgres@localhost:54329/bupos_test";

const CASHIER = "e2e44444-4444-4444-8444-4444444444f1";
const MANAGER = "e2e44444-4444-4444-8444-4444444444f2";
// Its own account, with a fresh address per run: sign-in attempts are rate
// limited per email, and the other specs share the SEED admin's allowance.
const EMAIL = `e2e-size-grid-${Date.now()}@bupos.test`;
const PANTS = "e2e88888-8888-4888-8888-8888888888d1";
/** SKU, size, color, stock. No inventory row at all when stock is null. */
const SIZES: [string, string, string, number | null][] = [
  ["GRID-N-30-30", "30x30", "Navy", 5],
  ["GRID-N-32-30", "32x30", "Navy", 1],
  ["GRID-N-32-32", "32x32", "Navy", 0],
  ["GRID-N-34-32", "34x32", "Navy", null],
  ["GRID-B-32-30", "32x30", "Black", 4],
];

let pool: Pool;

const closeDrawers = () =>
  pool.query(`UPDATE shifts SET status = 'closed', closed_at = now() WHERE organization_id = $1 AND status = 'open'`, [SEED.orgId]);

test.beforeAll(async () => {
  pool = new Pool({ connectionString: DATABASE_URL, max: 2 });
  await pool.query(
    `INSERT INTO employees (id, organization_id, role_key, first_name, last_name, display_name, email, pin_hint, is_active, location_ids)
     VALUES ($1, $2, 'cashier', 'Gia', 'Grid', 'Gia Grid', $3, '', true, ARRAY[$4]::uuid[]) ON CONFLICT (id) DO NOTHING`,
    [CASHIER, SEED.orgId, `${CASHIER}@bupos.test`, SEED.locationId],
  );
  await pool.query(
    `INSERT INTO employees (id, organization_id, role_key, first_name, last_name, display_name, email, pin_hint, is_active, location_ids)
     VALUES ($1, $2, 'owner', 'Grid', 'Owner', 'Grid Owner', $3, '', true, ARRAY[$4]::uuid[])
     ON CONFLICT (id) DO UPDATE SET email = EXCLUDED.email`,
    [MANAGER, SEED.orgId, EMAIL, SEED.locationId],
  );
  // Same password as the SEED admin.
  await pool.query(
    `INSERT INTO auth_credentials (employee_id, email, password_hash)
     SELECT $1, $2, password_hash FROM auth_credentials WHERE employee_id = $3
     ON CONFLICT (employee_id) DO UPDATE SET email = EXCLUDED.email, password_hash = EXCLUDED.password_hash`,
    [MANAGER, EMAIL, SEED.employeeId],
  );
  await pool.query(
    `INSERT INTO products (id, organization_id, category_id, name, slug, is_active, is_touch_favorite)
     VALUES ($1, $2, $3, 'Grid Work Pant', 'grid-work-pant', true, false) ON CONFLICT (id) DO UPDATE SET is_active = true`,
    [PANTS, SEED.orgId, SEED.categoryId],
  );
  for (const [i, [sku, size, color, stock]] of SIZES.entries()) {
    const id = `e2e99999-9999-4999-8999-9999999999d${i}`;
    await pool.query(
      `INSERT INTO product_variants (id, organization_id, product_id, sku, name, size_label, color_label, price, is_active)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 34.99, true) ON CONFLICT (id) DO NOTHING`,
      [id, SEED.orgId, PANTS, sku, `${size} / ${color}`, size, color],
    );
    if (stock === null) continue;
    await pool.query(
      `INSERT INTO inventory_levels (organization_id, product_variant_id, location_id, on_hand, reserved, reorder_point)
       VALUES ($1, $2, $3, $4, 0, 0) ON CONFLICT (product_variant_id, location_id) DO UPDATE SET on_hand = EXCLUDED.on_hand`,
      [SEED.orgId, id, SEED.locationId, stock],
    );
  }
  await closeDrawers();
});

test.afterAll(async () => {
  await closeDrawers();
  await pool.query(`UPDATE products SET is_active = false WHERE id = $1`, [PANTS]);
  await pool.end();
});

test("pants are picked by waist and inseam", async ({ page, request, context, baseURL }) => {
  test.setTimeout(120_000);
  const headers = { Origin: new URL(baseURL!).origin };
  const login = await request.post("/api/auth/login", { headers, data: { email: EMAIL, password: SEED.password } });
  expect(login.ok(), await login.text()).toBe(true);
  const link = (await (await request.get("/api/register-terminal-link", { headers })).json()) as { path: string };
  await page.goto(link.path);
  await page.getByTestId("clock-in-name").filter({ hasText: "Gia Grid" }).click();
  await expect(page.getByTestId("start-drawer")).toBeVisible({ timeout: 30_000 });
  await page.getByTestId("starting-cash").getByRole("textbox").click();
  for (const key of ["numpad-key-1", "numpad-done"]) await page.getByTestId(key).click();
  await page.getByTestId("open-drawer").click();
  await expect(page.getByTestId("start-drawer")).toBeHidden({ timeout: 15_000 });

  const grid = page.getByTestId("size-grid");
  const question = page.getByTestId("size-grid-ask");
  await page.getByTestId("tile-grid-work-pant").click();
  await grid.getByRole("button", { name: "Navy", exact: true }).click();
  await expect(grid.getByRole("columnheader")).toHaveText(["Waist", "30", "32", "34"]);
  await expect(grid.getByRole("rowheader")).toHaveText(["Inseam 30", "Inseam 32"]);

  // The grid stays open, and the last unit can only be added once.
  await page.getByTestId("variant-GRID-N-32-30").click();
  await expect(page.getByTestId("cart-row")).toHaveCount(1);
  await page.getByTestId("variant-GRID-N-32-30").click();
  await expect(question).toContainText("already in this sale");

  await page.getByTestId("variant-GRID-N-32-32").click();
  await expect(question).toContainText("shows 0 in stock");
  await page.getByTestId("variant-GRID-N-34-32").click();
  await expect(question).toContainText("has no stock count");

  // Escape closes the question first, then the grid.
  await page.keyboard.press("Escape");
  await expect(question).toHaveCount(0);
  await expect(grid).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(grid).toHaveCount(0);
  await expect(page.getByTestId("cart-row")).toHaveCount(1);

  await context.setOffline(true);
  await page.getByTestId("tile-grid-work-pant").click();
  await grid.getByRole("button", { name: "Black", exact: true }).click();
  await expect(grid).toContainText("You are offline");
  await page.getByTestId("variant-GRID-B-32-30").click();
  await expect(page.getByTestId("cart-row")).toHaveCount(2);
  await context.setOffline(false);
});
