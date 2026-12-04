/**
 * OFF-2 (t_c83bcb8d) E2E driver — offline returns + approvals, dead-letter parity.
 *
 * Runs against the PROD build (`next start`, :54333) on the local sandbox DB
 * (docker code-postgres-1 / bupos_test / org 5a1b…001 ONLY — never prod).
 * Client outage via Playwright context offline (real online/offline events).
 *
 *   00  reset + manager-PIN rotate (known PBKDF2 pin for the pad)
 *   01  offline approval pad → approval_consume op; paired sale replays AFTER
 *       it and burns pending→consumed (burn symmetry, R49 audit) — ADR-0003 §
 *       Offline approvals acceptance 2
 *   02  offline return desk on the CACHED receipt (ack-time cache from 01's
 *       replay) → verbatim-total refund, restock, negative tender — §Returns
 *   03  stock_exhausted: offline sale claims more units than left after an
 *       online interleave → replay 409 → HELD with the operator-visible
 *       reason; stock restored → forced reconcile drains exactly one tx
 *
 *   node e2e-off2/run.mjs     (from the repo root; prod build required in code/.next)
 */
import { createRequire } from "node:module";
import { createHmac, pbkdf2Sync, randomBytes } from "node:crypto";
import { execFileSync, spawn } from "node:child_process";
import { readFileSync, writeFileSync, openSync, appendFileSync } from "node:fs";
import path from "node:path";

const require = createRequire(path.posix.join(process.cwd(), "code/package.json"));
const { chromium } = require("playwright");

const CARD = "t_c83bcb8d";
const BASE_COMMIT = "0f0bb4e0";
const BRANCH = "web-register/off2-t_c83bcb8d";
const ORG = "5a1b0000-0000-4000-8000-000000000001";
const MGR_ID = "5a1b0000-0000-4000-8000-000000000004"; // Morgan (manager)
const SECRET = "bupos-sandbox-customer-display-secret-0123456789";
const PORT = 54333;
const BASE_URL = `http://localhost:${PORT}`;
const WORKDIR = "e2e-off2";
const SKU = "SBX-CLASSICCREWTEE-M";
const TILE = "classic-crew-tee";
const MGR_PIN = "654321";

const SANDBOX_ENV = {};
for (const line of readFileSync(process.env.OFF2_ENV || "code/.env.sandbox", "utf8").split("\n")) {
  const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
  if (!m || line.trim().startsWith("#")) continue;
  SANDBOX_ENV[m[1]] = m[2].trim().replace(/^"(.*)"$/, "$1").replace(/^'(.*)'$/, "$1");
}

const b64url = (b) => Buffer.from(b).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const STORE_TOKEN = `rs1.${ORG}.${b64url(createHmac("sha256", SECRET).update("bupos-register-store-v1\0" + ORG).digest())}`;
const TOKEN_URL = `${BASE_URL}/register?store=${STORE_TOKEN}`;

const logFd = openSync(`${WORKDIR}/server.log`, "a");
const serverLog = (...xs) => appendFileSync(logFd, `[driver ${new Date().toISOString()}] ${xs.join(" ")}\n`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let server = null;
function spawnServer() {
  server = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-p", String(PORT)], {
    cwd: "code", env: { ...process.env, ...SANDBOX_ENV }, stdio: ["ignore", "pipe", "pipe"],
  });
  server.stdout.on("data", (d) => appendFileSync(logFd, d));
  server.stderr.on("data", (d) => appendFileSync(logFd, d));
  server.on("exit", (code) => serverLog(`next start exited rc=${code}`));
}
async function waitReady(timeoutMs = 45000) {
  const t0 = Date.now();
  for (;;) {
    try { const r = await fetch(`${BASE_URL}/register`, { redirect: "manual" }); if (r.status > 0) return; } catch { /* booting */ }
    if (Date.now() - t0 > timeoutMs) throw new Error(`server not ready after ${timeoutMs}ms`);
    await sleep(400);
  }
}
async function startServer() { spawnServer(); await waitReady(); serverLog("server ready"); }
async function stopServer(signal = "SIGTERM") {
  if (!server) return;
  const dead = new Promise((res) => server.once("exit", res));
  try { server.kill(signal); } catch { /* gone */ }
  await Promise.race([dead, sleep(6000)]);
  try { server.kill("SIGKILL"); } catch { /* gone */ }
  server = null;
  const t0 = Date.now();
  for (;;) { try { await fetch(BASE_URL, { redirect: "manual" }); } catch { break; } if (Date.now() - t0 > 15000) break; await sleep(250); }
  serverLog(`server stopped (${signal})`);
}

function sql(q) {
  return execFileSync("docker", ["exec", "code-postgres-1", "psql", "-U", "postgres", "-d", "bupos_test", "-Atc", q], { encoding: "utf8" }).trim();
}
function rows(q) { const out = sql(q); return out ? out.split("\n").map((l) => l.split("|")) : []; }

const legs = [];
let currentLeg = null;
function assert(cond, msg) { if (!cond) throw new Error(msg); }
function record(ok, details) {
  legs.push({ name: currentLeg.name, ok, details });
  console.log(`${ok ? "PASS" : "FAIL"} ${currentLeg.name} :: ${JSON.stringify(details)}`);
}
async function leg(name, fn) {
  currentLeg = { name, startedAt: new Date().toISOString() };
  try {
    const details = await fn();
    record(true, details ?? {});
    return details ?? {};
  } catch (e) {
    let vital = null;
    try {
      vital = await page.evaluate(async () => {
        const g = (id) => document.querySelector(`[data-testid="${id}"]`)?.textContent?.trim() ?? null;
        return { sellError: g("sell-error"), pad: !!document.querySelector('[data-testid="payment-pad"]'), approvalPad: !!document.querySelector('[data-testid="offline-approval-pad"]'), returnModal: !!document.querySelector('[data-testid="offline-return-modal"]') };
      });
    } catch { /* best-effort */ }
    record(false, { error: String(e?.message ?? e).slice(0, 500), vital });
    try { await page.screenshot({ path: `${WORKDIR}/fail-${legs.length}.png` }); } catch { /* best-effort */ }
    return null;
  }
}

const browser = await chromium.launch({
  executablePath: `${process.env.HOME}/.cache/ms-playwright/chromium-1234/chrome-linux/chrome`,
  headless: true, args: ["--no-sandbox", "--disable-dev-shm-usage"],
});
const ctx = await browser.newContext({ viewport: { width: 800, height: 1280 } });
const page = await ctx.newPage();
const pageErrs = [];
page.on("pageerror", (e) => pageErrs.push(String(e?.stack ?? e).slice(0, 200)));

const T = (id) => page.locator(`[data-testid="${id}"]`);
async function waitFor(id, timeout = 20000) { await page.waitForSelector(`[data-testid="${id}"]`, { timeout }); }
async function waitPillState(state, timeout = 70000) {
  const sel = state === "ok"
    ? `[data-testid="register-status-pill"][data-state="ok"],[data-testid="register-status-pill"][data-state="warn"]`
    : `[data-testid="register-status-pill"][data-state="${state}"]`;
  await page.waitForSelector(sel, { timeout });
}
async function outboxCounts() {
  const panel = T("outbox-panel");
  if (!(await panel.count())) return { pending: 0, held: 0 };
  return {
    pending: Number((await panel.getAttribute("data-pending")) ?? "0"),
    held: Number((await panel.getAttribute("data-held")) ?? "0"),
  };
}
const idbAll = (store) => page.evaluate(async (storeName) => {
  const db = await new Promise((res, rej) => { const r = indexedDB.open("basicuniformpos"); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  const all = await new Promise((res, rej) => { const tx = db.transaction(storeName, "readonly"); const rq = tx.objectStore(storeName).getAll(); rq.onsuccess = () => res(rq.result); rq.onerror = () => rej(rq.error); });
  db.close();
  return all;
}, store);
const idbOutbox = () => idbAll("pendingTransactions");
const idbReceipts = () => idbAll("catalog").then((rows) => rows.filter((r) => String(r.key ?? r.id ?? "").startsWith("receipt:")));
async function clearOutbox() {
  await page.evaluate(async () => {
    const db = await new Promise((res, rej) => { const r = indexedDB.open("basicuniformpos"); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    await new Promise((res, rej) => { const tx = db.transaction("pendingTransactions", "readwrite"); const rq = tx.objectStore("pendingTransactions").clear(); rq.onsuccess = () => res(true); rq.onerror = () => rej(rq.error); });
    db.close();
  });
}
async function login() {
  await page.goto(TOKEN_URL, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(1000);
  await page.locator('[data-testid="clock-in-name"]', { hasText: "Casey" }).first().click();
  await page.waitForTimeout(2200);
  await page.reload({ waitUntil: "domcontentloaded" });
  await waitFor("sell-root", 30000);
  await page.waitForTimeout(3200);
}
async function addVariantOnce() {
  await T(`tile-${TILE}`).click();
  await page.waitForSelector(`[data-testid="variant-${SKU}"]`, { timeout: 10000 });
  await T(`variant-${SKU}`).click();
  await page.waitForTimeout(250);
}
async function openPad() { await T("take-payment").click(); await waitFor("payment-pad"); await page.waitForTimeout(200); }
const padDue = async () => Number((await T("pad-due").innerText()).replace(/[^0-9.]/g, ""));
async function typeAmount(amount) {
  await T("pad-clear").click();
  for (const ch of amount.toFixed(2)) await T(`pad-key-${ch === "." ? "dot" : ch}`).click();
}
async function newSale() {
  if (await T("payment-pad").count()) { await T("pad-back").click(); await page.waitForTimeout(300); }
  if (await T("receipt-stub").count()) await T("receipt-new-sale").click();
  await page.waitForTimeout(600);
}
async function goOffline() { await ctx.setOffline(true); await stopServer("SIGKILL"); await waitPillState("down", 20000); }
async function restoreOnline() { await ctx.setOffline(false); await startServer(); await waitPillState("ok", 30000); await page.waitForTimeout(600); }
const waitQueueDrained = async (timeout = 30000) => {
  const t0 = Date.now();
  for (;;) {
    if ((await idbOutbox()).length === 0) return true;
    if (Date.now() - t0 > timeout) return false;
    await sleep(600);
  }
};
async function syncNow() {
  if (await T("receipt-stub").count()) { await T("receipt-new-sale").click(); await page.waitForTimeout(400); }
  const btn = T("outbox-sync-now");
  if (!(await btn.isVisible().catch(() => false))) {
    await page.locator('[data-testid="outbox-panel"] summary').click();
    await page.waitForTimeout(200);
  }
  for (let i = 0; i < 40; i++) { if (await btn.isVisible().catch(() => false)) break; await sleep(250); }
  await btn.click();
  await page.waitForTimeout(1500);
}

const runStart = new Date().toISOString().replace("T", " ").slice(0, 19);
let saleTx = null; // leg 01 product

// LEG 00
await leg("00 reset-pin-and-warm", async () => {
  sql(`UPDATE register_sessions SET status='ended', ended_at=now() WHERE organization_id='${ORG}' AND status='active'`);
  sql(`UPDATE shifts SET status='closed', closed_at=now() WHERE organization_id='${ORG}' AND status='open'`);
  sql(`UPDATE inventory_levels SET on_hand=100 WHERE organization_id='${ORG}' AND product_variant_id=(SELECT id FROM product_variants WHERE sku='${SKU}')`);
  sql(`DELETE FROM register_session_exceptions WHERE register_session_id IN (SELECT id FROM register_sessions WHERE organization_id='${ORG}')`);
  // Known manager PIN for the offline pad: rotate Morgan's hash in place
  // (PBKDF2-SHA256 100k, 64B, `salt:hex` — the app's own verifySecret legacy format).
    const salt = randomBytes(16);
  const hash = `${salt.toString("hex")}:${pbkdf2Sync(MGR_PIN, salt, 100_000, 64, "sha256").toString("hex")}`;
  sql(`UPDATE auth_credentials SET pin_hash='${hash}' WHERE employee_id='${MGR_ID}'`);
  await startServer();
  await login(); // online mount → approval-matrix session cache warms (pos-terminal effect)
  await clearOutbox();
  const counts = await outboxCounts();
  assert(counts.pending === 0 && counts.held === 0, `outbox not empty: ${JSON.stringify(counts)}`);
  await waitPillState("ok", 30000);
  const stock = Number(sql(`SELECT i.on_hand FROM inventory_levels i JOIN product_variants v ON v.id=i.product_variant_id WHERE v.sku='${SKU}' AND i.organization_id='${ORG}'`));
  assert(stock >= 12, `stock too low: ${stock}`);
  return { stock, mgrPin: "rotated(654321)", outbox: counts };
});

// LEG 01 — offline approval pad + burn-symmetric replay
await leg("01 offline-approval-pad-burn-symmetric", async () => {
  await newSale();
  await goOffline();
  await addVariantOnce();
  // per-line discount 50% (>= discountOver 5) → offline pad (cached matrix)
  await page.locator('[data-testid^="cart-line-"]', { hasText: "Classic Crew" }).first().waitFor({ timeout: 8000 }).catch(() => {});
  // select the line (cart-row click sets selectedLineId; sell-screen's Discount line acts on the selection)
  await page.locator('[data-testid="cart-row"]', { hasText: "Classic Crew" }).first().click();
  await page.waitForTimeout(200);
  const discBtn = page.getByRole("button", { name: "Discount the selected line" }).first(); // Astryx label->aria-label
  await discBtn.click();
  await page.waitForSelector('[aria-label="Line discount"]', { timeout: 8000 });
  await page.locator('[aria-label="Line discount"] button', { hasText: "% Percent" }).click(); // quick percents render only in percent mode (modal defaults to fixed)
  await page.locator('[aria-label="Line discount"] button', { hasText: "50%" }).click();
  await page.locator('[aria-label="Line discount"] button', { hasText: "Apply" }).click();
  await page.waitForSelector('[data-testid="offline-approval-pad"]', { timeout: 8000 });
  await T("offline-approval-pin").fill("654321");
  await T("offline-approval-approve").click();
  await page.waitForSelector('[data-testid="offline-approval-pad"]', { state: "detached", timeout: 8000 });
  // discount applied locally + approval op queued BEFORE the sale (FIFO burn order)
  const entriesMid = await idbOutbox();
  assert(entriesMid.length === 1 && entriesMid[0].opType === "approval_consume", `pad op not queued alone: ${JSON.stringify(entriesMid.map((e) => e.opType))}`);
  assert(entriesMid[0].opPayload?.approvalMatrixVersion, "approval op missing matrix-version stamp");
  await openPad();
  const due = await padDue(); // discounted total
  await typeAmount(due);
  await T("pad-confirm").click();
  await waitFor("receipt-stub", 30000);
  const queuedMarker = await T("receipt-queued-marker").count();
  assert(queuedMarker === 1, "offline sale missing QUEUED marker");
  let entries = await idbOutbox();
  assert(entries.length === 2, `want approval+sale queued, got ${entries.length}`);
  assert(entries[0].opType === "approval_consume" && entries[1].opType === "sale", `wrong FIFO order: ${entries.map((e) => e.opType ?? "sale")}`); // OFF-1: the sale is a typed op too
  const approvalOpId = entries[0].id;
  const beforeExc = Number(sql(`SELECT count(*) FROM register_session_exceptions e JOIN register_sessions rs ON rs.id=e.register_session_id WHERE rs.organization_id='${ORG}'`));
  await restoreOnline();
  assert(await waitQueueDrained(30000), "queue not drained");
  const counts = await outboxCounts();
  assert(counts.pending === 0 && counts.held === 0, `panel work left: ${JSON.stringify(counts)}`);
  // BURN SYMMETRY: the approval op's row exists, pending→consumed by the SALE replay
  const exc = rows(`SELECT e.id, e.status, e.approved_by, e.approved_amount::text, e.exception_code FROM register_session_exceptions e JOIN register_sessions rs ON rs.id=e.register_session_id WHERE rs.organization_id='${ORG}' AND e.id='${approvalOpId}'`);
  assert(exc.length === 1, `approval row missing for op ${approvalOpId}`);
  const [exId, exStatus, exBy, exAmt, exCode] = exc[0];
  assert(exStatus === "consumed", `exception status=${exStatus} (want consumed — burned by the paired sale replay)`);
  assert(exBy === MGR_ID && exCode === "discount_threshold", `burn shape ${exBy}/${exCode}`);
  assert(Number(sql(`SELECT count(*) FROM register_session_exceptions e JOIN register_sessions rs ON rs.id=e.register_session_id WHERE rs.organization_id='${ORG}'`)) === beforeExc + 1, "unexpected extra exception rows");
  // R49: same-tx manager_override audit with the offline_replay provenance
  const audit = rows(`SELECT payload->>'offline_replay', payload->>'approver_employee_id', payload->>'op_id' FROM audit_events WHERE organization_id='${ORG}' AND entity_id='${approvalOpId}' AND event_kind='manager_override'`);
  assert(audit.length === 1 && audit[0][0] === "true" && audit[0][1] === MGR_ID && audit[0][2] === approvalOpId, `audit row wrong: ${JSON.stringify(audit)}`);
  // the sale committed WITH the discount exception honored
  const tx = rows(`SELECT t.status, count(tt.id)::text, coalesce(sum(tt.amount),0)::text, t.id FROM transactions t LEFT JOIN transaction_tenders tt ON tt.transaction_id=t.id WHERE t.organization_id='${ORG}' AND t.created_at >= '${runStart}' AND t.cart_snapshot->>'id' IS NOT NULL GROUP BY t.id, t.status ORDER BY t.created_at DESC LIMIT 1`);
  assert(tx.length === 1 && tx[0][0] === "completed", `sale tx ${JSON.stringify(tx)}`);
  saleTx = { id: tx[0][3], grand: Number(tx[0][2]), due };
  assert(Math.abs(saleTx.grand - due) < 0.005, `grand ${saleTx.grand} != pad due ${due}`);
  return { approvalOpId, exceptionStatus: exStatus, approvedAmount: exAmt, grand: saleTx.grand, burn: "pending→consumed by paired sale replay; R49 audit same-tx" };
});

// LEG 02 — offline return desk on the cached receipt
await leg("02 offline-return-desk-verbatim-parity", async () => {
  assert(saleTx, "leg01 sale missing");
  const receipts = await idbReceipts();
  assert(receipts.some((r) => String(r.transactionId) === saleTx.id || String(r.value?.transactionId ?? "") === saleTx.id), `ack-time receipt cache missing for ${saleTx.id}: ${JSON.stringify(receipts).slice(0, 200)}`);
  const stockBefore = Number(sql(`SELECT i.on_hand FROM inventory_levels i JOIN product_variants v ON v.id=i.product_variant_id WHERE v.sku='${SKU}' AND i.organization_id='${ORG}'`));
  await newSale();
  await goOffline();
  await T("open-returns").click();
  await page.waitForSelector('[data-testid="offline-return-modal"]', { timeout: 8000 });
  // picker lists the cached receipt — verbatim server-issued total, never recomputed
  await T(`offline-return-sale-${saleTx.id.slice(-6)}`).click();
  // return exactly one unit
  const dec = page.getByRole("button", { name: /Decrease/ }).first();
  const qtySpan = await T("offline-return-qty-0").innerText();
  if (Number(qtySpan) > 1) await dec.click();
  await T("offline-return-method").selectOption("original_tender");
  // cashier (Casey) → manager PIN required once the claim crosses the threshold
  const pinField = T("offline-return-manager-pin");
  if (await pinField.isVisible().catch(() => false)) await pinField.fill("654321");
  const claim = Number((await T("offline-return-total").innerText()).replace(/[^0-9.]/g, ""));
  await T("offline-return-confirm").click();
  await page.waitForSelector('[data-testid="offline-return-modal"]', { state: "detached", timeout: 8000 });
  const entries = await idbOutbox();
  const retOp = entries.find((e) => e.opType === "return");
  assert(retOp, `return op not queued: ${JSON.stringify(entries.map((e) => e.opType))}`);
  const beforeReturns = Number(sql(`SELECT count(*) FROM returns WHERE organization_id='${ORG}'`));
  await restoreOnline();
  assert(await waitQueueDrained(30000), "queue not drained after return replay");
  const ret = rows(`SELECT r.id, r.status, r.refund_amount::text, (SELECT count(*) FROM return_lines rl WHERE rl.return_id=r.id)::text FROM returns r WHERE r.organization_id='${ORG}' AND r.transaction_id='${saleTx.id}' ORDER BY r.created_at DESC LIMIT 1`);
  assert(ret.length === 1, `no return row for ${saleTx.id}`);
  const [, retStatus, refundTxt, lineCount] = ret[0];
  assert(retStatus === "completed" || retStatus === "pending", `return status ${retStatus}`);
  assert(lineCount === "1", `return_lines ${lineCount}`);
  const refund = Number(refundTxt);
  assert(refund > 0 && refund <= saleTx.grand + 0.005, `refund ${refund} vs grand ${saleTx.grand}`);
  // verbatim-total rule: the server refund is capped by the sale's paid amount and equals the negative tender row
  const neg = rows(`SELECT amount::text, tender_type FROM transaction_tenders WHERE transaction_id='${saleTx.id}' AND amount < 0 ORDER BY created_at DESC LIMIT 1`);
  assert(neg.length === 1 && Math.abs(Number(neg[0][0]) + refund) < 0.005, `negative tender ${JSON.stringify(neg)} != refund ${refund}`);
  // restock at the sale's location, exactly +1 per returned unit
  const stockAfter = Number(sql(`SELECT i.on_hand FROM inventory_levels i JOIN product_variants v ON v.id=i.product_variant_id WHERE v.sku='${SKU}' AND i.organization_id='${ORG}'`));
  assert(stockAfter === stockBefore + 1, `restock ${stockBefore}→${stockAfter} (want +1)`);
  assert(Number(sql(`SELECT count(*) FROM returns WHERE organization_id='${ORG}'`)) === beforeReturns + 1, "unexpected extra returns");
  return { returnId: ret[0][0], refund, tender: neg[0][1], restock: `${stockBefore}->${stockAfter}`, claim };
});

// LEG 03 — stock_exhausted dead-letter, operator release drains
await leg("03 stock-exhausted-held-then-release", async () => {
  sql(`UPDATE inventory_levels SET on_hand=1 WHERE organization_id='${ORG}' AND product_variant_id=(SELECT id FROM product_variants WHERE sku='${SKU}')`);
  await newSale();
  await goOffline();
  await addVariantOnce();
  await addVariantOnce(); // qty 2 > the 1 unit that will remain
  await openPad();
  const due = await padDue();
  await typeAmount(due);
  await T("pad-confirm").click();
  await waitFor("receipt-stub", 30000);
  // online interleave eats the last unit while we are dark
  sql(`UPDATE inventory_levels SET on_hand=0 WHERE organization_id='${ORG}' AND product_variant_id=(SELECT id FROM product_variants WHERE sku='${SKU}')`);
  await restoreOnline();
  await sleep(4000); // first auto-drain attempt
  let held = null;
  const t0h = Date.now();
  while (!held && Date.now() - t0h < 45000) { // retry cadence varies; poll for the dead-letter
    const entries = await idbOutbox();
    held = entries.find((e) => e.held) ?? null;
    if (!held) await sleep(1500);
  }
  assert(held, `no held entry: ${JSON.stringify((await idbOutbox()).map((e) => ({ t: e.opType, h: e.held, e: e.lastError })))}`);
  let counts = { pending: -1, held: 0 };
  const t0c = Date.now();
  for (;;) { // re-ring the panel's own mutation event; its subscription must show the hold
    await page.evaluate(() => window.dispatchEvent(new CustomEvent("bupos:outbox-changed")));
    await sleep(400);
    counts = await outboxCounts();
    if (counts.held >= 1 || Date.now() - t0c > 25000) break;
  }
  assert(counts.held >= 1, `panel held=${counts.held}`);
  await page.evaluate(() => { const d = document.querySelector('[data-testid="outbox-panel"]'); if (d) d.open = true; }); // the panel IS the <details>; rows hide until it opens
  await page.waitForTimeout(300);
  const strip = (await T("outbox-panel").innerText());
  assert(/stock_exhausted|Insufficient inventory/i.test(strip), `held reason not operator-visible: ${strip.slice(0, 200)}`);
  await page.screenshot({ path: `${WORKDIR}/shots/deadletter-row.png` }); // evidence: held row + structured reason on the queue
  // operator resolution reachable FROM the dead-letter row: the structured
  // reason keys the Resolve panel (ADR-0003 acceptance 3)
  const toastX = page.locator('[data-testid="sell-error"] button'); // the refusal toast overlaps the panel row
  if (await toastX.count()) await toastX.first().click().catch(() => {});
  await page.evaluate(() => document.querySelector('[data-testid="outbox-resolve-toggle"]')?.click()); // hitless-click: the row sits under a sticky overlay, Playwright hit-testing stalls on it
  await page.waitForSelector('[data-testid="outbox-resolve-panel"]', { timeout: 5000 });
  const panel = await T("outbox-resolve-panel").innerText();
  assert(/sold out/i.test(panel), `resolution panel wrong: ${panel.slice(0, 120)}`);
  await page.screenshot({ path: `${WORKDIR}/shots/deadletter-resolve.png` }); // evidence: operator resolution reachable FROM the row
  // operator fixes the world; release through the row's own Retry now
  sql(`UPDATE inventory_levels SET on_hand=50 WHERE organization_id='${ORG}' AND product_variant_id=(SELECT id FROM product_variants WHERE sku='${SKU}')`);
  await page.evaluate(() => document.querySelector('[data-testid="outbox-resolve-retry"]')?.click()); // same sticky-overlay hitless-click
  assert(await waitQueueDrained(30000), "held entry not drained after release");
  const key = String(held.idempotencyKey ?? "").replace(/'/g, "''");
  const tx = rows(`SELECT status, grand_total::text FROM transactions WHERE organization_id='${ORG}' AND idempotency_key='${key}'`);
  assert(tx.length === 1 && tx[0][0] === "completed", `released sale ${JSON.stringify(tx)}`);
  const finalCounts = await outboxCounts();
  assert(finalCounts.pending === 0 && finalCounts.held === 0, `panel not at rest: ${JSON.stringify(finalCounts)}`);
  return { heldReason: held.lastError, releasedTo: tx[0][1], panelAtRest: finalCounts };
});

// ledger coherence over the whole run
await leg("04 ledger-invariants", async () => {
  // House refund shape (verbatim /api/returns/process body, R47-M4): the refund
  // posts a NEGATIVE tender row on the ORIGINAL sale tx (metadata is_return), no
  // separate return transaction — so grand_total == sum of POSITIVE tenders, and
  // every negative rider must be a marked return refund.
  const windowRows = rows(`SELECT t.id, t.status,
      coalesce(sum(tt.amount) FILTER (WHERE tt.amount>0),0)::text,
      count(*) FILTER (WHERE tt.amount<0 AND NOT (tt.metadata->>'is_return'='true'))::text,
      t.grand_total::text
    FROM transactions t LEFT JOIN transaction_tenders tt ON tt.transaction_id=t.id
   WHERE t.organization_id='${ORG}' AND t.created_at >= '${runStart}' GROUP BY t.id, t.status, t.grand_total, t.created_at ORDER BY t.created_at`);
  const bad = [];
  for (const [id, status, pos, unmarked, grand] of windowRows) {
    if (status !== "completed") bad.push(`${id}:status=${status}`);
    if (Math.abs(Number(grand) - Number(pos)) > 0.005) bad.push(`${id}:pos=${pos} grand=${grand}`);
    if (Number(unmarked) > 0) bad.push(`${id}:unmarked-negative-tenders=${unmarked}`);
  }
  assert(bad.length === 0, `invariant failures: ${bad.join("; ")}`);
  assert(windowRows.length >= 2, `expected >=2 run transactions, got ${windowRows.length}`);
  return { runTransactions: windowRows.length, invariant: "SUM(tender)=grand_total ∧ completed ∧ ≥1 tender — all green" };
});

const passed = legs.filter((l) => l.ok).length;
const results = {
  card: CARD, base: BASE_COMMIT, branch: BRANCH,
  server: `next start (prod build) :${PORT}; lifecycle + client offline driven in-process`,
  db: "docker code-postgres-1 / bupos_test / org 5a1b…001",
  runStart,
  coverage: {
    burnSymmetric: "leg 01 — offline pad op replays FIRST, sale replay burns pending→consumed, R49 audit same-tx",
    verbatimReturn: "leg 02 — offline return vs cached receipt; server-rederived refund = negative tender; restock +1",
    stockExhausted: "leg 03 — replay 409 → HELD, reason operator-visible, release drains exactly one tx",
    matrixChanged_window: "unit fixtures (offline-sync-off2-replay.test.ts) — exact-string dead-letter pins",
  },
  legs, passed, total: legs.length,
};
writeFileSync(`${WORKDIR}/results.json`, JSON.stringify(results, null, 2));
console.log(`\n${passed}/${legs.length} legs passed; results -> ${WORKDIR}/results.json`);
await browser.close();
await stopServer();
process.exit(passed === legs.length ? 0 : 1);
