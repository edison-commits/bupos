/**
 * The cash drawer from the register, start to finish: count the starting cash,
 * sell, put cash in, take cash out with a manager's approval, drop cash to the
 * safe, hand the drawer to the next cashier, sell again, then count and close it.
 *
 * Cashiers share the drawer, so the closing figure has to include both of them.
 */
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import crypto from "node:crypto";
import { Pool } from "pg";
import { SEED } from "./global-setup";

const DATABASE_URL =
  process.env.DATABASE_URL ?? "postgresql://postgres:postgres@localhost:54329/bupos_test";

const ANA = "e2e44444-4444-4444-8444-4444444444a1";
const BEN = "e2e44444-4444-4444-8444-4444444444b1";
const MANAGER = "e2e44444-4444-4444-8444-4444444444c1";
const MANAGER_PIN = "864209";

let pool: Pool;

test.beforeAll(async () => {
  pool = new Pool({ connectionString: DATABASE_URL, max: 2 });
  for (const [id, role, name] of [
    [ANA, "cashier", "Ana Drawer"],
    [BEN, "cashier", "Ben Drawer"],
    [MANAGER, "manager", "Mo Drawer"],
  ]) {
    await pool.query(
      `INSERT INTO employees (id, organization_id, role_key, first_name, last_name, display_name, email, pin_hint, is_active, location_ids)
       VALUES ($1, $2, $3, $4, 'Drawer', $5, $6, '', true, ARRAY[$7]::uuid[])
       ON CONFLICT (id) DO NOTHING`,
      [id, SEED.orgId, role, name.split(" ")[0], name, `${id}@bupos.test`, SEED.locationId],
    );
  }
  const salt = crypto.randomBytes(16);
  const pinHash = `${salt.toString("hex")}:${crypto.pbkdf2Sync(MANAGER_PIN, salt, 100_000, 64, "sha256").toString("hex")}`;
  await pool.query(
    `INSERT INTO auth_credentials (employee_id, email, pin_hash) VALUES ($1, $2, $3)
     ON CONFLICT (employee_id) DO UPDATE SET pin_hash = EXCLUDED.pin_hash`,
    [MANAGER, `${MANAGER}@bupos.test`, pinHash],
  );
  // A failed earlier run may have left a drawer open.
  await pool.query(
    `UPDATE shifts SET status = 'closed', closed_at = now() WHERE organization_id = $1 AND status = 'open'`,
    [SEED.orgId],
  );
});

test.afterAll(async () => {
  await pool.end();
});

let savedLink: { path: string } | undefined;

/** Signs in to the back office once for this file: the suite is close to the sign-in limit. */
async function terminalLink(request: APIRequestContext, baseURL: string) {
  if (savedLink) return savedLink;
  const headers = { Origin: new URL(baseURL).origin };
  const login = await request.post("/api/auth/login", {
    headers,
    data: { email: SEED.email, password: SEED.password },
  });
  expect(login.ok(), await login.text()).toBe(true);
  savedLink = (await (await request.get("/api/register-terminal-link", { headers })).json()) as { path: string };
  return savedLink;
}

async function typeAmount(page: Page, amount: string) {
  for (const ch of amount) await page.getByTestId(`numpad-key-${ch}`).click();
  await page.getByTestId("numpad-done").click();
}

async function drawerMenu(page: Page, item: "pay_in" | "pay_out" | "drop" | "close" | "switch") {
  await page.getByTestId("cashier-chip").click();
  await page.getByTestId(`cashier-${item}`).click();
}

/** Rings up one $18 tote for cash and returns to an empty sale. */
async function sellTote(page: Page) {
  await expect(async () => {
    if (await page.getByTestId("cart-row").count()) return;
    await page.getByTestId("tile-canvas-tote").click({ timeout: 2_000 });
    const variant = page.getByTestId("variant-TOTE-NATURAL");
    if (await variant.isVisible()) await variant.click({ timeout: 2_000 });
    await expect(page.getByTestId("cart-row")).toHaveCount(1, { timeout: 2_000 });
  }).toPass({ timeout: 20_000 });
  await page.getByTestId("take-payment").click();
  await expect(page.getByTestId("pad-due")).toHaveText("$18.00");
  await page.getByTestId("pad-clear").click();
  for (const key of ["2", "0"]) await page.getByTestId(`pad-key-${key}`).click();
  await page.getByTestId("pad-confirm").click();
  await page.getByTestId("receipt-stub").getByRole("button", { name: /new sale|next sale|done|close/i }).first().click();
  await expect(page.getByTestId("cart-row")).toHaveCount(0);
}

test("a shared drawer is opened, used by two cashiers and closed at the register", async ({ page, request, baseURL }) => {
  test.setTimeout(180_000);
  const link = await terminalLink(request, baseURL!);

  // A name can't be tapped until the page knows which register it is on. A tap
  // before that would look like a different register and miss the open drawer.
  await page.route("**/*.js*", (route) => route.abort());
  await page.goto(link.path);
  await expect(page.getByTestId("clock-in-name").filter({ hasText: "Ana Drawer" })).toBeDisabled();
  await page.unroute("**/*.js*");

  // Signing in opens nothing: the starting cash has to be counted first.
  await page.goto(link.path);
  await page.getByTestId("clock-in-name").filter({ hasText: "Ana Drawer" }).click();
  await expect(page.getByTestId("start-drawer")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("open-drawer")).toBeDisabled();
  await page.getByTestId("starting-cash").getByRole("textbox").click();
  await typeAmount(page, "100");
  await page.getByTestId("open-drawer").click();
  await expect(page.getByTestId("start-drawer")).toBeHidden({ timeout: 15_000 });

  await sellTote(page); // 118

  await drawerMenu(page, "pay_in");
  await page.getByRole("dialog", { name: "Cash in" }).getByRole("button", { name: /^Amount/ }).click();
  await typeAmount(page, "10");
  await page.getByTestId("pay-confirm").click();
  await expect(page.getByTestId("drawer-notice")).toContainText("Cash in recorded: $10.00"); // 128

  // Over the cash limit, so a cashier needs a manager.
  await drawerMenu(page, "pay_out");
  await page.getByRole("dialog", { name: "Cash out" }).getByRole("button", { name: /^Amount/ }).click();
  await typeAmount(page, "60");
  await page.getByTestId("pay-confirm").click();
  const approval = page.getByRole("dialog", { name: "Manager approval required" });
  await expect(approval).toBeVisible();
  for (const digit of MANAGER_PIN) await approval.getByRole("button", { name: digit, exact: true }).click();
  await approval.getByRole("button", { name: /approve/i }).click();
  await expect(page.getByTestId("drawer-notice")).toContainText("Cash out recorded: $60.00", { timeout: 15_000 }); // 68

  // Extra cash goes to the safe, so the drawer should hold that much less.
  await drawerMenu(page, "drop");
  await page.getByRole("dialog", { name: "Cash drop" }).getByRole("button", { name: /^Amount/ }).click();
  await typeAmount(page, "15");
  await page.getByTestId("pay-confirm").click();
  await expect(page.getByTestId("drawer-notice")).toContainText("Cash drop recorded: $15.00"); // 53

  // Hand over. Ben lands on the same drawer without counting anything.
  await drawerMenu(page, "switch");
  await page.getByTestId("clock-in-name").filter({ hasText: "Ben Drawer" }).click();
  await expect(page.getByTestId("cashier-chip")).toContainText("Ben", { timeout: 30_000 });
  await expect(page.getByTestId("start-drawer")).toBeHidden();
  await sellTote(page); // 71

  // A drawer nobody closed last night asks to be counted.
  await pool.query(
    `UPDATE shifts SET opened_at = now() - interval '20 hours' WHERE organization_id = $1 AND status = 'open'`,
    [SEED.orgId],
  );
  await page.reload();
  await expect(page.getByTestId("forgotten-drawer")).toBeVisible();
  await page.getByRole("button", { name: "Keep using it" }).click();

  await drawerMenu(page, "close");
  const count = page.getByRole("dialog", { name: "Close shift" });
  await expect(count).toContainText("$71.00");
  await expect(count.getByRole("button", { name: "Blind close" })).toHaveCount(0);
  await count.getByRole("button", { name: "Count drawer" }).click();
  await count.getByRole("button", { name: "Manual total" }).click();
  await count.getByRole("textbox").click();
  await typeAmount(page, "70");
  await count.getByRole("button", { name: "Continue" }).click();
  await count.getByRole("button", { name: "Close shift" }).click();
  await expect(page.getByTestId("drawer-verdict")).toHaveText("$1.00 short", { timeout: 15_000 });

  const { rows } = await pool.query(
    `SELECT s.status, s.opening_float::float AS opening, s.closing_expected_cash::float AS expected,
            s.closing_declared_cash::float AS counted, s.closing_variance::float AS variance,
            (SELECT array_agg(t.employee_id::text ORDER BY t.created_at)
               FROM transactions t WHERE t.register_session_id = s.register_session_id) AS sellers
       FROM shifts s WHERE s.organization_id = $1 ORDER BY s.closed_at DESC LIMIT 1`,
    [SEED.orgId],
  );
  expect(rows[0]).toEqual({
    status: "closed", opening: 100, expected: 71, counted: 70, variance: -1, sellers: [ANA, BEN],
  });

  // Closed for good: the next sign-in counts a new drawer.
  await page.getByTestId("closed-sign-out").click();
  await page.getByTestId("clock-in-name").filter({ hasText: "Ana Drawer" }).click();
  await expect(page.getByTestId("start-drawer")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("join-drawer")).toHaveCount(0);
});

test("signing in on another register closes the drawer left behind", async ({ browser, request, baseURL }) => {
  test.setTimeout(180_000);
  await pool.query(
    `UPDATE shifts SET status = 'closed', closed_at = now() WHERE organization_id = $1 AND status = 'open'`,
    [SEED.orgId],
  );
  const link = await terminalLink(request, baseURL!);

  // Each browser context is its own register.
  async function signIn(cookies: { name: string; value: string; url: string }[] = [], name = "Ana Drawer") {
    const context = await browser.newContext({ baseURL });
    await context.addCookies(cookies);
    const page = await context.newPage();
    await page.goto(link.path);
    await page.getByTestId("clock-in-name").filter({ hasText: name }).click();
    await expect(page.getByTestId("start-drawer")).toBeVisible({ timeout: 30_000 });
    return page;
  }
  async function open(page: Page, amount: string) {
    await page.getByTestId("starting-cash").getByRole("textbox").click();
    await typeAmount(page, amount);
    await page.getByTestId("open-drawer").click();
    await expect(page.getByTestId("start-drawer")).toBeHidden({ timeout: 15_000 });
  }
  const openDrawers = async () =>
    (await pool.query(`SELECT opening_float::float AS opening FROM shifts WHERE organization_id = $1 AND status = 'open'`, [SEED.orgId])).rows;

  const first = await signIn();
  await expect(first.getByTestId("auto-closed-note")).toHaveCount(0);
  await open(first, "100");
  await sellTote(first); // 118

  // The check after each release signs in under a real name and must not close anything.
  const check = await signIn([{ name: "bupos_skip_time_clock", value: "1", url: baseURL! }]);
  expect(await openDrawers()).toEqual([{ opening: 100 }]);
  await check.context().close();

  const second = await signIn();
  await expect(second.getByTestId("auto-closed-note")).toContainText("closed without a count. It should have $118.00 in it.");
  if (process.env.SHOT) await second.screenshot({ path: process.env.SHOT });
  expect(await openDrawers()).toEqual([]);
  await open(second, "50"); // This used to be refused.
  expect(await openDrawers()).toEqual([{ opening: 50 }]);

  const { rows } = await pool.query(
    `SELECT closing_expected_cash::float AS expected, closing_declared_cash AS counted, closing_variance AS variance
       FROM shifts WHERE organization_id = $1 AND status = 'closed' ORDER BY closed_at DESC LIMIT 1`,
    [SEED.orgId],
  );
  expect(rows[0]).toEqual({ expected: 118, counted: null, variance: null });

  // Back on the same register the same day, the drawer carries on.
  await drawerMenu(second, "switch");
  await second.getByTestId("clock-in-name").filter({ hasText: "Ana Drawer" }).click();
  await expect(second.getByTestId("cashier-chip")).toContainText("Ana", { timeout: 30_000 });
  await expect(second.getByTestId("start-drawer")).toBeHidden();
  expect(await openDrawers()).toEqual([{ opening: 50 }]);

  // Another register offers it, with the opening time in the store's time zone.
  await drawerMenu(second, "switch");
  await expect(second.getByTestId("clock-in-name").first()).toBeVisible({ timeout: 30_000 });
  await pool.query(
    `UPDATE shifts SET opened_at = '2026-06-18T23:20:45Z' WHERE organization_id = $1 AND status = 'open'`,
    [SEED.orgId],
  );
  const third = await signIn([], "Ben Drawer");
  await expect(third.getByTestId("join-drawer")).toContainText(/Opened Jun 18, 2026, 4:20\sPM with \$50\.00/);
});
