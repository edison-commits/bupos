/**
 * Practice mode, start to finish, in one browser that is ALSO signed in to the
 * real store's back office: set it up in Settings, open it from the real
 * clock-in screen, ring a sale, and leave. The real store must not change.
 */
import { expect, test } from "@playwright/test";
import { Pool } from "pg";
import { SEED } from "./global-setup";

const DATABASE_URL =
  process.env.DATABASE_URL ?? "postgresql://postgres:postgres@localhost:54329/bupos_test";

let pool: Pool;
test.beforeAll(async () => {
  pool = new Pool({ connectionString: DATABASE_URL, max: 1 });
  // Practice copies from earlier runs step aside so setup starts clean.
  await pool.query(`UPDATE organizations SET is_active = false WHERE practice_of_organization_id = $1`, [SEED.orgId]);
});
test.afterAll(async () => {
  await pool.end();
});

/** Stock, sales, drawers and customers of the real store. */
async function realStore(): Promise<unknown> {
  const { rows } = await pool.query(
    `SELECT (SELECT json_agg(json_build_array(product_variant_id, location_id, on_hand) ORDER BY id) FROM inventory_levels WHERE organization_id = $1) AS stock,
            (SELECT count(*) FROM transactions WHERE organization_id = $1) AS sales,
            (SELECT count(*) FROM shifts WHERE organization_id = $1) AS shifts,
            (SELECT count(*) FROM register_sessions WHERE organization_id = $1) AS sessions,
            (SELECT json_agg(to_json(c) ORDER BY id) FROM customers c WHERE organization_id = $1) AS customers`,
    [SEED.orgId],
  );
  return rows[0];
}

test("a manager sets up practice and a cashier rings a sale that changes nothing real", async ({ page }) => {
  // Cold compiles of /admin, /admin/settings and /register under `next dev`.
  test.setTimeout(180_000);

  await page.goto("/login");
  await page.getByLabel(/email/i).fill(SEED.email);
  await page.getByLabel(/password/i).fill(SEED.password);
  await Promise.all([
    page.waitForURL("**/admin", { timeout: 60_000 }),
    page.getByRole("button", { name: /sign in/i }).click(),
  ]);

  await page.goto("/admin/settings");
  await page.getByTestId("practice-create").click({ timeout: 60_000 });
  await expect(page.getByTestId("practice-ready")).toBeVisible({ timeout: 30_000 });
  const before = await realStore();

  const link = await page.request.get("/api/register-terminal-link");
  const { path } = (await link.json()) as { path: string };
  await page.goto(path);
  await expect(page.getByTestId("practice-banner")).toHaveCount(0);
  await page.getByTestId("practice-start").click({ timeout: 60_000 });

  const banner = page.getByTestId("practice-banner");
  await expect(banner).toContainText("PRACTICE MODE");
  await page.getByTestId("clock-in-name").filter({ hasText: "Practice Cashier 1" }).click();
  // Practice asks for the starting cash, exactly like the real register.
  await expect(page.getByTestId("start-drawer")).toBeVisible({ timeout: 60_000 });
  await expect(banner).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: test.info().outputPath("practice-starting-cash.png") });
  await page.getByTestId("starting-cash").getByRole("textbox").click();
  for (const key of "100") await page.getByTestId(`numpad-key-${key}`).click();
  await page.getByTestId("numpad-done").click();
  await page.getByTestId("open-drawer").click();
  await expect(page.getByTestId("start-drawer")).toHaveCount(0, { timeout: 30_000 });
  await expect(page.getByTestId("sell-root")).toBeVisible();
  await expect(banner).toBeVisible();

  await page.getByPlaceholder(/scan|search/i).first().fill("PRACTICE-SHIRT");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("total")).toContainText("20.00");
  await page.getByTestId("take-payment").click();
  await expect(page.getByTestId("payment-pad")).toBeVisible();
  await expect(banner).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: test.info().outputPath("practice-payment.png") });
  await page.getByTestId("pad-quick-0").click();
  await page.getByTestId("pad-confirm").click();
  await expect(page.getByTestId("receipt-practice-marker")).toHaveText("PRACTICE - NOT A REAL SALE");
  await page.screenshot({ path: test.info().outputPath("practice-receipt.png") });
  await page.getByTestId("receipt-new-sale").click();

  const { rows } = await pool.query(
    `SELECT count(*)::int AS n FROM transactions t JOIN organizations o ON o.id = t.organization_id
      WHERE o.practice_of_organization_id = $1 AND o.is_active`,
    [SEED.orgId],
  );
  expect(rows[0].n).toBe(1);
  expect(await realStore()).toEqual(before);

  // The next trainee takes over the practice drawer, still in practice.
  await page.goto("/register");
  await page.getByTestId("cashier-chip").click();
  await page.getByTestId("cashier-switch").click();
  await expect(banner).toBeVisible({ timeout: 30_000 });
  await page.getByTestId("clock-in-name").filter({ hasText: "Practice Cashier 2" }).click();
  await expect(page.getByTestId("sell-root")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("start-drawer")).toHaveCount(0);

  // Leaving goes back to the real clock-in screen, with the practice queue gone.
  await page.getByTestId("practice-leave").click();
  await expect(page.getByTestId("practice-start")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("practice-banner")).toHaveCount(0);
  // This register remembers the real store again, not practice.
  await page.goto("/register");
  await expect(page.getByTestId("practice-start")).toBeVisible();
  await expect(page.getByTestId("practice-banner")).toHaveCount(0);
  const databases = await page.evaluate(async () => (await indexedDB.databases()).map((d) => d.name));
  expect(databases).not.toContain("basicuniformpos-practice");
});
