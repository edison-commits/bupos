/**
 * Playwright VISUAL config — RS-1 baseline harness (card t_6f17007e).
 *
 * Separate from playwright.config.ts on purpose: the behavioral e2e suite
 * (database-driven, R23 lineage) is untouched; this config only exists to
 * mint and check the register-screen snapshot baselines that RS-2 diffs
 * against. Zero behavioral test changes, zero shared files.
 *
 *   npx playwright test --config playwright.visual.config.ts        (check)
 *   ... --update-snapshots                                          (re-mint)
 *
 * Determinism contract per shot:
 *   - production build (next build + start), never dev overlays
 *   - sandbox DB reseeded by globalSetup (fixed-UUID fixtures)
 *   - the live shell clock is masked, not frozen (server renders it)
 *   - animations + caret disabled by toHaveScreenshot
 *   - fonts awaited via document.fonts.ready before capture
 *
   Projects: `chromium-1280x720` (counter laptop) and `chromium-kiosk`
   (800x600 — the ADR-0002 kiosk-first floor).
 */
import { defineConfig, devices } from "@playwright/test";

const PORT = Number(process.env.VISUAL_PORT ?? 3102);

const base = {
  testDir: "./e2e/visual",
  timeout: 300_000, // login 429 backoff can legitimately wait out the 5-min rate bucket
  expect: { timeout: 15_000, toHaveScreenshot: { maxDiffPixelRatio: 0.02 } },
  fullyParallel: false,
  workers: 1,
  retries: 1,
  reporter: "list",
  outputDir: "./test-results/visual",
};

export default defineConfig({
  ...base,
  globalSetup: "./e2e/visual/global-setup-visual.ts",
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: "retain-on-failure",
  },
  webServer: {
  command: `bash scripts/visual-server.sh`,
    url: `http://localhost:${PORT}/api/health`,
    reuseExistingServer: !process.env.CI,
    timeout: 420_000,
    stdout: "pipe",
    stderr: "pipe",
  },
  projects: [
    {
      name: "chromium-1280x720",
      use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 720 } },
    },
    {
      name: "chromium-kiosk",
      use: { ...devices["Desktop Chrome"], viewport: { width: 800, height: 600 } },
    },
  ],
});
