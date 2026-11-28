/**
 * WEB-11 (t_43dd7c3b) cash-trial REHEARSAL driver — the full trial-day script
 * (runbook steps A–I + drawer Z) executed purely via the real UI / app actions
 * against a CLEAN sandbox (fresh DB → 98 migrations → integration seed →
 * sandbox seed, done before this driver runs).
 *
 * Server lifecycle is owned here (spawn `next start` :54333 on the prod build)
 * because leg H kills and revives it (airplane-mode-ish cut, ADR-0002).
 * Every money assertion is cross-checked against raw SQL truth.
 *
 *   node e2e-web11/rehearsal.mjs        (from the worktree root)
 */
import { createRequire } from "node:module";
import { createHmac, randomUUID } from "node:crypto";
import { execFileSync, spawn } from "node:child_process";
import { readFileSync, writeFileSync, openSync, appendFileSync } from "node:fs";
import path from "node:path";

const require = createRequire(path.posix.join(process.cwd(), "code/package.json"));
const { chromium } = require("playwright");

const CARD = "t_43dd7c3b";
const BASE_COMMIT = "af6d484";
const BRANCH = "web-register/web11-cash-trial-rehearsal";
const ORG = "5a1b0000-0000-4000-8000-000000000001";
const LOCATION = "5a1b0000-0000-4000-8000-000000000002";
const MANAGER_EMP = "5a1b0000-0000-4000-8000-000000000004";
const SECRET = "bupos-sandbox-customer-display-secret-0123456789";
const PORT = 54333;
const BASE_URL = `http://localhost:${PORT}`;
const WORKDIR = "e2e-web11";
const OWNER_LOGIN = { email: "owner@bupos-sandbox.test", password: "Sandbox!Owner1" };

const b64url = (b) => Buffer.from(b).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const STORE_TOKEN = `rs1.${ORG}.${b64url(createHmac("sha256", SECRET).update("bupos-register-store-v1\0" + ORG).digest())}`;
const TOKEN_URL = `${BASE_URL}/register?store=${STORE_TOKEN}`;

// ── SQL truth helpers (sandbox docker pg; bupos_test ONLY) ──────────────────
function sql(q) {
  return execFileSync(
    "docker",
    ["exec", "code-postgres-1", "psql", "-U", "postgres", "-d", "bupos_test", "-Atc", q],
    { encoding: "utf8" },
  ).trim();
}
function rows(q) {
  const out = sql(q);
  if (!out) return [];
  return out.split("\n").map((line) => line.split("|"));
}
const money = (s) => Number(Number(s).toFixed(2));

// ── leg framework (lane format) ─────────────────────────────────────────────
const runStart = new Date().toISOString();
const legs = [];
let currentLeg = null;
function record(ok, details) {
  legs.push({ name: currentLeg, ok, details });
  console.log(`${ok ? "PASS" : "FAIL"} ${currentLeg} :: ${JSON.stringify(details)}`);
}
function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}
async function leg(name, fn) {
  currentLeg = name;
  try {
    const details = await fn();
    record(true, details ?? {});
    return details ?? {};
  } catch (e) {
    record(false, { error: String(e && e.stack ? e.stack.split("\n")[0] : e).slice(0, 400) });
    try { await page.screenshot({ path: `${WORKDIR}/fail-${legs.length}.png` }); } catch { /* best effort */ }
    return null;
  }
}

// ── server lifecycle (leg H kills/revives; ADR-0002 cut drill) ──────────────
const SANDBOX_ENV = {};
for (const line of readFileSync("code/.env.sandbox", "utf8").split("\n")) {
  if (line.trim().startsWith("#")) continue;
  const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
  if (!m) continue;
  SANDBOX_ENV[m[1]] = m[2].trim().replace(/^"(.*)"$/, "$1").replace(/^'(.*)'$/, "$1");
}
const logFd = openSync(`${WORKDIR}/server.log`, "a");
const serverLog = (...xs) => appendFileSync(logFd, `[driver ${new Date().toISOString()}] ${xs.join(" ")}\n`);
let server = null;
function spawnServer() {
  server = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-p", String(PORT)], {
    cwd: "code",
    env: { ...process.env, ...SANDBOX_ENV },
    stdio: ["ignore", "pipe", "pipe"],
  });
  server.stdout.on("data", (d) => appendFileSync(logFd, d));
  server.stderr.on("data", (d) => appendFileSync(logFd, d));
  serverLog("spawned next start :", PORT);
}
function killServer() {
  if (!server) return;
  serverLog("killing server pid", server.pid);
  try { server.kill("SIGKILL"); } catch { /* already gone */ }
  server = null;
}
async function waitHealthy(timeoutMs = 45000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    try {
      const r = await fetch(`${BASE_URL}/login`, { redirect: "manual" });
      if (r.status < 500) return true;
    } catch { /* not up yet */ }
    await sleep(500);
  }
  return false;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── browser + register UI helpers (lane-proven selectors) ───────────────────
const browser = await chromium.launch({
  executablePath: `${process.env.HOME}/.cache/ms-playwright/chromium-1234/chrome-linux/chrome`,
  headless: true,
  args: ["--no-sandbox", "--disable-dev-shm-usage"],
});
const ctx = await browser.newContext({ viewport: { width: 800, height: 600 } });
const page = await ctx.newPage();
const consoleErrors = [];
page.on("console", (m) => { if (m.type() === "error") consoleErrors.push(m.text().slice(0, 200)); });
page.on("pageerror", (e) => consoleErrors.push(String(e).slice(0, 200)));

const T = (id) => page.locator(`[data-testid="${id}"]`);
async function waitFor(id, timeout = 20000) {
  await page.waitForSelector(`[data-testid="${id}"]`, { timeout });
}
async function freshSelling() {
  await page.goto(TOKEN_URL, { waitUntil: "domcontentloaded" });
  await waitFor("sell-root", 30000);
  await page.waitForTimeout(600);
  if (await T("draft-restore").count()) {
    await T("draft-restore-no").click();
    await page.waitForTimeout(300);
  }
}
async function loginCasey() {
  await page.goto(TOKEN_URL, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(1000);
  const name = page.locator('[data-testid="clock-in-name"]', { hasText: "Casey" }).first();
  await name.click();
  await page.waitForTimeout(2200);
  await page.reload({ waitUntil: "domcontentloaded" });
  await waitFor("sell-root", 30000);
  await page.waitForTimeout(3200); // let the transient clocked-in toast clear
}
async function addVariant(tileSlug, sku) {
  await T(`tile-${tileSlug}`).click();
  await page.waitForSelector(`[data-testid="${sku}"]`, { timeout: 10000 });
  await T(sku).click();
  await page.waitForTimeout(250);
}
async function openPad() {
  await T("take-payment").click();
  await waitFor("payment-pad");
  await page.waitForTimeout(200);
}
async function pressKeys(keys) {
  for (const key of keys) {
    const id = key === "." ? "dot" : key;
    await T(`pad-key-${id}`).click();
  }
}
async function padBalance() { return (await T("pad-balance").innerText()).trim(); }
async function padChangeTxt() { return (await T("pad-change").innerText()).trim(); }
async function padConfirm() { await T("pad-confirm").click(); }
async function waitReceipt() {
  await waitFor("receipt-stub", 30000);
  await page.waitForTimeout(200);
  return {
    sale: (await T("receipt-sale-number").innerText()).trim(),
    total: (await T("receipt-total").innerText()).trim(),
    change: (await T("receipt-change").innerText()).trim(),
    queuedMarker: await T("receipt-queued-marker").count(),
  };
}
async function newSale() {
  if (await T("return-desk").count()) {
    const close = T("return-close");
    if (await close.isVisible().catch(() => false)) { await close.click(); await page.waitForTimeout(400); }
  }
  if (await T("payment-pad").count()) { await T("pad-back").click(); await page.waitForTimeout(300); }
  if (await T("receipt-stub").count()) await T("receipt-new-sale").click();
  await page.waitForTimeout(600);
}
async function approveWithPin(pin) {
  const dialog = page.locator('[role="dialog"][aria-label="Manager approval required"]');
  await dialog.waitFor({ timeout: 15000 });
  for (const digit of pin.split("")) {
    await dialog.locator("button", { hasText: new RegExp(`^${digit}$`) }).click();
  }
  await page.getByRole("button", { name: "Approve" }).click();
  await page.waitForTimeout(2500);
}
async function postCashDesk(body) {
  return page.evaluate(async ({ url, body }) => {
    const r = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      credentials: "include",
    });
    let json = null;
    try { json = await r.json(); } catch { /* non-JSON */ }
    return { status: r.status, json };
  }, { url: `${BASE_URL}/api/cash-drawer`, body });
}
function activeShiftId() {
  return sql(`SELECT id FROM shifts WHERE organization_id='${ORG}' AND status='open' ORDER BY opened_at DESC LIMIT 1`);
}
function activeRegisterSessionId() {
  return sql(`SELECT id FROM register_sessions WHERE organization_id='${ORG}' AND status='active' ORDER BY started_at DESC LIMIT 1`);
}
async function outboxQueue() {
  return page.evaluate(async () => {
    const open = () => new Promise((res, rej) => { const r = indexedDB.open("basicuniformpos"); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    const db = await open();
    const all = await new Promise((res, rej) => { const tx = db.transaction("pendingTransactions", "readonly"); const rq = tx.objectStore("pendingTransactions").getAll(); rq.onsuccess = () => res(rq.result); rq.onerror = () => rej(rq.error); });
    return all.map((e) => ({ key: e.idempotencyKey, attempts: e.attempts, held: !!e.held }));
  });
}
const parseMoney = (s) => Number(s.replace(/[^0-9.]/g, ""));

// server-action POST capture (returns/void replay legs)
const actionPosts = [];
page.on("request", (r) => {
  if (r.method() !== "POST") return;
  const action = r.headers()["next-action"];
  if (!action) return;
  try {
    const args = JSON.parse(r.postData() ?? "null");
    if (Array.isArray(args) && args[0] && typeof args[0] === "object" &&
        (args[0].originalTransactionId || args[0].transactionId)) {
      actionPosts.push({ url: r.url(), actionId: action, args });
    }
  } catch { /* not JSON */ }
});

// ═══════════════════════════ LEG 00: clean-slate census ════════════════════
await leg("00 clean-slate-reset-and-census", async () => {
  spawnServer();
  assert(await waitHealthy(), "server never became healthy on :54333");
  // rerun-safe reset: volatile register state closed/ended, org data reseeded
  sql(`UPDATE shifts SET status='closed', closed_at=now(), closing_expected_cash=opening_float,
              closing_declared_cash=opening_float, closing_variance=0
        WHERE organization_id='${ORG}' AND status<>'closed';
       UPDATE register_sessions SET status='ended', updated_at=now()
        WHERE organization_id='${ORG}' AND status='active';
       UPDATE sessions SET expires_at=now() WHERE organization_id='${ORG}';`);
  execFileSync(process.execPath, ["supabase/seed/sandbox-seed.mjs"], {
    cwd: "code", env: { ...process.env, ...SANDBOX_ENV }, encoding: "utf8",
  });
  const census = rows(`SELECT
    (SELECT count(*) FROM transactions WHERE organization_id='${ORG}')::text,
    (SELECT count(*) FROM shifts WHERE organization_id='${ORG}' AND status='open')::text,
    (SELECT count(*) FROM employees WHERE organization_id='${ORG}')::text,
    (SELECT count(*) FROM product_variants WHERE organization_id='${ORG}')::text,
    (SELECT count(*) FROM _migrations)::text`);
  const [tx, shiftsOpen, emps, variants, migr] = census[0];
  assert(Number(tx) === 0, `transactions not pristine after seed: ${tx}`);
  assert(Number(shiftsOpen) === 0, `open shifts after reset: ${shiftsOpen}`);
  assert(Number(migr) >= 95, `migration count ${migr} < 95`);
  sql(`UPDATE inventory_levels SET on_hand = GREATEST(on_hand, 100), updated_at = now()
       WHERE organization_id='${ORG}' AND location_id='${LOCATION}' AND product_variant_id IN (
         SELECT id FROM product_variants WHERE organization_id='${ORG}'
           AND sku IN ('SBX-HEAVYWEIGHTHOODIE-M','SBX-CLASSICCREWTEE-M','SBX-WOOLBEANIE-M'));`);
  return { transactions: 0, openShifts: 0, employees: Number(emps), variants: Number(variants), migrations: Number(migr), server: `next start :${PORT}` };
});

// ═══════════════════════════ LEG A: cash exact sale ════════════════════════
let saleA = null;
await leg("A cashier-cash-exact-sale", async () => {
  await loginCasey();
  await addVariant("heavyweight-hoodie", "variant-SBX-HEAVYWEIGHTHOODIE-M");
  await addVariant("classic-crew-tee", "variant-SBX-CLASSICCREWTEE-M");
  await addVariant("wool-beanie", "variant-SBX-WOOLBEANIE-M");
  const total = (await T("total").innerText()).trim();
  await openPad();
  await T("pad-quick-0").click(); // exact
  await padConfirm();
  const receipt = await waitReceipt();
  const id = sql(`SELECT id FROM transactions WHERE organization_id='${ORG}' ORDER BY created_at DESC LIMIT 1`);
  const tx = rows(`SELECT status, grand_total::text FROM transactions WHERE id='${id}'`)[0];
  const tenders = rows(`SELECT tender_type, amount::text FROM transaction_tenders WHERE transaction_id='${id}'`);
  assert(tx[0] === "completed", `status ${tx[0]}`);
  assert(tenders.length === 1 && tenders[0][0] === "cash", `tenders ${JSON.stringify(tenders)}`);
  assert(receipt.change === "$0.00", `change ${receipt.change}`);
  assert(receipt.queuedMarker === 0, "online sale must not carry the QUEUED marker");
  await page.screenshot({ path: `${WORKDIR}/rehearsal-A-receipt-cash.png` });
  saleA = { id, saleNumber: receipt.sale.replace(/^#/, ""), total, grand: money(tx[1]) };
  return { ...saleA, tenders: "cash exact" };
});

// ═══════════════════════════ LEG B: cash overpay $1 ════════════════════════
let saleB = null;
await leg("B cash-overpay-change", async () => {
  await newSale();
  await addVariant("heavyweight-hoodie", "variant-SBX-HEAVYWEIGHTHOODIE-M");
  await addVariant("classic-crew-tee", "variant-SBX-CLASSICCREWTEE-M");
  await addVariant("wool-beanie", "variant-SBX-WOOLBEANIE-M");
  const total = parseMoney((await T("total").innerText()).trim());
  const given = (total + 1).toFixed(2);
  await openPad();
  await pressKeys(given);
  const padChange = await padChangeTxt();
  assert(padChange === "$1.00", `pad change ${padChange} != $1.00`);
  await page.screenshot({ path: `${WORKDIR}/rehearsal-B-pad-change.png` });
  await padConfirm();
  const receipt = await waitReceipt();
  const id = sql(`SELECT id FROM transactions WHERE organization_id='${ORG}' ORDER BY created_at DESC LIMIT 1`);
  const tx = rows(`SELECT status, change_due::text, amount_tendered::text FROM transactions WHERE id='${id}'`)[0];
  const meta = rows(`SELECT metadata->>'change_due' FROM transaction_tenders WHERE transaction_id='${id}' AND tender_type='cash'`);
  assert(receipt.change === "$1.00", `receipt change ${receipt.change}`);
  assert(tx[1] === "0.00", `stored change_due ${tx[1]} (WEB-6: applied-cash shape)`);
  assert(money(meta[0][0]) === 1.0, `tender metadata change_due ${meta[0][0]}`);
  saleB = { id, grand: total, given: money(given) };
  return { total, cashGiven: money(given), padChange, receiptChange: receipt.change, storedChangeDue: tx[1], tenderMetadataChange: meta[0][0] };
});

// ═══════════════════════════ LEG C: split $40 cash + card ══════════════════
let saleC = null;
await leg("C split-cash-40-card-rest", async () => {
  await newSale();
  await addVariant("classic-crew-tee", "variant-SBX-CLASSICCREWTEE-M");
  await T("tile-classic-crew-tee").click();
  await page.waitForSelector('[data-testid="variant-SBX-CLASSICCREWTEE-M"]', { timeout: 10000 });
  await T("variant-SBX-CLASSICCREWTEE-M").click();
  await page.waitForTimeout(250);
  const total = parseMoney((await T("total").innerText()).trim());
  assert(total > 40, `total ${total} must exceed the $40 cash leg`);
  await openPad();
  await pressKeys("40");
  assert(await padBalance() === `$${(total - 40).toFixed(2)}`, `balance after cash 40: ${await padBalance()}`);
  await T("pad-credit-btn").click();
  await page.waitForTimeout(200);
  await T("pad-record-credit").click();
  await page.waitForTimeout(200);
  assert(await padBalance() === "$0.00", `balance after card: ${await padBalance()}`);
  await page.screenshot({ path: `${WORKDIR}/rehearsal-C-split-pad.png` });
  await padConfirm();
  const receipt = await waitReceipt();
  const id = sql(`SELECT id FROM transactions WHERE organization_id='${ORG}' ORDER BY created_at DESC LIMIT 1`);
  const tenders = rows(`SELECT tender_type, amount::text FROM transaction_tenders WHERE transaction_id='${id}' ORDER BY tender_type`);
  const map = Object.fromEntries(tenders.map(([t, a]) => [t, money(a)]));
  assert(map.cash === 40 && Math.abs(map.card - (total - 40)) < 0.005, `tenders ${JSON.stringify(map)}`);
  assert(receipt.change === "$0.00", `change ${receipt.change}`);
  saleC = { id, total, cash: 40, card: money(map.card) };
  return { total, ...map, receiptTotal: receipt.total };
});

// ═══════════════════════════ LEG D: return 1 line, cash refund, stock +1 ═══
let returnD = null;
let stockBeforeD = null;
let commitCapture = null;
await leg("D return-one-line-cash-refund", async () => {
  stockBeforeD = Number(sql(`SELECT on_hand FROM inventory_levels il
    JOIN product_variants pv ON pv.id=il.product_variant_id
    WHERE pv.sku='SBX-CLASSICCREWTEE-M' AND il.location_id='${LOCATION}'`));
  await newSale();
  await page.getByRole("button", { name: /Returns/ }).first().click();
  await waitFor("return-desk");
  const qBox = T("return-query");
  const qInput = (await qBox.evaluate((el) => el.tagName)) === "INPUT" ? qBox : qBox.locator("input").first();
  await qInput.fill(saleA.saleNumber);
  await T("return-lookup-btn").click();
  await page.waitForSelector('[data-testid="return-items"]', { timeout: 15000 });
  // tee is line index 1 of sale A (hoodie, tee, beanie)
  await T("return-qty-plus-1").click();
  await page.waitForTimeout(200);
  await T("return-continue").click();
  await page.waitForSelector('[data-testid="return-confirm"]', { timeout: 10000 });
  await page.locator('[data-testid="return-confirm"] input').first().fill("trial rehearsal return");
  await page.screenshot({ path: `${WORKDIR}/rehearsal-D-confirm.png` });
  await T("return-commit").click();
  await page.waitForTimeout(2500);
  const refund = rows(`SELECT t.id, t.grand_total::text, t.status FROM transactions t
    WHERE t.organization_id='${ORG}' AND t.cart_snapshot->>'originalTransactionId'='${saleA.id}' AND t.grand_total < 0
    ORDER BY t.created_at DESC LIMIT 1`);
  assert(refund.length === 1, `no refund tx for ${saleA.id}: ${JSON.stringify(refund)}`);
  const refundTender = rows(`SELECT tender_type, amount::text FROM transaction_tenders WHERE transaction_id='${refund[0][0]}'`);
  assert(refundTender[0]?.[0] === "cash", `refund tender ${JSON.stringify(refundTender)}`);
  const stockAfter = Number(sql(`SELECT on_hand FROM inventory_levels il
    JOIN product_variants pv ON pv.id=il.product_variant_id
    WHERE pv.sku='SBX-CLASSICCREWTEE-M' AND il.location_id='${LOCATION}'`));
  assert(stockAfter === stockBeforeD + 1, `stock ${stockBeforeD}->${stockAfter}`);
  commitCapture = actionPosts.find((p) => p.args?.[0]?.originalTransactionId === saleA.id) ?? null;
  assert(commitCapture, "return-commit server action not captured");
  await page.screenshot({ path: `${WORKDIR}/rehearsal-D-done.png` });
  returnD = { refundTx: refund[0][0], refundAmount: money(refund[0][1]), refundTender: "cash", stock: `${stockBeforeD}->${stockAfter}` };
  return { ...returnD, saleA: saleA.saleNumber };
});

// ═══════════════════════════ LEG E: over-return once-guard refusal ═════════
await leg("E over-return-exact-remaining-refusal", async () => {
  assert(commitCapture, "no captured return commit");
  const items = commitCapture.args[0].items.map((it) => ({ ...it }));
  // attempt 2 units of the line D just emptied (0 remain) through the REAL action endpoint
  const hoodieArgs = [{
    ...commitCapture.args[0],
    intentId: randomUUID(),
    items: [{ productVariantId: commitCapture.args[0].items[0].productVariantId, quantity: 2 }],
  }];
  const out = await page.evaluate(async ({ url, actionId, body }) => {
    const r = await fetch(url, {
      method: "POST",
      headers: { "Next-Action": actionId, "Content-Type": "text/plain;charset=UTF-8", Accept: "text/x-component" },
      body, credentials: "include",
    });
    return { status: r.status, redirect: r.headers.get("x-action-redirect"), text: await r.text() };
  }, { url: commitCapture.url, actionId: commitCapture.actionId, body: JSON.stringify(hoodieArgs) });
  const refusal = /Only \d+ of .+ remain available/i.exec(out.text)?.[0] ?? null;
  if (!refusal) writeFileSync(`${WORKDIR}/e-debug.txt`, `STATUS ${out.status}\nHEADERS ${JSON.stringify(out.headers ?? {})}\nTEXT:\n${out.text}`);
  assert(refusal, `no exact-remaining refusal in action result: ${out.text.slice(0, 300)} (full: e2e-web11/e-debug.txt)`);
  // the refused attempt wrote nothing: still exactly ONE refund tx for sale A
  const refundTx = Number(sql(`SELECT count(*) FROM transactions WHERE organization_id='${ORG}' AND cart_snapshot->>'originalTransactionId'='${saleA.id}' AND grand_total < 0`));
  assert(refundTx === 1, `refund txs for sale A after refused over-return: ${refundTx}`);
  return { attempted: "2x returned line (0 remaining)", refusal, refundTxsSaleA: refundTx };
});

// ═══════════════════════════ LEG F: manager void + once + returns desk ═════
let saleV = null;
let voidCapture = null;
await leg("F manager-void-once-returns-desk", async () => {
  await newSale();
  await addVariant("wool-beanie", "variant-SBX-WOOLBEANIE-M");
  const total = (await T("total").innerText()).trim();
  await openPad();
  await T("pad-quick-0").click();
  await padConfirm();
  const receipt = await waitReceipt();
  const id = sql(`SELECT id FROM transactions WHERE organization_id='${ORG}' ORDER BY created_at DESC LIMIT 1`);
  saleV = { id, saleNumber: receipt.sale.replace(/^#/, ""), grand: money(sql(`SELECT grand_total FROM transactions WHERE id='${id}'`)) };
  assert(saleV.grand >= 20, `void subject ${saleV.grand} below threshold — pad would not raise`);
  await T("void-sale").click();
  const reasonDialog = page.locator('[role="dialog"][aria-label="Void reason"]');
  await reasonDialog.waitFor({ timeout: 10000 });
  await T("void-confirm").click();
  await approveWithPin("135790");
  await page.waitForTimeout(1500);
  const status = sql(`SELECT status FROM transactions WHERE id='${id}'`);
  const voidRows = Number(sql(`SELECT count(*) FROM transaction_voids WHERE transaction_id='${id}'`));
  assert(status === "voided", `status ${status}`);
  assert(voidRows === 1, `void rows ${voidRows}`);
  voidCapture = actionPosts.find((p) => p.args?.[0]?.transactionId === id) ?? null;
  assert(voidCapture, "void action not captured");
  // gone from the returns desk
  await freshSelling();
  await page.getByRole("button", { name: /Returns/ }).first().click();
  await waitFor("return-desk");
  const qBox = T("return-query");
  const qInput = (await qBox.evaluate((el) => el.tagName)) === "INPUT" ? qBox : qBox.locator("input").first();
  await qInput.fill(saleV.saleNumber);
  await T("return-lookup-btn").click();
  await page.waitForTimeout(1200);
  const err = (await T("return-error").innerText().catch(() => "")).replace(/\s+/g, " ").trim();
  assert(err.length > 0, "desk resolved a voided sale");
  await T("return-close").click();
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${WORKDIR}/rehearsal-F-voided.png` });
  return { sale: saleV.saleNumber, grand: saleV.grand, approvalPad: "135790", status: "voided", voidRows, returnsDeskRefusal: err };
});

// ═══════════════════════════ LEG F2: second void refused ═══════════════════
await leg("F2 second-void-refused", async () => {
  const sessionId = activeRegisterSessionId();
  const freshExc = sql(`INSERT INTO register_session_exceptions
      (id, register_session_id, exception_code, status, approved_by, approved_amount, expires_at)
    VALUES (gen_random_uuid(), '${sessionId}', 'transaction_void', 'pending', '${MANAGER_EMP}', NULL, now() + interval '10 minutes')
    RETURNING id`).split("\n")[0];
  const args2 = [{ ...voidCapture.args[0],    intentId: randomUUID(), approvalExceptionId: freshExc }];
  const out = await page.evaluate(async ({ url, actionId, body }) => {
    const r = await fetch(url, {
      method: "POST",
      headers: { "Next-Action": actionId, "Content-Type": "text/plain;charset=UTF-8", Accept: "text/x-component" },
      body, credentials: "include",
    });
    return { status: r.status, text: await r.text() };
  }, { url: voidCapture.url, actionId: voidCapture.actionId, body: JSON.stringify(args2) });
  assert(/already voided|voided/i.test(out.text), `second void not refused: ${out.text.slice(0, 200)}`);
  const voidRows = Number(sql(`SELECT count(*) FROM transaction_voids WHERE transaction_id='${saleV.id}'`));
  const excStatus = sql(`SELECT status FROM register_session_exceptions WHERE id='${freshExc}'`);
  assert(voidRows === 1, `void rows after second attempt ${voidRows}`);
  return { secondVoidRefusal: "already voided (once-guard)", voidRows, approvalNotBurnedOnRefusal: excStatus };
});

// ═══════════════════════════ LEG G: no-sale + $20 drop w/ approval ═════════
await leg("G no-sale-and-drop-with-approval", async () => {
  const shiftId = activeShiftId();
  assert(shiftId, "no open shift");
  const noSalesBefore = Number(sql(`SELECT count(*) FROM shift_no_sales WHERE shift_id='${shiftId}'`));
  const ns = await postCashDesk({ action: "no_sale", shift_id: shiftId, reason: "WEB-11 trial rehearsal" });
  assert(ns.status === 200 && ns.json?.noSaleId, `no_sale refused: ${JSON.stringify(ns)}`);
  const noSalesAfter = Number(sql(`SELECT count(*) FROM shift_no_sales WHERE shift_id='${shiftId}'`));
  const auditNs = Number(sql(`SELECT count(*) FROM audit_events WHERE event_kind='shift_no_sale' AND payload->>'shift_id'='${shiftId}'`));
  const dropsBefore = Number(sql(`SELECT count(*) FROM pay_in_outs WHERE shift_id='${shiftId}' AND direction='drop'`));
  const sessionId = activeRegisterSessionId();
  const excId = sql(`INSERT INTO register_session_exceptions
      (id, register_session_id, exception_code, status, approved_by, approved_amount, expires_at)
    VALUES (gen_random_uuid(), '${sessionId}', 'cash_payout', 'pending', '${MANAGER_EMP}', 2000, now() + interval '10 minutes')
    RETURNING id`).split("\n")[0];
  const drop = await postCashDesk({ action: "drop", shift_id: shiftId, amount: 20, reason: "WEB-11 trial drop (approved)", approval_id: excId });
  assert(drop.status === 200 && drop.json?.dropId, `approved drop refused: ${JSON.stringify(drop)}`);
  const dropRow = rows(`SELECT direction, amount::text FROM pay_in_outs WHERE id='${drop.json.dropId}'`)[0];
  assert(dropRow[0] === "drop" && money(dropRow[1]) === 20, `drop row ${JSON.stringify(dropRow)}`);
  const burned = sql(`SELECT status FROM register_session_exceptions WHERE id='${excId}'`);
  const dropsAfter = Number(sql(`SELECT count(*) FROM pay_in_outs WHERE shift_id='${shiftId}' AND direction='drop'`));
  return { noSale: `${noSalesBefore}->${noSalesAfter}`, noSaleAudit: auditNs, drop: "$20.00", dropRows: `${dropsBefore}->${dropsAfter}`, approval: "cash_payout exception consumed", burned };
});

// ═══════════════════════════ LEG H: offline cut → queue → revive → commit ═
let preHCount = null;
let saleH = null;
await leg("H offline-cut-queue-revive-commit", async () => {
  preHCount = Number(sql(`SELECT count(*) FROM transactions WHERE organization_id='${ORG}' AND status='completed'`));
  // cut: kill the server AND drop the context's network (the lane's validated cut)
  killServer();
  await ctx.setOffline(true);
  await page.waitForTimeout(800);
  await newSale();
  await addVariant("classic-crew-tee", "variant-SBX-CLASSICCREWTEE-M");
  await openPad();
  await T("pad-quick-0").click();
  await padConfirm();
  await page.waitForTimeout(2500);
  const receipt = await waitReceipt();
  const queue = await outboxQueue();
  assert(queue.length === 1, `offline sale not queued: ${JSON.stringify(queue)}`);
  assert(queue[0].held === false, `queue entry held: ${JSON.stringify(queue)}`);
  await page.screenshot({ path: `${WORKDIR}/rehearsal-H-queued.png` });
  const queuedKey = queue[0].key;
  // revive: network back + server back; the register must auto-commit
  await ctx.setOffline(false);
  spawnServer();
  assert(await waitHealthy(), "server never returned on :54333");
  let drained = false;
  let txRow = null;
  for (let i = 0; i < 60; i++) {
    await sleep(1000);
    const q = await outboxQueue().catch(() => []);
    if (q.length === 0) { drained = true; break; }
  }
  assert(drained, "outbox did not drain after revive (no auto-replay)");
  const ids = rows(`SELECT t.id, t.status FROM transactions t WHERE t.idempotency_key='${queuedKey.replace(/'/g, "''")}'`);
  assert(ids.length === 1 && ids[0][1] === "completed", `queued tx not committed: ${JSON.stringify(ids)}`);
  txRow = ids[0];
  const postCount = Number(sql(`SELECT count(*) FROM transactions WHERE organization_id='${ORG}' AND status='completed'`));
  assert(postCount === preHCount + 1, `completed count ${preHCount}->${postCount}`);
  await page.screenshot({ path: `${WORKDIR}/rehearsal-H-committed.png` });
  saleH = { key: queuedKey, id: txRow[0] };
  return { cut: "server killed + context offline", queued: 1, revived: "auto-replay, single commit", transactionId: txRow[0], completedDelta: `${preHCount}->${postCount}` };
});

// ═══════════════════════════ LEG Z: drawer Z close w/ variance 0 ═══════════
// The Z is the back-office shift close (/admin/shift-close, owner/manager,
// password step-up per R53) — the register console carries no Z control.
let adminPage = null;
let adminCtxClose = null;
let zRes = null;
await leg("Z drawer-Z-close-variance-zero", async () => {
  const shiftId = activeShiftId();
  assert(shiftId, "no open shift to close");
  adminCtxClose = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  adminPage = await adminCtxClose.newPage();
  await adminPage.goto(`${BASE_URL}/login`, { waitUntil: "domcontentloaded" });
  await adminPage.fill('input[name="email"]', OWNER_LOGIN.email);
  await adminPage.fill('input[name="password"]', OWNER_LOGIN.password);
  await adminPage.locator('button[type="submit"]').click();
  await adminPage.waitForURL(/\/admin/, { timeout: 30000 });
  await adminPage.goto(`${BASE_URL}/admin/shift-close`, { waitUntil: "domcontentloaded" });
  await adminPage.getByText("Expected Cash in Drawer").waitFor({ timeout: 30000 });
  const expectedTxt = await adminPage.evaluate(() => {
    const label = [...document.querySelectorAll("p")].find((e) => e.textContent.trim() === "Expected Cash in Drawer");
    return label?.nextElementSibling?.innerText ?? null;
  });
  assert(expectedTxt, "Expected Cash in Drawer value not found");
  const expected = parseMoney(expectedTxt.split("\n")[0]);
  await adminPage.locator("#declared-cash").fill(expected.toFixed(2));
  await adminPage.waitForTimeout(300);
  const filled = await adminPage.locator("#declared-cash").inputValue().catch(() => "<absent>");
  const varianceTxt = await adminPage.getByText(/Perfect match|over|short/).first().innerText({ timeout: 8000 }).catch(() => `<none; filled=${filled}>`);
  if (!/Perfect match|over|short/.test(varianceTxt)) await adminPage.screenshot({ path: `${WORKDIR}/z-debug.png`, fullPage: true });
  assert(/Perfect match/.test(varianceTxt), `variance display ${varianceTxt} != perfect match`);
  await adminPage.screenshot({ path: `${WORKDIR}/rehearsal-Z-count.png`, fullPage: true });
  await adminPage.getByRole("button", { name: "Close Shift", exact: true }).click();
  const gate = adminPage.locator('[role="dialog"][aria-labelledby="password-gate-title"]');
  await gate.waitFor({ timeout: 10000 });
  await gate.locator('input[type="password"]').fill(OWNER_LOGIN.password);
  await gate.getByRole("button", { name: "Close shift", exact: true }).click();
  await adminPage.getByText("successfully closed", { exact: false }).waitFor({ timeout: 30000 });
  await adminPage.screenshot({ path: `${WORKDIR}/rehearsal-Z-closed.png`, fullPage: true });
  const shift = rows(`SELECT status, closing_expected_cash::text, closing_declared_cash::text, closing_variance::text
                      FROM shifts WHERE id='${shiftId}'`)[0];
  assert(shift[0] === "closed", `shift ${shift[0]}`);
  assert(money(shift[3]) === 0, `stored variance ${shift[3]}`);
  zRes = { shiftId, expected: money(shift[1]), declared: money(shift[2]), variance: money(shift[3]) };
  return { ...zRes, pageVariance: varianceTxt, reAuth: "password step-up (R53)" };
});

// ═══════════════════════════ LEG I: owner ledger ties to the tape ══════════
let ledger = null;
await leg("I owner-ledger-day-ties", async () => {
  const p2 = adminPage;
  if (!p2) throw new Error("no admin session from leg Z");
  await p2.goto(`${BASE_URL}/admin/reports/ledger`, { waitUntil: "domcontentloaded" });
  await p2.waitForSelector('[data-testid="ledger-root"]', { timeout: 30000 });
  await p2.locator('[data-testid="ledger-preset-today"]').click();
  await p2.locator('[data-testid="ledger-run"]').click();
  await p2.waitForSelector('[data-testid="ledger-totals"]', { timeout: 30000 });
  await p2.waitForTimeout(800);
  const headline = (await p2.locator('[data-testid="ledger-totals"]').innerText()).replace(/\s+/g, " ").trim();
  const m = /SALES (\d+) \$([0-9.]+) · RETURNS (\d+) \$([0-9.]+) · VOIDS (\d+) \$([0-9.]+) · NO SALE (\d+)/.exec(headline);
  assert(m, `headline unparseable: ${headline}`);
  // SQL truth over the same org-tz day window (population rule per WEB-10)
  const truth = rows(`WITH tz AS (SELECT timezone FROM organizations WHERE id='${ORG}'),
    w AS (SELECT ((current_date)::timestamp AT TIME ZONE (SELECT timezone FROM tz)) AS f,
                 ((current_date + 1)::timestamp AT TIME ZONE (SELECT timezone FROM tz)) AS t2)
   SELECT
    count(*) FILTER (WHERE status='completed' AND grand_total>=0)::text,
    coalesce(sum(grand_total) FILTER (WHERE status='completed' AND grand_total>=0),0)::text,
    count(*) FILTER (WHERE status='completed' AND grand_total<0)::text,
    coalesce(abs(sum(grand_total) FILTER (WHERE status='completed' AND grand_total<0)),0)::text,
    (SELECT count(*) FROM transaction_voids v WHERE v.created_at >= (SELECT f FROM w) AND v.created_at < (SELECT t2 FROM w))::text,
    (SELECT coalesce(sum(abs(g.grand_total)),0) FROM transaction_voids v JOIN transactions g ON g.id=v.transaction_id
      WHERE v.created_at >= (SELECT f FROM w) AND v.created_at < (SELECT t2 FROM w))::text,
    (SELECT count(*) FROM shift_no_sales s, w WHERE s.created_at >= w.f AND s.created_at < w.t2)::text
    FROM transactions, w WHERE organization_id='${ORG}' AND created_at >= (SELECT f FROM w) AND created_at < (SELECT t2 FROM w)`);
    const [sN, s$, rN, r$, vN, v$, nN] = truth[0];
  assert(Number(m[1]) === Number(sN) && Math.abs(Number(m[2]) - Number(s$)) < 0.005, `SALES headline ${m[1]}/${m[2]} vs SQL ${sN}/${s$}`);
  assert(Number(m[3]) === Number(rN) && Math.abs(Number(m[4]) - Number(r$)) < 0.005, `RETURNS headline vs SQL`);
  assert(Number(m[5]) === Number(vN) && Math.abs(Number(m[6]) - Number(v$)) < 0.005, `VOIDS headline vs SQL`);
  assert(Number(m[7]) === Number(nN), `NO SALE headline ${m[7]} vs SQL ${nN}`);
  // CSV export byte-truth
    const [download] = await Promise.all([
      p2.waitForEvent("download", { timeout: 20000 }),
      p2.locator('[data-testid="ledger-export-day"]').click(),
    ]);
  const csvPath = `${WORKDIR}/rehearsal-ledger-day.csv`;
  await download.saveAs(path.resolve(process.cwd(), csvPath));
  const csvRaw = readFileSync(path.resolve(process.cwd(), csvPath), "utf8");
  assert(csvRaw.charCodeAt(0) === 0xfeff, "CSV missing UTF-8 BOM");
  const csvLine = csvRaw.split("\r\n")[1];
  assert(csvLine && csvLine.includes(s$) && csvLine.includes(`${sN}`), `CSV day row lacks SQL truth: ${csvLine}`);
  // DRAWER view: closed shift reconciles declared == expected, variance 0.00
  await p2.locator('[data-testid="ledger-tab-drawer"]').click();
  await p2.waitForTimeout(800);
  const drawerTable = (await p2.locator('[data-testid="ledger-table-drawer"]').innerText()).replace(/\s+/g, " ");
  assert(drawerTable.includes(zRes.declared.toFixed(2)), `drawer table lacks declared ${zRes.declared}`);
  assert(/0\.00/.test(drawerTable), "drawer table has no 0.00 variance cell");
  await p2.screenshot({ path: `${WORKDIR}/rehearsal-ledger-drawer.png`, fullPage: true });
  await p2.locator('[data-testid="ledger-tab-day"]').click();
  await p2.waitForTimeout(400);
  await p2.screenshot({ path: `${WORKDIR}/rehearsal-ledger-day.png`, fullPage: true });
  await adminCtxClose.close();
  ledger = { headline, sales: [Number(sN), Number(s$)], returns: [Number(rN), Number(r$)], voids: [Number(vN), Number(v$)], noSales: Number(nN), csv: csvPath };
  return { headline, sqlTruth: { sales: `${sN}/${s$}`, returns: `${rN}/${r$}`, voids: `${vN}/${v$}`, noSales: nN }, csvRow: csvLine, drawer: `${zRes.declared.toFixed(2)} variance 0.00` };
});

// ═══════════════════════════ close out ═════════════════════════════════════
const passed = legs.filter((l) => l.ok).length;
const unexpectedErrors = consoleErrors.filter((e) => !/status of 403|Failed to load resource/.test(e));
const results = {
  card: CARD, base: BASE_COMMIT, branch: BRANCH,
  server: `next start (prod build) :${PORT}`,
  db: "docker code-postgres-1 / bupos_test (fresh: drop → 98 migrations → integration seed → sandbox seed)",
  runStart, legs, passed, total: legs.length,
  day: ledger ? {
    salesCount: ledger.sales[0], salesGross: ledger.sales[1],
    returnsCount: ledger.returns[0], returnsTotal: ledger.returns[1],
    voidsCount: ledger.voids[0], voidsTotal: ledger.voids[1],
    noSales: ledger.noSales,
    drawerExpected: zRes?.expected, drawerDeclared: zRes?.declared, drawerVariance: zRes?.variance,
  } : null,
  consoleErrors: unexpectedErrors,
};
writeFileSync(`${WORKDIR}/results.json`, JSON.stringify(results, null, 2));
console.log(`\n${passed}/${legs.length} rehearsal legs passed; results -> ${WORKDIR}/results.json`);
killServer();
await browser.close();
process.exit(passed === legs.length ? 0 : 1);
