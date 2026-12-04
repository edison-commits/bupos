/**
 * OFF-3 (t_0f3c3eee) E2E driver — offline Z draft + blocking-variance
 * reconciliation (ADR-0003 §Z-close).
 *
 * Runs against the PROD build (`next start`, :54333) on the local sandbox DB
 * (docker code-postgres-1 / bupos_test / org 5a1b…001 ONLY — never prod).
 * Harness pattern: e2e-web9 (server lifecycle in-driver; client outage via
 * Playwright context offline -> the production listeners).
 *
 * Legs:
 *   00 reset + login
 *   01 online cash sale — server Z money the register reconciles against
 *   02 offline Z draft — DRAFT-labeled composer; durable z_close_draft op
 *   03 kill/cut pre-ack — cold reload; draft survives, census exactly-one
 *   04 reconnect -> recon vs live server Z; blocking rows gate the close
 *   05 resolve (adopt server Z) -> production close -> draft acked
 *
 *   node e2e-off3/run.mjs
 */
import { createRequire } from "node:module";
import { createHmac } from "node:crypto";
import { execFileSync, spawn } from "node:child_process";
import { readFileSync, writeFileSync, openSync, appendFileSync } from "node:fs";
import path from "node:path";

const require = createRequire(path.posix.join(process.cwd(), "code/package.json"));
const { chromium } = require("playwright");

const CARD = "t_0f3c3eee";
const BRANCH = "web-register/off3-t_0f3c3eee";
const ORG = "5a1b0000-0000-4000-8000-000000000001";
const SECRET = "bupos-sandbox-customer-display-secret-0123456789";
const PORT = 54333;
const BASE_URL = `http://localhost:${PORT}`;
const WORKDIR = "e2e-off3";
const SERVER_LOG = `${WORKDIR}/server.log`;
const SKU = "SBX-CLASSICCREWTEE-M";
const TILE = "classic-crew-tee";
const DRAWER_COUNT = "40";

const SANDBOX_ENV = {};
for (const line of readFileSync("code/.env.sandbox", "utf8").split("\n")) {
  if (line.trim().startsWith("#")) continue;
  const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
  if (!m) continue;
  SANDBOX_ENV[m[1]] = m[2].trim().replace(/^"(.*)"$/, "$1").replace(/^'(.*)'$/, "$1");
}

const b64url = (b) => Buffer.from(b).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const STORE_TOKEN = `rs1.${ORG}.${b64url(createHmac("sha256", SECRET).update("bupos-register-store-v1\0" + ORG).digest())}`;
const TOKEN_URL = `${BASE_URL}/register?store=${STORE_TOKEN}`;

const logFd = openSync(SERVER_LOG, "a");
const serverLog = (...xs) => appendFileSync(logFd, `[driver ${new Date().toISOString()}] ${xs.join(" ")}\n`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let server = null;
function spawnServer() {
  server = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-p", String(PORT)], {
    cwd: "code",
    env: { ...process.env, ...SANDBOX_ENV },
    stdio: ["ignore", "ignore", "pipe"],
  });
  server.stderr.on("data", (d) => appendFileSync(logFd, d));
  server.on("exit", (code) => serverLog(`next start exited rc=${code}`));
}
async function waitReady(timeoutMs = 45000) {
  const t0 = Date.now();
  for (;;) {
    try {
      const r = await fetch(`${BASE_URL}/register`, { redirect: "manual" });
      if (r.status > 0) return;
    } catch { /* not up yet */ }
    if (Date.now() - t0 > timeoutMs) throw new Error(`server not ready after ${timeoutMs}ms`);
    await sleep(400);
  }
}
async function startServer() { spawnServer(); await waitReady(); serverLog("server ready"); }
async function stopServer(signal = "SIGTERM") {
  if (!server) return;
  const dead = new Promise((res) => server.once("exit", res));
  try { server.kill(signal); } catch { /* already gone */ }
  await Promise.race([dead, sleep(6000)]);
  try { server.kill("SIGKILL"); } catch { /* already gone */ }
  server = null;
  serverLog(`server stopped (${signal})`);
}

function sql(q) {
  return execFileSync("docker", ["exec", "code-postgres-1", "psql", "-U", "postgres", "-d", "bupos_test", "-Atc", q], { encoding: "utf8" }).trim();
}
const openShift = () =>
  sql(`SELECT id FROM shifts WHERE organization_id='${ORG}' AND status='open' ORDER BY opened_at DESC LIMIT 1`);

const legs = [];
let currentLeg = null;
function assert(cond, msg) { if (!cond) throw new Error(msg); }
function record(ok, details) {
  legs.push({ name: currentLeg.name, ok, details });
  console.log(`${ok ? "PASS" : "FAIL"} ${currentLeg.name} :: ${JSON.stringify(details)}`);
}
async function leg(name, fn) {
  currentLeg = { name };
  try {
    const details = await fn();
    record(true, details ?? {});
    return details ?? {};
  } catch (e) {
    let vital = null;
    try {
      vital = await page.evaluate(() => ({
        panel: !!document.querySelector('[data-testid="z-draft-panel"]'),
        sellError: document.querySelector('[data-testid="sell-error"]')?.textContent?.trim() ?? null,
        pill: document.querySelector('[data-testid="register-status-pill"]')?.getAttribute("data-state"),
      }));
    } catch { /* best-effort */ }
    record(false, { error: String(e && e.message ? e.message : e).slice(0, 500), vital, browser: pageErrs.slice(-3) });
    try { await page.screenshot({ path: `${WORKDIR}/fail-${legs.length}.png` }); } catch { /* best-effort */ }
    return null;
  }
}

const browser = await chromium.launch({
  executablePath: `${process.env.HOME}/.cache/ms-playwright/chromium-1234/chrome-linux/chrome`,
  headless: true,
  args: ["--no-sandbox", "--disable-dev-shm-usage"],
});
const ctx = await browser.newContext({ viewport: { width: 800, height: 1280 } });
let page = await ctx.newPage();
const pageErrs = [];
page.on("pageerror", (e) => pageErrs.push(String((e && e.stack) || e).slice(0, 300)));

const T = (id) => page.locator(`[data-testid="${id}"]`);
async function waitFor(id, timeout = 20000) { await page.waitForSelector(`[data-testid="${id}"]`, { timeout }); }
async function waitPillState(state, timeout = 70000) {
  const sel = state === "ok"
    ? '[data-testid="register-status-pill"][data-state="ok"],[data-testid="register-status-pill"][data-state="warn"]'
    : `[data-testid="register-status-pill"][data-state="${state}"]`;
  await page.waitForSelector(sel, { timeout });
}
async function idbCensus() {
  return page.evaluate(async () => {
    const open = () => new Promise((res, rej) => { const r = indexedDB.open("basicuniformpos"); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    const db = await open();
    const rd = (store) => new Promise((res) => { const tx = db.transaction(store, "readonly"); const q = tx.objectStore(store).getAll(); q.onsuccess = () => res(q.result ?? []); q.onerror = () => res([]); });
    const pending = await rd("pendingTransactions");
    let acked = [];
    try { acked = await rd("ackedOps"); } catch { /* no store yet */ }
    db.close();
    return {
      drafts: pending.filter((e) => e.opType === "z_close_draft"),
      pendingAll: pending.length,
      ackedCount: acked.length,
      ackedDrafts: acked.filter((a) => a.opType === "z_close_draft").length,
    };
  });
}
async function dismissOverlays() {
  if (await T("receipt-stub").count()) { await T("receipt-new-sale").click(); await page.waitForTimeout(400); }
}
async function login() {
  await page.goto(TOKEN_URL, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(1000);
  await page.locator('[data-testid="clock-in-name"]', { hasText: "Casey" }).first().click();
  await page.waitForTimeout(2200);
  await page.reload({ waitUntil: "domcontentloaded" });
  await waitFor("sell-root", 30000);
  await page.waitForTimeout(3000);
  if (await T("draft-restore").count()) { await T("draft-restore-no").click(); await page.waitForTimeout(300); }
  await dismissOverlays();
}
async function cashSaleExact() {
  await T(`tile-${TILE}`).click();
  await page.waitForSelector(`[data-testid="variant-${SKU}"]`, { timeout: 10000 });
  await T(`variant-${SKU}`).click();
  await page.waitForTimeout(250);
  await T("take-payment").click();
  await waitFor("payment-pad");
  const due = Number((await T("pad-due").innerText()).replace(/[^0-9.]/g, ""));
  await T("pad-clear").click();
  for (const ch of due.toFixed(2)) await T(`pad-key-${ch === "." ? "dot" : ch}`).click();
  await T("pad-confirm").click();
  await waitFor("receipt-stub", 30000);
  await T("receipt-new-sale").click();
  await page.waitForTimeout(500);
  return due;
}
async function openZPanel(mode, timeout = 15000) {
  await T("z-draft-open").click();
  await page.waitForSelector(`[data-testid="z-draft-panel"][data-mode="${mode}"]`, { timeout });
}
async function closeZPanel() {
  await T("z-draft-close").click();
  await page.waitForTimeout(300);
}
async function typeDrawerCount(value) {
  await page.locator('[data-testid="z-draft-composer"] input').click();
  await page.waitForTimeout(400);
  for (const ch of value) await T(`numpad-key-${ch}`).click();
  await T("numpad-done").click(); // dismiss the bottom-sheet overlay or it intercepts every later click
  await page.waitForTimeout(300);
}

const runStart = new Date().toISOString().replace("T", " ").slice(0, 19);

await leg("00 reset-and-login", async () => {
  sql(`UPDATE register_sessions SET status='ended', ended_at=now() WHERE organization_id='${ORG}' AND status='active'`);
  sql(`UPDATE shifts SET status='closed', closed_at=now() WHERE organization_id='${ORG}' AND status='open'`);
  sql(`UPDATE inventory_levels SET on_hand=100 WHERE organization_id='${ORG}' AND product_variant_id IN (SELECT id FROM product_variants WHERE sku='${SKU}')`);
  await startServer();
  await login();
  const shift = openShift();
  assert(shift, "no open shift after login");
  await waitPillState("ok", 30000);
  return { shift, runStart };
});

await leg("01 online-cash-sale", async () => {
  const before = Number(sql(`SELECT count(*) FROM transactions WHERE organization_id='${ORG}'`));
  const saleAmount = await cashSaleExact();
  const after = Number(sql(`SELECT count(*) FROM transactions WHERE organization_id='${ORG}'`));
  assert(after === before + 1, `tx count ${before}->${after}`);
  const shift = openShift();
  const z = sql(`SELECT coalesce(sum(grand_total),0)::text FROM transactions t JOIN shifts s
                 ON t.register_session_id=s.register_session_id AND s.organization_id='${ORG}'
                 WHERE s.id='${shift}' AND t.organization_id='${ORG}' AND t.status='completed' AND t.grand_total>=0`);
  assert(Math.abs(Number(z) - saleAmount) < 0.005, `server Z sales ${z} != sale ${saleAmount}`);
  return { saleAmount, serverZSales: Number(z).toFixed(2) };
});

await leg("02 offline-z-draft-recorded", async () => {
  await ctx.setOffline(true);
  await stopServer("SIGKILL");
  await waitPillState("down", 20000);
  await openZPanel("composer");
  const label = await T("z-draft-label").innerText();
  assert(/Z DRAFT/i.test(label) && /NOT SUBMITTED/i.test(label), `draft label missing: ${label}`);
  assert((await T("z-close-day").count()) === 0, "composer must not render a server-close CTA");
  await typeDrawerCount(DRAWER_COUNT);
  await T("z-record-draft").click();
  await waitFor("z-draft-recorded", 15000);
  const census = await idbCensus();
  assert(census.drafts.length === 1, `draft ops ${census.drafts.length}`);
  assert(census.ackedCount === 0, `acked rows pre-reconnect ${census.ackedCount}`);
  // the panel flips to reconciliation the moment the put lands: offline, it
  // must name the reconnect gate, never a server-closed claim
  await page.waitForSelector('[data-testid="z-draft-panel"][data-mode="reconciliation"]', { timeout: 10000 });
  const review = await T("z-draft-panel").innerText();
  assert(/reconnect/i.test(review), "offline review must say reconnect");
  const disOffline = await T("z-close-day").getAttribute("disabled").catch(() => null);
  assert((await T("z-close-day").count()) === 0 || disOffline !== null, "no enabled server close offline+unreconciled");
  await closeZPanel();
  return { drawer: DRAWER_COUNT, pendingDrafts: census.drafts.length, acked: census.ackedCount };
});

await leg("03 kill-cut-draft-survives", async () => {
  // tab death at the pre-ack window: the context (profile + IDB) survives,
  // the page does not. Back online first — the app gates hydration on
  // connectivity ("Offline / Reconnect and refresh"); the offline-cut
  // durability is leg02's panel flip + census, already asserted.
  await ctx.setOffline(false);
  await startServer();
  const oldPage = page;
  await oldPage.close();
  const newPage = await ctx.newPage();
  pageErrs.length = 0;
  newPage.on("pageerror", (e) => pageErrs.push(String((e && e.stack) || e).slice(0, 300)));
    // rebind the driver helpers to the new page by swapping the binding
  page = newPage;
  await page.goto(TOKEN_URL, { waitUntil: "domcontentloaded" });
  try { await page.waitForSelector('[data-testid="sell-root"]', { timeout: 12000 }); }
  catch { console.log("DEBUG body:", (await page.locator("body").innerText()).slice(0, 600).replace(/\n+/g, " | ")); }
  await waitFor("sell-root", 30000);
  await page.waitForTimeout(3000);
  if (await T("draft-restore").count()) { await T("draft-restore-no").click(); await page.waitForTimeout(300); }
  const pre = await idbCensus();
  assert(pre.drafts.length === 1 && pre.ackedDrafts === 0, `post-kill census: ${JSON.stringify(pre)}`);
  const drawer = pre.drafts[0]?.opPayload?.drawerCounted?.cash;
  assert(drawer === Number(DRAWER_COUNT), `drawer count lost: ${drawer}`);
  return { census: { drafts: pre.drafts.length, acked: pre.ackedCount }, drawer };
});

await leg("04 recon-blocking-variance", async () => {
  await ctx.setOffline(false);
  await waitPillState("ok", 30000);
  await page.waitForTimeout(2500); // sync/reconcile pulses settle; the draft parks in review
  const mid = await idbCensus();
  assert(mid.drafts.length === 1, `draft still queued: ${JSON.stringify(mid)}`);
  await openZPanel("reconciliation");
  await waitFor("z-recon-row", 20000);
  const nBlocking = await page.locator('[data-testid="z-recon-row"][data-blocking="true"]').count();
  assert(nBlocking >= 1, `expected blocking rows, got ${nBlocking}`);
  assert((await T("z-recon-blocking").count()) === 1, "blocking banner missing");
  const disabled = await T("z-close-day").getAttribute("disabled");
  assert(disabled !== null, "server close must be BLOCKED while variance unresolved");
  const rows = await T("z-recon-row").allTextContents();
  await page.screenshot({ path: `${WORKDIR}/evidence-recon-blocking.png`, fullPage: true });
  return { blockingRows: nBlocking, sample: rows.slice(0, 4).map((s) => s.replace(/\s+/g, " ").trim()) };
});

await leg("05 resolve-and-server-close", async () => {
  await T("z-rebaseline").click();
  await page.waitForTimeout(1500);
  const stillBlocking = await page.locator('[data-testid="z-recon-row"][data-blocking="true"]').count();
  assert(stillBlocking === 0, `post-rebaseline blocking rows: ${stillBlocking}`);
  const disabled = await T("z-close-day").getAttribute("disabled");
  assert(disabled === null, "close must be enabled once reconciled");
  const shiftBefore = openShift();
  await T("z-close-day").click();
  await page.waitForTimeout(5000);
  const post = await idbCensus();
  assert(post.drafts.length === 0, `draft not resolved: ${JSON.stringify(post)}`);
  assert(post.ackedDrafts === 1, `draft ack row missing: ${JSON.stringify(post)}`);
  const closed = sql(`SELECT status FROM shifts WHERE id='${shiftBefore}'`);
  assert(closed === "closed", `shift ${shiftBefore} status ${closed}`);
  const note = sql(`SELECT coalesce(closed_note,'') FROM shifts WHERE id='${shiftBefore}'`);
  await page.screenshot({ path: `${WORKDIR}/evidence-post-close.png`, fullPage: true });
  return { shift: shiftBefore, status: closed, note: String(note).slice(0, 90), ackedDrafts: post.ackedDrafts };
});

const passed = legs.filter((l) => l.ok).length;
const results = {
  card: CARD,
  branch: BRANCH,
  server: `next start (prod build) :${PORT}; lifecycle + client offline driven in-process`,
  db: "docker code-postgres-1 / bupos_test / org 5a1b…001",
  runStart,
  legs,
  passed,
  total: legs.length,
  pageErrors: pageErrs,
};
writeFileSync(`${WORKDIR}/results.json`, JSON.stringify(results, null, 2));
console.log(`\n${passed}/${legs.length} legs passed; results -> ${WORKDIR}/results.json`);
await browser.close();
await stopServer();
process.exit(passed === legs.length ? 0 : 1);
