/**
 * What a cashier does to a sale besides ringing it up: change a price, take a
 * promo code, discount the whole sale, add a bundle, park it, put it on
 * layaway, sell a gift card, and take store credit, points or a gift card as
 * payment. Ends with the connection down, where each one either works or says why.
 */
import { expect, test, type Page } from "@playwright/test";
import crypto from "node:crypto";
import { Pool } from "pg";
import { SEED } from "./global-setup";

const DATABASE_URL =
  process.env.DATABASE_URL ?? "postgresql://postgres:postgres@localhost:54329/bupos_test";

const CASHIER = "e2e44444-4444-4444-8444-4444444444e1";
const MANAGER = "e2e44444-4444-4444-8444-4444444444e2";
const MANAGER_EMAIL = `${MANAGER}@bupos.test`;
const MANAGER_PIN = "731904";
const PRODUCT = "e2e88888-8888-4888-8888-8888888888e1";
const VARIANT = "e2e99999-9999-4999-8999-9999999999e1";
const BUNDLE = "e2eaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaae1";
const SHOTS = process.env.E2E_SHOTS;

/** Same format as `hashSecret` in the app. */
function hash(secret: string): string {
  const salt = crypto.randomBytes(16);
  return `${salt.toString("hex")}:${crypto.pbkdf2Sync(secret, salt, 100_000, 64, "sha256").toString("hex")}`;
}

let pool: Pool;
let savedTaxRate: string;
const run = Date.now().toString(36).toUpperCase();
const customer = { id: crypto.randomUUID(), lastName: `Santos${run}` };

const closeDrawers = () => pool.query(
  `UPDATE shifts SET status = 'closed', closed_at = now() WHERE organization_id = $1 AND status = 'open'`,
  [SEED.orgId],
);

test.beforeAll(async () => {
  pool = new Pool({ connectionString: DATABASE_URL, max: 2 });
  for (const [id, role, name] of [[CASHIER, "cashier", "Sal Selling"], [MANAGER, "manager", "Max Selling"]]) {
    await pool.query(
      `INSERT INTO employees (id, organization_id, role_key, first_name, last_name, display_name, email, pin_hint, is_active, location_ids)
       VALUES ($1, $2, $3, $4, 'Selling', $5, $6, '', true, ARRAY[$7]::uuid[])
       ON CONFLICT (id) DO NOTHING`,
      [id, SEED.orgId, role, name.split(" ")[0], name, `${id}@bupos.test`, SEED.locationId],
    );
  }
  await pool.query(
    `INSERT INTO auth_credentials (employee_id, email, pin_hash, password_hash) VALUES ($1, $2, $3, $4)
     ON CONFLICT (employee_id) DO UPDATE SET pin_hash = EXCLUDED.pin_hash, password_hash = EXCLUDED.password_hash`,
    [MANAGER, MANAGER_EMAIL, hash(MANAGER_PIN), hash(SEED.password)],
  );
  await pool.query(
    `INSERT INTO products (id, organization_id, category_id, name, slug, description, is_active, is_touch_favorite)
     VALUES ($1, $2, $3, 'Work Jacket', 'work-jacket', '', true, true) ON CONFLICT (id) DO UPDATE SET is_active = true`,
    [PRODUCT, SEED.orgId, SEED.categoryId],
  );
  await pool.query(
    `INSERT INTO product_variants (id, organization_id, product_id, sku, barcode, name, price, cost, is_active)
     VALUES ($1, $2, $3, 'JACKET-M', '0012345678905', 'Work Jacket M', 100, 40, true) ON CONFLICT (id) DO UPDATE SET barcode = EXCLUDED.barcode`,
    [VARIANT, SEED.orgId, PRODUCT],
  );
  await pool.query(
    `INSERT INTO inventory_levels (organization_id, product_variant_id, location_id, on_hand, reserved, reorder_point)
     VALUES ($1, $2, $3, 50, 0, 0)
     ON CONFLICT (product_variant_id, location_id) DO UPDATE SET on_hand = 50`,
    [SEED.orgId, VARIANT, SEED.locationId],
  );
  await pool.query(
    `INSERT INTO product_bundles (id, organization_id, name, slug, bundle_price, is_active) VALUES ($1, $2, 'Jacket pair', 'jacket-pair', 150, true)
     ON CONFLICT (id) DO UPDATE SET is_active = true`,
    [BUNDLE, SEED.orgId],
  );
  await pool.query(`DELETE FROM bundle_items WHERE bundle_id = $1`, [BUNDLE]);
  await pool.query(`INSERT INTO bundle_items (bundle_id, organization_id, product_variant_id, quantity) VALUES ($1, $2, $3, 2)`, [BUNDLE, SEED.orgId, VARIANT]);
  await pool.query(
    `INSERT INTO promo_codes (id, organization_id, code, type, value, minimum_purchase, max_redemptions, current_redemptions, status, starts_at)
     VALUES (gen_random_uuid(), $1, $2, 'fixed', 15, 50, 0, 0, 'active', now() - interval '1 day'),
            (gen_random_uuid(), $1, $3, 'fixed', 15, 0, 5, 0, 'active', now() - interval '1 day')`,
    [SEED.orgId, `SAVE${run}`, `FEW${run}`],
  );
  await pool.query(
    `INSERT INTO customers (id, organization_id, first_name, last_name, phone, loyalty_points, total_spend, visit_count, store_credit_balance, is_active)
     VALUES ($1, $2, 'Maria', $3, '555 0177', 500, 0, 0, 12, true)`,
    [customer.id, SEED.orgId, customer.lastName],
  );
  await closeDrawers();
  savedTaxRate = (await pool.query(`SELECT tax_rate FROM locations WHERE id = $1`, [SEED.locationId])).rows[0].tax_rate;
  await pool.query(`UPDATE locations SET tax_rate = 0 WHERE id = $1`, [SEED.locationId]);
});

test.afterAll(async () => {
  await pool.query(`UPDATE locations SET tax_rate = $1 WHERE id = $2`, [savedTaxRate, SEED.locationId]);
  await pool.query(`UPDATE products SET is_active = false WHERE id = $1`, [PRODUCT]);
  await pool.query(`UPDATE product_bundles SET is_active = false WHERE id = $1`, [BUNDLE]);
  await closeDrawers();
  await pool.end();
});

const shot = async (page: Page, name: string) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` });
};
const total = (page: Page) => page.getByTestId("total");

async function keys(page: Page, field: string, amount: string) {
  await page.getByTestId(field).click();
  for (const ch of amount) await page.getByTestId(ch === "." ? "key-dot" : `key-${ch}`).click();
}
async function approve(page: Page) {
  const dialog = page.getByRole("dialog", { name: "Manager approval required" });
  await expect(dialog).toBeVisible();
  for (const digit of MANAGER_PIN) await dialog.getByRole("button", { name: digit, exact: true }).click();
  await dialog.getByRole("button", { name: /approve/i }).click();
  await expect(dialog).toBeHidden({ timeout: 15_000 });
}
async function addJacket(page: Page) {
  await page.getByTestId("tile-work-jacket").click();
  await expect(page.getByTestId("cart-row")).toHaveCount(1);
}
/** The saved barcode has 13 digits; scanners often send the 12-digit form. */
async function scanJacket(page: Page) {
  await page.getByTestId("scan-box").fill("012345678905");
  await page.getByTestId("scan-box").press("Enter");
  await expect(page.getByTestId("cart-row")).toHaveCount(1);
}
async function attachMaria(page: Page) {
  await page.getByTestId("customer-add").click();
  await page.getByTestId("customer-search").fill(customer.lastName);
  await page.getByTestId("customer-result").click();
  await expect(page.getByTestId("customer-name")).toHaveText(`Maria ${customer.lastName}`);
}
async function payCash(page: Page, due: string, amount: string) {
  await page.getByTestId("take-payment").click();
  await expect(page.getByTestId("pad-due")).toHaveText(due);
  await page.getByTestId("pad-clear").click();
  for (const key of amount) await page.getByTestId(`pad-key-${key}`).click();
  await page.getByTestId("pad-confirm").click();
}
async function nextSale(page: Page) {
  await page.getByTestId("receipt-new-sale").click();
  await expect(page.getByTestId("cart-row")).toHaveCount(0);
}
const lastSale = async () => (await pool.query(
  `SELECT t.id, t.grand_total::float AS total,
          (SELECT json_agg(json_build_array(x.tender_type, x.amount::float) ORDER BY x.tender_type, x.amount) FROM transaction_tenders x WHERE x.transaction_id = t.id) AS tenders
     FROM transactions t WHERE t.employee_id = $1 ORDER BY t.created_at DESC LIMIT 1`,
  [CASHIER],
)).rows[0];

test("prices, codes, discounts, bundles, parked sales, layaway, gift cards and balances", async ({ page, request, baseURL, context }) => {
  test.setTimeout(300_000);
  const headers = { Origin: new URL(baseURL!).origin };
  const login = await request.post("/api/auth/login", { headers, data: { email: MANAGER_EMAIL, password: SEED.password } });
  expect(login.ok(), await login.text()).toBe(true);
  const link = (await (await request.get("/api/register-terminal-link", { headers })).json()) as { path: string };
  await page.goto(link.path);
  await page.getByTestId("clock-in-name").filter({ hasText: "Sal Selling" }).click();
  await expect(page.getByTestId("start-drawer")).toBeVisible({ timeout: 30_000 });
  await page.getByTestId("starting-cash").getByRole("textbox").click();
  for (const ch of "100") await page.getByTestId(`numpad-key-${ch}`).click();
  await page.getByTestId("numpad-done").click();
  await page.getByTestId("open-drawer").click();
  await expect(page.getByTestId("start-drawer")).toBeHidden({ timeout: 15_000 });

  await test.step("a changed price, a code and a discount on one sale", async () => {
    await scanJacket(page);
    await page.getByTestId("change-price").click();
    await keys(page, "price-new", "95");
    await page.getByRole("button", { name: "Price match" }).click();
    await shot(page, "change-price");
    await page.getByTestId("price-apply").click();
    await approve(page);
    await expect(total(page)).toHaveText("$95.00");

    await page.getByTestId("open-promo").click();
    await page.getByTestId("promo-code").fill("nope");
    await page.getByTestId("promo-apply").click();
    await expect(page.getByTestId("panel-error")).toBeVisible();
    await page.getByTestId("promo-code").fill(`save${run}`.toLowerCase());
    await page.getByTestId("promo-apply").click();
    await expect(total(page)).toHaveText("$80.00");
    await shot(page, "promo-code");

    // Half off is over the cashier's limit.
    await page.getByTestId("open-discount").click();
    await keys(page, "discount-value", "50");
    await expect(page.getByTestId("discount-apply")).toBeDisabled();
    await page.getByRole("button", { name: "Regular customer" }).click();
    await shot(page, "discount");
    await page.getByTestId("discount-apply").click();
    await approve(page);
    await expect(total(page)).toHaveText("$40.00");
    await payCash(page, "$40.00", "50");
    await expect(page.getByTestId("receipt-stub")).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId("receipt-change")).toHaveText("$10.00");
    await nextSale(page);
    expect((await lastSale()).total).toBe(40);
  });

  await test.step("a bundle", async () => {
    await page.getByTestId("open-bundles").click();
    await shot(page, "bundles");
    await page.getByTestId(`bundle-${BUNDLE}`).click();
    await expect(total(page)).toHaveText("$150.00");
    await page.getByTestId("clear-cart").click();
    await page.getByTestId("void-confirm").click();
    await expect(page.getByTestId("cart-row")).toHaveCount(0);
  });

  await test.step("a parked sale survives a reload and comes back with its customer", async () => {
    await addJacket(page);
    await attachMaria(page);
    await page.getByTestId("park-sale").click();
    await expect(page.getByTestId("cart-row")).toHaveCount(0);
    await page.reload();
    await page.getByTestId("open-parked").click();
    await expect(page.getByTestId("parked-sale")).toHaveCount(1);
    await shot(page, "parked-sales");
    await page.getByTestId("parked-retrieve").click();
    await expect(total(page)).toHaveText("$100.00");
    await expect(page.getByTestId("customer-name")).toContainText("Maria");
  });

  await test.step("store credit and points", async () => {
    await page.getByTestId("take-payment").click();
    await page.getByTestId("pad-store-credit-btn").click();
    await expect(page.getByTestId("pad-balance-available")).toContainText("$12.00", { timeout: 15_000 });
    await shot(page, "store-credit");
    await page.getByTestId("pad-record-balance").click();
    await page.getByTestId("pad-points-btn").click();
    await expect(page.getByTestId("pad-balance-available")).toContainText("500", { timeout: 15_000 });
    await page.getByTestId("pad-record-balance").click();
    await expect(page.getByTestId("pad-balance")).toHaveText("$83.00");
    await page.getByTestId("pad-clear").click();
    for (const key of ["8", "3"]) await page.getByTestId(`pad-key-${key}`).click();
    await page.getByTestId("pad-confirm").click();
    // More store credit than a cashier may take alone.
    await approve(page);
    await expect(page.getByTestId("receipt-stub")).toBeVisible({ timeout: 15_000 });
    await nextSale(page);
    expect((await lastSale()).tenders).toEqual([["cash", 83], ["loyalty", 5], ["store_credit", 12]]);
  });

  await test.step("a layaway from first payment to pick-up", async () => {
    await addJacket(page);
    await page.getByTestId("open-layaway").click();
    // It needs a customer, so the register asks for one.
    await page.getByTestId("customer-search").fill(customer.lastName);
    await page.getByTestId("customer-result").click();
    await page.getByTestId("open-layaway").click();
    await keys(page, "layaway-deposit", "20");
    await keys(page, "money-cash", "20");
    await shot(page, "layaway-start");
    await page.getByTestId("layaway-start").click();
    await expect(page.getByTestId("layaway-started")).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId("payment-print")).toBeVisible();
    await expect(page.getByTestId("payment-open-drawer")).toBeVisible();
    await shot(page, "layaway-started");
    await page.getByTestId("layaway-done").click();
    await expect(page.getByTestId("cart-row")).toHaveCount(0);

    await page.getByTestId("nav-layaways").click();
    await page.getByTestId("layaway-search").fill(customer.lastName);
    await expect(page.getByTestId("layaway-row")).toHaveCount(1);
    await page.getByTestId("layaway-pay").click();
    await keys(page, "money-cash", "100");
    await shot(page, "layaway-payment");
    await page.getByTestId("layaway-pay-confirm").click();
    await expect(page.getByTestId("layaway-notice")).toContainText("Give $20.00 change", { timeout: 15_000 });
    await shot(page, "layaway-paid");
    await page.getByTestId("layaway-collect").click();
    await expect(page.getByTestId("layaway-notice")).toContainText("Picked up", { timeout: 15_000 });
    const sale = await lastSale();
    expect([sale.total, sale.tenders]).toEqual([100, [["deposit", 100]]]);
  });

  let giftCode = "";
  await test.step("sell a gift card, then pay with it", async () => {
    await page.getByTestId("nav-sell").click();
    await page.getByTestId("open-gift-card").click();
    await keys(page, "gift-card-amount", "50");
    await page.getByTestId("gift-card-make-code").click();
    await keys(page, "money-cash", "50");
    await shot(page, "gift-card");
    await page.getByTestId("gift-card-sell").click();
    giftCode = (await page.getByTestId("gift-card-code").textContent({ timeout: 15_000 }))!;
    await shot(page, "gift-card-sold");
    await page.getByTestId("gift-card-done").click();

    await addJacket(page);
    await page.getByTestId("take-payment").click();
    await page.getByTestId("pad-gift-btn").click();
    await page.getByTestId("pad-gift-code").fill(giftCode);
    await page.getByRole("button", { name: "Look up gift card" }).click();
    await expect(page.getByTestId("pad-gift-balance")).toContainText("$50.00", { timeout: 15_000 });
    await page.getByTestId("pad-record-gift").click();
    await expect(page.getByTestId("pad-balance")).toHaveText("$50.00");
    await page.getByTestId("pad-clear").click();
    for (const key of ["5", "0"]) await page.getByTestId(`pad-key-${key}`).click();
    await page.getByTestId("pad-confirm").click();
    await expect(page.getByTestId("receipt-stub")).toBeVisible({ timeout: 15_000 });
    await nextSale(page);
  });

  await test.step("the drawer holds every bit of cash", async () => {
    await page.getByTestId("cashier-chip").click();
    await page.getByTestId("cashier-close").click();
    // 100 start + 40 + 83 + 20 + 80 + 50 + 50
    await expect(page.getByRole("dialog", { name: "Close shift" })).toContainText("$423.00", { timeout: 15_000 });
    await page.keyboard.press("Escape");
    const cancel = page.getByRole("dialog", { name: "Close shift" }).getByRole("button", { name: /cancel|close$|back/i });
    if (await cancel.count()) await cancel.first().click();
  });

  await test.step("with the connection down", async () => {
    await addJacket(page);
    await attachMaria(page);
    await context.setOffline(true);

    // Shared balances and promises wait for the connection, and say so.
    await page.getByTestId("open-gift-card").click();
    await expect(page.getByTestId("panel-error")).toContainText("Gift cards are sold online only", { timeout: 40_000 });
    await shot(page, "offline-gift-card");
    await page.getByTestId("nav-layaways").click();
    await expect(page.getByTestId("panel-error")).toContainText("Layaways need a connection");
    await page.getByTestId("nav-sell").click();
    await page.getByTestId("open-promo").click();
    await page.getByTestId("promo-code").fill(`FEW${run}`);
    await page.getByTestId("promo-apply").click();
    await expect(page.getByTestId("panel-error")).toContainText("needs a connection");

    // An open-ended code, parking and cash all still work.
    await page.getByTestId("promo-code").fill(`SAVE${run}`);
    await page.getByTestId("promo-apply").click();
    await expect(total(page)).toHaveText("$85.00");
    await page.getByTestId("park-sale").click();
    await expect(page.getByTestId("cart-row")).toHaveCount(0);
    await page.getByTestId("open-parked").click();
    await page.getByTestId("parked-retrieve").click();
    await expect(total(page)).toHaveText("$85.00");
    await page.getByTestId("take-payment").click();
    await expect(page.getByTestId("pad-store-credit-btn")).toBeDisabled();
    await expect(page.getByTestId("pad-points-btn")).toBeDisabled();
    await shot(page, "offline-payment");
    await page.getByTestId("pad-clear").click();
    for (const key of ["8", "5"]) await page.getByTestId(`pad-key-${key}`).click();
    await page.getByTestId("pad-confirm").click();
    await expect(page.getByTestId("receipt-queued-marker")).toBeVisible({ timeout: 15_000 });

    await context.setOffline(false);
    await expect.poll(async () => (await lastSale()).total, { timeout: 60_000 }).toBe(85);
    const { rows } = await pool.query(
      `SELECT count(*)::int AS uses FROM promo_redemptions r JOIN promo_codes p ON p.id = r.promo_code_id WHERE p.code = $1`,
      [`SAVE${run}`],
    );
    expect(rows[0].uses).toBe(2);
  });
});
