/**
 * QB-2 evidence shots (card t_c56c8962) — qbpos v2; the v1 set lives in docs/evidence/qb1/shots/ for the pixel-delta record — the qbpos variant on the peripheral
 * surfaces the RS-3 lane tokenized (z-draft panel, outbox row, customer
 * display): the register visual baselines above only cover the five core
 screens, so these surfaces are captured as EVIDENCE screenshots under
 * docs/evidence/qb2/shots/ (not committed baselines — same policy as the RS-3
 * peripheral record). Every shot is the qbpos theme (`bp-register-theme`
 cookie), both modes, both config viewports (kiosk 800x600 + 1280x720).
 *
 * The sale/outbox flow mirrors the e2e-web9 driver steps (tile -> variant ->
 pad -> confirm); the register theme/geometry is exercised, not re-asserted.
 */
import { expect, test, type Page } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { Pool } from "pg";

const OWNER = { email: "owner@bupos-sandbox.test", password: "Sandbox!Owner1" };
const SKU = "SBX-CLASSICCREWTEE-M";
const TILE = "classic-crew-tee";

test.describe.configure({ mode: "serial" });

async function settle(page: Page) {
  await page.evaluate(() => document.fonts.ready);
  await expect(page.locator("body")).toBeVisible();
}

async function setMode(page: Page, mode: "light" | "dark") {
  await page.addInitScript(
    ([m]) => window.localStorage.setItem("pos-theme", m as string),
    [mode],
  );
}

let cachedRegisterPath: string | null = null;

async function mintRegisterPath(
  request: import("@playwright/test").APIRequestContext,
  origin: string,
): Promise<string> {
  if (cachedRegisterPath) return cachedRegisterPath;
  const hdrs = { headers: { Origin: origin } };
  let login: import("@playwright/test").APIResponse | null = null;
  for (let attempt = 0; attempt < 11; attempt++) {
    login = await request.post("/api/auth/login", { ...hdrs, data: OWNER });
    if (login.ok()) break;
    if (login.status() !== 429) {
      throw new Error(`login ${login.status}: ${(await login.text()).slice(0, 300)}`);
    }
    await new Promise((r) => setTimeout(r, 25_000));
  }
  if (!login || !login.ok()) throw new Error("login: rate-limit bucket stayed hot >5min");
  const mint = await request.get("/api/register-terminal-link", hdrs);
  if (!mint.ok()) throw new Error(`mint ${mint.status}`);
  const body = (await mint.json()) as { path: string };
  cachedRegisterPath = body.path;
  return body.path;
}

/**
 * QB-1 shift-carry guard (card t_a2b07c6a): the register binds a shift to the
 * register session ONLY on the auto-open at clock-in; a repeat clock-in (new
 * serial phase, projector retry, second mode) hits the one-open-shift index,
 * skips the auto-open, and the fresh session lands SHIFTLESS — the pad then
 * sits on "open a shift" forever. The visual suite seeds once per RUN, so any
 * second clock-in of the same employee inside one run carries the prior shift.
 * Fix: close the actor's open shift straight in the sandbox DB before each
 * clock-in, making every clock-in a first clock-in. Sandbox-only helper —
 * same DATABASE_URL default as supabase/seed/sandbox-seed.mjs.
 */
async function resetActorShift(displayName: string) {
  const client = new Pool({
    connectionString:
      process.env.DATABASE_URL ??
      "postgresql://postgres:postgres@127.0.0.1:54329/bupos_test",
  });
  try {
    // display_name match tolerates the trailing period ("Morgan M" -> "Morgan M.").
    const r = await client.query(
      `UPDATE shifts SET status = 'closed', closed_at = COALESCE(closed_at, now())
       WHERE status = 'open'
         AND employee_id IN (SELECT id FROM employees
                             WHERE display_name = $1 OR display_name = $1 || '.')`,
      [displayName],
    );
    return r.rowCount ?? 0;
  } finally {
    await client.end();
  }
}

async function qbposSellPage(
  page: Page,
  request: import("@playwright/test").APIRequestContext,
  employee = "Casey C",
  pin = "",
) {
  const origin = test.info().project.use.baseURL ?? "http://localhost:3102";
  const path = await mintRegisterPath(request, new URL(origin).origin);
  await resetActorShift(employee);
  await page.context().addCookies([
    { name: "bp-register-theme", value: "qbpos", domain: "localhost", path: "/" },
  ]);
  await page.goto(path);
  const cashierTile = page.getByTestId("clock-in-name").filter({ hasText: employee }).first();
  await expect(cashierTile).toBeVisible();
  await cashierTile.click();
  if (pin) {
    // manager/owner names are PIN-gated on the roster: keypad form, hidden
    // input carries the digits on submit (store-clock-in.tsx).
    await page.getByTestId("pin-keypad").waitFor();
    for (const digit of pin) {
      await page.getByTestId("pin-key").filter({ hasText: digit }).click();
    }
    await page.getByTestId("pin-submit").click();
  }
  await page.waitForURL(/notice=|register$/, { timeout: 20_000 });
  await page.getByTestId("register-shell").waitFor();
  // The reset above guarantees THIS clock-in auto-opened a fresh shift bound
  // to this session, so the terminal owns the screen. Wait for the sell pad
  // directly — the ?notice=... -> /register URL cleanup is app cosmetics, not
  // part of the contract under test (the old URL grep stalled the green path).
  await page.waitForTimeout(500);
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(page.getByTestId("register-shell")).toBeVisible();
  await expect(page.getByTestId("sell-root")).toBeVisible({ timeout: 30_000 });
  // WEB-4 lane fact (web9 driver): the session snapshot (with the auto-opened
  // shift) only fully loads on a reload after clock-in; the first sell-root
  // above proves the terminal, this one proves the hydrated pad state.
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(page.getByTestId("register-shell")).toBeVisible();
  await expect(page.getByTestId("sell-root")).toBeVisible({ timeout: 30_000 });
  await settle(page);
}

function shotPath(name: string): string {
  const dir = path.resolve(process.cwd(), "..", "docs", "evidence", "qb2", "shots");
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, `${name}--${test.info().project.name}.png`);
}

const modes = ["light", "dark"] as const;

for (const mode of modes) {
  test.describe(`qbpos peripheral evidence — ${mode}`, () => {
    test(`z-draft panel ${mode} (qbpos)`, async ({ page, request }) => {
      test.setTimeout(180_000);
      await setMode(page, mode);
      await qbposSellPage(page, request);
      // LAY-2 (t_24e2933a): the cashier Z entry lives in the header kebab menu
      // now (same handler, one menu deeper) — open the menu, then the entry.
      await expect(page.getByTestId("register-kebab")).toBeVisible();
      await page.getByTestId("register-kebab").click();
      await expect(page.getByTestId("z-draft-open")).toBeVisible();
      await page.getByTestId("z-draft-open").click();
      await expect(page.getByTestId("z-draft-panel")).toBeVisible();
      await settle(page);
      await page.screenshot({ path: shotPath(`z-draft--qbpos--${mode}`) });
    });

    test(`outbox row (offline queued sale) ${mode} (qbpos)`, async ({ page, request, context }) => {
      test.setTimeout(240_000);
      await setMode(page, mode);
      // Morgan, not Casey: the register auto-opens the shift on an employee's
      // FIRST clock-in after the seed only — by the time this file runs, the
      // baselines own Casey's session ("already clocked in; auto-open
      // skipped", shiftless), and the pad stays disabled on "open a shift".
      // A fresh Morgan clock-in opens its shift and enables the pad.
      await qbposSellPage(page, request, "Morgan M", "135790");
      // ring the sale ONLINE first (the pad enables only once the auto-opened
      // shift is live AND the cart has a line), then cut the link and take
      // payment offline -> the op queues locally -> the outbox row renders.
      // the variant click can land before hydration attaches the handlers
      // (observed once in two light runs): retry the add until the pad
      // reflects the cart line, bounded.
      let added = false;
      for (let attempt = 0; attempt < 5 && !added; attempt++) {
        await page.getByTestId(`tile-${TILE}`).click();
        await page.getByTestId(`variant-${SKU}`).click();
        added = await page
          .getByTestId("take-payment")
          .isEnabled()
          .catch(() => false);
        if (!added) await page.waitForTimeout(1200);
      }
      expect(added, "cart line never enabled the payment pad").toBe(true);
      await context.setOffline(true);
      // UX-1 P1.1: the offline indicator is the status chip now (the old
      // bare "Offline" badge is gone); its documented contract is the
      // data-state attr (same waiter e2e-web9 uses).
      await expect(
        page.locator('[data-testid="register-status-pill"][data-state="down"]'),
      ).toBeVisible({ timeout: 15_000 });
      await page.getByTestId("take-payment").click();
      await expect(page.getByTestId("payment-pad")).toBeVisible();
      const due = Number((await page.getByTestId("pad-due").innerText()).replace(/[^0-9.]/g, ""));
      await page.getByTestId("pad-clear").click();
      for (const ch of due.toFixed(2)) {
        await page.getByTestId(`pad-key-${ch === "." ? "dot" : ch}`).click();
      }
      await page.getByTestId("pad-confirm").click();
      await expect(page.getByTestId("receipt-stub")).toBeVisible({ timeout: 30_000 });
      // the receipt backdrop (z-40, full-screen) covers the panel — dismiss it
      // before reaching for the queue controls (web9 driver precedent)
      await page.getByTestId("receipt-new-sale").click();
      // open the outbox strip and shoot the queued row + op-type badge
      await page.locator('[data-testid="outbox-panel"] summary').click();
      await expect(page.getByTestId("outbox-entry").first()).toBeVisible({ timeout: 15_000 });
      await settle(page);
      await page.screenshot({ path: shotPath(`outbox-row--qbpos--${mode}`) });
    });

    test(`error boundary ${mode} (qbpos)`, async ({ page, request }) => {
      // Deterministic boundary trigger: the clock-in clock-in is a server
      // action; failing every same-origin POST after the shell mounts throws
      // inside the action tree and the register route boundary renders
      // (token-driven inline styles -> the qbpos chrome is the assertion).
      test.setTimeout(120_000);
      await setMode(page, mode);
      const origin = test.info().project.use.baseURL ?? "http://localhost:3102";
      const path = await mintRegisterPath(request, new URL(origin).origin);
      await page.context().addCookies([
        { name: "bp-register-theme", value: "qbpos", domain: "localhost", path: "/" },
      ]);
      await page.goto(path);
      await expect(page.getByTestId("clock-in-name").first()).toBeVisible();
      await page.route(
        (u) => u.href.startsWith(origin),
        async (r) => {
          if (r.request().method() !== "POST") return r.fallback();
          await r.fulfill({ status: 500, body: '{"error":"boom"}' });
        },
      );
      await page.getByTestId("clock-in-name").first().click();
      await expect(page.getByText("Register Error")).toBeVisible({ timeout: 20_000 });
      await settle(page);
      await page.screenshot({ path: shotPath(`error-boundary--qbpos--${mode}`) });
    });

    test(`customer display (idle) ${mode} (qbpos)`, async ({ page }) => {
      await setMode(page, mode);
      await page.context().addCookies([
        { name: "bp-register-theme", value: "qbpos", domain: "localhost", path: "/" },
      ]);
      await page.goto("/register/customer-display");
      await settle(page);
      await page.waitForTimeout(400);
      await page.screenshot({ path: shotPath(`customer-display--qbpos--${mode}`) });
    });
  });
}
