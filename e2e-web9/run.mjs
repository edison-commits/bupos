/**
 * WEB-9 (t_02cbceea) E2E driver — offline outbox, idempotent replay, degraded modes.
 *
 * Runs against the PROD build (`next start`, :54332) on the local sandbox DB
 * (docker code-postgres-1 / bupos_test / org 5a1b…001 ONLY — never prod).
 * The driver owns the server lifecycle; client-side outage is simulated with
 * Playwright context offline (fires real online/offline events → the same
 * listeners production uses). ADR-0002 three-cut drill:
 *   (a) cut between local-ack and server-commit → leg 03 (queued, replay once)
 *   (b) cut mid-replay                          → leg 05 (idempotent, no partial)
 *   (c) cut during normal sale — nothing queued → legs 01/06 (queue stays 0)
 *
 *   node e2e-web9/run.mjs
 */
import { createRequire } from "node:module";
import { createHmac } from "node:crypto";
import { execFileSync, spawn } from "node:child_process";
import { readFileSync, writeFileSync, openSync, appendFileSync } from "node:fs";
import path from "node:path";

const require = createRequire(path.posix.join(process.cwd(), "code/package.json"));
const { chromium } = require("playwright");

const CARD = "t_02cbceea";
const BASE_COMMIT = "45bbbd2";
const BRANCH = "web-register/web9-offline-resilience";
const ORG = "5a1b0000-0000-4000-8000-000000000001";
const SECRET = "bupos-sandbox-customer-display-secret-0123456789";
const PORT = 54332;
const BASE_URL = `http://localhost:${PORT}`;
const WORKDIR = "e2e-web9";
const SERVER_LOG = `${WORKDIR}/server.log`;
const SKU = "SBX-CLASSICCREWTEE-M";
const TILE = "classic-crew-tee";
const SLIP = "SBX-E2E-0917";

// Sandbox env for the spawned `next start` (git-ignored file, never logged).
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

// ── server lifecycle (cut legs kill/restore this) ───────────────────────────
let server = null;
function spawnServer() {
  server = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-p", String(PORT)], {
    cwd: "code",
    env: { ...process.env, ...SANDBOX_ENV },
    stdio: ["ignore", "pipe", "pipe"],
  });
  server.stdout.on("data", (d) => appendFileSync(logFd, d));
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
async function startServer() {
  spawnServer();
  await waitReady();
  serverLog("server ready");
}
async function stopServer(signal = "SIGTERM") {
  if (!server) return;
  const dead = new Promise((res) => server.once("exit", res));
  try { server.kill(signal); } catch { /* already gone */ }
  await Promise.race([dead, sleep(6000)]);
  try { server.kill("SIGKILL"); } catch { /* already gone */ }
  server = null;
  const t0 = Date.now(); // wait for the port to free (EADDRINUSE on fast restart)
  for (;;) {
    try { await fetch(BASE_URL, { redirect: "manual" }); } catch { break; }
    if (Date.now() - t0 > 15000) break;
    await sleep(250);
  }
  serverLog(`server stopped (${signal})`);
}

// ── SQL helpers (psql inside the sandbox container; org-scoped) ─────────────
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
function txByKey(key) {
  const r = rows(`SELECT t.id, t.status, t.grand_total::text, t.change_due::text,
                         count(tt.id)::text, coalesce(sum(tt.amount),0)::text
                    FROM transactions t
                    LEFT JOIN transaction_tenders tt ON tt.transaction_id=t.id
                   WHERE t.organization_id='${ORG}' AND t.idempotency_key='${key.replace(/'/g, "''")}'
                   GROUP BY t.id, t.status, t.grand_total, t.change_due`);
  return r[0] ?? null;
}
const keyInstanceCount = (key) =>
  Number(sql(`SELECT count(DISTINCT t.id) FROM transactions t WHERE t.organization_id='${ORG}' AND t.idempotency_key='${key.replace(/'/g, "''")}'`));
function tendersForTx(txId) {
  return rows(`SELECT tt.tender_type, tt.amount::text, coalesce(tt.metadata::text,'{}')
                 FROM transaction_tenders tt WHERE tt.transaction_id='${txId}'
                ORDER BY tt.created_at, tt.id`);
}

// ── result accumulation ─────────────────────────────────────────────────────
const legs = [];
let currentLeg = null;
function record(ok, details) {
  legs.push({ name: currentLeg.name, ok, details });
  console.log(`${ok ? "PASS" : "FAIL"} ${currentLeg.name} :: ${JSON.stringify(details)}`);
}
function assert(cond, msg) { if (!cond) throw new Error(msg); }
async function leg(name, fn) {
  currentLeg = { name, startedAt: new Date().toISOString() };
  try {
    const details = await fn();
    record(true, details ?? {});
    return details ?? {};
  } catch (e) {
    let vital = null;
    try { // failure-time app state: pad/error/queue — the offline story's vital signs
      vital = await page.evaluate(async () => {
        const g = (id) => document.querySelector(`[data-testid="${id}"]`)?.textContent?.trim() ?? null;
        let queue = null;
        try {
          const db = await new Promise((res, rej) => { const r = indexedDB.open("basicuniformpos"); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
          const tx = db.transaction("pendingTransactions", "readonly");
          const all = await new Promise((res) => { const q = tx.objectStore("pendingTransactions").getAll(); q.onsuccess = () => res(q.result); q.onerror = () => res([]); });
          queue = all.map((e) => ({ key: e.idempotencyKey, attempts: e.attempts, held: !!e.held }));
        } catch (er) { queue = "idb: " + String(er).slice(0, 80); }
        return { pad: !!document.querySelector('[data-testid="payment-pad"]'), receipt: !!document.querySelector('[data-testid="receipt-stub"]'), sellError: g("sell-error"), toast: g("sonner-toast") || g("notice-toaster"), queue };
      });
    } catch { /* best-effort */ }
    record(false, { error: String(e && e.message ? e.message : e && e.stack ? e.stack.split("\n")[0] : e).slice(0, 700), vital, browser: pageErrs.slice(-3) });
    try { await page.screenshot({ path: `${WORKDIR}/fail-${legs.length}.png` }); } catch { /* best-effort */ }
    return null;
  }
}

// ── browser ─────────────────────────────────────────────────────────────────
const browser = await chromium.launch({
  executablePath: `${process.env.HOME}/.cache/ms-playwright/chromium-1234/chrome-linux/chrome`,
  headless: true,
  args: ["--no-sandbox", "--disable-dev-shm-usage"],
});
const ctx = await browser.newContext({ viewport: { width: 800, height: 1280 } });
const page = await ctx.newPage();
const pageErrs = [];
page.on("pageerror", (e) => pageErrs.push(String((e && e.stack) || e).slice(0, 300)));
page.on("console", (m) => { if (m.type() === "error") pageErrs.push("console: " + m.text().slice(0, 200)); });
const consoleErrors = [];
page.on("console", (m) => { if (m.type() === "error") consoleErrors.push(m.text().slice(0, 220)); });
page.on("pageerror", (e) => consoleErrors.push(String(e).slice(0, 220)));

// Captured checkout server-action POSTs — the commit oracle (4-arg web6 shape).
const commits = [];
page.on("request", (r) => {
  if (r.method() !== "POST" || !r.headers()["next-action"]) return;
  try {
    const args = JSON.parse(r.postData() ?? "null");
    if (Array.isArray(args) && args.length === 4 && typeof args[3] === "string" && args[3].startsWith("web6:")) {
      commits.push({ key: args[3], cartId: args[0]?.id });
    }
  } catch { /* not a JSON server-action body */ }
});

// ── UI / IDB helpers ────────────────────────────────────────────────────────
const T = (id) => page.locator(`[data-testid="${id}"]`);
async function waitFor(id, timeout = 20000) {
  await page.waitForSelector(`[data-testid="${id}"]`, { timeout });
}
/** The register's network×storage truth: register-status-pill data-state ok|warn|down. */
async function waitPillState(state, timeout = 70000) {
  // "ok" = online: the sandbox storage probe legitimately reads degraded
  // (warn) in headless CI — online is the ok|warn pair; down is offline.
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
async function idbOutbox() {
  return page.evaluate(async () => {
    const open = () => new Promise((res, rej) => { const r = indexedDB.open("basicuniformpos"); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    const db = await open();
    const all = await new Promise((res, rej) => { const tx = db.transaction("pendingTransactions", "readonly"); const rq = tx.objectStore("pendingTransactions").getAll(); rq.onsuccess = () => res(rq.result); rq.onerror = () => rej(rq.error); });
    db.close();
    return all;
  });
}
async function clearOutbox() {
  await page.evaluate(async () => {
    const open = () => new Promise((res, rej) => { const r = indexedDB.open("basicuniformpos"); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    const db = await open();
    await new Promise((res, rej) => { const tx = db.transaction("pendingTransactions", "readwrite"); const rq = tx.objectStore("pendingTransactions").clear(); rq.onsuccess = () => res(true); rq.onerror = () => rej(rq.error); });
    db.close();
  });
}
async function syncNow() {
  // operator flow: the receipt backdrop (z-40, full-screen) covers the panel —
  // dismiss the receipt before reaching for the queue controls
  if (await T("receipt-stub").count()) {
    await T("receipt-new-sale").click();
    await page.waitForTimeout(400);
  }
  // the sync button lives inside the <details> body — a collapsed details
  // still resolves the locator, so gate on VISIBILITY, not count
  const btn = T("outbox-sync-now");
  if (!(await btn.isVisible().catch(() => false))) {
    await page.locator('[data-testid="outbox-panel"] summary').click();
    await page.waitForTimeout(200);
  }
  for (let i = 0; i < 40; i++) { if (await btn.isVisible().catch(() => false)) break; await sleep(250); }
  await btn.click();
  await page.waitForTimeout(1500);
}
/** Kill server + drop the context's network → the register goes loudly offline. */
async function goOffline() {
  await ctx.setOffline(true);
  await stopServer("SIGKILL");
  await waitPillState("down", 20000);
}
/** Restore network + server; the register returns online via its own listeners. */
async function restoreOnline() {
  await ctx.setOffline(false);
  await startServer();
  await waitPillState("ok", 30000);
  await page.waitForTimeout(600);
}
async function freshSelling(url = TOKEN_URL) {
  await page.goto(url, { waitUntil: "domcontentloaded" });
  await waitFor("sell-root", 30000);
  await page.waitForTimeout(700);
  if (await T("draft-restore").count()) {
    await T("draft-restore-no").click();
    await page.waitForTimeout(300);
  }
}
async function login() {
  await page.goto(TOKEN_URL, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(1000);
  await page.locator('[data-testid="clock-in-name"]', { hasText: "Casey" }).first().click();
  await page.waitForTimeout(2200);
  await page.reload({ waitUntil: "domcontentloaded" }); // session snapshot reload (WEB-4 lane fact)
  await waitFor("sell-root", 30000);
  await page.waitForTimeout(3200);
}
async function addVariant(tileSlug, sku) {
  await T(`tile-${tileSlug}`).click();
  await page.waitForSelector(`[data-testid="variant-${sku}"]`, { timeout: 10000 });
  await T(`variant-${sku}`).click();
  await page.waitForTimeout(250);
}
async function openPad() {
  await T("take-payment").click();
  await waitFor("payment-pad");
  await page.waitForTimeout(200);
}
const padDue = async () => Number((await T("pad-due").innerText()).replace(/[^0-9.]/g, ""));
async function typeAmount(amount) {
  await T("pad-clear").click();
  for (const ch of amount.toFixed(2)) await T(`pad-key-${ch === "." ? "dot" : ch}`).click();
}
async function waitReceiptQueued(timeout = 30000) {
  await waitFor("receipt-stub", timeout);
  await page.waitForTimeout(250);
  return {
    sale: (await T("receipt-sale-number").innerText()).trim(),
    total: (await T("receipt-total").innerText()).trim(),
    tenders: (await T("receipt-tender-row").allTextContents()).map((s) => s.replace(/\s+/g, " ").trim()),
    queuedMarker: await T("receipt-queued-marker").count(),
  };
}
async function newSale() {
  if (await T("payment-pad").count()) { await T("pad-back").click(); await page.waitForTimeout(300); }
  if (await T("receipt-stub").count()) await T("receipt-new-sale").click();
  await page.waitForTimeout(600);
}
async function ringOverpaySale(overpay = 0) {
  await addVariant(TILE, SKU);
  await openPad();
  const due = await padDue();
  await typeAmount(due + overpay);
  await T("pad-confirm").click();
  const receipt = await waitReceiptQueued();
  return { due, tender: due + overpay, receipt };
}
const waitQueueDrained = async (timeout = 25000) => {
  const t0 = Date.now();
  for (;;) {
    if ((await idbOutbox()).length === 0) return true;
    if (Date.now() - t0 > timeout) return false;
    await sleep(600);
  }
};

// ═══════════════════════════════════ LEGS ═══════════════════════════════════
const runStart = new Date().toISOString().replace("T", " ").slice(0, 19);
let baseline = null;   // leg 01
let queuedA = null;    // leg 02
let queuedB = null;    // leg 07
let poisonKey = null;  // leg 09

await leg("00 reset-and-seed", async () => {
  sql(`UPDATE register_sessions SET status='ended', ended_at=now() WHERE organization_id='${ORG}' AND status='active'`);
  sql(`UPDATE shifts SET status='closed', closed_at=now() WHERE organization_id='${ORG}' AND status='open'`);
  sql(`UPDATE inventory_levels SET on_hand=100 WHERE organization_id='${ORG}' AND product_variant_id IN (SELECT id FROM product_variants WHERE sku='${SKU}')`);
  const stock = sql(`SELECT i.on_hand::text FROM inventory_levels i JOIN product_variants v ON v.id=i.product_variant_id WHERE v.sku='${SKU}' AND i.organization_id='${ORG}' LIMIT 1`);
  assert(Number(stock) >= 12, `crew-tee stock too low: ${stock}`);
  await startServer();
  await login();
  await clearOutbox();
  const counts = await outboxCounts();
  assert(counts.pending === 0 && counts.held === 0, `outbox not empty after clear: ${JSON.stringify(counts)}`);
  await waitPillState("ok", 30000);
  return { stock: Number(stock), outbox: counts, runStart };
});

// LEG 01 — baseline ONLINE sale: the tender-row shape every replay must match.
await leg("01 online-baseline-sale", async () => {
  const before = Number(sql(`SELECT count(*) FROM transactions WHERE organization_id='${ORG}'`));
  const { due, receipt } = await ringOverpaySale(5);
  assert(receipt.queuedMarker === 0, "online sale must NOT carry the QUEUED marker");
  await newSale();
  assert((await outboxCounts()).pending === 0, "online sale queued something");
  const key = commits.filter((c) => c.cartId).slice(-1)[0]?.key;
  assert(key, "no web6 commit captured");
  const tx = txByKey(key);
  assert(tx, `no tx for key ${key}`);
  assert(tx[1] === "completed", `status ${tx[1]}`);
  assert(Math.abs(Number(tx[5]) - Number(tx[2])) < 0.005, `SUM(tender) ${tx[5]} != grand ${tx[2]}`);
  assert(Math.abs(Number(tx[2]) - due) < 0.005, `grand ${tx[2]} != pad due ${due}`);
  const after = Number(sql(`SELECT count(*) FROM transactions WHERE organization_id='${ORG}'`));
  assert(after === before + 1, `tx count ${before}->${after}`);
  baseline = { key, id: tx[0], grand: Number(tx[2]).toFixed(2), changeDue: tx[3] };
  return { key, txId: tx[0], grand: tx[2], changeDue: tx[3], tenderRows: tx[4], sum: tx[5], cut: "(c) online sale — nothing queued" };
});

// LEG 02 — cut (a): server killed, sale completes LOCALLY, durably queued.
await leg("02 cut-a-offline-sale-queued", async () => {
  await newSale();
  await goOffline();
  const { due, receipt } = await ringOverpaySale(5);
  // ack-only-after-durable: QUEUED marker exists because the IDB put resolved
  assert(receipt.queuedMarker === 1, "offline sale receipt missing QUEUED marker");
  const entries = await idbOutbox();
  assert(entries.length === 1, `expected exactly 1 queued entry, got ${entries.length}`);
  const entry = entries[0];
  const key = entry.idempotencyKey;
  assert(key && key.startsWith("web6:"), `entry key not web6-shaped: ${key}`);
  assert(entry.attempts === 0 && !entry.held, `fresh entry dirty: attempts=${entry.attempts} held=${entry.held}`);
  const counts = await outboxCounts();
  assert(counts.pending === 1, `panel pending ${counts.pending}`);
  queuedA = { key, due };
  return { key, attempts: entry.attempts, receiptTotal: receipt.total, panelPending: counts.pending, cut: "(a) local-ack durable, server dark" };
});

// LEG 03 — restore → AUTO-replay lands EXACTLY ONE tx; money exact; key singleton.
await leg("03 cut-a-replay-commits-once", async () => {
  const before = Number(sql(`SELECT count(*) FROM transactions WHERE organization_id='${ORG}'`));
  await restoreOnline(); // 'online' event → reconciler auto-drain (no manual sync)
  assert(await waitQueueDrained(25000), "queue not auto-drained after reconnect");
  const counts = await outboxCounts();
  assert(counts.pending === 0 && counts.held === 0, `panel still shows work: ${JSON.stringify(counts)}`);
  const tx = txByKey(queuedA.key);
  assert(tx, `replay missing for ${queuedA.key}`);
  assert(keyInstanceCount(queuedA.key) === 1, `key not singleton: ${keyInstanceCount(queuedA.key)}`);
  assert(tx[1] === "completed", `status ${tx[1]}`);
  assert(Math.abs(Number(tx[5]) - Number(tx[2])) < 0.005, `SUM(tender) ${tx[5]} != grand ${tx[2]}`);
  assert(Math.abs(Number(tx[2]) - queuedA.due) < 0.005, `grand ${tx[2]} != due ${queuedA.due}`);
  const after = Number(sql(`SELECT count(*) FROM transactions WHERE organization_id='${ORG}'`));
  assert(after === before + 1, `replay created ${before}->${after} (want +1)`);
  queuedA.txId = tx[0];
  const strip = (await T("outbox-strip").innerText()).trim();
  assert(/nothing pending|ready/i.test(strip), `strip not at rest: "${strip}"`);
  return { key: queuedA.key, txId: tx[0], grand: tx[2], sum: tx[5], status: tx[1], instances: 1, autoDrain: true, strip, cut: "(a) replay lands ONE tx" };
});

// LEG 04 — ledger coherence: replayed tender rows == online-sale rows.
await leg("04 replay-shape-parity", async () => {
  const online = tendersForTx(baseline.id);
  const replayed = tendersForTx(queuedA.txId);
  assert(online.length === replayed.length, `tender row count differs: ${online.length} vs ${replayed.length}`);
  for (let i = 0; i < online.length; i++) {
    const [oType, oAmt, oMeta] = online[i];
    const [rType, rAmt, rMeta] = replayed[i];
    assert(oType === rType, `row ${i} type ${oType}!=${rType}`);
    assert(Math.abs(Number(oAmt) - Number(rAmt)) < 0.005, `row ${i} amount ${oAmt}!=${rAmt}`);
    const oKeys = Object.keys(JSON.parse(oMeta)).sort().join(",");
    const rKeys = Object.keys(JSON.parse(rMeta)).sort().join(",");
    assert(oKeys === rKeys, `row ${i} metadata keys [${oKeys}] != [${rKeys}]`);
    const oChange = JSON.parse(oMeta).change_due;
    const rChange = JSON.parse(rMeta).change_due;
    if (oChange !== undefined) assert(String(oChange) === String(rChange), `change_due ${oChange}!=${rChange}`);
  }
  return { rows: online.length, parity: "type+amount+metadata-keys identical; change_due equal", onlineTx: baseline.id, replayedTx: queuedA.txId };
});

// LEG 05 — cut (b): kill the server MID-REPLAY; converge idempotent, no partial.
await leg("05 cut-b-mid-replay-idempotent", async () => {
  await newSale();
  await goOffline();
  const { due } = await ringOverpaySale(7);
  const entries = await idbOutbox();
  assert(entries.length === 1, `setup: want 1 queued, got ${entries.length}`);
  const key = entries[0].idempotencyKey;
  const before = Number(sql(`SELECT count(*) FROM transactions WHERE organization_id='${ORG}'`));
  // bring the server up, fire the reconcile, kill it while the commit is in flight
  ctx.setOffline(false);
  await startServer();
  await waitPillState("ok", 30000);
  if (await T("receipt-stub").count()) { await T("receipt-new-sale").click(); await page.waitForTimeout(400); }
  if (!(await T("outbox-sync-now").isVisible().catch(() => false))) await page.locator('[data-testid="outbox-panel"] summary').click();
  await T("outbox-sync-now").click();
  await sleep(350); // commit fetch likely in flight
  await stopServer("SIGKILL");
  await sleep(800);
  // finish the race either way — the outcome must converge
  await startServer();
  await page.waitForTimeout(1500);
  if (!(await waitQueueDrained(20000))) await syncNow();
  assert(await waitQueueDrained(5000), "queue not drained after mid-replay convergence");
  assert(keyInstanceCount(key) === 1, `mid-replay cut produced ${keyInstanceCount(key)} txs`);
  const tx = txByKey(key);
  assert(tx, `no tx after mid-replay cut`);
  assert(tx[1] === "completed", `status ${tx[1]}`);
  assert(Math.abs(Number(tx[5]) - Number(tx[2])) < 0.005, `partial money: SUM ${tx[5]} != grand ${tx[2]}`);
  assert(Math.abs(Number(tx[2]) - due) < 0.005, `grand ${tx[2]} != due ${due}`);
  assert(Number(tx[4]) >= 1, "no tender rows (partial commit?)");
  const after = Number(sql(`SELECT count(*) FROM transactions WHERE organization_id='${ORG}'`));
  await newSale();
  return { key, txId: tx[0], tenderRows: Number(tx[4]), txDelta: after - before, grand: tx[2], instances: 1, cut: "(b) kill mid-replay → idempotent, no partial, no dup" };
});

// LEG 06 — cut (c) counter-case: a NORMAL online sale queues nothing.
await leg("06 online-sale-queues-nothing", async () => {
  await newSale(); // leg05's queued-sale receipt is up — dismiss before selling
  const before = (await idbOutbox()).length;
  const { receipt } = await ringOverpaySale(0);
  assert(receipt.queuedMarker === 0, "online sale shows QUEUED marker");
  await newSale();
  const after = (await idbOutbox()).length;
  assert(after === before, `queue grew on online sale: ${before}->${after}`);
  const counts = await outboxCounts();
  assert(counts.pending === 0 && counts.held === 0, `panel dirty: ${JSON.stringify(counts)}`);
  return { queue: after, receiptTotal: receipt.total, cut: "(c) normal sale → nothing queued" };
});

// LEG 07 — offline CARD tender: slip-first gate in the live payment pad.
await leg("07 offline-card-slip-gate", async () => {
  await newSale();
  await goOffline();
  await addVariant(TILE, SKU);
  await openPad();
  const due = await padDue();
  await T("pad-credit-btn").click();
  await page.waitForTimeout(200);
  assert(await T("offline-card-notice").count() === 1, "offline card notice missing (slip-first rule not surfaced)");
  const notice = await T("offline-card-notice").innerText();
  assert(/SLIP/i.test(notice), "notice does not state the slip rule");
  await typeAmount(due);
    await T("pad-record-credit").click();
  await page.waitForTimeout(300);
  const err = await T("pad-error").innerText();
  assert(/slip/i.test(err), `no slip refusal in pad error: "${err}"`);
  await T("pad-slip-ref").click();
  await page.keyboard.type(SLIP);
  await T("pad-record-credit").click();
  await page.waitForTimeout(300);
  await T("pad-confirm").click();
  const receipt = await waitReceiptQueued();
  assert(receipt.queuedMarker === 1, "offline card sale not queued");
  const entry = (await idbOutbox()).slice(-1)[0];
  assert(entry, "no queued entry after card sale");
  const cardMeta = (entry.tenders ?? []).filter((t) => t.type === "card").map((t) => t.metadata?.terminal_ref);
  assert(cardMeta.includes(SLIP), `slip ref not on queued card tender: ${JSON.stringify(cardMeta)}`);
  queuedB = { key: entry.idempotencyKey, due, slip: SLIP };
  return { key: queuedB.key, slip: SLIP, due, refusal: err.slice(0, 60), receiptTotal: receipt.total };
});

// LEG 08 — card replay: the slip reference survives into the books.
await leg("08 card-replay-terminal-ref", async () => {
  const before = Number(sql(`SELECT count(*) FROM transactions WHERE organization_id='${ORG}'`));
  await newSale();
  await restoreOnline();
  assert(await waitQueueDrained(25000), "card sale not auto-replayed");
  const tx = txByKey(queuedB.key);
  assert(tx, `no tx for card replay ${queuedB.key}`);
  assert(keyInstanceCount(queuedB.key) === 1, "card replay key not singleton");
  const tenderRows = tendersForTx(tx[0]);
  const cardRow = tenderRows.find((r) => r[0] === "card");
  assert(cardRow, `no card tender row: ${JSON.stringify(tenderRows)}`);
  const meta = JSON.parse(cardRow[2]);
    assert(String(meta.terminal_ref ?? "") === SLIP, `terminal_ref ${meta.terminal_ref} != ${SLIP}`);
  const after = Number(sql(`SELECT count(*) FROM transactions WHERE organization_id='${ORG}'`));
  assert(after === before + 1, `card replay tx delta ${before}->${after}`);
  return { key: queuedB.key, txId: tx[0], terminal_ref: meta.terminal_ref, tenderRow: `${cardRow[0]} ${cardRow[1]}` };
});

// LEG 09 — poison letter: 3 failed replays ⇒ held + visible; release drains once.
await leg("09 poison-hold-then-drain", async () => {
  await newSale();
  await goOffline();
  const { due } = await ringOverpaySale(3);
  let entries = await idbOutbox();
  assert(entries.length === 1, `poison setup: want 1 queued, got ${entries.length}`);
  poisonKey = entries[0].idempotencyKey;
  const before = Number(sql(`SELECT count(*) FROM transactions WHERE organization_id='${ORG}'`));
  for (let i = 1; i <= 3; i++) {
    await syncNow(); // server down → network-shaped failure; attempts++
    entries = await idbOutbox();
    const e = entries.find((x) => x.idempotencyKey === poisonKey);
    assert(e, "entry vanished while failing");
    if (i < 3) assert(!e.held && e.attempts === i, `attempt ${i}: attempts=${e.attempts} held=${e.held}`);
  }
  const heldEntry = entries.find((x) => x.idempotencyKey === poisonKey);
  assert(heldEntry.held === true && heldEntry.attempts >= 3, `not held after 3 failures: attempts=${heldEntry.attempts} held=${heldEntry.held}`);
  let counts = await outboxCounts();
  assert(counts.held === 1, `panel held=${counts.held}`);
  assert(await T("outbox-held-badge").count() === 1, "HELD badge not visible");
  assert(await T("outbox-entry-error").count() >= 1, "held entry error not shown");
  // operator fixes the world; release = any forced reconcile (button or reconnect)
  await restoreOnline();
  await syncNow(); // explicit release, includeHeld=true
  await page.waitForTimeout(500);
  assert(await waitQueueDrained(20000), "held entry not drained");
  const tx = txByKey(poisonKey);
  assert(tx, `no tx after poison drain`);
  assert(keyInstanceCount(poisonKey) === 1, "poison drain produced duplicates");
  assert(tx[1] === "completed", `status ${tx[1]}`);
  assert(Math.abs(Number(tx[5]) - Number(tx[2])) < 0.005, `drain money: ${tx[5]} != ${tx[2]}`);
  assert(Math.abs(Number(tx[2]) - due) < 0.005, `drain grand ${tx[2]} != due ${due}`);
  const after = Number(sql(`SELECT count(*) FROM transactions WHERE organization_id='${ORG}'`));
  assert(after === before + 1, `poison drain tx delta ${before}->${after}`);
  counts = await outboxCounts();
  assert(counts.held === 0, `held flag stuck after drain: ${JSON.stringify(counts)}`);
  await newSale();
  return { key: poisonKey, attemptsToHold: 3, heldBadgeWhileHeld: true, drainTx: tx[0], delta: after - before, dupInstances: 1, heldAfterDrain: counts.held };
});

// LEG 10 — storage-degraded AND offline: the queue is refused, loudly, honestly.
await leg("10 storage-degraded-refused", async () => {
  await freshSelling(`${TOKEN_URL}&probe_force=1`); // WEB-4 probe forced unavailable (server still up)
  await waitPillState("warn", 20000); // online + degraded storage
  await goOffline();
  await addVariant(TILE, SKU);
  await openPad();
  const due = await padDue();
  await typeAmount(due);
  await T("pad-confirm").click();
  await page.waitForTimeout(800);
  const refusal = await T("sell-error").innerText().catch(() => "");
  assert(/not queued/i.test(refusal), `no honest queue refusal, got: "${refusal}"`);
  assert(/degraded/i.test(refusal), `refusal does not name degraded storage: "${refusal}"`);
  assert((await T("receipt-stub").count()) === 0, "refused sale produced a receipt (false promise)");
  const entries = await idbOutbox();
  assert(entries.length === 0, `degraded queue not empty: ${entries.length}`);
  const counts = await outboxCounts();
  assert(counts.pending === 0, `panel claims pending work under degraded storage: ${JSON.stringify(counts)}`);
  return { refusal: refusal.slice(0, 140), queue: 0, receiptShown: false, padStillUp: (await T("payment-pad").count()) > 0, due };
});

// LEG 11 — final hygiene: money invariant over every tx this run; queue at rest.
await leg("11 final-hygiene-money-invariant", async () => {
  const counts = await outboxCounts();
  assert(counts.pending === 0 && counts.held === 0, `queue dirty at close: ${JSON.stringify(counts)}`);
  const strip = (await T("outbox-strip").innerText()).trim();
  const windowRows = rows(`
    SELECT t.id, t.status, t.grand_total::text, count(tt.id)::text, coalesce(sum(tt.amount),0)::text
      FROM transactions t LEFT JOIN transaction_tenders tt ON tt.transaction_id=t.id
     WHERE t.organization_id='${ORG}' AND t.created_at >= '${runStart}'
     GROUP BY t.id, t.status, t.grand_total, t.created_at
     ORDER BY t.created_at`);
  const bad = [];
  for (const [id, status, grand, n, sum] of windowRows) {
    if (status !== "completed") bad.push(`${id}:status=${status}`);
    if (Number(n) < 1) bad.push(`${id}:no-tenders`);
    if (Math.abs(Number(grand) - Number(sum)) > 0.005) bad.push(`${id}:sum=${sum} grand=${grand}`);
  }
  assert(bad.length === 0, `invariant failures: ${bad.join("; ")}`);
  const foreign = Number(sql(`SELECT count(*) FROM transactions WHERE organization_id<>'${ORG}' AND created_at >= '${runStart}'`));
  assert(foreign === 0, `org scope leak: ${foreign}`);
  const replayedOrOnline = windowRows.length;
  assert(replayedOrOnline >= 6, `expected ≥6 run transactions (baseline,a,b,c-card,poison), got ${replayedOrOnline}`);
  return { strip, runTransactions: replayedOrOnline, invariant: "SUM(tender)=grand_total ∧ completed ∧ ≥1 tender — all green", foreignRows: foreign, consoleErrors: consoleErrors.length };
});

// LEG 12 — UX-1 P2.1 undo flow (card t_34560e00): remove-then-undo restores
// the EXACT line (qty), the strip replaces on re-remove, and payment clears it.
await leg("12 ux1-undo-flow", async () => {
  await newSale();
  // a stale sell-error toast (legs 10/11 leave one) sits bottom-center and
  // intercepts the row-kebab tap -- dismiss it before the line surgery.
  const toastX = page.locator('[data-testid="sell-error"] button');
  if ((await toastX.count()) > 0) {
    await toastX.first().click();
    await page.waitForTimeout(300);
  }
  // legs may leave lines in the autosaved draft — clear to a bare cart first
  // (select row -> Remove; the undo strip is irrelevant here) so the qty
  // math below is exact.
  // LAY-2 (t_24e2933a): line removal lives in the row kebab -- same handler,
  // one tap deeper. Kebab-open on the last row, then Remove from its menu.
  const kebabRemove = async () => {
    await page.locator('[data-testid="line-kebab"]').last().click();
    await page.waitForTimeout(200);
    await T("remove-line").click();
    await page.waitForTimeout(350);
  };
  for (let guard = 0; (await T("cart-row").count()) > 0 && guard < 12; guard++) {
    await kebabRemove();
  }
  await addVariant(TILE, SKU);
  await page.locator('[data-testid="row-sku"]').last().click(); // explicit selection (neutral cell)
  await page.waitForTimeout(200);
  // qty 1 -> 3
  const plus = page.locator('[aria-label="Increase quantity"]').first();
  await plus.click(); await page.waitForTimeout(150);
  await plus.click(); await page.waitForTimeout(250);
  const qtyOf = async () => (await T("qty-value").first().innerText()).trim();
  if ((await qtyOf()) !== "3") throw new Error(`qty setup failed: ${await qtyOf()}`);

  // remove -> undo strip names qty+product; line gone
  await kebabRemove();
  // the hygiene loop leaves a live strip; wait for the TEXT to swap, not the
  // strip to exist (a stale strip is already visible => instant resolve race)
  try {
    await page.waitForFunction(
      () => document.querySelector('[data-testid="undo-strip"]')?.textContent?.includes("Removed 3"),
      undefined, { timeout: 5000 },
    );
  } catch {
    const dbg = {
      rows: await T("cart-row").count(),
      strip: await T("undo-strip").count(),
      stripText: (await T("undo-strip").innerText().catch(() => "none")).replace(/\s+/g, " "),
      selected: await T("cart-row").last().getAttribute("data-selected").catch(() => "norow"),
    };
    throw new Error(`strip-3 wait failed: ${JSON.stringify(dbg)}`);
  }
  const strip1 = (await T("undo-strip").innerText()).replace(/\s+/g, " ").trim();
  if (!/Removed 3 .*/.test(strip1)) throw new Error(`strip copy wrong: ${strip1}`);
  const rowsAfterRemove = await T("cart-row").count();
  if (rowsAfterRemove !== 0) throw new Error(`row not removed: ${rowsAfterRemove}`);

  // undo -> exact restore (same line, qty 3), strip gone
  await T("undo-btn").click();
  await page.waitForTimeout(400);
  if ((await T("cart-row").count()) !== 1) throw new Error("undo did not restore the line");
  if ((await qtyOf()) !== "3") throw new Error(`undo restore lost qty: ${await qtyOf()}`);
  if (await T("undo-strip").count()) throw new Error("strip lingered after undo");

  // rapid remove-undo-remove: the strip REPLACES, never doubles
  await kebabRemove();
  await page.waitForSelector('[data-testid="undo-strip"]', { timeout: 5000 });
  await T("undo-btn").click();
  await page.waitForTimeout(300);
  await kebabRemove();
  await page.waitForSelector('[data-testid="undo-strip"]', { timeout: 5000 });
  if ((await T("undo-strip").count()) !== 1) throw new Error("strip not singular after rapid cycle");
  if ((await T("cart-row").count()) !== 0) throw new Error("line back after final remove?");

  // undo again to leave a clean cart, then payment kills a live strip
  await T("undo-btn").click();
  await page.waitForTimeout(300);
  await kebabRemove();
  await page.waitForSelector('[data-testid="undo-strip"]', { timeout: 5000 });
  // the cart is empty after that remove — TAKE PAYMENT needs a line; a fresh
  // add leaves the strip live (adds don't touch it), which is the state the
  // payment-clears assertion wants.
  await addVariant(TILE, SKU);
  await page.waitForTimeout(300);
  if (!(await T("undo-strip").count())) throw new Error("strip died across re-add?");
  await openPad();
  if (await T("undo-strip").count()) throw new Error("undo strip survived into payment");
  await T("pad-back").click();
  await page.waitForTimeout(300);
  // leave exactly one line (clean state for any later leg / reruns)
  const rowsEnd = await T("cart-row").count();
  return { strip1, rowsAfterRemove, restoredQty: 3, rowsEnd };
});

// LEG 13 -- LAY-2 density budget (t_24e2933a): the empty register shows the
// sell loop, not prose. Census = topmost visible label/hint/text-block nodes
// on the empty-cart register; card budget <=15 (guards regressions).
await leg("13 lay2-density-budget", async () => {
  await newSale();
  await page.waitForTimeout(600);
  const census = await page.evaluate(() => {
    const SEL = ".bp-label, .bp-scanhint, .bp-scannotfound, .bp-tenderhint, .bp-stocknotice, .bp-noproducts, .bp-empty, .bp-rate, .bp-undoset__label, .bp-draftnote, .bp-carthead, .bp-landing__panel-sub, .bp-landing__panel-title";
    return Array.from(document.querySelectorAll(SEL)).filter((el) => {
      const cs = getComputedStyle(el);
      if (cs.display === "none" || cs.visibility === "hidden") return false;
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) return false;
      return !(el.parentElement && el.parentElement.closest(SEL)); // topmost only
    }).map((el) => (el.className || el.tagName).toString().slice(0, 40));
  });
  assert(census.length <= 15, `density budget blown: ${census.length} > 15 :: ${JSON.stringify(census)}`);
  return { census: census.length, blocks: census };
});

// ── close out ───────────────────────────────────────────────────────────────
const passed = legs.filter((l) => l.ok).length;
const results = {
  card: CARD,
  base: BASE_COMMIT,
  branch: BRANCH,
  server: "next start (prod build) :54332; lifecycle + client offline driven in-process",
  db: "docker code-postgres-1 / bupos_test / org 5a1b…001",
  runStart,
  cutWindow: {
    a: "legs 02+03 — kill after local-ack; reconnect auto-replay lands ONE tx; key singleton; SUM=grand; panel returns to rest",
    b: "leg 05 — kill mid-replay; converge to exactly one completed tx; no partial tender rows; no duplicate",
    c: "legs 01+06 — normal online sales queue nothing (panel pending stays 0)",
  },
  poison: "leg 09 — 3 network-shaped failures ⇒ attempts=3 ∧ held=true; HELD badge + entry error operator-visible; release drains to exactly ONE completed tx (dup instances=1)",
  degraded: "leg 10 — storage-degraded + offline ⇒ commit refused loudly (sell-error names degraded storage, no receipt, queue stays empty)",
    density: "leg 13 -- LAY-2 census of visible label/hint/text blocks on the empty register <=15",
    undo: "leg 12 — UX-1 remove-then-undo: strip names qty+product; undo restores the EXACT line (qty 3); rapid cycles keep one strip; payment clears it",
  legs,
  passed,
  total: legs.length,
  consoleErrors,
};
writeFileSync(`${WORKDIR}/results.json`, JSON.stringify(results, null, 2));
console.log(`\n${passed}/${legs.length} legs passed; results -> ${WORKDIR}/results.json`);
await browser.close();
await stopServer();
process.exit(passed === legs.length ? 0 : 1);
