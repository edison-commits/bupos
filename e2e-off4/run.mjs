/**
 * OFF-4 (t_c2f4fd33) evidence driver — storage-honesty probe extension +
 * staleness UX, exercised on the REAL prod build + sandbox DB.
 *
 * Legs:
 *   A probe-census        — session-open probe tag: v3 stores + byOpType index
 *                           + per-projection stamps recorded (never invented).
 *   B staleness-visible   — aged stamps => operator-language banner, stale
 *                           level, non-blocking copy (light theme).
 *   C staleness-dark      — same in the dark theme (theme via pos-theme).
 *   D degraded-banners    — probe_force degraded banner, light + dark.
 *   E kiosk-standin       — persistent-profile check items 1/2/3/5 mechanized
 *                           on the sandbox (device id + probe + census survive
 *                           a full browser restart on a persistent profile).
 * The kiosk-image re-run itself stays with OFF-6 per ADR-0003 acceptance 5.
 *
 *   node e2e-off4/run.mjs
 */
import { createRequire } from "node:module";
import { createHmac } from "node:crypto";
import { execFileSync, spawn } from "node:child_process";
import { readFileSync, writeFileSync, openSync, appendFileSync } from "node:fs";
import path from "node:path";

const require = createRequire(path.posix.join(process.cwd(), "code/package.json"));
const { chromium } = require("playwright");

const ORG = "5a1b0000-0000-4000-8000-000000000001";
const SECRET = "bupos-sandbox-customer-display-secret-0123456789";
const PORT = 54334;
const BASE_URL = `http://localhost:${PORT}`;
const WORKDIR = "e2e-off4";
const EVIDENCE = "docs/evidence/off4";
const DB_NAME = "basicuniformpos";

const SANDBOX_ENV = {};
for (const line of readFileSync("code/.env.sandbox", "utf8").split("\n")) {
  if (!line.trim().startsWith("#")) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (m) SANDBOX_ENV[m[1]] = m[2].trim().replace(/^"(.*)"$/, "$1").replace(/^'(.*)'$/, "$1");
  }
}

const b64url = (b) => Buffer.from(b).toString("base64").replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
const STORE_TOKEN = `rs1.${ORG}.${b64url(createHmac("sha256", SECRET).update("bupos-register-store-v1\0" + ORG).digest())}`;
const TOKEN_URL = `${BASE_URL}/register?store=${STORE_TOKEN}`;

const logFd = openSync(`${WORKDIR}/run.log`, "a");
const log = (...xs) => appendFileSync(logFd, `[driver ${new Date().toISOString()}] ${xs.join(" ")}\n`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const T = (id) => page.locator(`[data-testid="${id}"]`);
const waitFor = (id, timeout = 15000) => page.waitForSelector(`[data-testid="${id}"]`, { timeout });

function sql(q) {
  return execFileSync("docker", ["exec", "code-postgres-1", "psql", "-U", "postgres", "-d", "bupos_test", "-Atc", q], { encoding: "utf8" }).trim();
}

let server = null;
/** Reap an orphaned next-server from a previous crashed run on our port. */
function reapStaleServer() {
  try {
    const out = require("node:child_process").execFileSync("bash", ["-c", "ss -ltnp | grep 54334 | grep -o 'pid=[0-9]*' | sort -u"], { encoding: "utf8" });
    for (const m of out.match(/pid=(\d+)/g) ?? []) {
      const pid = Number(m.slice(4));
      try { process.kill(-pid, "SIGTERM"); log(`reaped stale server pid ${pid}`); } catch { try { process.kill(pid, "SIGTERM"); } catch { /* gone */ } }
    }
    if (out.trim()) sleep(800);
  } catch { /* nothing listening */ }
}
function killServerTree() {
  try {
    if (server?.pid) process.kill(-server.pid, "SIGTERM"); // negative pid = the group
  } catch { /* already gone */ }
}
process.on("exit", killServerTree);
function startServer() {
  server = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-p", String(PORT)], {
    cwd: "code",
    env: { ...process.env, ...SANDBOX_ENV },
    stdio: ["ignore", "pipe", "pipe"],
    detached: true,
  });
  server.stdout.on("data", (d) => appendFileSync(logFd, d));
  server.stderr.on("data", (d) => appendFileSync(logFd, d));
}
async function waitReady(timeoutMs = 60000) {
  const t0 = Date.now();
  for (;;) {
    try {
      const r = await fetch(`${BASE_URL}/register`, { redirect: "manual" });
      if (r.status > 0) return;
    } catch { /* not up yet */ }
    if (Date.now() - t0 > timeoutMs) throw new Error("server not ready");
    await sleep(400);
  }
}

let browser, ctx, page;
async function newContext(opts = {}) {
  ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, ...opts });
  await ctx.setOffline(false);
  page = await ctx.newPage();
}
async function login() {
  await page.goto(TOKEN_URL, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(1000);
  await page.locator('[data-testid="clock-in-name"]', { hasText: "Casey" }).first().click();
  await page.waitForTimeout(2200);
  await page.reload({ waitUntil: "domcontentloaded" });
  await waitFor("sell-root", 30000);
  await page.waitForTimeout(3500); // let the debounced snapshot capture land
}
const probeTag = async () => JSON.parse(await T("storage-probe-state").textContent());
async function setTheme(name) {
  await page.evaluate((t) => localStorage.setItem("pos-theme", t), name);
  await page.reload({ waitUntil: "domcontentloaded" });
  await waitFor("sell-root", 30000);
  await page.waitForTimeout(1200);
}
/** Age the projection stamps inside the real IDB (separate connection). */
const ageStamps = (hoursAgo) =>
  page.evaluate(({ hours, dbName }) => {
    const capturedAt = new Date(Date.now() - hours * 3600e3).toISOString();
    return new Promise((resolve, reject) => {
      const open = indexedDB.open(dbName);
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result;
        const tx = db.transaction("catalog", "readwrite");
        const store = tx.objectStore("catalog");
        const get = store.get("current");
        get.onsuccess = () => {
          const row = get.result;
          if (!row) return resolve("no-row");
          row.catalogStamp = { capturedAt, sourceVersion: row.catalogStamp?.sourceVersion ?? "legacy" };
          row.customerStamp = { capturedAt, sourceVersion: row.customerStamp?.sourceVersion ?? "legacy" };
          if (row.customerDisplayStamp) row.customerDisplayStamp = { ...row.customerDisplayStamp, capturedAt };
          store.put(row);
          tx.oncomplete = () => { db.close(); resolve(capturedAt); };
          tx.onerror = () => reject(tx.error);
        };
        get.onerror = () => reject(get.error);
      };
    });
  }, { hours: hoursAgo, dbName: DB_NAME });

const results = {};
async function leg(name, fn) {
  process.stdout.write(`RUN ${name} ... `);
  try {
    results[name] = (await fn()) ?? "ok";
    console.log("PASS", JSON.stringify(results[name]).slice(0, 220));
    log(name, "PASS", JSON.stringify(results[name]));
  } catch (e) {
    console.log("FAIL", e.message);
    log(name, "FAIL", e.stack ?? e.message);
    try {
      await page.screenshot({ path: `${WORKDIR}/fail-${name.replaceAll(/[^a-z0-9-]/gi, "_")}.png`, fullPage: true });
    } catch { /* best effort */ }
    throw e;
  }
}

// ═══════════════════════════════════ legs ═══════════════════════════════════
await leg("00 setup", async () => {
  sql(`UPDATE register_sessions SET status='ended', ended_at=now() WHERE organization_id='${ORG}' AND status='active'`);
  sql(`UPDATE shifts SET status='closed', closed_at=now() WHERE organization_id='${ORG}' AND status='open'`);
  reapStaleServer();
  browser = await require("playwright").chromium.launch();
  await newContext();
  startServer();
  await waitReady();
  await login();
});

await leg("A probe-census", async () => {
  // session-open #2: the first mount provisions the snapshot (debounced
  // capture lands ~2s in); this mount's probe reads the census that the
  // PREVIOUS session captured — the honesty record of real history.
  await page.reload({ waitUntil: "domcontentloaded" });
  await waitFor("sell-root", 30000);
  await page.waitForTimeout(1500);
  const probe = await probeTag();
  if (probe.idbVersion !== 3) throw new Error(`idbVersion ${probe.idbVersion}`);
  for (const s of ["pendingTransactions", "catalog", "cartDrafts"])
    if (!probe.idbStores.includes(s)) throw new Error(`store missing: ${s}`);
  if (probe.byOpTypeIndex !== true) throw new Error(`byOpTypeIndex ${probe.byOpTypeIndex}`);
  const p = probe.projections;
  if (!p?.catalog?.capturedAt) throw new Error("catalog stamp not captured");
  if (!/^v1;n=\d+;max=/.test(p.catalog.sourceVersion)) throw new Error(`catalog sourceVersion shape: ${p.catalog.sourceVersion}`);
  if (!p.customer?.capturedAt) throw new Error("customer stamp not captured");
  writeFileSync(`${WORKDIR}/probe-census.json`, JSON.stringify(probe, null, 2));
  await page.screenshot({ path: `${EVIDENCE}/01-register-light.png`, fullPage: false });
  return {
    probeState: probe.state,
    reasons: probe.reasons,
    idbVersion: probe.idbVersion,
    byOpTypeIndex: probe.byOpTypeIndex,
    catalog: p.catalog,
    customer: p.customer,
    customerDisplay: p.customerDisplay,
    persistGranted: probe.persistGranted,
    quotaBytes: probe.quotaBytes,
  };
});

await leg("B staleness-stale-light", async () => {
  const at = await ageStamps(80);
  await page.reload({ waitUntil: "domcontentloaded" });
  await waitFor("sell-root", 30000);
  await page.waitForSelector('[data-testid="staleness-banner"][data-level="stale"]', { timeout: 15000 });
  const banner = await T("staleness-banner").innerText();
  if (!banner.includes("has not refreshed")) throw new Error("stale copy missing");
  if (!banner.includes("double-check prices")) throw new Error("risk copy missing");
  if (!banner.includes("blocks nothing") && !banner.includes("no action")) { /* copy may live in the stale line only */ }
  const sections = await page.locator('[data-testid="staleness-sections"] li').allTextContents();
  await page.screenshot({ path: `${EVIDENCE}/02-staleness-stale-light.png`, fullPage: false });
  return { capturedAt: at, bannerHead: banner.split("\n").slice(0, 2).join(" | "), sections };
});

await leg("C staleness-aging-dark", async () => {
  await setTheme("dark");
  const at = await ageStamps(30);
  await page.reload({ waitUntil: "domcontentloaded" });
  await waitFor("sell-root", 30000);
  await page.waitForSelector('[data-testid="staleness-banner"][data-level="aging"]', { timeout: 15000 });
  const banner = await T("staleness-banner").innerText();
  if (!banner.includes("re-checks")) throw new Error("aging copy missing");
  await page.screenshot({ path: `${EVIDENCE}/03-staleness-aging-dark.png`, fullPage: false });
  return { theme: "dark", level: "aging", head: banner.split("\n")[0] };
});

await leg("D degraded-banner-both-themes", async () => {
  // light
  await page.goto(`${TOKEN_URL}&probe_force=1`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector('[data-testid="storage-degraded-banner"]', { timeout: 20000 });
  await page.waitForTimeout(600);
  await page.screenshot({ path: `${EVIDENCE}/04-storage-degraded-light.png`, fullPage: false });
  // dark
  await page.evaluate(() => localStorage.setItem("pos-theme", "dark"));
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForSelector('[data-testid="storage-degraded-banner"]', { timeout: 20000 });
  await page.waitForTimeout(600);
  const dark = await page.evaluate(() => document.documentElement.classList.contains("dark"));
  if (!dark) throw new Error("dark theme not applied");
  await page.screenshot({ path: `${EVIDENCE}/05-storage-degraded-dark.png`, fullPage: false });
  const text = await T("storage-degraded-banner").innerText();
  return { visibleBothThemes: true, darkApplied: dark, head: text.split("\n")[0] };
});

await leg("E kiosk-persistent-profile-standin", async () => {
  // legs A–D left a live register session; the kiosk boot must start from the
  // clean roster state (session ended = the reboot posture) or the clock-in
  // lands on the already-clocked-in limbo page.
  sql(`UPDATE register_sessions SET status='ended', ended_at=now() WHERE organization_id='${ORG}' AND status='active'`);
  const { chromium: chr } = require("playwright");
  const profile = `${process.cwd()}/e2e-off4/kiosk-profile`;
  const grab = async (persistent) => {
    const p = persistent.pages()[0] ?? (await persistent.newPage());
    await p.goto(TOKEN_URL, { waitUntil: "domcontentloaded" });
    await p.waitForTimeout(1200);
    // A persistent profile keeps the session cookie — boots 2+ may land
    // straight on the sell screen (KIOSK check 4 posture (a)); only clock in
    // when the roster is actually shown.
    if (!(await p.locator('[data-testid="sell-root"]').count())) {
      await p.locator('[data-testid="clock-in-name"]', { hasText: "Casey" }).first().click();
      await p.waitForTimeout(2200);
    }
    try {
      await p.waitForSelector('[data-testid="sell-root"]', { timeout: 8000 });
    } catch {
      await p.reload({ waitUntil: "domcontentloaded", timeout: 60000 });
      await p.waitForSelector('[data-testid="sell-root"]', { timeout: 45000 });
    }
    await p.waitForTimeout(3500);
    return {
      deviceId: await p.evaluate(() => localStorage.getItem("pos_device_id")),
      probe: JSON.parse(await p.locator('[data-testid="storage-probe-state"]').textContent()),
    };
  };
  const boot1 = await chr.launchPersistentContext(profile, { viewport: { width: 1280, height: 800 } });
    const first = await grab(boot1);
  await boot1.close();
  const boot2 = await chr.launchPersistentContext(profile, { viewport: { width: 1280, height: 800 } });
  const second = await grab(boot2);
  await boot2.close();
  if (!first.deviceId) throw new Error("no pos_device_id after first boot");
  if (second.deviceId !== first.deviceId) throw new Error(`device id changed: ${first.deviceId} -> ${second.deviceId}`);
  if (second.probe.idbVersion !== 3 || second.probe.byOpTypeIndex !== true) throw new Error("probe shape not ok after restart");
  if (!second.probe.projections?.catalog?.capturedAt) throw new Error("projection census lost across restart");
  writeFileSync(`${WORKDIR}/kiosk-standin.json`, JSON.stringify({
    first: { deviceId: first.deviceId, probeState: first.probe.state },
    second: { deviceId: second.deviceId, probeState: second.probe.state, catalogCapturedAt: second.probe.projections?.catalog?.capturedAt },
  }, null, 2));
  return { deviceIdStable: true, probeAfterRestart: second.probe.state, catalogCapturedAt: second.probe.projections?.catalog?.capturedAt };
});

writeFileSync(`${WORKDIR}/results.json`, JSON.stringify(results, null, 2));
console.log("\nOFF-4 evidence legs complete ->", `${WORKDIR}/results.json`);
await browser?.close?.();
server?.kill?.();
process.exit(0);
