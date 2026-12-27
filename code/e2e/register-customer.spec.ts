/**
 * A customer on a sale: find one, add one, turn their sales tax off with a
 * manager's approval, and check the saved sale carries the customer and no tax.
 */
import { expect, test, type Page } from "@playwright/test";
import crypto from "node:crypto";
import { Pool } from "pg";
import { SEED } from "./global-setup";

const DATABASE_URL =
  process.env.DATABASE_URL ?? "postgresql://postgres:postgres@localhost:54329/bupos_test";

const CASHIER = "e2e44444-4444-4444-8444-4444444444d1";
const MANAGER = "e2e44444-4444-4444-8444-4444444444d2";
const MANAGER_EMAIL = `${MANAGER}@bupos.test`;
const MANAGER_PIN = "975318";

/** Same format as `hashSecret` in the app. */
function hash(secret: string): string {
  const salt = crypto.randomBytes(16);
  return `${salt.toString("hex")}:${crypto.pbkdf2Sync(secret, salt, 100_000, 64, "sha256").toString("hex")}`;
}

let pool: Pool;
let savedTaxRate: string;

test.beforeAll(async () => {
  pool = new Pool({ connectionString: DATABASE_URL, max: 2 });
  for (const [id, role, name] of [[CASHIER, "cashier", "Cam Customer"], [MANAGER, "manager", "Moe Customer"]]) {
    await pool.query(
      `INSERT INTO employees (id, organization_id, role_key, first_name, last_name, display_name, email, pin_hint, is_active, location_ids)
       VALUES ($1, $2, $3, $4, 'Customer', $5, $6, '', true, ARRAY[$7]::uuid[])
       ON CONFLICT (id) DO NOTHING`,
      [id, SEED.orgId, role, name.split(" ")[0], name, `${id}@bupos.test`, SEED.locationId],
    );
  }
  // The manager signs this test in too: the shared admin account allows only a
  // few sign-ins a minute, and the other specs use those.
  await pool.query(
    `INSERT INTO auth_credentials (employee_id, email, pin_hash, password_hash) VALUES ($1, $2, $3, $4)
     ON CONFLICT (employee_id) DO UPDATE SET pin_hash = EXCLUDED.pin_hash, password_hash = EXCLUDED.password_hash`,
    [MANAGER, MANAGER_EMAIL, hash(MANAGER_PIN), hash(SEED.password)],
  );
  await pool.query(
    `UPDATE shifts SET status = 'closed', closed_at = now() WHERE organization_id = $1 AND status = 'open'`,
    [SEED.orgId],
  );
  const { rows } = await pool.query(`SELECT tax_rate FROM locations WHERE id = $1`, [SEED.locationId]);
  savedTaxRate = rows[0].tax_rate;
  await pool.query(`UPDATE locations SET tax_rate = 0.1 WHERE id = $1`, [SEED.locationId]);
});

test.afterAll(async () => {
  await pool.query(`UPDATE locations SET tax_rate = $1 WHERE id = $2`, [savedTaxRate, SEED.locationId]);
  await pool.query(
    `UPDATE shifts SET status = 'closed', closed_at = now() WHERE organization_id = $1 AND status = 'open'`,
    [SEED.orgId],
  );
  await pool.end();
});

async function openDrawer(page: Page) {
  await page.getByTestId("starting-cash").getByRole("textbox").click();
  for (const ch of "100") await page.getByTestId(`numpad-key-${ch}`).click();
  await page.getByTestId("numpad-done").click();
  await page.getByTestId("open-drawer").click();
  await expect(page.getByTestId("start-drawer")).toBeHidden({ timeout: 15_000 });
}

test("a tax-exempt customer is added at the register and pays no tax", async ({ page, request, baseURL, context }) => {
  test.setTimeout(120_000);
  const headers = { Origin: new URL(baseURL!).origin };
  const login = await request.post("/api/auth/login", { headers, data: { email: MANAGER_EMAIL, password: SEED.password } });
  expect(login.ok(), await login.text()).toBe(true);
  const link = (await (await request.get("/api/register-terminal-link", { headers })).json()) as { path: string };
  await page.goto(link.path);
  await page.getByTestId("clock-in-name").filter({ hasText: "Cam Customer" }).click();
  await expect(page.getByTestId("start-drawer")).toBeVisible({ timeout: 30_000 });
  await openDrawer(page);

  await page.getByTestId("tile-canvas-tote").click();
  await expect(page.getByTestId("total")).toHaveText("$19.80");

  // Find someone by phone. The items and total stay in view.
  await page.getByTestId("customer-add").click();
  await page.getByTestId("customer-search").fill("555 0101");
  await expect(page.getByTestId("customer-result")).toHaveCount(1);
  await page.getByTestId("customer-result").click();
  await expect(page.getByTestId("customer-name")).toHaveText("Maya Rivera");
  await expect(page.getByTestId("products")).toBeVisible();

  // It was someone else, who isn't in the system yet.
  await page.getByTestId("customer-change").click();
  await page.getByTestId("customer-other").click();
  const lastName = `Clinic${Date.now()}`;
  await page.getByTestId("customer-search").fill(`Nora ${lastName}`);
  await page.getByTestId("customer-new").click();
  await expect(page.getByTestId("customer-lastName")).toHaveValue(lastName);
  await page.getByTestId("customer-save").click();
  await expect(page.getByTestId("customer-name")).toHaveText(`Nora ${lastName}`, { timeout: 15_000 });

  // Tax comes off only after a manager's PIN.
  await page.getByTestId("customer-change").click();
  await page.getByTestId("tax-exempt-toggle").click();
  await page.getByTestId("tax-exempt-reason").fill("Certificate 12-345");
  await page.getByTestId("tax-exempt-save").click();
  const approval = page.getByRole("dialog", { name: "Manager approval required" });
  await expect(approval).toContainText("Certificate 12-345");
  await expect(page.getByTestId("total")).toHaveText("$19.80");
  for (const digit of MANAGER_PIN) await approval.getByRole("button", { name: digit, exact: true }).click();
  await approval.getByRole("button", { name: /approve/i }).click();
  await expect(page.getByTestId("customer-exempt")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId("tax-rate")).toHaveText("Tax-exempt");
  await expect(page.getByTestId("total")).toHaveText("$18.00");

  // Someone who does pay tax gets the store's rate again, not the exempt zero.
  await page.getByTestId("customer-other").click();
  await page.getByTestId("customer-search").fill("jordan");
  await page.getByTestId("customer-result").first().click();
  await expect(page.getByTestId("total")).toHaveText("$19.80");
  await page.getByTestId("customer-change").click();
  await page.getByTestId("customer-other").click();

  // The link drops: known customers still go on the sale, changes wait.
  await context.setOffline(true);
  await page.getByTestId("customer-search").fill(lastName);
  await page.getByTestId("customer-result").click();
  await expect(page.getByTestId("total")).toHaveText("$18.00");
  await page.getByTestId("customer-change").click();
  await expect(page.getByTestId("tax-exempt-toggle")).toBeDisabled({ timeout: 40_000 });
  await context.setOffline(false);
  await expect(page.getByTestId("tax-exempt-toggle")).toBeEnabled({ timeout: 40_000 });

  await page.getByTestId("take-payment").click();
  await expect(page.getByTestId("pad-due")).toHaveText("$18.00");
  await expect(page.getByTestId("customer-name")).toBeVisible();
  await page.getByTestId("pad-clear").click();
  for (const key of ["2", "0"]) await page.getByTestId(`pad-key-${key}`).click();
  await page.getByTestId("pad-confirm").click();
  await expect(page.getByTestId("receipt-stub")).toBeVisible({ timeout: 15_000 });

  const { rows } = await pool.query(
    `SELECT t.tax_total, t.grand_total FROM transactions t JOIN customers c ON c.id = t.customer_id
      WHERE c.last_name = $1 AND c.organization_id = $2`,
    [lastName, SEED.orgId],
  );
  expect(rows.map((r) => [Number(r.tax_total), Number(r.grand_total)])).toEqual([[0, 18]]);

  // The next sale starts with nobody on it and the normal rate.
  await page.getByTestId("receipt-stub").getByRole("button", { name: /new sale|next sale|done|close/i }).first().click();
  await expect(page.getByTestId("customer-add")).toBeVisible();
  await expect(page.getByTestId("tax-rate")).toHaveText("Tax 10.00%");

  // Next time, the register shows what they bought.
  await page.getByTestId("customer-add").click();
  await page.getByTestId("customer-search").fill(lastName);
  await page.getByTestId("customer-result").click();
  await page.getByTestId("customer-change").click();
  await expect(page.getByTestId("customer-history")).toContainText("Canvas Tote", { timeout: 15_000 });
});
