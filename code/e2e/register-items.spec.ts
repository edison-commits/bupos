/**
 * The register loads its items apart from the page and keeps a copy in the
 * browser: it opens from that copy, picks up changes, and still sells when the
 * items can't be fetched.
 */
import { expect, test, type Page } from "@playwright/test";
import { Pool } from "pg";
import { SEED } from "./global-setup";

const DATABASE_URL =
  process.env.DATABASE_URL ?? "postgresql://postgres:postgres@localhost:54329/bupos_test";

const CASHIER = "e2e44444-4444-4444-8444-4444444447a1";
const MANAGER = "e2e44444-4444-4444-8444-4444444447a2";
// Its own account, with a fresh address per run: sign-in attempts are rate
// limited per email, and the other specs share the SEED admin's allowance.
const EMAIL = `e2e-items-${Date.now()}@bupos.test`;
const PRODUCT = "e2e88888-8888-4888-8888-8888888888a1";
const VARIANT = "e2e99999-9999-4999-8999-9999999999a1";
const ITEMS_URL = "**/api/register/catalog*";

let pool: Pool;

const closeDrawers = () =>
  pool.query(`UPDATE shifts SET status = 'closed', closed_at = now() WHERE organization_id = $1 AND status = 'open'`, [SEED.orgId]);

test.beforeAll(async () => {
  pool = new Pool({ connectionString: DATABASE_URL, max: 2 });
  for (const [id, role, name, email] of [
    [CASHIER, "cashier", "Ida Items", `${CASHIER}@bupos.test`],
    [MANAGER, "owner", "Items Owner", EMAIL],
  ]) {
    await pool.query(
      `INSERT INTO employees (id, organization_id, role_key, first_name, last_name, display_name, email, pin_hint, is_active, location_ids)
       VALUES ($1, $2, $3, split_part($4, ' ', 1), split_part($4, ' ', 2), $4, $5, '', true, ARRAY[$6]::uuid[])
       ON CONFLICT (id) DO UPDATE SET email = EXCLUDED.email`,
      [id, SEED.orgId, role, name, email, SEED.locationId],
    );
  }
  // Same password as the SEED admin.
  await pool.query(
    `INSERT INTO auth_credentials (employee_id, email, password_hash)
     SELECT $1, $2, password_hash FROM auth_credentials WHERE employee_id = $3
     ON CONFLICT (employee_id) DO UPDATE SET email = EXCLUDED.email, password_hash = EXCLUDED.password_hash`,
    [MANAGER, EMAIL, SEED.employeeId],
  );
  await pool.query(
    `INSERT INTO products (id, organization_id, category_id, name, slug, is_active, is_touch_favorite)
     VALUES ($1, $2, $3, 'Synced Shirt', 'synced-shirt', true, true)
     ON CONFLICT (id) DO UPDATE SET is_active = true, updated_at = now()`,
    [PRODUCT, SEED.orgId, SEED.categoryId],
  );
  await pool.query(
    `INSERT INTO product_variants (id, organization_id, product_id, sku, barcode, name, price, is_active)
     VALUES ($1, $2, $3, 'SYNC-1', '0881234567890', 'M', 20, true)
     ON CONFLICT (id) DO UPDATE SET price = 20, updated_at = now()`,
    [VARIANT, SEED.orgId, PRODUCT],
  );
  await pool.query(
    `INSERT INTO inventory_levels (organization_id, product_variant_id, location_id, on_hand, reserved, reorder_point)
     VALUES ($1, $2, $3, 9, 0, 0) ON CONFLICT (product_variant_id, location_id) DO UPDATE SET on_hand = 9, updated_at = now()`,
    [SEED.orgId, VARIANT, SEED.locationId],
  );
  await closeDrawers();
});

test.afterAll(async () => {
  await closeDrawers();
  await pool.query(`UPDATE products SET is_active = false, updated_at = now() WHERE id = $1`, [PRODUCT]);
  await pool.end();
});

const scan = async (page: Page, code: string) => {
  await page.getByTestId("scan-box").fill(code);
  await page.getByTestId("scan-box").press("Enter");
};

test("the register opens from its saved items and keeps them up to date", async ({ page, request, baseURL }) => {
  test.setTimeout(120_000);
  const headers = { Origin: new URL(baseURL!).origin };
  const login = await request.post("/api/auth/login", { headers, data: { email: EMAIL, password: SEED.password } });
  expect(login.ok(), await login.text()).toBe(true);
  const link = (await (await request.get("/api/register-terminal-link", { headers })).json()) as { path: string };
  const tile = page.getByTestId("tile-synced-shirt");
  const loading = page.getByTestId("items-loading");

  // The first download fails: the register says so and can try again.
  await page.route(ITEMS_URL, (route) => route.abort());
  await page.goto(link.path);
  await page.getByTestId("clock-in-name").filter({ hasText: "Ida Items" }).click();
  await expect(page.getByTestId("start-drawer")).toBeVisible({ timeout: 30_000 });
  await page.getByTestId("starting-cash").getByRole("textbox").click();
  for (const key of ["numpad-key-1", "numpad-done"]) await page.getByTestId(key).click();
  await page.getByTestId("open-drawer").click();
  await expect(page.getByTestId("start-drawer")).toBeHidden({ timeout: 15_000 });
  await expect(loading).toContainText("could not be loaded");
  await scan(page, "881234567890");
  await expect(page.getByText("Items are still loading")).toBeVisible();
  await expect(page.getByTestId("cart-row")).toHaveCount(0);
  await page.unroute(ITEMS_URL);
  await loading.getByRole("button", { name: "Try again" }).click();
  await expect(tile).toContainText("9 left");
  await expect(loading).toHaveCount(0);

  // A sale brings the new stock count without fetching every item again.
  const requests: string[] = [];
  page.on("request", (r) => { if (r.url().includes("/api/register/catalog")) requests.push(r.url()); });
  await scan(page, "881234567890");
  await expect(page.getByTestId("cart-row")).toHaveCount(1);
  await page.getByTestId("take-payment").click();
  await page.getByTestId("pad-quick-0").click();
  await page.getByTestId("pad-confirm").click();
  await expect(page.getByTestId("receipt-stub")).toBeVisible({ timeout: 15_000 });
  await page.getByTestId("receipt-new-sale").click();
  await expect(tile).toContainText("8 left");
  expect(requests.length).toBeGreaterThan(0);
  expect(requests.every((url) => url.includes("since="))).toBe(true);

  // A new price is there after a reload, and the page itself carries no items.
  await pool.query(`UPDATE product_variants SET price = 25, updated_at = now() WHERE id = $1`, [VARIANT]);
  const html = await (await page.request.get("/register")).text();
  expect(html).not.toContain("Synced Shirt");
  await page.reload();
  await expect(tile).toContainText("$25.00");

  // The items can't be fetched, so the register opens and sells from its copy.
  await page.route(ITEMS_URL, (route) => route.abort());
  await page.reload();
  await expect(tile).toContainText("$25.00");
  await expect(loading).toHaveCount(0);
  await scan(page, "SYNC-1");
  await expect(page.getByTestId("cart-row")).toContainText("$25.00");
});
