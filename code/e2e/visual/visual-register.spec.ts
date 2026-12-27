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

/** The register asks for the starting cash before the first sale. */
async function countDrawerIn(page: Page) {
  const gate = page.getByTestId("start-drawer");
  await expect(gate.or(page.locator('[data-testid="cashier-chip"]', { hasText: "Shift open" }))).toBeVisible();
  if (!(await gate.isVisible())) return;
  await page.getByTestId("starting-cash").getByRole("textbox").click();
  await page.getByTestId("numpad-key-0").click();
  await page.getByTestId("numpad-done").click();
  await page.getByTestId("open-drawer").click();
  await expect(gate).toBeHidden();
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
  await countDrawerIn(page);
  await settle(page);
}

const modes = ["light", "dark"] as const;

// RS-2 (card t_f710b1cc): the suite runs TWICE per mode — the live theme
// (classic, byte-identical titles/snapshots to the RS-1 baselines) and the
// restyled `bupos-astryx` variant, selected via the bp-register-theme cookie
// the register layout renders from. Classic baselines keep their names; the
// restyled pass mints `--astryx` snapshots beside them.
const VARIANTS = [
  { tag: "", title: "", slug: null },
  { tag: "-astryx", title: " (restyled)", slug: "astryx" },
  // QB-1 (card t_a2b07c6a): the QuickBooks POS variant — same harness, the
  // bp-register-theme cookie selects it; snapshots mint `-qbpos` titles.
  { tag: "-qbpos", title: " (qbpos)", slug: "qbpos" },
  // LAY-3 (card t_6c273a76): the Lightspeed POS variant — AND the register
  // default: since LAY-3 the untagged pass renders lightspeed too (cookie
  // absent = default slug), so the plain baselines carry the default skin.
  { tag: "-lightspeed", title: " (lightspeed)", slug: "lightspeed" },
] as const;

/** Point the register layout's server-read theme cookie at the variant. */
async function setThemeVariant(page: Page, slug: "astryx" | "qbpos" | "lightspeed" | null) {
  if (!slug) return;
  await page.context().addCookies([
    { name: "bp-register-theme", value: slug, domain: "localhost", path: "/" },
  ]);
}

for (const variant of VARIANTS) {
for (const mode of modes) {
  const sfx = variant.tag;
  test.describe(`register visual baselines — ${mode}${variant.title}`, () => {
    test(`register-setup ${mode}${variant.title}`, async ({ page }) => {
      await setThemeVariant(page, variant.slug);
      await setMode(page, mode);
      await page.goto("/register");
      await expect(page.getByTestId("register-shell")).toBeVisible();
      await settle(page);
      await expect(page).toHaveScreenshot(`register-setup--${mode}${sfx}.png`, {
        mask: clockMask(page),
      });
    });

    test(`register-clock-in ${mode}${variant.title}`, async ({ page, request }) => {
      await setThemeVariant(page, variant.slug);
      await setMode(page, mode);
      const origin = test.info().project.use.baseURL ?? "http://localhost:3102";
      const path = await mintRegisterPath(request, new URL(origin).origin);
      await page.goto(path);
      // single-store sandbox: the signed link lands on the roster (step 2)
      await expect(page.getByTestId("clock-in-name").first()).toBeVisible();
      await settle(page);
      await expect(page).toHaveScreenshot(`register-clock-in--${mode}${sfx}.png`, {
        mask: clockMask(page),
      });
    });

    test(`sell ${mode}${variant.title}`, async ({ page, request }) => {
      test.setTimeout(180_000);
      await setThemeVariant(page, variant.slug);
      await setMode(page, mode);
      await cashierSellPage(page, request);
      await expect(page).toHaveScreenshot(`sell--${mode}${sfx}.png`, {
        mask: clockMask(page),
      });
    });

    test(`sell-offline ${mode}${variant.title}`, async ({ page, request, context }) => {
      test.setTimeout(180_000);
      await setThemeVariant(page, variant.slug);
      await setMode(page, mode);
      // online first: mint + cashier clock-in (session cookie persists)
      await cashierSellPage(page, request);
      // cut the link while the shell is live: the header status pill flips to
      // Offline via the online/offline listeners (the amber OfflineStatusBar
      // is the admin app-nav surface; the ADR-0002 register offline shell is
      // OFF-lane work, not RS-1)
      await context.setOffline(true);
      // UX-1 (t_34560e00): the status chip's state contract is data-state —
      // the label gained a queue suffix ("Offline · n queued") and a state
      // glyph, so the exact-text probe became the state attribute.
      await expect(
        page.locator('[data-testid="register-status-pill"][data-state="down"]'),
      ).toBeVisible({ timeout: 15_000 });
      await expect(page).toHaveScreenshot(`sell-offline--${mode}${sfx}.png`, {
        mask: clockMask(page),
      });
    });

    test(`astryx-lab ${mode}${variant.title}`, async ({ page }) => {
      await setThemeVariant(page, variant.slug);
      await setMode(page, mode);
      await page.goto("/register/astryx-lab");
      await expect(page.getByTestId("lab-root")).toBeVisible();
      await settle(page);
      // lab-note-marker carries the server boot ms (hmr doc marker) — it
      // changes on every `next start`, so unmasked it made the lab baselines
      // boot-id-flaky (found in the RS-3 merged-tree reconciliation).
      await expect(page).toHaveScreenshot(`astryx-lab--${mode}${sfx}.png`, {
        mask: [page.getByTestId("lab-note-marker")],
      });
    });
  });
}
}

// ── RS-2 touch-target audit (restyled variant) ─────────────────────────────
// RESTYLE-BRIEF #1 / RS-2 card: after the restyle, every interactive control
// on the audited operator surfaces still measures >= 44px in BOTH axes. The
// Bp* geometry floors (64/72px, bp-controls.css) are theme-invariant; this
// audit proves the restyled rendering, per screen, on the real DOM.
import fs from "node:fs";
import path from "node:path";

const TOUCH_MIN = 44;

test.describe("register touch-target audit — restyled", () => {
    for (const mode of modes) {
    test(`touch-targets >= ${TOUCH_MIN}px sell ${mode} (restyled)`, async ({ page, request }) => {
      test.setTimeout(180_000);
      await setThemeVariant(page, "astryx");
      await setMode(page, mode);
      await cashierSellPage(page, request);
      await settle(page);
      // The sell panel mounts async after the shell; without this the audit
      // can evaluate while the roster is still the visible DOM (t_f710b1cc).
      await expect(page.getByTestId("scan-box")).toBeVisible();
      const report = await auditTouchTargets(page);
      const violations = report.elements.filter((e) => e.violation);
      await attachAudit(report, `sell--${mode}`);
      expect(violations, JSON.stringify(violations, null, 1)).toEqual([]);
    });

    test(`touch-targets >= ${TOUCH_MIN}px clock-in ${mode} (restyled)`, async ({ page, request }) => {
      await setThemeVariant(page, "astryx");
      await setMode(page, mode);
      const origin = test.info().project.use.baseURL ?? "http://localhost:3102";
      const path = await mintRegisterPath(request, new URL(origin).origin);
      await page.goto(path);
      await expect(page.getByTestId("clock-in-name").first()).toBeVisible();
      await settle(page);
      const report = await auditTouchTargets(page);
      const violations = report.elements.filter((e) => e.violation);
      await attachAudit(report, `clock-in--${mode}`);
      expect(violations, JSON.stringify(violations, null, 1)).toEqual([]);
    });
  }
});

type AuditEl = {
    selector: string;
  label: string;
  w: number;
  h: number;
  violation: string | null;
};

async function auditTouchTargets(page: Page): Promise<{ url: string; elements: AuditEl[] }> {
  const els = await page.evaluate((min): AuditEl[] => {
    const nodes = Array.from(
      document.querySelectorAll<HTMLElement>(
        "button, a[href], input, select, textarea, [role=button]",
      ),
    );
    const out: { selector: string; label: string; w: number; h: number; violation: string | null }[] = [];
    for (const el of nodes) {
      const cs = getComputedStyle(el);
      if (cs.display === "none" || cs.visibility === "hidden") continue;
      const r = el.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) continue;
      const label =
        el.getAttribute("aria-label") ??
        el.getAttribute("data-testid") ??
        el.textContent?.trim().slice(0, 40) ??
        el.tagName.toLowerCase();
      const selector = el.tagName.toLowerCase() + (el.getAttribute("data-testid") ? `[data-testid=${el.getAttribute("data-testid")}]` : "");
        const violation =
        r.width < min || r.height < min
          ? `${Math.round(r.width)}x${Math.round(r.height)} < ${min}`
          : null;
      out.push({ selector, label, w: Math.round(r.width), h: Math.round(r.height), violation });
    }
    return out;
  }, TOUCH_MIN);
  return { url: page.url(), elements: els };
}

async function attachAudit(report: { url: string; elements: AuditEl[] }, name: string) {
  const dir = path.resolve(process.cwd(), "..", "docs", "evidence", "rs2-screens");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `touch-targets--${name}.json`);
    const existing = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
  existing[name] = report;
  fs.writeFileSync(file, JSON.stringify(existing, null, 1));
}
