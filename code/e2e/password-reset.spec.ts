/**
 * Forgot password, then change password, through the real pages.
 *
 * No email is sent here (no RESEND_API_KEY), and only the token's hash is
 * stored, so the test inserts a reset row for a token it knows and opens the
 * link the email would have carried. It uses its own owner account, so the
 * shared SEED admin keeps its password for the other specs.
 */
import { test, expect, type Page } from "@playwright/test";
import crypto from "node:crypto";
import { Pool } from "pg";
import { SEED } from "./global-setup";

const DATABASE_URL =
  process.env.DATABASE_URL ?? "postgresql://postgres:postgres@localhost:54329/bupos_test";

const EMPLOYEE_ID = "e2e55555-5555-4555-8555-555555555555";
// Fresh address per run: sign-in attempts are rate limited per email.
const EMAIL = `e2e-reset-${Date.now()}@bupos.test`;
const RESET_PASSWORD = "first new passphrase";
const CHANGED_PASSWORD = "second new passphrase";

let pool: Pool;

async function signIn(page: Page, password: string) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(EMAIL);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
}

async function typeNewPassword(page: Page, password: string, again = password) {
  await page.getByLabel("New password").fill(password);
  await page.getByLabel("Type it again").fill(again);
}

test.beforeAll(async () => {
  pool = new Pool({ connectionString: DATABASE_URL, max: 1 });
  await pool.query(
    `INSERT INTO employees (id, organization_id, role_key, first_name, last_name, display_name, email, pin_hint, is_active, location_ids)
     VALUES ($1, $2, 'owner', 'Reset', 'Tester', 'Reset Tester', $3, '', true, ARRAY[$4]::uuid[])
     ON CONFLICT (id) DO UPDATE SET email = EXCLUDED.email`,
    [EMPLOYEE_ID, SEED.orgId, EMAIL, SEED.locationId],
  );
  await pool.query(
    `INSERT INTO auth_credentials (employee_id, email, password_hash) VALUES ($1, $2, NULL)
     ON CONFLICT (employee_id) DO UPDATE
       SET email = EXCLUDED.email, password_hash = NULL, prior_password_hashes = '[]'::jsonb, updated_at = now()`,
    [EMPLOYEE_ID, EMAIL],
  );
});

test.afterAll(async () => {
  await pool.end();
});

test("reset a forgotten password, then change it while signed in", async ({ page }) => {
  test.setTimeout(120_000); // cold `next dev` compiles of four routes

  await test.step("ask for a link from the sign-in page", async () => {
    await page.goto("/login");
    await page.getByRole("link", { name: "Forgot your password?" }).click();
    // Both pages have an "Email" field, so wait for the right one.
    await expect(page.getByRole("heading", { name: "Reset your password" })).toBeVisible({ timeout: 30_000 });
    await page.getByLabel("Email").fill(EMAIL);
    await page.getByRole("button", { name: "Email me a link" }).click();
    await expect(page.getByRole("heading", { name: "Check your email" })).toBeVisible({ timeout: 30_000 });
    const { rows } = await pool.query(
      "SELECT 1 FROM password_resets WHERE LOWER(email) = LOWER($1) AND used_at IS NULL AND expires_at > now()",
      [EMAIL],
    );
    expect(rows).toHaveLength(1);
  });

  await test.step("use up the sign-in attempts first, as people do", async () => {
    for (let i = 0; i < 3; i++) {
      await signIn(page, `wrong guess ${i}`);
      await expect(page.getByText("Invalid email or password.")).toBeVisible();
    }
    await signIn(page, "one guess too many");
    await expect(page.getByText(/Too many attempts/)).toBeVisible();
  });

  const token = crypto.randomBytes(32).toString("base64url");
  await pool.query(
    `INSERT INTO password_resets (id, employee_id, organization_id, email, token_hash, created_at, expires_at)
     VALUES ($1, $2, $3, $4, $5, now(), now() + interval '1 hour')`,
    [crypto.randomUUID(), EMPLOYEE_ID, SEED.orgId, EMAIL, crypto.createHash("sha256").update(token).digest("hex")],
  );

  await test.step("choose a new password from the link", async () => {
    await page.goto(`/reset-password#token=${token}`);
    await expect(page.getByRole("heading", { name: "Choose a new password" })).toBeVisible();
    expect(page.url()).not.toContain(token);
    await typeNewPassword(page, RESET_PASSWORD, "something different");
    await page.getByRole("button", { name: "Save new password" }).click();
    await expect(page.getByText("The two passwords don't match.")).toBeVisible();
    await typeNewPassword(page, RESET_PASSWORD);
    await page.getByRole("button", { name: "Save new password" }).click();
    await expect(page.getByRole("heading", { name: "Password changed" })).toBeVisible({ timeout: 30_000 });
    // The shared limit is cleared too, not only this server's own memory.
    const { rows } = await pool.query("SELECT 1 FROM rate_limit_buckets WHERE bucket_key = $1", [`admin-login:${EMAIL}`]);
    expect(rows).toHaveLength(0);
  });

  await test.step("the link works only once", async () => {
    await page.goto("/login");
    await page.goto(`/reset-password#token=${token}`);
    await typeNewPassword(page, "a third passphrase");
    await page.getByRole("button", { name: "Save new password" }).click();
    await expect(page.getByText(/invalid or has expired/)).toBeVisible();
  });

  await test.step("change it from the account page", async () => {
    await signIn(page, RESET_PASSWORD);
    await page.waitForURL("**/admin", { timeout: 60_000 });
    await page.goto("/admin/account");
    await page.getByLabel("Current password").fill("not my password");
    await typeNewPassword(page, CHANGED_PASSWORD);
    await page.getByRole("button", { name: "Change password" }).click();
    await expect(page.getByText("Current password is incorrect.")).toBeVisible({ timeout: 30_000 });
    await page.getByLabel("Current password").fill(RESET_PASSWORD);
    await page.getByRole("button", { name: "Change password" }).click();
    await expect(page.getByText(/signed out everywhere, so sign in again/)).toBeVisible();
  });

  await test.step("only the newest password signs in", async () => {
    await page.goto("/admin/account");
    await expect(page).not.toHaveURL(/\/admin/);
    await signIn(page, RESET_PASSWORD);
    await expect(page.getByText(/invalid|incorrect/i)).toBeVisible();
    await signIn(page, CHANGED_PASSWORD);
    await page.waitForURL("**/admin", { timeout: 60_000 });
  });
});

test("sign-in form submits by POST when scripts have not loaded", async ({ browser }) => {
  test.setTimeout(60_000);
  const context = await browser.newContext({ javaScriptEnabled: false });
  const page = await context.newPage();
  await page.goto("/login");
  await page.getByLabel("Email").fill(EMAIL);
  await page.getByLabel("Password").fill("typed before the page was ready");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByLabel("Password")).toHaveValue("");
  expect(new URL(page.url()).search).toBe("");
  await context.close();
});
