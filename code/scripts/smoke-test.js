#!/usr/bin/env node
/**
 * Smoke test for bupos — verifies admin login + register tap-your-name clock-in
 * Run: node scripts/smoke-test.js
 * 
 * Exits 0 on success, 1 on failure.
 */
const { chromium } = require('playwright');

// Read all secrets from env. Hardcoding live admin credentials in the repo
// is a password-rotation trigger — anyone with clone access can take over.
const BASE = process.env.BASE_URL || 'https://basicuniformpos.com';
const ADMIN_EMAIL = process.env.SMOKE_ADMIN_EMAIL;
const ADMIN_PASSWORD = process.env.SMOKE_ADMIN_PASSWORD;
// SMOKE_EMPLOYEE_PIN is no longer required: the register clock-in is now
// "tap your name" (cashiers need no PIN), so the end-to-end check uses the
// no-PIN cashier path. The var is kept optional for backward compatibility.
const EMPLOYEE_PIN = process.env.SMOKE_EMPLOYEE_PIN; // optional, unused

// Set while the site uses one shared access code instead of staff logins.
const SITE_ACCESS_CODE = (process.env.SITE_ACCESS_CODE || '').trim();

if (!SITE_ACCESS_CODE && (!ADMIN_EMAIL || !ADMIN_PASSWORD)) {
  console.error('Missing required env vars: SMOKE_ADMIN_EMAIL, SMOKE_ADMIN_PASSWORD');
  process.exit(2);
}
void EMPLOYEE_PIN;

let failures = 0;

function log(emoji, msg) {
  console.log(`${emoji} ${msg}`);
}

// Without the code, nothing but the code page may answer. This is the check
// that matters most in this mode: staff passwords are off behind it.
async function testStrangerIsStopped() {
  log('📋', 'Testing that visitors without the access code are stopped...');
  for (const path of ['/', '/login', '/admin', '/register']) {
    const res = await fetch(`${BASE}${path}`, { redirect: 'manual' });
    if (!(res.headers.get('location') || '').includes('/unlock')) {
      log('❌', `${path} answered ${res.status} without the access code`);
      failures++;
    }
  }
  for (const path of ['/api/customers', '/api/transactions', '/api/clock-in-data']) {
    const res = await fetch(`${BASE}${path}`);
    if (res.status !== 401) {
      log('❌', `${path} answered ${res.status} without the access code`);
      failures++;
    }
  }
  if (failures === 0) log('✅', 'Visitors without the access code are stopped');
}

async function unlock(page) {
  await page.goto(`${BASE}/unlock`, { waitUntil: 'domcontentloaded', timeout: 15000 });
  await page.fill('input[name="code"]', SITE_ACCESS_CODE);
  await page.click('button[type="submit"]');
  await page.waitForURL('**/admin', { timeout: 20000 });
}

async function testAdminLogin(page) {
  log('📋', 'Testing admin login...');
  
  // Go to home/login page
  if (SITE_ACCESS_CODE) {
    await unlock(page);
  } else {
    await page.goto(BASE, { waitUntil: 'domcontentloaded', timeout: 15000 });
    await page.waitForTimeout(1000);

    // Fill login form
    await page.fill('input[name="email"]', ADMIN_EMAIL);
    await page.fill('input[name="password"]', ADMIN_PASSWORD);
    await page.click('button[type="submit"]');
    await page.waitForTimeout(5000);
  }

  const url = page.url();
  if (!url.includes('/admin')) {
    log('❌', `Admin login failed — redirected to: ${url}`);
    failures++;
    return;
  }

  // Check admin page loaded
  const body = await page.textContent('body');
  // Check for error boundary (full-page error, not a widget)
  const hasFullError = body.includes('Admin Error') && body.includes('Try again') && !body.includes('Overview');
  if (hasFullError) {
    log('❌', 'Admin page shows full error boundary');
    failures++;
    return;
  }

  log('✅', 'Admin login + page load OK');
}

async function testRegisterClockIn(page, registerPath) {
  // The register uses a "tap your name" clock-in (store picker → roster).
  // SEC-AUDIT7-CRIT1: /register is now gated by a signed per-store token, so
  // we drive it via the `registerPath` (/register?store=<token>) the admin
  // minted above. Verifies (1) the UI renders, (2) the manager/owner PIN gate
  // renders, (3) a real no-PIN cashier clock-in completes end-to-end. It
  // degrades gracefully on data shape (e.g. a store with no cashier).
  log('📋', 'Testing register clock-in (tap-your-name)...');

  await page.goto(`${BASE}${registerPath}`, { waitUntil: 'domcontentloaded', timeout: 15000 });
  await page.waitForTimeout(2000);

  const body0 = await page.textContent('body');
  if (page.url().includes('error') || body0.includes('Register Error')) {
    log('❌', 'Register page crashed on load');
    failures++;
    return;
  }
  log('✅', 'Register page loads OK');

  const onPicker = (b) => b.includes('Choose your store');
  const onRoster = (b) => b.includes("Who's working");
  if (!onPicker(body0) && !onRoster(body0)) {
    log('❌', 'Clock-in UI not found (no store picker or roster)');
    failures++;
    return;
  }
  log('✅', 'Clock-in UI renders');

  // Land on a roster — pick the first store if the picker is showing.
  async function ensureRoster() {
    if (onPicker(await page.textContent('body'))) {
      const card = await page.$('[data-testid="store-card"]');
      if (!card) return false;
      await card.click();
      await page.waitForTimeout(800);
    }
    return true;
  }
  await ensureRoster();

  // (2) Manager/owner PIN gate renders — click an elevated name and confirm
  // a keypad appears (the gate UI deployed), then back out. Non-failing.
  // With the access code on there is no keypad: the tap would clock in the real
  // manager or owner, who may be using a register right now.
  const mgr = SITE_ACCESS_CODE ? null : await page.$('[data-testid="clock-in-name"][data-role="manager"], [data-testid="clock-in-name"][data-role="owner"]');
  if (mgr) {
    await mgr.click();
    await page.waitForTimeout(800);
    if (await page.$('[data-testid="pin-keypad"]')) {
      log('✅', 'Manager/owner PIN keypad gate renders');
      const back = await page.$('[data-testid="pin-back"]');
      if (back) { await back.click(); await page.waitForTimeout(500); }
    } else {
      log('⚠️', 'Elevated name did not open a PIN keypad');
    }
  }

  // (3) End-to-end no-PIN clock-in: find a cashier (searching stores if the
  // current roster has none) and clock in.
  async function clickCashierHere() {
    const c = await page.$('[data-testid="clock-in-name"][data-role="cashier"]');
    if (!c) return false;
    // The clock-in click navigates/re-renders the roster, so the handle can
    // detach mid-retry AFTER the tap landed (2026-12-15 deploy: click threw
    // 'Element is not attached to the DOM' while the URL already showed
    // notice=Clocked+in). Locator click + detach tolerance — the url/body
    // assertion below stays the single verdict on whether clock-in worked.
    try {
      await page.locator('[data-testid="clock-in-name"][data-role="cashier"]').first().click({ timeout: 15000 });
    } catch (err) {
      const msg = String((err && err.message) || err);
      if (!/not attached|detached|not visible|not enabled/i.test(msg)) throw err;
    }
    await page.waitForTimeout(6000);
    return true;
  }

  async function attemptClockIn() {
    let clocked = await clickCashierHere();
    if (!clocked && onRoster(await page.textContent('body'))) {
      const change = await page.$('[data-testid="change-store"]');
      if (change) { await change.click(); await page.waitForTimeout(600); }
      const total = (await page.$$('[data-testid="store-card"]')).length;
      for (let i = 0; i < total && !clocked; i++) {
        const cards = await page.$$('[data-testid="store-card"]');
        if (i >= cards.length) break;
        await cards[i].click();
        await page.waitForTimeout(800);
        clocked = await clickCashierHere();
        if (!clocked) {
          const back2 = await page.$('[data-testid="change-store"]');
        if (back2) { await back2.click(); await page.waitForTimeout(600); }
        }
      }
    }
    return clocked;
  }

  // One retry on a transient error page: a one-off infra blip during the
  // clock-in action (e.g. a dropped DB connection) renders 'Register Error'
  // and previously failed the whole deploy — while the very next run with
  // the identical bundle passed. Persistent breakage still fails: two
  // consecutive error pages are required.
  for (let attempt = 1; attempt <= 2; attempt++) {
    const clocked = await attemptClockIn();
    if (!clocked) {
      log('⚠️', 'No cashier on any roster — skipped end-to-end clock-in (UI verified healthy)');
      return;
    }
    const url = page.url();
    const body = await page.textContent('body');
    if (body.includes('Register Error')) {
      if (attempt === 1) {
        log('⚠️', 'Clock-in hit an error page — retrying once (transient tolerance)…');
        await page.goto(`${BASE}${registerPath}`, { waitUntil: 'domcontentloaded', timeout: 15000 });
        await page.waitForTimeout(2000);
        await ensureRoster();
        continue;
      }
      log('❌', `Clock-in failed — error on page after retry. URL: ${url}`);
      failures++;
      return;
    }
    if (url.includes('notice=Clocked') || (!onPicker(body) && !onRoster(body))) {
      log('✅', `Cashier clock-in OK${attempt > 1 ? ' (after retry)' : ''}`);
    } else {
      log('❌', `Clock-in did not complete (still on roster/picker). URL: ${url}`);
      failures++;
    }
    return;
  }
}

// SIM-AUDIT8: register money-path smoke. Runs against the live deploy with
// the clocked-in register cookie (same-origin fetch → CSRF Origin passes,
// HttpOnly cookie auto-attached). Asserts the cash-drawer shift lifecycle
// never 5xx's — the class of regression that left open_shift / returns /
// customer-display 100% broken in prod with nothing to catch it.
//
// A 5xx on any step fails the deploy. 400/403/409 are tolerated (step-up
// nuances, an already-open shift from a prior run) — we only hard-fail on
// server errors. Sale→return needs the register_sessions.id (not exposed to
// a headless client); that path is covered by scripts/simulate-month-full.mjs.
async function testShiftLifecycle(page) {
  console.log('📋 Testing register money path (cash-drawer shift lifecycle)...');
  const call = (path, opts) => page.evaluate(async ([p, o]) => {
    const r = await fetch(p, o);
    let body = ''; try { body = await r.text(); } catch { /* ignore */ }
    return { status: r.status, body };
  }, [path, opts]);
  const post = (b) => call('/api/cash-drawer', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b),
  });

  const open = await post({ action: 'open_shift', opening_float: 100, note: 'smoke' });
  if (open.status === 401) { log('⚠️', 'Register session absent — skipped shift lifecycle'); return; }
  if (open.status >= 500) { log('❌', `open_shift ${open.status}: ${open.body.slice(0, 140)}`); failures++; return; }
  log('✅', `Shift open OK (${open.status})`); // 201 opened, or 409 already-open — both prove no 500
  // Anything but 201 means the drawer was already open, so it's somebody's real
  // count. Paying in and out of it, or closing it, would change that.
  if (open.status !== 201) { log('⚠️', 'Drawer already in use — left it alone, skipped pay/close'); return; }

  const st = await call('/api/cash-drawer?action=status', {});
  let shiftId = null;
  try { shiftId = JSON.parse(st.body)?.shift?.id ?? null; } catch { /* ignore */ }
  if (!shiftId) { log('⚠️', 'No open shift id returned — skipped pay/close'); return; }

  const payIn = await post({ action: 'pay_in', shift_id: shiftId, amount: 10, reason: 'smoke', note: 'smoke' });
  const payOut = await post({ action: 'pay_out', shift_id: shiftId, amount: 5, reason: 'smoke', note: 'smoke' });
  for (const [name, r] of [['pay_in', payIn], ['pay_out', payOut]]) {
    if (r.status >= 500) { log('❌', `${name} ${r.status}: ${r.body.slice(0, 120)}`); failures++; }
  }
  if (payIn.status < 500 && payOut.status < 500) log('✅', `Pay-in/out OK (${payIn.status}/${payOut.status})`);

  const close = await post({ action: 'close_shift', shift_id: shiftId, declared_cash: 105, note: 'smoke' });
  if (close.status >= 500) { log('❌', `close_shift ${close.status}: ${close.body.slice(0, 140)}`); failures++; }
  else log('✅', `Shift close OK (${close.status})`);
}

async function testHealthEndpoint() {
  log('📋', 'Testing health endpoint...');
  const resp = await fetch(`${BASE}/api/health`);
  const data = await resp.json();
  // R23-H-3: the PUBLIC /api/health response intentionally stopped
  // leaking subsystem detail (the old `database: 'connected'` field).
  // A `status: 'ok'` response IS the signal that the DB query under
  // the hood succeeded — a failed DB check returns `unhealthy` or
  // `degraded` with a non-200 status. Detailed diagnostics moved to
  // /api/admin/health behind admin auth (R23-L-3).
  if (!resp.ok || data.status !== 'ok') {
    log('❌', `Health check failed: ${JSON.stringify(data)}`);
    failures++;
    return;
  }
  log('✅', 'Health endpoint OK');
}

(async () => {
  console.log(`\n🧪 bupos smoke test — ${BASE}\n`);
  
  const browser = await chromium.launch({ headless: true });
  
  try {
    // Health check
    await testHealthEndpoint();
    if (SITE_ACCESS_CODE) await testStrangerIsStopped();

    // Admin flow
    const adminContext = await browser.newContext();
    const adminPage = await adminContext.newPage();
    adminPage.on('pageerror', err => {
      log('⚠️', `Client error: ${err.message.split('\n')[0]}`);
    });
    await testAdminLogin(adminPage);
    // SEC-AUDIT7-CRIT1: /register now requires a signed per-store token. Mint
    // it with the admin session (employee.manage-gated), then drive /register
    // through it. A bare /register (no token) intentionally shows a "terminal
    // not set up" notice now.
    let registerPath = '/register';
    try {
      const res = await adminPage.evaluate(async () => {
        const r = await fetch('/api/register-terminal-link', { cache: 'no-store' });
        return r.ok ? await r.json() : null;
      });
      if (res && typeof res.path === 'string') {
        registerPath = res.path;
        log('✅', 'Minted per-store register link');
      } else {
        log('❌', 'Could not mint register terminal link (admin lacks employee.manage?)');
        failures++;
      }
    } catch (e) {
      log('❌', `register-terminal-link fetch failed: ${(e.message || '').split('\n')[0]}`);
      failures++;
    }
    await adminContext.close();

    // Register flow
    const regContext = await browser.newContext();
    // This sign-in is a check, not work: keep it out of the cashier's hours,
    // and leave any drawer that is open in their name alone.
    await regContext.addCookies([{ name: 'bupos_skip_time_clock', value: '1', url: BASE }]);
    const regPage = await regContext.newPage();
    regPage.on('pageerror', err => {
      log('⚠️', `Client error: ${err.message.split('\n')[0]}`);
    });
    if (SITE_ACCESS_CODE) await unlock(regPage);
    await testRegisterClockIn(regPage, registerPath);
    // SIM-AUDIT8: exercise the register MONEY path on each deploy. The
    // opened_at 500 (and the returns/customer-display drift) shipped because
    // NO smoke touched money movement. This drives the full cash-drawer shift
    // lifecycle (open → pay-in → pay-out → close) with the clocked-in
    // register cookie — a 5xx on any of them fails the deploy.
    // Entering the access code also signed this browser in as the store's owner.
    // Drop that, so the drawer steps run as the cashier or not at all.
    if (SITE_ACCESS_CODE) await regContext.clearCookies({ name: 'bupos_a' });
    await testShiftLifecycle(regPage);
    await regContext.close();

  } finally {
    await browser.close();
  }

  console.log(`\n${failures === 0 ? '🎉 All tests passed!' : `💥 ${failures} test(s) failed`}\n`);
  process.exit(failures > 0 ? 1 : 0);
})();
