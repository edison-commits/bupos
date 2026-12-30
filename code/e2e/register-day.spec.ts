/**
 * A store day at a shop whose stock counts aren't loaded yet: every item shows
 * 0. Open the drawer, scan, sell, exchange, take back a discounted item, run a
 * layaway, and close with the drawer matching to the cent.
 */
import { expect, test, type Page } from "@playwright/test";
import crypto from "node:crypto";
import { Pool } from "pg";
import { SEED } from "./global-setup";

const DATABASE_URL =
  process.env.DATABASE_URL ?? "postgresql://postgres:postgres@localhost:54329/bupos_test";

const CASHIER = "e2e44444-4444-4444-8444-4444444440d1";
const MANAGER = "e2e44444-4444-4444-8444-4444444440d2";
const MANAGER_EMAIL = `${MANAGER}@bupos.test`;
const MANAGER_PIN = "640275";
const PRODUCT = "e2e88888-8888-4888-8888-8888888880d1";
const CAP = { id: "e2e99999-9999-4999-8999-9999999990d1", sku: "DAY-CAP", barcode: "0099999000011", name: "Day Cap", price: 10 };
const VEST = { id: "e2e99999-9999-4999-8999-9999999990d2", sku: "DAY-VEST", barcode: "0099999000028", name: "Day Vest", price: 30 };

/** Same format as `hashSecret` in the app. */
function hash(secret: string): string {
  const salt = crypto.randomBytes(16);
  return `${salt.toString("hex")}:${crypto.pbkdf2Sync(secret, salt, 100_000, 64, "sha256").toString("hex")}`;
}

let pool: Pool;
let savedTaxRate: string;
const lastName = `Day${Date.now()}`;

const closeDrawers = () =>
  pool.query(`UPDATE shifts SET status = 'closed', closed_at = now() WHERE organization_id = $1 AND status = 'open'`, [SEED.orgId]);

test.beforeAll(async () => {
  pool = new Pool({ connectionString: DATABASE_URL, max: 2 });
  for (const [id, role, name] of [[CASHIER, "cashier", "Dee"], [MANAGER, "manager", "Dan"]]) {
    await pool.query(
      `INSERT INTO employees (id, organization_id, role_key, first_name, last_name, display_name, email, pin_hint, is_active, location_ids)
       VALUES ($1, $2, $3, $4, 'Daytest', $4 || ' Daytest', $5, '', true, ARRAY[$6]::uuid[])
       ON CONFLICT (id) DO UPDATE SET is_active = true`,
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
     VALUES ($1, $2, $3, 'Day Goods', 'day-goods', true) ON CONFLICT (id) DO UPDATE SET is_active = true, updated_at = now()`,
    [PRODUCT, SEED.orgId, SEED.categoryId],
  );
  for (const v of [CAP, VEST]) {
    await pool.query(
      `INSERT INTO product_variants (id, organization_id, product_id, sku, barcode, name, price, cost, is_active)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 5, true) ON CONFLICT (id) DO NOTHING`,
      [v.id, SEED.orgId, PRODUCT, v.sku, v.barcode, v.name, v.price],
    );
    await pool.query(
      `INSERT INTO inventory_levels (organization_id, product_variant_id, location_id, on_hand, reserved, reorder_point)
       VALUES ($1, $2, $3, 0, 0, 0)
       ON CONFLICT (product_variant_id, location_id) DO UPDATE SET on_hand = 0, reserved = 0`,
      [SEED.orgId, v.id, SEED.locationId],
    );
  }
  await pool.query(
    `INSERT INTO customers (id, organization_id, first_name, last_name, phone, is_active) VALUES (gen_random_uuid(), $1, 'Rosa', $2, '555-0188', true)`,
    [SEED.orgId, lastName],
  );
  await closeDrawers();
  savedTaxRate = (await pool.query(`SELECT tax_rate FROM locations WHERE id = $1`, [SEED.locationId])).rows[0].tax_rate;
  await pool.query(`UPDATE locations SET tax_rate = 0.1 WHERE id = $1`, [SEED.locationId]);
});

test.afterAll(async () => {
  await pool.query(`UPDATE locations SET tax_rate = $1 WHERE id = $2`, [savedTaxRate, SEED.locationId]);
  await pool.query(`UPDATE products SET is_active = false, updated_at = now() WHERE id = $1`, [PRODUCT]);
  await closeDrawers();
  await pool.end();
});

const rows = (page: Page) => page.getByTestId("cart-row");
const stub = (page: Page) => page.getByTestId("receipt-stub");

/** A barcode scanner is a keyboard that types very fast and presses Enter. */
async function scan(page: Page, code: string) {
  await page.keyboard.type(code, { delay: 2 });
  await page.keyboard.press("Enter");
}
async function typeCash(page: Page, amount: string) {
  await page.getByTestId("pad-clear").click();
  for (const key of amount) await page.getByTestId(`pad-key-${key}`).click();
}
/** Rings one item for cash and answers with the sale number on the receipt. */
async function sellForCash(page: Page, code: string, cash: string) {
  await scan(page, code);
  await expect(rows(page)).toHaveCount(1);
  await page.getByTestId("take-payment").click();
  await typeCash(page, cash);
  return finish(page, "pad-confirm");
}
async function finish(page: Page, button: string) {
  await page.getByTestId(button).click();
  await expect(stub(page)).toBeVisible({ timeout: 15_000 });
  return /#([0-9A-F]{8})/.exec(await stub(page).innerText())![1];
}
async function nextSale(page: Page) {
  await page.getByTestId("receipt-new-sale").click();
  await expect(stub(page)).toBeHidden();
}
async function startReturn(page: Page, sale: string, exchange: boolean) {
  await page.getByTestId("nav-returns").click();
  await page.getByTestId("return-query").fill(sale);
  await page.getByTestId("return-lookup-btn").click();
  await page.getByTestId("return-qty-plus-0").click();
  if (exchange) await page.getByTestId("return-exchange-toggle").check();
}
async function toReason(page: Page) {
  await page.getByTestId("return-continue").click();
  await page.getByTestId("return-reason").fill("Wrong size");
}

test("a store day with no stock counts closes with the drawer matching", async ({ page, baseURL }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1366, height: 768 });

  await test.step("a signed-in manager's new computer goes straight to clocking in", async () => {
    const login = await page.request.post("/api/auth/login", {
      headers: { Origin: new URL(baseURL!).origin }, data: { email: MANAGER_EMAIL, password: SEED.password },
    });
    expect(login.ok(), await login.text()).toBe(true);
    await page.goto("/register");
    await page.getByTestId("clock-in-name").filter({ hasText: "Dee Daytest" }).click();
    await expect(page.getByTestId("start-drawer")).toBeVisible({ timeout: 30_000 });
    await page.getByTestId("starting-cash").getByRole("textbox").click();
    for (const ch of "100") await page.getByTestId(`numpad-key-${ch}`).click();
    await page.getByTestId("numpad-done").click();
    await page.getByTestId("open-drawer").click();
    await expect(page.getByTestId("start-drawer")).toBeHidden({ timeout: 15_000 });
  });

  await test.step("a scan replaces whatever was left in the box, also on a slow connection", async () => {
    await page.route("**/register**", async (route) => {
      if (route.request().method() === "POST") await new Promise((done) => setTimeout(done, 700));
      await route.continue();
    });
    await page.getByTestId("scan-box").click();
    await page.getByTestId("scan-box").pressSequentially("vest", { delay: 130 });
    await scan(page, CAP.barcode);
    await expect(rows(page)).toHaveCount(1);
    await expect(page.getByTestId("scan-box")).toHaveValue("");
    await scan(page, "0088888000019");
    await expect(page.getByTestId("scan-not-found")).toBeVisible();
    await scan(page, VEST.barcode);
    await expect(rows(page)).toHaveCount(2);
    await expect(page.getByTestId("stock-warning")).toContainText("too low for 2 items");
    await page.getByTestId("clear-cart").click();
    await page.getByTestId("void-confirm").click();
    await expect(rows(page)).toHaveCount(0);
    await page.unrouteAll({ behavior: "wait" });
  });

  let exchanged = "";
  await test.step("an exchange for a dearer item takes only the difference", async () => {
    const sale = await sellForCash(page, CAP.barcode, "11");
    await nextSale(page);
    await scan(page, VEST.barcode);
    await expect(rows(page)).toHaveCount(1);
    await startReturn(page, sale, true);
    await toReason(page);
    await expect(page.getByTestId("exchange-calc")).toContainText("$22.00");
    for (const key of "40") await page.getByTestId(`pad-${key}`).click();
    await finish(page, "return-commit");
    await expect(stub(page)).toContainText("Exchange complete");
    await expect(stub(page)).toContainText("$18.00");
    exchanged = /New items, sale ([0-9A-F]{8})/.exec(await stub(page).innerText())![1];
    await nextSale(page);
  });

  await test.step("the new item comes back for one full cash refund", async () => {
    await startReturn(page, exchanged, false);
    await expect(page.getByTestId("return-continue")).toContainText("$33.00");
    await toReason(page);
    await finish(page, "return-commit");
    await expect(stub(page).getByText("Refund, Cash")).toHaveCount(1);
    await nextSale(page);
  });

  await test.step("an exchange for a cheaper item pays out only the rest", async () => {
    const sale = await sellForCash(page, VEST.barcode, "33");
    await nextSale(page);
    await scan(page, CAP.barcode);
    await expect(rows(page)).toHaveCount(1);
    await startReturn(page, sale, true);
    await toReason(page);
    await expect(page.getByTestId("exchange-calc")).toContainText("$22.00");
    await finish(page, "return-commit");
    await nextSale(page);
  });

  await test.step("a layaway starts once the cashier says the item is there", async () => {
    await scan(page, VEST.barcode);
    await page.getByTestId("customer-add").click();
    await page.getByTestId("customer-search").fill(lastName);
    await page.getByTestId("customer-result").click();
    await page.getByTestId("open-layaway").click();
    await expect(page.getByTestId("layaway-start")).toBeDisabled();
    await page.getByTestId("layaway-in-hand").getByRole("checkbox").check();
    await page.getByTestId("layaway-deposit").click();
    for (const ch of "10") await page.getByTestId(`key-${ch}`).click();
    await page.getByTestId("layaway-start").click();
    await expect(page.getByTestId("layaway-started")).toContainText("$23.00", { timeout: 15_000 });
    await page.getByTestId("layaway-done").click();
  });

  await test.step("the drawer holds exactly what BUPOS expects", async () => {
    // $100 to start, +$11 sale, +$22 exchange, -$33 return, +$33 sale, -$22 exchange, +$10 layaway.
    await page.getByTestId("cashier-chip").click();
    await page.getByTestId("cashier-close").click();
    await expect(page.getByRole("dialog", { name: "Close shift" })).toContainText(/Expected cash\s*\$121\.00/, { timeout: 15_000 });
  });
});
