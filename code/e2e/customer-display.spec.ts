/**
 * The customer-facing screen, open in a second window next to the register: it
 * has to follow one sale from the first item to the thank-you, in the real
 * store and in practice mode, where the practice mark stays up throughout.
 */
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { Pool } from "pg";
import { SEED } from "./global-setup";

const DATABASE_URL =
  process.env.DATABASE_URL ?? "postgresql://postgres:postgres@localhost:54329/bupos_test";

const OWNER_ID = "e2e55555-5555-4555-8555-5555555555a1";
const CASHIER_ID = "e2e55555-5555-4555-8555-5555555555b1";
// Its own account, with a fresh address per run: sign-in attempts are rate
// limited per email, and the other specs share the SEED admin's allowance.
const EMAIL = `e2e-display-${Date.now()}@bupos.test`;

let pool: Pool;
test.beforeAll(async () => {
  pool = new Pool({ connectionString: DATABASE_URL, max: 1 });
  for (const [id, role, name, email] of [
    [OWNER_ID, "owner", "Display Owner", EMAIL],
    [CASHIER_ID, "cashier", "Dee Display", `${CASHIER_ID}@bupos.test`],
  ]) {
    await pool.query(
      `INSERT INTO employees (id, organization_id, role_key, first_name, last_name, display_name, email, pin_hint, is_active, location_ids)
       VALUES ($1, $2, $3, 'Display', 'Test', $4, $5, '', true, ARRAY[$6]::uuid[])
       ON CONFLICT (id) DO UPDATE SET email = EXCLUDED.email`,
      [id, SEED.orgId, role, name, email, SEED.locationId],
    );
  }
  // Same password as the SEED admin.
  await pool.query(
    `INSERT INTO auth_credentials (employee_id, email, password_hash)
     SELECT $1, $2, password_hash FROM auth_credentials WHERE employee_id = $3
     ON CONFLICT (employee_id) DO UPDATE SET email = EXCLUDED.email, password_hash = EXCLUDED.password_hash`,
    [OWNER_ID, EMAIL, SEED.employeeId],
  );
  // Drawers and practice copies from earlier runs step aside.
  await pool.query(
    `UPDATE shifts SET status = 'closed', closed_at = now() WHERE organization_id = $1 AND status = 'open'`,
    [SEED.orgId],
  );
  await pool.query(`UPDATE organizations SET is_active = false WHERE practice_of_organization_id = $1`, [SEED.orgId]);
});
test.afterAll(async () => {
  await pool.end();
});

/** Signs the browser in to the back office and returns the register's address. */
async function registerPath(page: Page, baseURL: string): Promise<string> {
  const headers = { Origin: new URL(baseURL).origin };
  const login = await page.request.post("/api/auth/login", {
    headers,
    data: { email: EMAIL, password: SEED.password },
  });
  expect(login.ok(), await login.text()).toBe(true);
  const link = await page.request.get("/api/register-terminal-link", { headers });
  return ((await link.json()) as { path: string }).path;
}

async function clockIn(page: Page, name: string) {
  await page.getByTestId("clock-in-name").filter({ hasText: name }).click();
  await expect(page.getByTestId("start-drawer")).toBeVisible({ timeout: 60_000 });
  await page.getByTestId("starting-cash").getByRole("textbox").click();
  for (const key of "100") await page.getByTestId(`numpad-key-${key}`).click();
  await page.getByTestId("numpad-done").click();
  await page.getByTestId("open-drawer").click();
  await expect(page.getByTestId("start-drawer")).toHaveCount(0, { timeout: 30_000 });
  await expect(page.getByTestId("sell-root")).toBeVisible();
}

async function openScreen(context: BrowserContext, path: string): Promise<Page> {
  const screen = await context.newPage();
  await screen.goto(path, { timeout: 60_000 });
  // Rendered by the server first, so wait until it is listening.
  await screen.waitForLoadState("networkidle");
  return screen;
}

/** Rings one item for cash and checks every customer screen at each step. */
async function ringSale(
  page: Page,
  screens: Page[],
  sale: { sku: string; name: string; total: string },
  check: (screen: Page) => Promise<void> = async () => {},
) {
  const onScreens = async (step: string, expected: (screen: Page) => Promise<void>) => {
    for (const screen of screens) {
      await expected(screen);
      await check(screen);
    }
    for (const [i, screen] of screens.entries()) await screen.screenshot({ path: test.info().outputPath(`customer-${step}-${i + 1}.png`) });
  };
  const showsSale = async (screen: Page) => {
    await expect(screen.getByText("Current Order")).toBeVisible();
    await expect(screen.getByText(sale.name, { exact: true })).toBeVisible();
    await expect(screen.getByText("Total:", { exact: true }).locator("..")).toContainText(sale.total);
  };

  await page.getByPlaceholder(/scan|search/i).first().fill(sale.sku);
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("total")).toContainText(sale.total);
  await onScreens("sale", showsSale);

  await page.getByTestId("take-payment").click();
  await onScreens("payment", async (screen) => {
    await expect(screen.getByText("Payment in progress")).toBeVisible();
    await expect(screen.getByText(sale.total)).toBeVisible();
  });

  // Back to the sale without changing it.
  await page.getByTestId("pad-back").click();
  await onScreens("back-to-sale", showsSale);

  await page.getByTestId("take-payment").click();
  await page.getByTestId("pad-quick-0").click();
  await page.getByTestId("pad-confirm").click();
  await expect(page.getByTestId("receipt-new-sale")).toBeVisible({ timeout: 30_000 });
  // The register empties its cart as the receipt appears. The thank-you has to
  // outlast that, so give a late message time to arrive.
  await page.waitForTimeout(500);
  await onScreens("thank-you", async (screen) => {
    await expect(screen.getByText("Transaction Complete")).toBeVisible();
    // The register's stylesheet has its own heading colour, which is dark on
    // this dark screen. The heading must use the screen's text colour.
    const colours = await screen.getByRole("heading", { name: /thank you/i }).evaluate((h) =>
      [h, h.parentElement!].map((el) => getComputedStyle(el).color),
    );
    expect(colours[0]).toBe(colours[1]);
    await expect(screen.getByText(sale.total)).toBeVisible();
  });

  await page.getByTestId("receipt-new-sale").click();
  await onScreens("next-customer", async (screen) => {
    await expect(screen.getByText("Transaction Complete")).toHaveCount(0);
    await expect(screen.getByText(sale.name, { exact: true })).toHaveCount(0);
  });
}

test("the customer screen follows a sale in the real store", async ({ page, context, baseURL }) => {
  // Cold compiles of /register and both customer screens under `next dev`.
  test.setTimeout(180_000);
  await page.goto(await registerPath(page, baseURL!));
  await clockIn(page, "Dee Display");

  const screens = [
    await openScreen(context, "/register/customer-display"),
    await openScreen(context, "/customer-display"),
  ];
  await ringSale(page, screens, { sku: "TOTE-NATURAL", name: "Canvas Tote", total: "$18.00" }, async (screen) => {
    await expect(screen.getByTestId("practice-display")).toHaveCount(0);
  });

  // A discounted line shows what comes off in dollars, not the 10 in "10%".
  await page.getByPlaceholder(/scan|search/i).first().fill("TOTE-NATURAL");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("cart-row")).toHaveCount(1);
  const discountLine = page.getByTestId("line-discount");
  if (!(await discountLine.isVisible())) {
    await page.getByTestId("line-kebab").or(page.getByTestId("cart-line")).first().click();
  }
  await discountLine.click();
  const dialog = page.getByRole("dialog", { name: "Line discount" });
  await dialog.getByRole("button", { name: "% Percent" }).click();
  await dialog.getByRole("button", { name: "10%", exact: true }).click();
  await dialog.getByRole("button", { name: "Apply" }).click();
  for (const screen of screens) {
    await expect(screen.getByText("-$1.80").first()).toBeVisible();
    await expect(screen.getByText("-$10.00")).toHaveCount(0);
    await expect(screen.getByText("Total:", { exact: true }).locator("..")).toContainText("$16.20");
  }

  // Handing over mid-sale takes the unfinished sale off the customer screen.
  await page.getByTestId("cashier-chip").click();
  await page.getByTestId("cashier-switch").click();
  await expect(page.getByTestId("clock-in-name").first()).toBeVisible({ timeout: 30_000 });
  for (const screen of screens) await expect(screen.getByText("Canvas Tote", { exact: true })).toHaveCount(0);
});

test("the customer screen follows a practice sale and keeps the practice mark", async ({ page, context, baseURL }) => {
  test.setTimeout(180_000);
  const path = await registerPath(page, baseURL!);
  await page.goto("/admin/settings");
  await page.getByTestId("practice-create").click({ timeout: 60_000 });
  await expect(page.getByTestId("practice-ready")).toBeVisible({ timeout: 30_000 });
  await page.goto(path);
  await page.getByTestId("practice-start").click({ timeout: 60_000 });
  await clockIn(page, "Practice Cashier 1");

  const screen = await openScreen(context, "/register/customer-display");
  await ringSale(page, [screen], { sku: "PRACTICE-SHIRT", name: "Practice Shirt", total: "$20.00" }, async () => {
    await expect(screen.getByTestId("practice-display")).toBeInViewport({ ratio: 1 });
  });

  await page.getByTestId("practice-leave").click();
  await expect(page.getByTestId("practice-start")).toBeVisible({ timeout: 30_000 });
  await expect(screen.getByTestId("practice-display")).toHaveCount(0);
});
