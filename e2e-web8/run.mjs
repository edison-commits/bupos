/**
 * WEB-6 (t_406ef922) E2E driver — payment pad + idempotent commit path.
 *
 * Runs against the PROD build (`next start`, :54332) on the local sandbox DB
 * (docker code-postgres-1 / bupos_test / org 5a1b…001 ONLY — never prod).
 * Legs are the card's money acceptance legs; results.json uses the lane's
 * leg format (card/base/branch/legs/passed/total).
 *
 *   node e2e-web6/run.mjs
 */
import { createRequire } from "node:module";
import { createHmac } from "node:crypto";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import path from "node:path";

const require = createRequire(path.posix.join(process.cwd(), "code/package.json"));
const { chromium } = require("playwright");

const CARD = "t_ab10a320";
const BASE_COMMIT = "e850a64";
const BRANCH = "web-register/web8-hardening";
const ORG = "5a1b0000-0000-4000-8000-000000000001";
const LOCATION = "5a1b0000-0000-4000-8000-000000000002";
const SECRET = "bupos-sandbox-customer-display-secret-0123456789";
const BASE_URL = "http://localhost:54332";
const WORKDIR = "e2e-web8";

const b64url = (b) => Buffer.from(b).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const STORE_TOKEN = `rs1.${ORG}.${b64url(createHmac("sha256", SECRET).update("bupos-register-store-v1\0" + ORG).digest())}`;
const TOKEN_URL = `${BASE_URL}/register?store=${STORE_TOKEN}`;

// ── SQL helpers (psql inside the sandbox container; org-scoped queries) ─────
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
function txCount() {
  return Number(sql(`SELECT count(*) FROM transactions WHERE organization_id='${ORG}'`));
}
function tenderCount() {
  return Number(sql(`SELECT count(*) FROM transaction_tenders tt JOIN transactions t ON t.id=tt.transaction_id WHERE t.organization_id='${ORG}'`));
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
function tendersByKey(key) {
  return rows(`SELECT tt.tender_type, tt.amount::text, tt.metadata::text
                 FROM transaction_tenders tt
                 JOIN transactions t ON t.id=tt.transaction_id
                WHERE t.organization_id='${ORG}' AND t.idempotency_key='${key.replace(/'/g, "''")}'
                ORDER BY tt.amount`);
}
function pendingExceptions() {
  return rows(`SELECT exception_code, status, approved_amount::text
                 FROM register_session_exceptions
                WHERE register_session_id IN (
                  SELECT id FROM register_sessions
                   WHERE organization_id='${ORG}' AND status='active'
                )
                ORDER BY created_at`);
}

// ── result accumulation ────────────────────────────────────────────────────
const legs = [];
let currentLeg = null;
function startLeg(name) {
  currentLeg = { name, startedAt: new Date().toISOString() };
}
function record(ok, details) {
  legs.push({ name: currentLeg.name, ok, details });
  console.log(`${ok ? "PASS" : "FAIL"} ${currentLeg.name} :: ${JSON.stringify(details)}`);
}
function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}
async function leg(name, fn) {
  startLeg(name);
  try {
    const details = await fn();
    record(true, details ?? {});
    return details ?? {};
  } catch (e) {
    record(false, { error: String(e && e.stack ? e.stack.split("\n")[0] : e).slice(0, 500) });
    try { await page.screenshot({ path: `${WORKDIR}/fail-${legs.length}.png` }); } catch { /* best-effort */ }
    try { if (await T("payment-pad").count()) await T("pad-back").click(); } catch { /* best-effort */ }
    return null;
  }
}

// ── browser ────────────────────────────────────────────────────────────────
const browser = await chromium.launch({
  executablePath: `${process.env.HOME}/.cache/ms-playwright/chromium-1234/chrome-linux/chrome`,
  headless: true,
  args: ["--no-sandbox", "--disable-dev-shm-usage"],
});
const ctx = await browser.newContext({ viewport: { width: 800, height: 600 } });
const page = await ctx.newPage();
const consoleErrors = [];
page.on("console", (m) => { if (m.type() === "error") consoleErrors.push(m.text().slice(0, 220)); });
page.on("pageerror", (e) => consoleErrors.push(String(e).slice(0, 220)));

// Captured checkout server-action POSTs — the replay oracle. logTransactionEvent
// also posts server actions, so filter to the 4-arg checkout shape.
const commits = [];
page.on("request", (r) => {
  if (r.method() !== "POST") return;
  const action = r.headers()["next-action"];
  if (!action) return;
  try {
    const args = JSON.parse(r.postData() ?? "null");
    if (Array.isArray(args) && args.length === 4 && Array.isArray(args[1]) && typeof args[3] === "string" && args[3].startsWith("web6:")) {
      commits.push({ url: r.url(), actionId: action, body: r.postData(), args, key: args[3], cartId: args[0]?.id });
    }
  } catch { /* not a JSON server-action body */ }
});

// ── UI helpers ─────────────────────────────────────────────────────────────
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
async function login() {
  await page.goto(TOKEN_URL, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(1000);
  const name = page.locator('[data-testid="clock-in-name"]', { hasText: "Casey" }).first();
  await name.click();
  await page.waitForTimeout(2200);
  // Server-rendered console: reload after the clock-in action so activeShift is
  // in the session snapshot (WEB-4 lane fact).
  await page.reload({ waitUntil: "domcontentloaded" });
  await waitFor("sell-root", 30000);
  // Let the transient "Clocked in" sonner toast clear before evidence/probes.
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
async function pressKeys(keys) {
  for (const key of keys) {
    const id = key === "." ? "dot" : key === "back" ? "back" : key;
    await T(`pad-key-${id}`).click();
  }
}
async function padBalance() { return (await T("pad-balance").innerText()).trim(); }
async function padChange() { return (await T("pad-change").innerText()).trim(); }
async function padConfirm() { await T("pad-confirm").click(); }
async function waitReceipt() {
  await waitFor("receipt-stub", 30000);
  await page.waitForTimeout(200);
  return {
    sale: (await T("receipt-sale-number").innerText()).trim(),
    total: (await T("receipt-total").innerText()).trim(),
    change: (await T("receipt-change").innerText()).trim(),
    tenders: (await T("receipt-tender-row").allTextContents()).map((s) => s.replace(/\s+/g, " ").trim()),
  };
}
async function newSale() {
  if (await T("payment-pad").count()) { await T("pad-back").click(); await page.waitForTimeout(300); }
  if (await T("receipt-stub").count()) await T("receipt-new-sale").click();
  await page.waitForTimeout(600);
}
async function waitRefusal() {
  await page.waitForURL(/[?&]error=/, { timeout: 30000 });
  await page.waitForTimeout(500);
  return (await T("sell-error").innerText().catch(() => "")).replace(/\s+/g, " ").trim();
}
async function discountLinePercent(pct) {
  await page.getByRole("button", { name: "Discount the selected line" }).click();
  await page.waitForSelector('[role="dialog"][aria-label="Line discount"]', { timeout: 10000 });
  await page.getByRole("button", { name: "% Percent" }).click();
  await page.waitForTimeout(150);
  await page.getByRole("button", { name: `${pct}%` }).click();
  await page.waitForTimeout(150);
  await page.getByRole("button", { name: "Apply" }).click();
  await page.waitForTimeout(900);
}
async function approveWithPin(pin) {
  const dialog = page.locator('[role="dialog"][aria-label="Manager approval required"]');
  await dialog.waitFor({ timeout: 10000 });
  for (const digit of pin.split("")) {
    await dialog.locator("button", { hasText: new RegExp(`^${digit}$`) }).click();
  }
  await page.getByRole("button", { name: "Approve" }).click();
  await page.waitForTimeout(2200);
}
async function readDraft() {
  return page.evaluate(async () => {
    const open = () => new Promise((res, rej) => { const r = indexedDB.open("basicuniformpos"); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    const db = await open();
    const all = await new Promise((res, rej) => { const tx = db.transaction("cartDrafts", "readonly"); const rq = tx.objectStore("cartDrafts").getAll(); rq.onsuccess = () => res(rq.result); rq.onerror = () => rej(rq.error); });
    return all;
  });
}
async function injectDraft({ percent, approved, newCartId }) {
  return page.evaluate(async ({ percent, approved, newCartId }) => {
    const open = () => new Promise((res, rej) => { const r = indexedDB.open("basicuniformpos"); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    const db = await open();
    const all = await new Promise((res, rej) => { const tx = db.transaction("cartDrafts", "readonly"); const rq = tx.objectStore("cartDrafts").getAll(); rq.onsuccess = () => res(rq.result); rq.onerror = () => rej(rq.error); });
    const d = all[0];
    if (!d) return null;
    if (newCartId) d.cart.id = crypto.randomUUID();
    for (const item of d.cart.items) item.lineDiscount = { mode: "percent", value: percent };
    d.approvedExceptions = approved;
    d.savedAt = new Date().toISOString();
    await new Promise((res, rej) => { const tx = db.transaction("cartDrafts", "readwrite"); const rq = tx.objectStore("cartDrafts").put(d); rq.onsuccess = () => res(true); rq.onerror = () => rej(rq.error); });
    return { key: d.key, cartId: d.cart.id, approved: d.approvedExceptions };
  }, { percent, approved, newCartId });
}
async function restoreDraft() {
  await page.reload({ waitUntil: "domcontentloaded" });
  await waitFor("sell-root", 30000);
  await page.waitForTimeout(600);
  const banner = T("draft-restore");
  assert(await banner.count(), "draft-restore banner missing");
  await T("draft-restore-yes").click();
  await page.waitForTimeout(700);
}
async function forgedDraftRefusal({ approved }) {
  await freshSelling();
  await addVariant("heavyweight-hoodie", "SBX-HEAVYWEIGHTHOODIE-M");
  await page.waitForTimeout(900); // autosave debounce writes the draft
  const injected = await injectDraft({ percent: 25, approved, newCartId: true });
  assert(injected, "no autosaved draft to inject");
  await restoreDraft();
  const disc = (await T("row-disc").allTextContents()).join("").replace(/\s+/g, "");
  assert(disc.includes("15.00"), `restored discount missing: ${disc}`);
  const before = txCount();
  await openPad();
  await T("pad-quick-0").click();
  await padConfirm();
  const message = await waitRefusal();
  const after = txCount();
  assert(before === after, `forged commit created a transaction (${before}->${after})`);
  assert(/Discount exceeds threshold/i.test(message), `unexpected refusal: ${message}`);
  return { injected, discount: disc, message, txBefore: before, txAfter: after };
}

// ── run ────────────────────────────────────────────────────────────────────
const runStart = sql("SELECT clock_timestamp()::text");
const failures = [];

// LEG 0 — reset volatile sandbox state (UPDATE-only; lanes' rule)
await leg("00 volatile-state-reset", async () => {
  sql(`UPDATE shifts SET status='closed', closed_at=now(), closing_expected_cash=opening_float,
              closing_declared_cash=opening_float, closing_variance=0
        WHERE organization_id='${ORG}' AND status<>'closed';
       UPDATE register_sessions SET status='ended', updated_at=now()
        WHERE organization_id='${ORG}' AND status='active';
       UPDATE sessions SET expires_at=now() WHERE organization_id='${ORG}';`);
  // One deterministic sandbox gift card for the GC tender leg (never prod).
  sql(`DELETE FROM gift_card_transactions
        WHERE gift_card_id IN (
          SELECT id FROM gift_cards WHERE organization_id='${ORG}' AND code LIKE 'GC-WEB6-%'
        );
       DELETE FROM gift_cards WHERE organization_id='${ORG}' AND code LIKE 'GC-WEB6-%';
       INSERT INTO gift_cards (organization_id, code, balance, initial_balance, status, activated_at)
       VALUES ('${ORG}', 'GC-WEB6-TEST', 20.00, 20.00, 'active', now());`);
  // The E2E sells the same few SKUs repeatedly; top their sandbox stock back
  // up so a rerun can't exhaust a variant mid-matrix (sandbox only).
  sql(`UPDATE inventory_levels SET on_hand = GREATEST(on_hand, 100), updated_at = now()
        WHERE organization_id='${ORG}' AND location_id='${LOCATION}'
          AND product_variant_id IN (
            SELECT id FROM product_variants
             WHERE organization_id='${ORG}'
               AND sku IN ('SBX-CLASSICCREWTEE-M','SBX-WOOLBEANIE-M','SBX-HEAVYWEIGHTHOODIE-M')
          );`);
  return { reset: "shifts closed, register sessions ended, sessions expired", giftCard: "GC-WEB6-TEST seeded ($20.00)", stock: "E2E SKUs floored at 100", runStart };
});

// LEG 1 — login + sell screen + pad geometry
await leg("01 cashier-login-sell-screen", async () => {
  await login();
  const tiles = await page.locator('[data-testid^="tile-"]').count();
  return { role: "cashier (Casey, tap-through)", tiles, url: page.url() };
});

await leg("02 payment-pad-open-geometry", async () => {
  await addVariant("classic-crew-tee", "SBX-CLASSICCREWTEE-M");
  const total = (await T("total").innerText()).trim();
  await openPad();
  const due = (await T("pad-due").innerText()).trim();
  const duePx = await T("pad-due").evaluate((el) => getComputedStyle(el).fontSize);
  const keyBox = await T("pad-key-7").boundingBox();
  const confirmBox = await T("pad-confirm").boundingBox();
  const backBox = await T("pad-back").boundingBox();
  const amountBox = await T("pad-amount-input").evaluate((el) => {
    const input = el.tagName === "INPUT" ? el : el.querySelector("input") ?? el;
    const r = input.getBoundingClientRect();
    return { height: r.height, tag: input.tagName };
  });
  const disabled = await T("pad-confirm").isDisabled();
  const padBox = await page.locator(".pp-pad").boundingBox();
  await page.screenshot({ path: `${WORKDIR}/pad-800x600.png` });
  await T("pad-back").click();
  await page.waitForTimeout(300);
  assert(due === total, `pad due ${due} != sell total ${total}`);
  assert(disabled, "confirm enabled with a balance due");
  assert(keyBox.height >= 64, `numpad key height ${keyBox.height} < 64`);
  assert(confirmBox.height >= 72, `confirm height ${confirmBox.height} < 72`);
  assert(backBox.height >= 64, `back height ${backBox.height} < 64`);
  assert(amountBox.height >= 64, `amount control height ${amountBox.height} < 64`);
  assert(padBox.y >= -0.5 && padBox.y + padBox.height <= 600.5, `pad overflows 800x600: y=${padBox.y} h=${padBox.height}`);
  assert(confirmBox.y + confirmBox.height <= 600.5, `TAKE PAYMENT clipped: y=${confirmBox.y} h=${confirmBox.height}`);
  return { due, duePx, numpadKey: [Math.round(keyBox.width), Math.round(keyBox.height)], confirmH: Math.round(confirmBox.height), backH: Math.round(backBox.height), amountH: Math.round(amountBox.height), pad: [Math.round(padBox.width), Math.round(padBox.height), Math.round(padBox.y)] };
});

// LEG 3 — cash sale, full commit + receipt + cart cleared
await leg("03 cash-sale-commit-receipt", async () => {
  const before = txCount();
  const commitsBefore = commits.length;
  await openPad();
  // Minimal WPF keyboard skeleton: Esc backs out of the pad…
  await page.keyboard.press("Escape");
  await page.waitForTimeout(300);
  assert((await T("payment-pad").count()) === 0, "Esc did not close the pad");
  await openPad();
  await T("pad-quick-0").click(); // exact
  // …and Enter commits.
  await page.keyboard.press("Enter");
  const receipt = await waitReceipt();
  await page.screenshot({ path: `${WORKDIR}/receipt-cash.png` });
  assert(commits.length === commitsBefore + 1, `expected 1 commit POST, got ${commits.length - commitsBefore}`);
  const cap = commits[commits.length - 1];
  const tx = txByKey(cap.key);
  assert(tx, "no transaction for the captured idempotency key");
  const [id, status, grand, changeDue, tenderRows, tenderSum] = tx;
  assert(status === "completed", `status ${status}`);
  assert(Number(tenderRows) === 1, `tender rows ${tenderRows}`);
  assert(Number(grand) === Number(tenderSum), `tender sum ${tenderSum} != grand ${grand}`);
  assert(receipt.change === "$0.00", `receipt change ${receipt.change}`);
  const after = txCount();
  assert(after === before + 1, `expected +1 transaction (${before}->${after})`);
  await newSale();
  const emptyTotal = (await T("total").innerText()).trim();
  assert(emptyTotal === "$0.00", `cart not cleared: total ${emptyTotal}`);
  return { key: cap.key, transactionId: id, status, grandTotal: grand, tenderRows, tenderSum, changeDue, receipt, txBefore: before, txAfter: after };
});

// LEG 4 — double-submit: two rapid Confirm presses => one transaction/tender set
let doubleSubmitKey = null;
await leg("04 double-submit-once-only", async () => {
  await freshSelling();
  await addVariant("wool-beanie", "SBX-WOOLBEANIE-M");
  await openPad();
  await T("pad-quick-0").click();
  const before = txCount();
  const tendersBefore = tenderCount();
  const commitsBefore = commits.length;
  await page.evaluate(() => {
    const btn = document.querySelector('[data-testid="pad-confirm"]');
    btn.click();
    btn.click();
  });
  const receipt = await waitReceipt();
  await page.waitForTimeout(800);
  const posted = commits.length - commitsBefore;
  const after = txCount();
  const tendersAfter = tenderCount();
  const cap = commits[commits.length - 1];
  if (cap) doubleSubmitKey = cap.key;
  const tx = cap ? txByKey(cap.key) : null;
  assert(after === before + 1, `double-submit created ${after - before} transactions`);
  assert(tendersAfter === tendersBefore + 1, `double-submit created ${tendersAfter - tendersBefore} tender rows`);
  assert(tx, "no transaction for the double-submit key");
  assert(Number(tx[4]) === 1, `tender rows for key = ${tx[4]}`);
  return { clicks: 2, commitPosts: posted, txBefore: before, txAfter: after, tenderRowsBefore: tendersBefore, tenderRowsAfter: tendersAfter, key: cap?.key ?? null, transactionId: tx?.[0] ?? null, receipt };
});

// LEG 5 — split tender CASH + CREDIT (cash first) — spike case on sandbox totals
await leg("05 split-tender-cash-first", async () => {
  await newSale();
  await addVariant("classic-crew-tee", "SBX-CLASSICCREWTEE-M");
  await T("tile-classic-crew-tee").click();
  await page.waitForSelector('[data-testid="variant-SBX-CLASSICCREWTEE-M"]', { timeout: 10000 });
  await T("variant-SBX-CLASSICCREWTEE-M").click();
  await page.waitForTimeout(250);
  const total = (await T("total").innerText()).trim();
  assert(total === "$54.35", `2x tee total ${total} != $54.35`);
  const before = txCount();
  const commitsBefore = commits.length;
  await openPad();
  await pressKeys("40");
  let balance = await padBalance();
  assert(balance === "$14.35", `balance after cash 40 = ${balance}`);
  await T("pad-credit-btn").click();
  await page.waitForTimeout(200);
  await T("pad-record-credit").click();
  await page.waitForTimeout(200);
  balance = await padBalance();
  const chips = await page.locator('[data-testid="pad-chip"], [data-testid="pad-chip-cash"]').allTextContents();
  await page.screenshot({ path: `${WORKDIR}/split-cash-first.png` });
  assert(balance === "$0.00", `balance after credit = ${balance}`);
  assert(chips.length === 2, `chips = ${chips.join(",")}`);
  await padConfirm();
  const receipt = await waitReceipt();
  const after = txCount();
  const cap = commits[commits.length - 1];
  const tx = txByKey(cap.key);
  const tenders = tendersByKey(cap.key);
  assert(receipt.total === "$54.35", `receipt total ${receipt.total}`);
  assert(receipt.change === "$0.00", `receipt change ${receipt.change}`);
  assert(tx && tx[1] === "completed", "tx not completed");
  assert(Number(tx[5]) === 54.35, `tender sum ${tx?.[5]}`);
  const map = Object.fromEntries(tenders.map(([type, amount]) => [type, Number(amount)]));
  assert(map.cash === 40 && map.card === 14.35, `tenders ${JSON.stringify(map)}`);
  assert(after === before + 1, `tx count ${before}->${after}`);
  assert(commits.length === commitsBefore + 1, "expected one commit POST");
  return { total, cash: 40, credit: 14.35, receipt, tenders: map, key: cap.key, transactionId: tx[0], txBefore: before, txAfter: after };
});

// LEG 6 — split tender CREDIT then CASH (reverse order)
await leg("06 split-tender-credit-first", async () => {
  await newSale();
  await addVariant("classic-crew-tee", "SBX-CLASSICCREWTEE-M");
  await T("tile-classic-crew-tee").click();
  await page.waitForSelector('[data-testid="variant-SBX-CLASSICCREWTEE-M"]', { timeout: 10000 });
  await T("variant-SBX-CLASSICCREWTEE-M").click();
  await page.waitForTimeout(250);
  const before = txCount();
  await openPad();
  await T("pad-credit-btn").click(); // credit first
  await page.waitForTimeout(200);
  await T("pad-clear").click();
  await pressKeys("14.35");
  await T("pad-record-credit").click();
  await page.waitForTimeout(200);
  await pressKeys("40");
  const chips = await page.locator('[data-testid="pad-chip"]').allTextContents();
  await padConfirm();
  const receipt = await waitReceipt();
  const after = txCount();
  const cap = commits[commits.length - 1];
  const tx = txByKey(cap.key);
  const tenders = tendersByKey(cap.key);
  const map = Object.fromEntries(tenders.map(([type, amount]) => [type, Number(amount)]));
  assert(map.cash === 40 && map.card === 14.35, `tenders ${JSON.stringify(map)}`);
  assert(receipt.change === "$0.00", `change ${receipt.change}`);
  assert(after === before + 1, `tx ${before}->${after}`);
  return { chips, receipt, tenders: map, key: cap.key, transactionId: tx[0], txBefore: before, txAfter: after };
});

// LEG 7 — cash overpay => change due 21c
await leg("07 cash-overpay-change", async () => {
  await newSale();
  await addVariant("classic-crew-tee", "SBX-CLASSICCREWTEE-M");
  await addVariant("wool-beanie", "SBX-WOOLBEANIE-M");
  const total = (await T("total").innerText()).trim();
  assert(total === "$59.79", `total ${total} != $59.79`);
  const before = txCount();
  await openPad();
  await pressKeys("60");
  const padChangeText = await padChange();
  assert(padChangeText === "$0.21", `pad change ${padChangeText} != $0.21`);
  await page.screenshot({ path: `${WORKDIR}/overpay-change.png` });
  await padConfirm();
  const receipt = await waitReceipt();
  const after = txCount();
  const cap = commits[commits.length - 1];
  const tx = txByKey(cap.key);
  const metaChange = rows(`SELECT tt.metadata->>'change_due'
                             FROM transaction_tenders tt
                             JOIN transactions t ON t.id=tt.transaction_id
                            WHERE t.organization_id='${ORG}' AND t.idempotency_key='${cap.key}'
                              AND tt.tender_type='cash'`);
  const amountTendered = rows(`SELECT amount_tendered::text FROM transactions
                                WHERE organization_id='${ORG}' AND id='${tx[0]}'`)[0]?.[0];
  assert(receipt.total === "$59.79", `receipt total ${receipt.total}`);
  assert(receipt.change === "$0.21", `receipt change ${receipt.change}`);
  assert(tx && tx[3] === "0.00", `stored change_due ${tx?.[3]}`);
  assert(Number(tx[5]) === 59.79, `tender sum ${tx?.[5]} (applied cash)`);
  assert(Number(amountTendered) === 60, `amount_tendered ${amountTendered} (note count)`);
  assert(metaChange[0]?.[0] === "0.21", `tender metadata change_due ${JSON.stringify(metaChange)}`);
  assert(after === before + 1, `tx ${before}->${after}`);
  return { total, cashGiven: 60, padChange: padChangeText, receiptChange: receipt.change, storedChangeDue: tx[3], tenderMetadataChange: metaChange[0]?.[0], amountTendered, tenderSum: tx[5], key: cap.key, transactionId: tx[0] };
});

// LEG 7b — gift-card tender (grammar entry, real balance debit)
await leg("07b gift-card-tender", async () => {
  await newSale();
  await addVariant("classic-crew-tee", "SBX-CLASSICCREWTEE-M");
  const before = txCount();
  await openPad();
  await T("pad-gift-btn").click();
  await page.waitForTimeout(250);
  const codeInput = page.locator('[data-testid="pad-gift-code"] input');
  if (await codeInput.count()) await codeInput.fill("GC-WEB6-TEST");
  else await T("pad-gift-code").fill("GC-WEB6-TEST");
  await T("pad-gift-lookup").click();
  await page.waitForTimeout(300);
  const giftBalance = (await T("pad-gift-balance").innerText()).trim();
  await T("pad-record-gift").click();
  await page.waitForTimeout(250);
  const chips = await page.locator('[data-testid="pad-chip"]').allTextContents();
  const afterGiftBalance = await padBalance();
  await pressKeys("7.18");
  await padConfirm();
  const receipt = await waitReceipt();
  const after = txCount();
  const cap = commits[commits.length - 1];
  const tx = txByKey(cap.key);
  const tenders = tendersByKey(cap.key);
  const map = Object.fromEntries(tenders.map(([type, amount]) => [type, Number(amount)]));
  const gc = rows(`SELECT balance::text, status FROM gift_cards WHERE organization_id='${ORG}' AND code='GC-WEB6-TEST'`);
  const gcLedger = rows(`SELECT transaction_type, amount::text FROM gift_card_transactions
                          WHERE gift_card_id = (SELECT id FROM gift_cards WHERE organization_id='${ORG}' AND code='GC-WEB6-TEST')`);
  assert(giftBalance.includes("$20.00"), `gift balance line ${giftBalance}`);
  assert(chips.some((c) => c.includes("GIFT CARD $20.00")), `gift chip missing: ${chips.join(",")}`);
  assert(afterGiftBalance === "$7.18", `balance after gift ${afterGiftBalance}`);
  assert(map.gift_card === 20 && map.cash === 7.18, `tenders ${JSON.stringify(map)}`);
  assert(Number(tx[5]) === 27.18, `tender sum ${tx?.[5]}`);
  assert(receipt.change === "$0.00", `change ${receipt.change}`);
  assert(gc[0]?.[0] === "0.00" && gc[0]?.[1] === "depleted", `gift card after ${JSON.stringify(gc)}`);
  assert(gcLedger[0]?.[0] === "redemption" && Number(gcLedger[0]?.[1]) === -20, `gift ledger ${JSON.stringify(gcLedger)}`);
  assert(after === before + 1, `tx ${before}->${after}`);
  return { code: "GC-WEB6-TEST", giftBalance, afterGiftBalance, chips, tenders: map, receipt, giftCardAfter: gc[0], ledger: gcLedger, key: cap.key, transactionId: tx[0] };
});

// LEG 8 — credit over balance: refused client AND server
await leg("08 credit-over-balance-refused", async () => {
  await newSale();
  await addVariant("classic-crew-tee", "SBX-CLASSICCREWTEE-M");
  await page.waitForTimeout(900); // let the draft autosave (the forged POST reuses the cart snapshot)
  const before = txCount();
  await openPad();
  await T("pad-credit-btn").click();
  await page.waitForTimeout(150);
  await T("pad-clear").click();
  await pressKeys("100");
  await T("pad-record-credit").click();
  await page.waitForTimeout(300);
  const clientError = (await T("pad-error").innerText().catch(() => "")).trim();
  const chipsAfterClient = await page.locator('[data-testid="pad-chip"]').allTextContents();
  const confirmDisabled = await T("pad-confirm").isDisabled();
  assert(/cannot exceed the balance due/i.test(clientError), `client refusal missing: ${clientError}`);
  assert(chipsAfterClient.length === 0, `credit chip recorded despite refusal: ${chipsAfterClient}`);
  assert(confirmDisabled, "confirm enabled with credit refused");
  await T("pad-back").click();
  await page.waitForTimeout(300);
  // Server-side forged request: same action, card tender over the sale total.
  const cap = commits[commits.length - 1];
  assert(cap, "no captured checkout body to forge");
  const forgedArgs = JSON.parse(JSON.stringify(cap.args));
  forgedArgs[1] = [{ type: "card", amount: 100 }];
  forgedArgs[3] = `web6:forged:credit-over:${Date.now()}`;
  const res = await page.evaluate(async ({ url, actionId, body }) => {
    const r = await fetch(url, { method: "POST", headers: { "Next-Action": actionId, "Content-Type": "text/plain;charset=UTF-8", "Accept": "text/x-component" }, body, credentials: "include" });
    return { status: r.status, redirect: r.headers.get("x-action-redirect") ?? "" };
  }, { url: cap.url, actionId: cap.actionId, body: JSON.stringify(forgedArgs) });
  const after = txCount();
  assert(/Non-cash\+tenders\+exceed\+sale\+total/.test(res.redirect), `server redirect ${res.redirect}`);
  assert(after === before, `forged credit created a tx (${before}->${after})`);
  return { clientError, chipsAfterClient, confirmDisabled, serverRedirect: res.redirect, txBefore: before, txAfter: after };
});

// LEG 9 — approval exception: over-threshold discount + valid PIN commits, is consumed
let validExceptionId = null;
await leg("09 approval-valid-pin-commits-consumed", async () => {
  await freshSelling();
  await addVariant("heavyweight-hoodie", "SBX-HEAVYWEIGHTHOODIE-M");
  const before = txCount();
  await discountLinePercent(25);
  const padAppeared = await page.locator('[role="dialog"][aria-label="Manager approval required"]').count();
  assert(padAppeared === 1, "approval pad did not raise for the over-threshold discount");
  await approveWithPin("135790");
  const disc = (await T("row-disc").allTextContents()).join("").replace(/\s+/g, "");
  const total = (await T("total").innerText()).trim();
  const padOpen = await T("payment-pad").count();
  assert(disc.includes("15.00"), `discount not applied: ${disc}`);
  assert(total === "$48.93", `total after 25% on 59.99 = ${total}`);
  assert(padOpen === 0, "approval of an inline discount jumped straight into the tender pad (WEB-5 seam)");
  const pend = pendingExceptions();
  assert(pend.length >= 1 && pend.some(([, status]) => status === "pending"), `no pending exception: ${JSON.stringify(pend)}`);
  await openPad();
  await T("pad-quick-0").click();
  await padConfirm();
  const receipt = await waitReceipt();
  const after = txCount();
  const cap = commits[commits.length - 1];
  const tx = txByKey(cap.key);
  const discRow = rows(`SELECT discount_total::text FROM transactions WHERE organization_id='${ORG}' AND id='${tx[0]}'`);
  assert(tx && tx[1] === "completed", "approved sale not completed");
  assert(Number(tx[2]) === 48.93, `grand ${tx[2]}`);
  assert(Number(discRow[0][0]) === 15, `discount_total ${discRow[0][0]}`);
  const exc = rows(`SELECT id, status FROM register_session_exceptions
                     WHERE register_session_id IN (SELECT id FROM register_sessions WHERE organization_id='${ORG}' AND status='active')
                     ORDER BY created_at DESC LIMIT 1`);
  assert(exc.length === 1 && exc[0][1] === "consumed", `exception not consumed: ${JSON.stringify(exc)}`);
  validExceptionId = exc[0][0];
  assert(after === before + 1, `tx ${before}->${after}`);
  await page.screenshot({ path: `${WORKDIR}/approval-committed.png` });
  return { pin: "135790 (manager)", discount: disc, total, receipt, transactionId: tx[0], discountTotal: discRow[0][0], exception: { id: exc[0][0], status: exc[0][1] }, txBefore: before, txAfter: after };
});

// LEG 10 — forged exception: client claims an exception the server never granted
await leg("10 approval-forged-client-claim-refused", async () => {
  const out = await forgedDraftRefusal({ approved: ["discount_threshold"] });
  return { ...out, clientClaim: ["discount_threshold"] };
});

// LEG 11 — absent exception: same discount, no claim at all
await leg("11 approval-absent-refused", async () => {
  const out = await forgedDraftRefusal({ approved: [] });
  return { ...out, clientClaim: [] };
});

// LEG 12 — reused exception: the approved grant was consumed in leg 09
await leg("12 approval-reused-refused", async () => {
  assert(validExceptionId, "no consumed exception from leg 09 to reuse");
  const consumed = rows(`SELECT status FROM register_session_exceptions WHERE id='${validExceptionId}'`);
  assert(consumed[0]?.[0] === "consumed", `exception ${validExceptionId} not consumed`);
  const out = await forgedDraftRefusal({ approved: ["discount_threshold"] });
  const afterCounts = rows(`SELECT status, count(*)::text FROM register_session_exceptions
                              WHERE register_session_id IN (SELECT id FROM register_sessions WHERE organization_id='${ORG}' AND status='active')
                              GROUP BY status ORDER BY status`);
  return { ...out, reusedExceptionId: validExceptionId, consumedStatus: consumed[0][0], exceptionCounts: afterCounts };
});

// LEG 13 — replay-retry: same idempotency key => same transaction, no new row
await leg("13 replay-retry-same-key", async () => {
  const cap = commits.find((c) => c.key === doubleSubmitKey) ?? commits[commits.length - 1];
  assert(cap, "no captured commit for replay");
  const txBefore = txByKey(cap.key);
  assert(txBefore, "winner row missing before replay");
  const countBefore = txCount();
  const tenderCountBefore = tenderCount();
  const out = await page.evaluate(async ({ url, actionId, body }) => {
    const go = async () => {
      const r = await fetch(url, { method: "POST", headers: { "Next-Action": actionId, "Content-Type": "text/plain;charset=UTF-8", "Accept": "text/x-component" }, body, credentials: "include" });
      return { status: r.status, redirect: r.headers.get("x-action-redirect") ?? "", text: await r.text() };
    };
    return Promise.all([go(), go()]);
  }, { url: cap.url, actionId: cap.actionId, body: cap.body });
  const countAfter = txCount();
  const tenderCountAfter = tenderCount();
  const ids = out.map((r) => (r.text.match(/"transactionId":"([0-9a-f-]{36})"/) ?? [])[1] ?? null);
  const dupFlags = out.map((r) => /"duplicate":true/.test(r.text));
  assert(countAfter === countBefore, `replay created a transaction (${countBefore}->${countAfter})`);
  assert(tenderCountAfter === tenderCountBefore, `replay added tenders (${tenderCountBefore}->${tenderCountAfter})`);
  assert(ids.every((id) => id === txBefore[0]), `replay ids ${JSON.stringify(ids)} != winner ${txBefore[0]}`);
  assert(dupFlags.every(Boolean), `duplicate flag missing: ${JSON.stringify(dupFlags)}`);
  return { key: cap.key, winner: txBefore[0], replayTransactionIds: ids, duplicate: dupFlags, httpStatus: out.map((r) => r.status), txBefore: countBefore, txAfter: countAfter, tenderRowsBefore: tenderCountBefore, tenderRowsAfter: tenderCountAfter };
});

// LEG 14 — money invariant SQL for every transaction touched this run
await leg("14 money-invariant-sql", async () => {
  const windowRows = rows(`
    SELECT t.id, t.status, t.grand_total::text,
           count(tt.id)::text,
           coalesce(sum(tt.amount),0)::text,
           CASE WHEN t.idempotency_key LIKE 'web6:%' THEN 'true' ELSE 'false' END AS e2e_key
      FROM transactions t
      LEFT JOIN transaction_tenders tt ON tt.transaction_id=t.id
     WHERE t.organization_id='${ORG}' AND t.created_at >= '${runStart}'
     GROUP BY t.id, t.status, t.grand_total, t.idempotency_key
     ORDER BY t.created_at`);
  const foreignTenders = Number(sql(`
    SELECT count(*) FROM transaction_tenders tt
      JOIN transactions t ON t.id=tt.transaction_id
     WHERE t.organization_id <> '${ORG}' AND tt.created_at >= '${runStart}'`));
  const orgScope = Number(sql(`SELECT count(*) FROM transactions WHERE organization_id <> '${ORG}' AND created_at >= '${runStart}'`));
  const bad = [];
  let e2eTx = 0;
  let tenderRows = 0;
  let totalMoney = 0;
  for (const [id, status, grand, n, sum, e2e] of windowRows) {
    if (e2e !== "true") continue;
    e2eTx += 1;
    tenderRows += Number(n);
    totalMoney += Number(grand);
    if (status !== "completed") bad.push(`${id}:status=${status}`);
    if (Number(n) < 1) bad.push(`${id}:no-tenders`);
    if (Math.abs(Number(grand) - Number(sum)) > 0.005) bad.push(`${id}:sum=${sum}!=grand=${grand}`);
  }
  assert(bad.length === 0, `invariant failures: ${bad.join(",")}`);
  assert(foreignTenders === 0 && orgScope === 0, `org scope leak (tenders=${foreignTenders}, tx=${orgScope})`);
  return { runStart, e2eTransactions: e2eTx, tenderRows, totalMoney: totalMoney.toFixed(2), invariantFailures: bad, foreignOrgRows: foreignTenders + orgScope, perTx: windowRows.filter((r) => r[5] === "true") };
});

// ── close out ──────────────────────────────────────────────────────────────
const passed = legs.filter((l) => l.ok).length;
const results = {
  card: CARD,
  base: BASE_COMMIT,
  branch: BRANCH,
  server: "next start (prod build) :54332",
  db: "docker code-postgres-1 / bupos_test / org 5a1b…001",
  runStart,
  legs,
  passed,
  total: legs.length,
  consoleErrors,
};
writeFileSync(`${WORKDIR}/results.json`, JSON.stringify(results, null, 2));
console.log(`\n${passed}/${legs.length} legs passed; results -> ${WORKDIR}/results.json`);
await browser.close();
process.exit(passed === legs.length ? 0 : 1);
