import { chromium, request as pwRequest } from '@playwright/test';
const origin = 'http://localhost:3102';
const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
const page = await ctx.newPage();
const api = await pwRequest.newContext({ baseURL: origin });
const hdrs = { headers: { Origin: origin } };
let login = null;
for (let i = 0; i < 8; i++) {
  login = await api.post('/api/auth/login', { ...hdrs, data: { email: 'owner@bupos-sandbox.test', password: 'Sandbox!Owner1' } });
  if (login.ok()) break;
  await new Promise(r => setTimeout(r, 25000));
}
if (!login.ok()) throw new Error('login fail');
const { path } = await (await api.get('/api/register-terminal-link', hdrs)).json();
await page.goto(origin + path);
await page.getByTestId('clock-in-name').filter({ hasText: 'Casey C' }).first().click();
await page.waitForURL(/\/register/);
await page.getByTestId('scan-box').waitFor({ timeout: 20000 });
await page.waitForTimeout(1200);
await page.evaluate(() => document.fonts.ready);

async function audit() {
  return page.evaluate(() => {
    const fails = [];
    const rb = (el) => el.getBoundingClientRect();
    const head = document.querySelector('.bp-carthead');
    const empty = document.querySelector('[data-testid="cart-empty"]');
    if (!empty) { fails.push('no cart-empty'); return { fails }; }
    const gap = rb(empty).top - rb(head).bottom;
    if (gap < 1) fails.push(`empty overlaps header by ${Math.round(-gap)}px`);
    if (empty.scrollHeight > empty.clientHeight + 1) fails.push(`empty text overflow ${empty.scrollHeight}>${empty.clientHeight}`);
    const ca = document.querySelector('[data-testid="cart-actions"]');
    const rs = [...ca.querySelectorAll('button')].map(rb);
    for (let i = 0; i < rs.length; i++) for (let j = i + 1; j < rs.length; j++) {
      const a = rs[i], c = rs[j];
      if (a.left < c.right - 1 && c.left < a.right - 1 && a.top < c.bottom - 1 && c.top < a.bottom - 1) fails.push(`buttons ${i}/${j} overlap`);
    }
    [...ca.querySelectorAll('button')].forEach((b, i) => {
      if (rb(b).height < 64) fails.push(`button ${i} h=${Math.round(rb(b).height)} <64`);
      const br = rb(b);
      for (const s of b.querySelectorAll('span')) {
        const rng = document.createRange(); rng.selectNodeContents(s);
        for (const lr of rng.getClientRects()) {
          if (lr.width < 2) continue;
          if (lr.right > br.right - 1 || lr.left < br.left + 1 || lr.bottom > br.bottom - 1 || lr.top < br.top + 1)
            fails.push(`btn${i} line paints outside: ${s.textContent.trim().slice(0, 20)}`);
        }
      }
    });
    const pay = document.querySelector('[data-testid="take-payment"]');
    const pr = rb(pay);
    if (Math.round(pr.height) !== 72) fails.push(`pay h=${Math.round(pr.height)}`);
    const hint = pay.querySelector('.bp-paybtn__hint');
    if (!hint) fails.push('no bp-paybtn__hint');
    else {
      const hintRect = rb(hint);
      if (hintRect.right > pr.right - 1 || hintRect.left < pr.left + 1) fails.push('hint paints outside horizontally');
      if (hintRect.bottom > pr.bottom - 1) fails.push('hint paints below');
      if (rb(pay.querySelector('.bp-paybtn__title')).top < pr.top) fails.push('title above');
    }
    for (const s of pay.querySelectorAll('span')) {
      const rng = document.createRange(); rng.selectNodeContents(s);
      for (const lr of rng.getClientRects()) {
        if (lr.width < 2) continue;
        if (lr.right > pr.right - 1 || lr.left < pr.left + 1 || lr.bottom > pr.bottom - 1 || lr.top < pr.top + 1)
          fails.push(`pay line paints outside: ${(s.className || 'anon')} ${s.textContent.trim().slice(0, 20)}`);
      }
    }
    return { fails, payH: Math.round(pr.height), gap: Math.round(gap) };
  });
}

const out = {};
out.anchored1280 = await audit();
console.log('anchored1280', JSON.stringify(out.anchored1280));
await page.locator('[data-testid="cart-box"]').screenshot({ path: '/tmp/after-cart-1280.png' });
await page.locator('[data-testid="cart-actions"]').screenshot({ path: '/tmp/after-actions-1280.png' });
await page.locator('[data-testid="take-payment"]').screenshot({ path: '/tmp/after-pay-1280.png' });

await page.setViewportSize({ width: 800, height: 600 }); await page.waitForTimeout(700);
out.kiosk800 = await audit();
console.log('kiosk800', JSON.stringify(out.kiosk800));
await page.locator('[data-testid="cart-actions"]').screenshot({ path: '/tmp/after-actions-kiosk.png' });

await page.setViewportSize({ width: 1280, height: 800 }); await page.waitForTimeout(700);
const t = page.getByTestId('anchored-toggle-cart');
if (await t.count()) { await t.click(); await page.waitForTimeout(500); }
out.stacked1280 = await audit();
console.log('stacked1280', JSON.stringify(out.stacked1280));

// qbpos is default; also exercise plain (classic) via cookie for the record? visual suite covers variants. skip here.
console.log(JSON.stringify(out, null, 1));
await browser.close();
