// UX-1 P3 gate (t_34560e00): layout-shift audit for anchored checkout.
import { createRequire } from 'node:module';
import { createHmac } from 'node:crypto';
const require = createRequire('/srv/hermes/home/kanban/workspaces/t_34560e00/work/repo/code/package.json');
const { chromium } = require('playwright');
const b64url = (b) => Buffer.from(b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const ORG = '5a1b0000-0000-4000-8000-000000000001';
const SECRET = 'bupos-sandbox-customer-display-secret-0123456789';
const PORT = process.argv[2] ?? '54333';
const TOKEN_URL = `http://localhost:${PORT}/register?store=rs1.${ORG}.${b64url(createHmac('sha256', SECRET).update('bupos-register-store-v1\0' + ORG).digest())}`;
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
const T = (id) => page.locator(`[data-testid="${id}"]`);
await page.goto(TOKEN_URL, { waitUntil: 'domcontentloaded' });
await T('clock-in-name').filter({ hasText: 'Casey' }).first().click();
await page.waitForTimeout(2200);
await page.reload({ waitUntil: 'domcontentloaded' });
await page.waitForSelector('[data-testid="sell-root"]', { timeout: 30000 });
await page.waitForTimeout(3200);
if (await T('draft-restore').count()) { await T('draft-restore-no').click(); await page.waitForTimeout(300); }
async function sample(label) {
  await page.evaluate(() => { window.__cls = 0; new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) window.__cls += e.value; }).observe({ type: 'layout-shift', buffered: true }); });
  await page.waitForTimeout(4000);
  const cls = await page.evaluate(() => window.__cls);
  const anchored = await page.getAttribute('[data-testid="sell-root"]', 'data-anchored');
  console.log(JSON.stringify({ sample: label, anchored, cls }));
}
await sample('idle-after-load');
await T('tile-classic-crew-tee').click();
await page.waitForSelector('[data-testid="variant-SBX-CLASSICCREWTEE-M"]', { timeout: 10000 });
await T('variant-SBX-CLASSICCREWTEE-M').click(); await page.waitForTimeout(400);
await T('remove-line').click(); await page.waitForTimeout(600);
await T('undo-btn').click(); await page.waitForTimeout(900);
await sample('after add-remove-undo');
const toggleCart = await T('anchored-toggle-cart').count();
if (toggleCart) { await T('anchored-toggle-cart').click(); await page.waitForTimeout(900); await sample('toggled-to-stacked');
  await T('anchored-toggle').click(); await page.waitForTimeout(900); await sample('toggled-back-anchored'); }
else console.log(JSON.stringify({ note: 'no anchored toggle found (stacked layout?)' }));
await browser.close(); console.log('CLS_AUDIT_DONE');
