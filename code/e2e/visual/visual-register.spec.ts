/**
 * RS-1 visual baselines (card t_6f17007e) — the diff substrate for RS-2.
 *
 * One screenshot per register screen state x mode (light/dark) x project
 * viewport (1280x720 counter laptop, 800x600 kiosk). Baselines are committed;
 * RS-2 restyled snapshots diff against these byte-for-byte.
 *
 * Screens covered (register surfaces reachable without live secrets):
 *   - register-setup        /register without a terminal link (logged out)
 *   - register-clock-in     /register?store=<signed token> — store picker
 *   - sell                  cashier session: sell screen w/ seeded catalog
 *   - sell-offline          same, context offline: offline banner live
 *   - astryx-lab            old/new token compare surface
 *
 * The storage-degraded banner is expected on sell shots (fresh headless
 * profile never grants persistence) — that IS the ADR-0002 rule-1 surface,
 * token-mediated by this card; it must stay visually pinned too.
 */
import { expect, test, type Page } from "@playwright/test";

const OWNER = { email: "owner@bupos-sandbox.test", password: "Sandbox!Owner1" };

test.describe.configure({ mode: "serial" });

async function settle(page: Page) {
  await page.evaluate(() => document.fonts.ready);
  await expect(page.locator("body")).toBeVisible();
}

/** Constant per-mode chrome: clock masked (server-rendered, ticks). */
function clockMask(page: Page) {
  return [page.getByTestId("shell-clock")];
}

async function setMode(page: Page, mode: "light" | "dark") {
  await page.addInitScript(
    ([m]) => window.localStorage.setItem("pos-theme", m as string),
    [mode],
  );
}

// The admin-login route rate-limits per email (mem 5 + KV 8 per 5 min); a
// full visual run logs in per clock-in/sell/offline test x2 viewports and
// would blow the bucket across back-to-back runs. The minted store link is
// a signed, non-secret URL — mint once per worker and reuse it.
let cachedRegisterPath: string | null = null;

async function mintRegisterPath(
  request: import("@playwright/test").APIRequestContext,
  origin: string,
): Promise<string> {
  if (cachedRegisterPath) return cachedRegisterPath;
  // owner login -> admin token mint (APIs only; no UI drives these).
  // Origin header required: the login route enforces same-origin CSRF.
  const hdrs = { headers: { Origin: origin } };
  // admin-login allows 3 attempts / 5 min (mem) — wait out the bucket on 429
  // instead of failing the whole visual run (blocked calls do not record).
  let login: import("@playwright/test").APIResponse | null = null;
  for (let attempt = 0; attempt < 11; attempt++) {
    login = await request.post("/api/auth/login", { ...hdrs, data: OWNER });
    if (login.ok()) break;
    if (login.status() !== 429) {
      throw new Error(`login ${login.status()}: ${(await login.text()).slice(0, 300)}`);
    }
    await new Promise((r) => setTimeout(r, 25_000));
  }
  if (!login || !login.ok()) throw new Error("login: rate-limit bucket stayed hot >5min");
  const mint = await request.get("/api/register-terminal-link", hdrs);
  if (!mint.ok()) {
    throw new Error(`mint ${mint.status()}: ${(await mint.text()).slice(0, 300)}`);
  }
  const body = (await mint.json()) as { path: string };
  cachedRegisterPath = body.path;
  return body.path;
}

async function cashierSellPage(page: Page, request: import("@playwright/test").APIRequestContext) {
  const origin = test.info().project.use.baseURL ?? "http://localhost:3102";
  const path = await mintRegisterPath(request, new URL(origin).origin);
  await page.goto(path);
  // sandbox has a single store, so the roster (step 2) renders directly --
  // no store-card step. Cashier: tap-name clock-in (no PIN gate).
  const cashierTile = page.getByTestId("clock-in-name").filter({ hasText: "Casey C" }).first();
  await expect(cashierTile).toBeVisible();
  await cashierTile.click();
  await page.waitForURL(/\/register/);
  await expect(page.getByTestId("register-shell")).toBeVisible();
  await settle(page);
}

const modes = ["light", "dark"] as const;

for (const mode of modes) {
  test.describe(`register visual baselines — ${mode}`, () => {
    test(`register-setup ${mode}`, async ({ page }) => {
      await setMode(page, mode);
      await page.goto("/register");
      await expect(page.getByTestId("register-shell")).toBeVisible();
      await settle(page);
      await expect(page).toHaveScreenshot(`register-setup--${mode}.png`, {
        mask: clockMask(page),
      });
    });

    test(`register-clock-in ${mode}`, async ({ page, request }) => {
      await setMode(page, mode);
      const origin = test.info().project.use.baseURL ?? "http://localhost:3102";
      const path = await mintRegisterPath(request, new URL(origin).origin);
      await page.goto(path);
      // single-store sandbox: the signed link lands on the roster (step 2)
      await expect(page.getByTestId("clock-in-name").first()).toBeVisible();
      await settle(page);
      await expect(page).toHaveScreenshot(`register-clock-in--${mode}.png`, {
        mask: clockMask(page),
      });
    });

    test(`sell ${mode}`, async ({ page, request }) => {
      test.setTimeout(180_000);
      await setMode(page, mode);
      await cashierSellPage(page, request);
      await expect(page).toHaveScreenshot(`sell--${mode}.png`, {
        mask: clockMask(page),
      });
    });

        test(`sell-offline ${mode}`, async ({ page, request, context }) => {
      test.setTimeout(180_000);
      await setMode(page, mode);
      // online first: mint + cashier clock-in (session cookie persists)
      await cashierSellPage(page, request);
      // cut the link while the shell is live: the header status pill flips to
      // Offline via the online/offline listeners (the amber OfflineStatusBar
      // is the admin app-nav surface; the ADR-0002 register offline shell is
      // OFF-lane work, not RS-1)
      await context.setOffline(true);
      await expect(page.getByText("Offline", { exact: true })).toBeVisible({ timeout: 15_000 });
      await expect(page).toHaveScreenshot(`sell-offline--${mode}.png`, {
        mask: clockMask(page),
      });
    });

test(`astryx-lab ${mode}`, async ({ page }) => {
      await setMode(page, mode);
      await page.goto("/register/astryx-lab");
      await expect(page.getByTestId("lab-root")).toBeVisible();
      await settle(page);
      await expect(page).toHaveScreenshot(`astryx-lab--${mode}.png`, {});
    });
  });
}
