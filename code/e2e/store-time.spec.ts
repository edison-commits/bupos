/**
 * Times follow the store's clock, whatever the device's clock is set to. The
 * browser here is in Tokyo and the store is in California, so a time drawn in
 * the device's zone, or in the server's, lands on another day.
 */
import crypto from "node:crypto";
import { expect, test } from "@playwright/test";
import { Pool } from "pg";
import { SEED } from "./global-setup";
import { submitSignIn } from "./sign-in";

const DATABASE_URL =
  process.env.DATABASE_URL ?? "postgresql://postgres:postgres@localhost:54329/bupos_test";

test.use({ timezoneId: "Asia/Tokyo" });

const run = Date.now().toString(36).toUpperCase();
// Its own account: sign-in attempts are limited per email, and other specs share SEED's.
const EMAIL = `e2e-store-time-${run.toLowerCase()}@bupos.test`;
const [EMPLOYEE, SHIFT, SUPPLIER, PRODUCT, VARIANT] = Array.from({ length: 5 }, () => crypto.randomUUID());
let pool: Pool;

test.beforeAll(async () => {
  pool = new Pool({ connectionString: DATABASE_URL, max: 2 });
  await pool.query(
    `INSERT INTO employees (id, organization_id, role_key, first_name, last_name, display_name, email, pin_hint, is_active, location_ids)
     VALUES ($1, $2, 'owner', 'Store', 'Clock', 'Store Clock', $3, '', true, ARRAY[$4]::uuid[])`,
    [EMPLOYEE, SEED.orgId, EMAIL, SEED.locationId],
  );
  await pool.query(
    `INSERT INTO auth_credentials (employee_id, email, password_hash)
     SELECT $1, $2, password_hash FROM auth_credentials WHERE employee_id = $3`,
    [EMPLOYEE, EMAIL, SEED.employeeId],
  );
  // 9:05 AM to 5:20 PM in California. By UTC it closes the next day.
  await pool.query(
    `INSERT INTO shifts (id, organization_id, location_id, employee_id, status, opened_at, closed_at, opening_float)
     VALUES ($1, $2, $3, $4, 'closed', '2026-02-10T17:05:00Z', '2026-02-11T01:20:00Z', 100)`,
    [SHIFT, SEED.orgId, SEED.locationId, EMPLOYEE],
  );
  await pool.query(`INSERT INTO suppliers (id, organization_id, name) VALUES ($1, $2, $3)`, [SUPPLIER, SEED.orgId, `Supplier ${run}`]);
  await pool.query(
    `INSERT INTO products (id, organization_id, category_id, name, slug, description, is_active) VALUES ($1, $2, $3, $4, $5, '', true)`,
    [PRODUCT, SEED.orgId, SEED.categoryId, `Apron ${run}`, `apron-${run.toLowerCase()}`],
  );
  await pool.query(
    `INSERT INTO product_variants (id, organization_id, product_id, sku, name, price, is_active) VALUES ($1, $2, $3, $4, 'Black', 12, true)`,
    [VARIANT, SEED.orgId, PRODUCT, `APRON-${run}`],
  );
});

test.afterAll(async () => {
  await pool.query(`DELETE FROM purchase_orders WHERE supplier_id = $1`, [SUPPLIER]);
  await pool.query(`DELETE FROM suppliers WHERE id = $1`, [SUPPLIER]);
  await pool.query(`DELETE FROM products WHERE id = $1`, [PRODUCT]);
  await pool.query(`DELETE FROM shifts WHERE id = $1`, [SHIFT]);
  // Its sign-in is in the audit log, so the account is switched off rather than deleted.
  await pool.query(`UPDATE employees SET is_active = false WHERE id = $1`, [EMPLOYEE]);
  await pool.end();
});

test("a device in another time zone still shows the store's times and dates", async ({ page }) => {
  test.setTimeout(120_000);
  await submitSignIn(page, EMAIL, SEED.password);
  await page.waitForURL("**/admin", { timeout: 60_000 });

  await test.step("a shift opens and closes at store time", async () => {
    await page.goto("/admin/shifts");
    await page.locator('input[type="date"]').fill("2026-02-10");
    const row = page.getByRole("row").filter({ hasText: /Feb 10, 2026, 9:05\sAM/ });
    await expect(row).toContainText(/Feb 10, 2026, 5:20\sPM/, { timeout: 30_000 });
  });

  await test.step("a new order keeps the delivery date that was picked", async () => {
    await page.goto("/admin/purchase-orders");
    await page.getByRole("button", { name: "Create PO" }).first().click();
    await page.locator("select").filter({ hasText: `Supplier ${run}` }).selectOption(SUPPLIER);
    await page.locator('input[type="date"]').fill("2027-03-15");
    await page.getByPlaceholder("Search by SKU or product name").fill(`APRON-${run}`);
    await page.getByRole("button", { name: new RegExp(`APRON-${run}`) }).click();
    await page.getByPlaceholder("0", { exact: true }).first().fill("3");
    await page.getByPlaceholder("0.00", { exact: true }).first().fill("6");
    await page.getByRole("button", { name: "Add Line Item" }).click();
    await page.getByRole("button", { name: "Create PO" }).last().click();
    await expect(page.getByPlaceholder("Search by SKU or product name")).toHaveCount(0);
    await page.getByText(`Supplier ${run}`).first().click();
    await expect(page.getByText("Mar 15, 2027")).toBeVisible();
    await expect(page.getByText("3 ordered / 0 received")).toBeVisible();
    await expect(page.getByText("Invalid Date")).toHaveCount(0);
  });
});
