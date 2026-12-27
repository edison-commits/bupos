/**
 * The register's exceptions, start to finish: sell an item the count says is
 * out of stock, take items back without a receipt for store credit and for
 * cash, and run a special order from its deposit to pickup.
 */
import { expect, test, type Page } from "@playwright/test";
import crypto from "node:crypto";
import { Pool } from "pg";
import { SEED } from "./global-setup";

const DATABASE_URL =
  process.env.DATABASE_URL ?? "postgresql://postgres:postgres@localhost:54329/bupos_test";

const CASHIER = "e2e44444-4444-4444-8444-4444444449e1";
const MANAGER = "e2e44444-4444-4444-8444-4444444449e2";
const MANAGER_EMAIL = `${MANAGER}@bupos.test`;
const MANAGER_PIN = "531864";
const PRODUCT = "e2e88888-8888-4888-8888-8888888889e1";
const VARIANT = "e2e99999-9999-4999-8999-9999999998e1";

/** Same format as `hashSecret` in the app. */
function hash(secret: string): string {
  const salt = crypto.randomBytes(16);
  return `${salt.toString("hex")}:${crypto.pbkdf2Sync(secret, salt, 100_000, 64, "sha256").toString("hex")}`;
}

let pool: Pool;
const lastName = `Vega${Date.now()}`;
const customerId = crypto.randomUUID();

const closeDrawers = () =>
  pool.query(`UPDATE shifts SET status = 'closed', closed_at = now() WHERE organization_id = $1 AND status = 'open'`, [SEED.orgId]);

test.beforeAll(async () => {
  pool = new Pool({ connectionString: DATABASE_URL, max: 2 });
  for (const [id, role, name] of [[CASHIER, "cashier", "Exa"], [MANAGER, "manager", "Max"]]) {
    await pool.query(
      `INSERT INTO employees (id, organization_id, role_key, first_name, last_name, display_name, email, pin_hint, is_active, location_ids)
       VALUES ($1, $2, $3, $4, 'Exception', $4 || ' Exception', $5, '', true, ARRAY[$6]::uuid[])
       ON CONFLICT (id) DO NOTHING`,
      [id, SEED.orgId, role, name, `${id}@bupos.test`, SEED.locationId],
    );
  }
  await pool.query(
    `INSERT INTO auth_credentials (employee_id, email, pin_hash, password_hash) VALUES ($1, $2, $3, $4)
     ON CONFLICT (employee_id) DO UPDATE SET pin_hash = EXCLUDED.pin_hash, password_hash = EXCLUDED.password_hash`,
    [MANAGER, MANAGER_EMAIL, hash(MANAGER_PIN), hash(SEED.password)],
  );
  await pool.query(
    `INSERT INTO products (id, organization_id, category_id, name, slug, is_active)
     VALUES ($1, $2, $3, 'Lab Coat', 'lab-coat', true) ON CONFLICT (id) DO NOTHING`,
    [PRODUCT, SEED.orgId, SEED.categoryId],
  );
  await pool.query(
    `INSERT INTO product_variants (id, organization_id, product_id, sku, name, size_label, color_label, price, cost, is_active)
     VALUES ($1, $2, $3, 'LAB-WHITE-M', 'Lab Coat · M · White', 'M', 'White', 30, 11, true) ON CONFLICT (id) DO NOTHING`,
    [VARIANT, SEED.orgId, PRODUCT],
  );
  await pool.query(
    `INSERT INTO inventory_levels (organization_id, product_variant_id, location_id, on_hand) VALUES ($1, $2, $3, 0)
     ON CONFLICT (product_variant_id, location_id) DO UPDATE SET on_hand = 0`,
    [SEED.orgId, VARIANT, SEED.locationId],
  );
  await pool.query(
    `INSERT INTO customers (id, organization_id, first_name, last_name, phone, is_active) VALUES ($1, $2, 'Rosa', $3, '555-0177', true)`,
    [customerId, SEED.orgId, lastName],
  );
  await closeDrawers();
});

test.afterAll(async () => {
  await closeDrawers();
  await pool.end();
});

const onHand = async () =>
  (await pool.query(`SELECT on_hand FROM inventory_levels WHERE product_variant_id = $1 AND location_id = $2`, [VARIANT, SEED.locationId])).rows[0].on_hand;

async function chooseCustomer(page: Page) {
  await page.getByRole("button", { name: "Choose customer" }).click();
  await page.getByTestId("customer-search").fill(lastName);
  await page.getByTestId("customer-result").click();
}

async function findLabCoat(page: Page) {
  await page.getByPlaceholder("Scan or search items").fill("LAB-WHITE-M");
  await page.getByRole("list", { name: "Matching items" }).getByRole("button").click();
}

const nextSale = (page: Page) => page.getByTestId("receipt-new-sale").click();

test("out-of-stock sales, returns without a receipt and special orders work at the register", async ({ page, request, baseURL }) => {
  test.setTimeout(180_000);
  const headers = { Origin: new URL(baseURL!).origin };
  const login = await request.post("/api/auth/login", { headers, data: { email: MANAGER_EMAIL, password: SEED.password } });
  expect(login.ok(), await login.text()).toBe(true);
  const link = (await (await request.get("/api/register-terminal-link", { headers })).json()) as { path: string };
  await page.goto(link.path);
  await page.getByTestId("clock-in-name").filter({ hasText: "Exa Exception" }).click();
  await expect(page.getByTestId("start-drawer")).toBeVisible({ timeout: 30_000 });
  await page.getByTestId("starting-cash").getByRole("textbox").click();
  for (const ch of "100") await page.getByTestId(`numpad-key-${ch}`).click();
  await page.getByTestId("numpad-done").click();
  await page.getByTestId("open-drawer").click();
  await expect(page.getByTestId("start-drawer")).toBeHidden({ timeout: 15_000 });

  await test.step("sell an item the count says is out", async () => {
    await page.getByTestId("tile-lab-coat").click();
    await expect(page.getByTestId("stock-warning")).toContainText("BUPOS shows 0 in stock, and this sale has 1");
    await page.getByTestId("take-payment").click();
    await page.getByTestId("pad-clear").click();
    for (const key of ["3", "0"]) await page.getByTestId(`pad-key-${key}`).click();
    await page.getByTestId("pad-confirm").click();
    await expect(page.getByTestId("receipt-stub")).toBeVisible({ timeout: 15_000 });
    await nextSale(page);
    expect(await onHand()).toBe(-1);
  });

  await test.step("return without a receipt for store credit, in the middle of a sale", async () => {
    await page.getByTestId("tile-canvas-tote").click();
    await expect(page.getByTestId("cart-row")).toHaveCount(1);
    await page.getByTestId("nav-returns").click();
    await page.getByTestId("return-no-receipt").click();
    await findLabCoat(page);
    await expect(page.getByTestId("nr-finish")).toBeDisabled();
    await chooseCustomer(page);
    await expect(page.getByTestId("nr-line")).toHaveCount(1);
    await expect(page.getByTestId("no-receipt-return")).toContainText("Balance becomes $30.00");
    await page.getByTestId("nr-finish").click();
    await expect(page.getByTestId("receipt-return-marker")).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId("receipt-store-credit")).toContainText("$30.00");
    await nextSale(page);
    expect(await onHand()).toBe(0);
    await expect(page.getByTestId("cart-row")).toHaveCount(1);
  });

  await test.step("return a damaged item for cash with a manager", async () => {
    await page.getByTestId("nav-returns").click();
    await page.getByTestId("return-no-receipt").click();
    await findLabCoat(page);
    await page.getByLabel("Reason").selectOption("Defective");
    await chooseCustomer(page);
    await page.getByRole("button", { name: "Cash Manager approval" }).click();
    await expect(page.getByTestId("nr-finish")).toBeDisabled();
    await page.getByTestId("nr-pin").fill("000000");
    await page.getByTestId("nr-finish").click();
    await expect(page.getByTestId("no-receipt-return").getByRole("alert")).toBeVisible({ timeout: 15_000 });
    await page.getByTestId("nr-pin").fill(MANAGER_PIN);
    await page.getByTestId("nr-finish").click();
    await expect(page.getByTestId("receipt-return-marker")).toBeVisible({ timeout: 15_000 });
    await nextSale(page);
    expect(await onHand()).toBe(0);
  });

  await test.step("special order, from deposit to pickup", async () => {
    await page.getByTestId("nav-special-orders").click();
    await page.getByRole("button", { name: "New special order" }).click();
    await findLabCoat(page);
    await chooseCustomer(page);
    await page.getByTestId("so-deposit").fill("10");
    await page.getByTestId("so-save").click();
    const row = page.getByTestId("special-order-row").filter({ hasText: lastName });
    await expect(row).toContainText("$20.00", { timeout: 15_000 });
    await expect(page.getByTestId("so-note")).toContainText("Special order saved for Rosa");
    await expect(page.getByTestId("payment-print")).toBeVisible();
    await expect(page.getByTestId("payment-open-drawer")).toBeVisible();
    await row.click();
    await page.getByTestId("so-arrived").click();
    await expect(row).toContainText("Arrived, tell the customer", { timeout: 15_000 });
    await page.getByTestId("so-told").click();
    await expect(row).toContainText("Ready for pickup", { timeout: 15_000 });
    await expect(page.getByTestId("so-owed")).toHaveText("$20.00");
    await page.getByTestId("so-pickup").click();
    await expect(page.getByTestId("so-note")).toContainText("Picked up by Rosa", { timeout: 15_000 });
    await expect(row).toHaveCount(0);
  });

  const { rows } = await pool.query(
    `SELECT tender_type, grand_total::float AS total FROM transactions WHERE organization_id = $1 AND customer_id = $2 ORDER BY created_at`,
    [SEED.orgId, customerId],
  );
  expect(rows).toEqual([{ tender_type: "store_credit", total: -30 }, { tender_type: "cash", total: -30 }, { tender_type: "split", total: 30 }]);
});
