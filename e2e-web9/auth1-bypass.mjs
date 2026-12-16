/**
 * AUTH-1 (card t_8f264894) - BP_AUTH_BYPASS=ON e2e leg.
 * A. manager/owner tap-in WITHOUT pin reaches the register (pin keypad skipped)
 * B. approval modal passes with EMPTY pin; audit row records the session user
 * C. admin email-only login (empty password) lands /admin
 * Run: node e2e-web9/auth1-bypass.mjs  (repo root; needs code/.env.sandbox,
 * docker code-postgres-1, prior `npx next build` in code/)
 */
import { createRequire } from "node:module";
import { createHmac } from "node:crypto";
import { execFileSync, spawn } from "node:child_process";
import { readFileSync, writeFileSync, openSync, appendFileSync } from "node:fs";
import path from "node:path";

const require = createRequire(path.posix.join(process.cwd(), "code/package.json"));
const { chromium } = require("playwright");

const ORG = "5a1b0000-0000-4000-8000-000000000001";
const MANAGER_NAME = "Morgan M.";
const MANAGER_EMAIL = "manager@bupos-sandbox.test";
const SECRET = "bupos-sandbox-customer-display-secret-0123456789";
const PORT = 54333;
const BASE_URL = `http://localhost:${PORT}`;
const WORKDIR = "e2e-web9";
const SKU = "SBX-CLASSICCREWTEE-M";
const TILE = "classic-crew-tee";

const SANDBOX_ENV = {};
for (const line of readFileSync("code/.env.sandbox", "utf8").split("\n")) {
  if (line.trim().startsWith("#")) continue;
  const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
  if (!m) continue;
  SANDBOX_ENV[m[1]] = m[2].trim().replace(/^"(.*)"$/, "$1").replace(/^'(.*)'$/, "$1");
}
SANDBOX_ENV.BP_AUTH_BYPASS = "***"; // the flag under test - any non-empty value

const b64url = (b) => Buffer.from(b).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const STORE_TOKEN = `rs1.${ORG}.${b64url(createHmac("sha256", SECRET).update("bupos-register-store-v1\0" + ORG).digest())}`;
const TOKEN_URL = `${BASE_URL}/register?store=${STORE_TOKEN}`;

const logFd = openSync(`${WORKDIR}/auth1-bypass.log`, "a");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let server = null;
function startServer() {
  server = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-p", String(PORT)], {
    cwd: "code",
    env: { ...process.env, ...SANDBOX_ENV },
    detached: true, // group-kill reaps next-server children (lane skill)
    stdio: ["ignore", "pipe", "pipe"],
  });
  server.stdout.on("data", (d) => appendFileSync(logFd, d));
  server.stderr.on("data", (d) => appendFileSync(logFd, d));
}
function stopServer() {
  if (!server) return;
  try { process.kill(-server.pid, "SIGTERM"); } catch { try { server.kill("SIGTERM"); } catch {} }
  server = null;
}
async function awaitPortFree() {
  const t0 = Date.now();
  for (;;) {
    try { await fetch(BASE_URL, { redirect: "manual" }); } catch { return; }
    if (Date.now() - t0 > 10000) return;
    await sleep(250);
  }
}
function onExitCleanup() { try { stopServer(); } catch { /* gone */ } }
process.on("exit", onExitCleanup);
process.on("SIGINT", () => { onExitCleanup(); process.exit(130); });

const sqlQ = (q) =>
  execFileSync("docker", ["exec", "code-postgres-1", "psql", "-U", "postgres", "-d", "bupos_test", "-Atc", q], { encoding: "utf8" }).trim();

const pageResults = [];
const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
const page = await ctx.newPage();
page.setDefaultTimeout(25000);
const waitFor = (id, timeout = 25000) => page.waitForSelector(`[data-testid="${id}"]`, { timeout });
const T = (id) => page.locator(`[data-testid="${id}"]`);

function record(name, ok, details) {
  pageResults.push({ name, ok, details });
  console.log(`${ok ? "PASS" : "FAIL"} ${name} :: ${JSON.stringify(details)}`);
}
function writeResults() {
  writeFileSync(`${WORKDIR}/auth1-bypass-results.json`, JSON.stringify(pageResults, null, 2));
}

try {
  sqlQ(`UPDATE register_sessions SET status='ended', ended_at=now() WHERE organization_id='${ORG}' AND status='active'`);
  sqlQ(`UPDATE shifts SET status='closed', closed_at=now() WHERE organization_id='${ORG}' AND status='open'`);

  startServer();
  const t0 = Date.now();
  for (;;) {
    try { const r = await fetch(`${BASE_URL}/register`, { redirect: "manual" }); if (r.status > 0) break; } catch {}
    if (Date.now() - t0 > 45000) throw new Error("server not ready");
    await sleep(400);
  }

  // A. manager tap-in, NO pin
  await page.goto(TOKEN_URL, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(1200);
  const mgr = page.locator('[data-testid="clock-in-name"]', { hasText: MANAGER_NAME }).first();
  if (!(await mgr.isVisible().catch(() => false))) throw new Error("manager roster button not found");
  await mgr.click();
  await waitFor("sell-root", 30000);
  await page.waitForTimeout(1500);
  const keypadCount = await T("pin-keypad").count();
  record("A manager-tap-in-no-pin", keypadCount === 0, {
    pinKeypadShown: keypadCount, url: page.url(),
    note: "manager clocked in with no PIN entry; sell screen reached",
  });

  // B. approval passes with EMPTY pin (50% line discount on ~$27 tee > $5 threshold)
  await T(`tile-${TILE}`).click();
  await waitFor(`variant-${SKU}`);
  await T(`variant-${SKU}`).click();
  await page.waitForTimeout(300);
  await T("row-sku").last().click();
  // LAY-2 (t_24e2933a): line discount moved into the row kebab menu (same
  // handler); open the kebab, then the item -- label unchanged.
  await page.locator('[data-testid="line-kebab"]').last().click();
  await page.waitForTimeout(200);
  await T("line-discount").click();
  await page.waitForTimeout(300);
  await page.getByRole("button", { name: "% Percent" }).click(); // modal defaults to fixed mode
  await page.getByRole("button", { name: "50%", exact: true }).click();
  await page.getByRole("button", { name: "Apply", exact: true }).click();
  await page.waitForSelector('[role="dialog"][aria-label="Manager approval required"]', { timeout: 15000 });
  await page.getByRole("button", { name: "Approve", exact: true }).click(); // pin pad left EMPTY
  await page.waitForSelector('[role="dialog"][aria-label="Manager approval required"]', { state: "detached", timeout: 20000 });
  await T("take-payment").click();
  await waitFor("payment-pad");
  const due = Number((await T("pad-due").innerText()).replace(/[^0-9.]/g, ""));
  await T("pad-clear").click();
  for (const ch of due.toFixed(2)) await T(`pad-key-${ch === "." ? "dot" : ch}`).click();
  await T("pad-confirm").click();
  await waitFor("receipt-stub", 30000);
  const total = (await T("receipt-total").innerText()).trim();
  const managerId = sqlQ(`SELECT id::text FROM employees WHERE organization_id='${ORG}' AND display_name='${MANAGER_NAME}'`);
  const exc = sqlQ(`SELECT e.approved_by||'|'||e.exception_code FROM register_session_exceptions e JOIN register_sessions rs ON rs.id=e.register_session_id WHERE rs.organization_id='${ORG}' ORDER BY e.created_at DESC LIMIT 1`).split("|");
  const auditActor = sqlQ(`SELECT actor_employee_id::text FROM audit_events WHERE organization_id='${ORG}' AND event_kind='manager_override' ORDER BY created_at DESC LIMIT 1`);
  record("B approval-no-pin", exc[0] === managerId && exc[1] === "discount_threshold" && auditActor === managerId, {
    receiptTotal: total, approvedBy: exc[0], exceptionCode: exc[1], auditActor, managerId,
    note: "empty-pin approval; exception + manager_override audit record the SESSION user",
  });

  // C. admin email-only login (empty password)
  const ctx2 = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page2 = await ctx2.newPage();
  page2.setDefaultTimeout(25000);
  try {
    await page2.goto(`${BASE_URL}/login`, { waitUntil: "domcontentloaded" });
    await page2.waitForTimeout(800);
    await page2.locator('input[name="email"]').fill(MANAGER_EMAIL);
    await page2.getByRole("button", { name: "Sign in", exact: true }).click(); // password EMPTY
    await page2.waitForURL(/\/admin/, { timeout: 25000 });
    await page2.waitForTimeout(1500);
    const landedAdmin = new URL(page2.url()).pathname.startsWith("/admin");
    const shellText = await page2.locator("body").innerText();
    record("C admin-email-only-login", landedAdmin && shellText.includes("BasicUniformPOS"), {
      url: page2.url(),
      note: "empty password accepted; dashboard reached",
    });
  } finally {
    await ctx2.close();
  }

  const allOk = pageResults.every((r) => r.ok);
  console.log(allOk ? "AUTH-1 bypass leg: 3/3 PASS" : "AUTH-1 bypass leg: FAILURES PRESENT");
  writeResults();
  process.exitCode = allOk ? 0 : 1;
} catch (err) {
  console.error("AUTH-1 leg error:", err.message);
  try { await page.screenshot({ path: `${WORKDIR}/auth1-fail.png` }); } catch {}
  writeResults();
  process.exitCode = 1;
} finally {
  await browser.close();
  stopServer();
  await awaitPortFree();
}
