/**
 * The back office finds items by search and lists stock counts a page at a
 * time, so moving stock and counting it work however many items a store has.
 */
import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { Pool } from "pg";
import { SEED } from "./global-setup";

const DATABASE_URL =
  process.env.DATABASE_URL ?? "postgresql://postgres:postgres@localhost:54329/bupos_test";

// A company of its own, because the other specs expect one location.
const ORG = randomUUID();
const OWNER = randomUUID();
const EMAIL = `e2e-stock-${OWNER}@bupos.test`;
const [MAIN, ANNEX] = [randomUUID(), randomUUID()];
const ITEMS = 60; // more than one page of 50

let pool: Pool;

test.beforeAll(async () => {
  pool = new Pool({ connectionString: DATABASE_URL, max: 2 });
  await pool.query(
    `INSERT INTO organizations (id, name, slug, legal_name, timezone, currency_code, plan, is_active)
     VALUES ($1, 'Stock Test', $2, 'Stock Test', 'America/New_York', 'USD', 'free', true)`,
    [ORG, `stock-${ORG}`],
  );
  for (const [id, name] of [[MAIN, "Main Street"], [ANNEX, "Annex"]]) {
    await pool.query(
      `INSERT INTO locations (id, organization_id, name, code, address1, city, region, postal_code, tax_rate, is_active)
       VALUES ($1, $2, $3, $4, '1 St', 'NY', 'NY', '10001', 0, true)`,
      [id, ORG, name, id.slice(0, 8)],
    );
  }
  await pool.query(
    `INSERT INTO employees (id, organization_id, role_key, first_name, last_name, display_name, email, pin_hint, is_active, location_ids)
     VALUES ($1, $2, 'owner', 'Stock', 'Owner', 'Stock Owner', $3, '', true, ARRAY[$4, $5]::uuid[])`,
    [OWNER, ORG, EMAIL, MAIN, ANNEX],
  );
  // Same password as the SEED admin.
  await pool.query(
    `INSERT INTO auth_credentials (employee_id, email, password_hash)
     SELECT $1, $2, password_hash FROM auth_credentials WHERE employee_id = $3`,
    [OWNER, EMAIL, SEED.employeeId],
  );
  await pool.query(
    `WITH cat AS (
       INSERT INTO categories (id, organization_id, name, slug, sort_order) VALUES (gen_random_uuid(), $1, 'Scrubs', 'scrubs', 0) RETURNING id
     ), p AS (
       INSERT INTO products (id, organization_id, category_id, name, slug, is_active)
       SELECT gen_random_uuid(), $1, cat.id, 'Scrub ' || lpad(n::text, 2, '0'), 'scrub-' || n, true FROM cat, generate_series(1, $3::int) n
       RETURNING id, slug
     ), v AS (
       INSERT INTO product_variants (id, organization_id, product_id, sku, barcode, name, price, is_active)
       SELECT gen_random_uuid(), $1, p.id, upper(p.slug), '7700000' || lpad(split_part(p.slug, '-', 2), 5, '0'), 'M', 20, true FROM p
       RETURNING id
     )
     INSERT INTO inventory_levels (organization_id, product_variant_id, location_id, on_hand, reserved, reorder_point)
     SELECT $1, v.id, $2, 10, 0, 0 FROM v`,
    [ORG, MAIN, ITEMS],
  );
});

test.afterAll(() => pool.end());

async function confirmPassword(page: Page) {
  const gate = page.getByRole("dialog");
  await gate.locator('input[type="password"]').fill(SEED.password);
  await gate.locator('input[type="password"]').press("Enter");
  await expect(gate).toHaveCount(0);
}

const onHand = async (sku: string, location: string) => {
  const { rows } = await pool.query(
    `SELECT il.on_hand FROM inventory_levels il JOIN product_variants v ON v.id = il.product_variant_id
      WHERE v.organization_id = $1 AND v.sku = $2 AND il.location_id = $3`,
    [ORG, sku, location],
  );
  return rows[0]?.on_hand ?? 0;
};

test("move stock between stores, then count it", async ({ page, request, baseURL }) => {
  test.setTimeout(120_000);
  const headers = { Origin: new URL(baseURL!).origin };
  const login = await request.post("/api/auth/login", { headers, data: { email: EMAIL, password: SEED.password } });
  expect(login.ok(), await login.text()).toBe(true);
  await page.context().addCookies((await request.storageState()).cookies);

  // A transfer: one item scanned, one typed.
  await page.goto("/admin/transfers");
  await page.getByRole("button", { name: "Create transfer" }).click();
  await page.getByLabel("From location").selectOption(MAIN);
  await page.getByLabel("To location").selectOption(ANNEX);
  const find = page.getByLabel("Add an item");
  await find.fill("0770000000007");
  await find.press("Enter");
  const draft = page.getByTestId("transfer-draft-line");
  await expect(draft).toHaveText(/Scrub 07 — M x1/);
  await page.getByLabel("Qty").fill("3");
  await find.fill("scrub 12");
  await page.getByRole("button", { name: /Scrub 12/ }).click();
  await expect(draft).toHaveCount(2);
  await page.getByRole("button", { name: "Create transfer" }).click();
  await confirmPassword(page);

  await page.getByRole("button", { name: /Main Street → Annex/ }).click();
  await expect(page.getByText("Scrub 12 — M")).toBeVisible();
  await page.getByRole("button", { name: "Mark shipped" }).click();
  await confirmPassword(page);
  await expect(page.getByText("Req: 3 · Ship: 3", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Mark received" }).click();
  await confirmPassword(page);
  await expect(page.getByText("Req: 3 · Ship: 3 · Recv: 3")).toBeVisible();
  expect(await onHand("SCRUB-12", MAIN)).toBe(7);
  expect(await onHand("SCRUB-12", ANNEX)).toBe(3);

  // A full count of the first store: two pages, found by scanning.
  await page.goto("/admin/stocktakes");
  await page.getByRole("button", { name: "Start new stocktake" }).click();
  await page.getByLabel("Location").selectOption(MAIN);
  await page.getByRole("button", { name: "Create stocktake" }).click();
  await page.getByRole("button", { name: /Full count — Main Street/ }).click();
  const line = page.getByTestId("count-line");
  await expect(line).toHaveCount(50);
  await page.getByLabel("Find an item in this count").fill("0770000000012");
  await expect(line).toHaveCount(1);
  await line.getByLabel("Counted, Scrub 12 M").fill("5");
  await line.getByPlaceholder("Variance reason").fill("Two damaged");
  await line.getByRole("button", { name: "Save" }).click();
  await expect(line).toContainText("-2");
  await expect(page.getByText(`1/${ITEMS} counted`)).toBeVisible();

  await page.getByRole("button", { name: "Ready for review / accept" }).click();
  await confirmPassword(page);
  await expect(page.getByText("accepted", { exact: true })).toBeVisible();
  expect(await onHand("SCRUB-12", MAIN)).toBe(5);
  expect(await onHand("SCRUB-13", MAIN)).toBe(10); // not counted, so not changed
});
