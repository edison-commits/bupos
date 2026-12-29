/** Imports a CSV through the real dialog, checks the stock landed, then updates it from a second file. */
import { test, expect } from "@playwright/test";
import { Pool } from "pg";
import { SEED } from "./global-setup";
import { submitSignIn } from "./sign-in";

const DATABASE_URL =
  process.env.DATABASE_URL ?? "postgresql://postgres:postgres@localhost:54329/bupos_test";

test("importing a CSV on /admin/products loads stock and reports skipped rows", async ({ page }) => {
  test.setTimeout(90_000);
  const id = Date.now().toString().slice(-8);
  const csv = [
    "Item Number,Item Name,Department Name,Size,Regular Price,Average Unit Cost,Qty 1",
    `IMP-${id}-S,Import Polo ${id},Import Tops,S,14.99,6.25,12`,
    `IMP-${id}-M,Import Polo ${id},Import Tops,M,14.99,6.25,30`,
    `IMP-${id}-Z,Import Polo ${id},Import Tops,Z,14.99,6.25,0`,
    `IMP-${id}-X,Import Polo ${id},Import Tops,X,not a price,6.25,1`,
  ].join("\r\n");
  const file = { name: "items.csv", mimeType: "text/csv", buffer: Buffer.from(csv) };

  await submitSignIn(page, SEED.email, SEED.password);
  await page.waitForURL("**/admin", { timeout: 30_000 });
  await page.goto("/admin/products");

  const dialog = page.getByRole("dialog", { name: "Import Products from CSV" });
  const runImport = async () => {
    await page.getByRole("button", { name: /Import CSV/ }).click();
    await dialog.getByLabel("CSV file").setInputFiles(file);
    await expect(dialog.getByText("3 items ready to import, 42 in stock")).toBeVisible();
    await dialog.getByLabel("Only items in stock (2 of 3)").check();
    await expect(dialog.getByText("2 items ready to import, 42 in stock")).toBeVisible();
    await dialog.getByRole("button", { name: "Import Products" }).click();
    const gate = page.getByRole("dialog", { name: /Import 2 items/ });
    await gate.locator('input[type="password"]').fill(SEED.password);
    await gate.getByRole("button", { name: "Import", exact: true }).click();
  };

  await runImport();
  await expect(dialog.getByRole("status")).toHaveText("2 items imported with 42 in stock at E2E Main. 1 item skipped.", { timeout: 20_000 });
  await expect(dialog.getByText(/Row 5, .*not a price/)).toBeVisible();

  const pool = new Pool({ connectionString: DATABASE_URL, max: 1 });
  try {
    const { rows } = await pool.query(
      `SELECT pv.sku, i.on_hand FROM product_variants pv JOIN inventory_levels i ON i.product_variant_id = pv.id
        WHERE pv.organization_id = $1 AND i.location_id = $2 AND pv.sku LIKE $3 ORDER BY pv.sku`,
      [SEED.orgId, SEED.locationId, `IMP-${id}-%`],
    );
    expect(rows).toEqual([{ sku: `IMP-${id}-M`, on_hand: 30 }, { sku: `IMP-${id}-S`, on_hand: 12 }]);
  } finally {
    await pool.end();
  }

  // A second run creates nothing, so it must not look like a success.
  await dialog.getByRole("button", { name: "Done" }).click();
  await runImport();
  await expect(dialog.getByRole("status")).toHaveText("Nothing was imported. 3 items skipped.", { timeout: 20_000 });

  // Items that exist are changed only through the update dialog.
  await dialog.getByRole("button", { name: "Done" }).click();
  // Show a second store, saved without a name, so the dialog has to ask which one.
  await page.route("**/api/locations", async (route) => {
    const response = await route.fetch();
    const { locations } = await response.json();
    const other = { id: crypto.randomUUID(), name: "", code: "", city: "Bellview", isActive: true };
    await route.fulfill({ response, json: { locations: [other, ...locations] } });
  });
  await page.getByRole("button", { name: "Update from CSV" }).click();
  const update = page.getByRole("dialog", { name: "Update Items from CSV" });
  await update.getByLabel("CSV file").setInputFiles({
    name: "counts.csv", mimeType: "text/csv",
    buffer: Buffer.from(`Item Number,Average Unit Cost,Qty 1\nIMP-${id}-S,7.10,15\nIMP-${id}-M,,\nIMP-${id}-NEW,1,1`),
  });
  await expect(update.getByText("3 rows ready")).toBeVisible();
  const store = update.getByLabel("Store this stock belongs to");
  await expect(store.getByRole("option", { name: "Unnamed store (Bellview)" })).toBeAttached();
  await expect(update.getByRole("button", { name: "Update Items" })).toBeDisabled();
  await store.selectOption({ label: "E2E Main" });
  await update.getByRole("button", { name: "Update Items" }).click();
  const gate = page.getByRole("dialog", { name: /Update 3 items/ });
  await gate.locator('input[type="password"]').fill(SEED.password);
  await gate.getByRole("button", { name: "Update", exact: true }).click();
  await expect(update.getByRole("status")).toHaveText(
    "1 item updated: 1 stock count at E2E Main, 1 cost. 1 item was already up to date. 1 row needs a look.", { timeout: 20_000 });
  await expect(update.getByText(/Row 4, .*Not in BUPOS yet/)).toBeVisible();
});
