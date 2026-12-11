import { createRequire } from 'node:module';
import { createHmac } from 'node:crypto';
const require = createRequire('/srv/hermes/home/kanban/workspaces/t_34560e00/work/repo/code/package.json');
const { chromium } = require('playwright');
const b64url = (b) => Buffer.from(b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const ORG = '5a1b0000-0000-4000-8000-000000000001';
const SECRET = 'bupos-sandbox-customer-display-secret-0123456789';
const TOKEN_URL = `http://localhost:54342/register?store=rs1.${ORG}.${b64url(createHmac('sha256', SECRET).update('bupos-register-store-v1\0' + ORG).digest())}`;
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
const T = (id) => page.locator(`[data-testid="${id}"]`);
await page.goto(TOKEN_URL, { waitUntil: 'domcontentloaded' });
await T('clock-in-name').filter({ hasText: 'Casey' }).first().click(); await page.waitForTimeout(2200);
await page.reload({ waitUntil: 'domcontentloaded' });
await page.waitForSelector('[data-testid="sell-root"]', { timeout: 30000 }); await page.waitForTimeout(2500);
if (await T('draft-restore').count()) { await T('draft-restore-no').click(); await page.waitForTimeout(300); }
// add an item so the cart has content
await T('tile-classic-crew-tee').click();
await page.waitForSelector('[data-testid="variant-SBX-CLASSICCREWTEE-M"]');
await T('variant-SBX-CLASSICCREWTEE-M').click(); await page.waitForTimeout(600);
const res = await page.evaluate(() => {
  const out = [];
  const rect = (sel) => { const el = document.querySelector(sel); if (!el) return null; const b = el.getBoundingClientRect(); return { top: +b.top.toFixed(1), bottom: +b.bottom.toFixed(1), left: +b.left.toFixed(1), right: +b.right.toFixed(1), h: +b.height.toFixed(1) }; };
  const R = {
    root: rect('[data-testid="sell-root"]'),
    entry: rect('.bp-entry'), products: rect('.bp-products'),
    cartbox: rect('[data-testid="cart-box"]'), actions: rect('[data-testid="cart-actions"]'),
    total: rect('.bp-totalbox'), tender: rect('.bp-tenderscroll'), outbox: rect('[data-testid="outbox-panel"]'),
    plus: rect('[aria-label="Increase quantity"]'), pay: rect('[data-testid="take-payment"]'),
  };
  // A) every pane inside the root viewport box
  for (const [k, v] of Object.entries(R)) if (!v) out.push(`MISSING ${k}`);
  const rootB = R.root;
  for (const [k, v] of Object.entries(R)) if (v && (v.top < rootB.top - 1 || v.bottom > rootB.bottom + 1)) out.push(`OUTSIDE root: ${k} ${v.top}..${v.bottom} vs ${rootB.top}..${rootB.bottom}`);
  // B) column order & separation in cart column (x=1000): entry? no — colC: cartbox then actions; then total
  if (R.cartbox && R.actions && R.cartbox.bottom > R.actions.top + 1) out.push(`cartbox/actions overlap: ${R.cartbox.bottom} vs ${R.actions.top}`);
  if (R.actions && R.total && R.actions.bottom > R.total.top + 1) out.push(`actions/total overlap`);
  // C) left column: products above bottom band
  if (R.products && R.tender && R.products.bottom > R.tender.top + 1 && R.products.right > R.tender.left) out.push(`products/tender overlap: ${R.products.bottom} vs ${R.tender.top}`);
  if (R.products && R.outbox && R.products.bottom > R.outbox.top + 1 && R.products.right > R.outbox.left) out.push(`products/outbox overlap: ${R.products.bottom} vs ${R.outbox.top}`);
  // D) hit-test: plus + take-payment centers resolve inside themselves
  const hit = (sel) => { const el = document.querySelector(sel); const b = el.getBoundingClientRect(); const t = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2); return el.contains(t) || t === el; };
  if (!hit('[aria-label="Increase quantity"]')) out.push('plus not hittable');
  if (!hit('[data-testid="take-payment"]')) out.push('take-payment not hittable');
  // E) totals visible without scroll (root-level pinned requirement)
  if (R.pay && R.pay.bottom > innerHeight) out.push('TAKE PAYMENT below the fold');
  if (R.total && R.total.bottom > innerHeight) out.push('totals below the fold');
  return { out, R };
});
console.log(JSON.stringify(res.out.length ? res.out : 'LAYOUT-OK', null, 1));
console.log(JSON.stringify(res.R));
await browser.close();
