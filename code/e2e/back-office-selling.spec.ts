/**
 * Layaways, gift cards, store credit, hours worked and scheduled discounts in
 * the back office: what the register did shows up there, the buttons work, and a
 * discount set up there comes off at the register by itself.
 */
import crypto from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { Pool } from "pg";
import { SEED } from "./global-setup";

const DATABASE_URL =
  process.env.DATABASE_URL ?? "postgresql://postgres:postgres@localhost:54329/bupos_test";
const SHOTS = process.env.E2E_SHOTS;

// The register belongs to the SEED company, so this uses it too, with people and items of its own.
const run = Date.now().toString(36).toUpperCase();
const [MANAGER, CASHIER, PRODUCT, VARIANT, CUSTOMER, LAYAWAY] = Array.from({ length: 6 }, () => crypto.randomUUID());
const EMAIL = `e2e-office-${MANAGER}@bupos.test`;
const CASHIER_NAME = `Olive ${run}`;
const LAST_NAME = `Nguyen${run}`;
const CODE = `GIFT-${run}-4321`;
const SALE = `Vest sale ${run}`;

let pool: Pool;
const closeDrawers = () => pool.query(
  `UPDATE shifts SET status = 'closed', closed_at = now() WHERE organization_id = $1 AND status = 'open'`, [SEED.orgId],
);

test.beforeAll(async () => {
  pool = new Pool({ connectionString: DATABASE_URL, max: 2 });
  for (const [id, role, name] of [[MANAGER, "manager", `Mo ${run}`], [CASHIER, "cashier", CASHIER_NAME]]) {
    await pool.query(
      `INSERT INTO employees (id, organization_id, role_key, first_name, last_name, display_name, email, pin_hint, is_active, location_ids)
       VALUES ($1, $2, $3, 'Office', 'Test', $4, $5, '', true, ARRAY[$6]::uuid[])`,
      [id, SEED.orgId, role, name, id === MANAGER ? EMAIL : `${id}@bupos.test`, SEED.locationId],
    );
  }
  // Same password as the SEED admin.
  await pool.query(
    `INSERT INTO auth_credentials (employee_id, email, password_hash) SELECT $1, $2, password_hash FROM auth_credentials WHERE employee_id = $3`,
    [MANAGER, EMAIL, SEED.employeeId],
  );
  await pool.query(
    `INSERT INTO products (id, organization_id, category_id, name, slug, description, is_active, is_touch_favorite)
     VALUES ($1, $2, $3, $4, $5, '', true, true)`,
    [PRODUCT, SEED.orgId, SEED.categoryId, `Vest ${run}`, `vest-${run.toLowerCase()}`],
  );
  await pool.query(
    `INSERT INTO product_variants (id, organization_id, product_id, sku, name, price, is_active) VALUES ($1, $2, $3, $4, 'Navy M', 60, true)`,
    [VARIANT, SEED.orgId, PRODUCT, `VEST-${run}`],
  );
  await pool.query(
    `INSERT INTO inventory_levels (organization_id, product_variant_id, location_id, on_hand, reserved, reorder_point) VALUES ($1, $2, $3, 20, 0, 0)`,
    [SEED.orgId, VARIANT, SEED.locationId],
  );
  await pool.query(
    `INSERT INTO customers (id, organization_id, first_name, last_name, phone, is_active) VALUES ($1, $2, 'Kim', $3, '555 0133', true)`,
    [CUSTOMER, SEED.orgId, LAST_NAME],
  );
  const snapshot = { items: [{ id: "a", productVariantId: VARIANT, productName: `Vest ${run}`, variantName: "Navy M", unitPrice: 60, quantity: 2 }] };
  await pool.query(
    `INSERT INTO layaways (id, organization_id, location_id, customer_id, employee_id, status, cart_snapshot, subtotal, discount_total,
                           tax_total, grand_total, deposit_paid, balance_due, minimum_deposit, due_date)
     VALUES ($1, $2, $3, $4, $5, 'partially_paid', $6, 120, 0, 0, 120, 30, 90, 12, now() + interval '30 days')`,
    [LAYAWAY, SEED.orgId, SEED.locationId, CUSTOMER, CASHIER, JSON.stringify(snapshot)],
  );
  await pool.query(`INSERT INTO layaway_payments (layaway_id, tender_type, amount, employee_id) VALUES ($1, 'cash', 30, $2)`, [LAYAWAY, CASHIER]);
  await closeDrawers();
});

test.afterAll(async () => {
  await pool.query(`UPDATE scheduled_discounts SET retired_at = now() WHERE organization_id = $1 AND retired_at IS NULL`, [SEED.orgId]);
  await pool.query(`UPDATE products SET is_active = false WHERE id = $1`, [PRODUCT]);
  await pool.query(`UPDATE employees SET is_active = false WHERE id = ANY($1::uuid[])`, [[MANAGER, CASHIER]]);
  await closeDrawers();
  await pool.end();
});

async function openDiscounts(page: Page) {
  await page.goto("/admin");
  await page.getByRole("button", { name: "Sales" }).first().click();
}
const shot = async (page: Page, name: string) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` });
};
async function confirmPassword(page: Page) {
  const gate = page.getByRole("dialog");
  await gate.locator('input[type="password"]').fill(SEED.password);
  await gate.locator('input[type="password"]').press("Enter");
  await expect(gate).toHaveCount(0);
}

test("back office lists show the register's work, and scheduled discounts reach the register", async ({ page, request, baseURL }) => {
  test.setTimeout(240_000);
  const headers = { Origin: new URL(baseURL!).origin };
  const login = await request.post("/api/auth/login", { headers, data: { email: EMAIL, password: SEED.password } });
  expect(login.ok(), await login.text()).toBe(true);
  await page.context().addCookies((await request.storageState()).cookies);

  await test.step("a refused layaway payment says why", async () => {
    await page.goto("/admin/layaways");
    await page.getByRole("button", { name: new RegExp(`Kim ${LAST_NAME}`) }).click();
    await expect(page.getByText(`2 × Vest ${run}, Navy M`)).toBeVisible();
    await expect(page.getByText(CASHIER_NAME, { exact: false }).first()).toBeVisible();
    await shot(page, "office-layaways");
    await page.getByLabel("Payment amount").fill("90");
    await page.getByRole("button", { name: "Pay", exact: true }).click();
    const refused = page.waitForEvent("dialog");
    const gate = page.getByRole("dialog");
    await gate.locator('input[type="password"]').fill(SEED.password);
    await gate.locator('input[type="password"]').press("Enter");
    const alert = await refused;
    expect(alert.message()).toBe("Open a cash drawer at the store holding this layaway first.");
    await alert.accept();
  });

  await test.step("a gift card can be activated and found by its ending", async () => {
    // The customer was added straight to the database, so the page's saved
    // copy of the customers may be up to 30 seconds behind.
    await expect(async () => {
      await page.goto("/admin/gift-cards");
      await page.getByRole("button", { name: "Activate new gift card" }).click();
      await expect(page.getByLabel("Customer (optional)").locator(`option[value="${CUSTOMER}"]`)).toHaveCount(1, { timeout: 2_000 });
    }).toPass({ timeout: 60_000 });
    await page.getByLabel("Card code").fill(CODE);
    await page.getByLabel("Amount ($)").fill("35");
    await page.getByLabel("Customer (optional)").selectOption(CUSTOMER);
    await page.getByRole("button", { name: "Activate card" }).click();
    await confirmPassword(page);
    await expect(page.getByLabel("Card code")).toHaveCount(0);
    await page.getByLabel("Find a gift card").fill("4321");
    await page.getByRole("button", { name: "Find", exact: true }).click();
    await expect(page).toHaveURL(/q=4321/);
    const card = page.getByRole("button", { name: new RegExp(`Kim ${LAST_NAME}`) });
    await expect(card).toContainText("Ends in 4321");
    await expect(card).toContainText("$35.00");
    await card.click();
    await expect(page.getByText(/activation/)).toBeVisible();
    await expect(page.getByText(CODE)).toHaveCount(0);
    await shot(page, "office-gift-cards");
  });

  await test.step("a discount is set up and stays after a reload", async () => {
    await openDiscounts(page);
    await page.getByRole("button", { name: "New discount" }).click();
    const form = page.getByRole("form", { name: "New discount" });
    await form.getByLabel("Name", { exact: true }).fill(SALE);
    await form.getByLabel("Percent", { exact: true }).fill("25");
    for (const day of ["Sunday", "Saturday"]) await form.getByRole("button", { name: day }).click();
    await form.getByLabel("Applies to").selectOption("products");
    await form.getByLabel("Find products").fill(`Vest ${run}`);
    await form.getByRole("button", { name: `Add Vest ${run}` }).click();
    await shot(page, "office-discount-form");
    await form.getByRole("button", { name: "Save discount" }).click();
    await confirmPassword(page);
    await expect(form).toHaveCount(0);
    await openDiscounts(page);
    const row = page.getByRole("listitem").filter({ hasText: SALE });
    await expect(row).toContainText("Running now");
    await expect(row).toContainText(`25% off Vest ${run} · Every day, all day`);
    await shot(page, "office-discounts");
  });

  await test.step("the register takes it off by itself, and stops when it is turned off", async () => {
    const link = (await (await request.get("/api/register-terminal-link", { headers })).json()) as { path: string };
    await page.goto(link.path);
    await page.getByTestId("clock-in-name").filter({ hasText: CASHIER_NAME }).click();
    await expect(page.getByTestId("start-drawer")).toBeVisible({ timeout: 30_000 });
    await page.getByTestId("starting-cash").getByRole("textbox").click();
    for (const ch of "100") await page.getByTestId(`numpad-key-${ch}`).click();
    await page.getByTestId("numpad-done").click();
    await page.getByTestId("open-drawer").click();
    await expect(page.getByTestId("start-drawer")).toBeHidden({ timeout: 15_000 });

    const scan = async () => {
      await page.getByTestId("scan-box").fill(`VEST-${run}`);
      await page.getByTestId("scan-box").press("Enter");
      await expect(page.getByTestId("cart-row")).toHaveCount(1);
    };
    await scan();
    await expect(page.getByTestId("row-disc")).toHaveText(`${SALE} −$15.00`);
    await page.getByTestId("qty-more").click();
    await expect(page.getByTestId("scheduled-total")).toHaveText("−$30.00");
    await shot(page, "register-scheduled-discount");

    await page.getByTestId("take-payment").click();
    await page.getByTestId("pad-clear").click();
    for (const key of "200") await page.getByTestId(`pad-key-${key}`).click();
    await page.getByTestId("pad-confirm").click();
    await expect(page.getByTestId("receipt-stub")).toBeVisible({ timeout: 15_000 });
    const { rows } = await pool.query(`SELECT subtotal::float AS subtotal, discount_total::float AS off FROM transactions WHERE employee_id = $1`, [CASHIER]);
    expect(rows).toEqual([{ subtotal: 120, off: 30 }]);

    const office = await page.context().newPage();
    await openDiscounts(office);
    const row = office.getByRole("listitem").filter({ hasText: SALE });
    await row.getByRole("button", { name: "Turn off" }).click();
    await expect(row).toContainText("Off");
    await office.close();

    await page.getByTestId("receipt-new-sale").click();
    await page.reload();
    await expect(page.getByTestId("scan-box")).toBeVisible({ timeout: 30_000 });
    await scan();
    await expect(page.getByTestId("subtotal")).toHaveText("$60.00");
    await expect(page.getByTestId("scheduled-total")).toHaveCount(0);
  });

  await test.step("signing in started the hours, and clocking out ends them", async () => {
    // A while ago rather than just now, so that there are hours to show.
    await pool.query(`UPDATE time_clock_entries SET created_at = created_at - interval '30 minutes' WHERE employee_id = $1`, [CASHIER]);
    const clock = async (button: string, message: string) => {
      await page.getByTestId("cashier-chip").click();
      await expect(page.getByTestId("cashier-clockout")).toHaveText(button);
      await page.getByTestId("cashier-clockout").click();
      await expect(page.getByTestId("cashier-menu").getByRole("status")).toHaveText(message);
      await page.keyboard.press("Escape");
    };
    await clock("Clock out", "Clocked out. See you next shift.");
    await clock("Clock in", "Clocked in.");
    const { rows } = await pool.query(`SELECT event_type FROM time_clock_entries WHERE employee_id = $1 ORDER BY created_at`, [CASHIER]);
    expect(rows.map((r) => r.event_type)).toEqual(["clock_in", "clock_out", "clock_in"]);

    await page.goto("/admin");
    await page.getByRole("button", { name: "Staff" }).first().click();
    const row = page.getByRole("table", { name: "Timesheet" }).getByRole("row", { name: new RegExp(CASHIER_NAME) });
    await expect(row).toContainText("Working");
    await expect(row).toContainText("0h 30m");
    await row.scrollIntoViewIfNeeded();
    await shot(page, "office-timesheet");
    await page.getByRole("button", { name: "Last two weeks" }).click();
    await page.getByRole("button", { name: "This week", exact: true }).click();
    const pay = page.getByRole("region", { name: CASHIER_NAME });
    await expect(pay).toContainText("Still clocked in. The time since the last clock-in is not counted yet");
    await pay.getByLabel("Hourly rate ($)").fill("20");
    await expect(pay).toContainText("Gross pay: $10.0");
    await pay.scrollIntoViewIfNeeded();
    await shot(page, "office-payroll");
  });

  await test.step("store credit is given and shows in the history", async () => {
    await page.getByRole("button", { name: "Finance" }).first().click();
    await page.getByRole("button", { name: "Issue store credit" }).click();
    await page.locator('select[name="customerId"]').last().selectOption(CUSTOMER);
    await page.locator('input[name="amount"]').last().fill("12.50");
    await page.locator('input[name="reason"]').last().fill("Hem came undone");
    await page.getByRole("button", { name: "Issue credit", exact: true }).click();
    await confirmPassword(page);
    const account = page.getByRole("button", { name: new RegExp(`Kim ${LAST_NAME}.*12\\.50`) });
    await account.click();
    await expect(page.getByText("Given by hand: Hem came undone")).toBeVisible();
    await account.scrollIntoViewIfNeeded();
    await shot(page, "office-store-credit");
  });

  await test.step("with the drawer open, the layaway is paid and handed over", async () => {
    await page.goto("/admin/layaways");
    await page.getByRole("button", { name: new RegExp(`Kim ${LAST_NAME}`) }).click();
    await page.getByLabel("Payment amount").fill("90");
    await page.getByRole("button", { name: "Pay", exact: true }).click();
    await confirmPassword(page);
    await page.getByRole("button", { name: "Mark collected" }).click();
    await confirmPassword(page);
    await expect(page.getByRole("button", { name: new RegExp(`Kim ${LAST_NAME}`) })).toContainText("collected");
    const { rows } = await pool.query(`SELECT amount::float AS amount FROM register_payments WHERE reference_id = $1`, [LAYAWAY]);
    expect(rows).toEqual([{ amount: 90 }]);
  });
});
