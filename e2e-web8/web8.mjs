/**
 * WEB-8 (t_ab10a320) E2E driver — void / cash-desk / audit hardening.
 *
 * Runs against the PROD build (`next start`, :54332) on the local sandbox DB
 * (docker code-postgres-1 / bupos_test / org 5a1b…001 ONLY — never prod).
 * The WEB-4/5/6 money oracle is re-run separately via e2e-web8/run.mjs (the
 * recovered WEB-6 driver, unchanged legs); this file carries the WEB-8 legs:
 *
 *   00 reset · 01 cashier sale · 02 void via approval pad (PIN) · 03 void-once
 *   (idempotent replay + new-intent refusal) · 04 voided sale gone from the
 *   returns desk · 05 no-sale ledger + audit · 06 cashier drop refused ·
 *   07 drop lands with a cash_payout approval (burned) · 08 drawer math +
 *   invariants + console clean.
 *
 *   node e2e-web8/web8.mjs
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
const MANAGER_EMP = "5a1b0000-0000-4000-8000-000000000004";
const SECRET = "bupos-sandbox-customer-display-secret-0123456789";
const BASE_URL = "http://localhost:54332";
const WORKDIR = "e2e-web8";

const b64url = (b) => Buffer.from(b).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const STORE_TOKEN = `rs1.${ORG}.${b64url(createHmac("sha256", SECRET).update("bupos-register-store-v1\0" + ORG).digest())}`;
const TOKEN_URL = `${BASE_URL}/register?store=${STORE_TOKEN}`;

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

const runStart = new Date().toISOString();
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
    try { await page.screenshot({ path: `${WORKDIR}/fail-web8-${legs.length}.png` }); } catch { /* best-effort */ }
    return null;
  }
}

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

// Captured void server-action POSTs (1-arg shape: {transactionId, reason, ...})
const voidPosts = [];
page.on("request", (r) => {
  if (r.method() !== "POST") return;
  const action = r.headers()["next-action"];
  if (!action) return;
  try {
    const args = JSON.parse(r.postData() ?? "null");
    if (Array.isArray(args) && args.length === 1 && args[0]?.transactionId && typeof args[0]?.reason === "string") {
      voidPosts.push({ url: r.url(), actionId: action, body: r.postData(), args });
    }
  } catch { /* not JSON */ }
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
  await page.reload({ waitUntil: "domcontentloaded" });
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
async function padConfirm() { await T("pad-confirm").click(); }
async function waitReceipt() {
  await waitFor("receipt-stub", 30000);
  await page.waitForTimeout(200);
  return {
    sale: (await T("receipt-sale-number").innerText()).trim(),
    total: (await T("receipt-total").innerText()).trim(),
  };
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
function activeShiftId() {
  return sql(`SELECT id FROM shifts WHERE organization_id='${ORG}' AND status='open' ORDER BY opened_at DESC LIMIT 1`);
}
function activeRegisterSessionId() {
  return sql(`SELECT id FROM register_sessions WHERE organization_id='${ORG}' AND status='active' ORDER BY started_at DESC LIMIT 1`);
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

// SUBJECT: the sale this driver voids.
let subject = null;

// ── LEG 00: reset ──────────────────────────────────────────────────────────
await leg("00 volatile-state-reset", async () => {
  sql(`UPDATE shifts SET status='closed', closed_at=now(), closing_expected_cash=opening_float,
              closing_declared_cash=opening_float, closing_variance=0
        WHERE organization_id='${ORG}' AND status<>'closed';
       UPDATE register_sessions SET status='ended', updated_at=now()
        WHERE organization_id='${ORG}' AND status='active';
       UPDATE sessions SET expires_at=now() WHERE organization_id='${ORG}';`);
  sql(`UPDATE inventory_levels SET on_hand = GREATEST(on_hand, 100), updated_at = now()
        WHERE organization_id='${ORG}' AND location_id='${LOCATION}'
          AND product_variant_id IN (
            SELECT id FROM product_variants WHERE organization_id='${ORG}'
              AND sku IN ('SBX-CLASSICCREWTEE-M','SBX-WOOLBEANIE-M','SBX-HEAVYWEIGHTHOODIE-M')
          );`);
  return { reset: "shifts/sessions reset; E2E SKUs floored 100", runStart };
});

// ── LEG 01: cashier logs in, one cash sale committed (above void threshold) ─
await leg("01 cashier-sale-committed", async () => {
  await login();
  await addVariant("heavyweight-hoodie", "SBX-HEAVYWEIGHTHOODIE-M");
  const total = (await T("total").innerText()).trim();
  await openPad();
  await T("pad-quick-0").click(); // exact
  await padConfirm();
  const receipt = await waitReceipt();
  const tx = rows(`SELECT t.id, t.status, t.grand_total::text FROM transactions t
                    WHERE t.organization_id='${ORG}' ORDER BY t.created_at DESC LIMIT 1`);
  assert(tx.length === 1 && tx[0][1] === "completed", `sale not completed: ${JSON.stringify(tx)}`);
  subject = { id: tx[0][0], saleNumber: receipt.sale.replace(/^#/, ""), total, grand: Number(tx[0][2]) };
  await page.screenshot({ path: `${WORKDIR}/web8-receipt.png` });
  return { saleNumber: receipt.sale, transactionId: subject.id, grand: subject.grand, receiptTotal: receipt.total };
});

// ── LEG 02: cashier voids via the approval pad (manager PIN) ──────────────
await leg("02 void-via-approval-pad", async () => {
  assert(subject, "no subject sale");
  assert((await T("void-sale").count()) === 1, "Void Sale control missing on the receipt screen");
  await T("void-sale").click();
  const reasonDialog = page.locator('[role="dialog"][aria-label="Void reason"]');
  await reasonDialog.waitFor({ timeout: 10000 });
  await T("void-confirm").click();
  // cashier is not an approver → the manager pad must raise (ADR §5.1)
  await approveWithPin("135790");
  // back to the sell screen with the void notice
  await page.waitForTimeout(1500);
  assert((await T("receipt-stub").count()) === 0, "receipt still on screen after void");
  const notice = (await page.getByText(/Sale voided/).first().innerText().catch(() => "")) || "";
  assert(/Sale voided/.test(notice), `void notice missing (got: ${notice})`);
  assert(voidPosts.length >= 1, "no void server-action POST captured");
  const tx = rows(`SELECT status FROM transactions WHERE id='${subject.id}'`);
  assert(tx[0][0] === "voided", `status ${tx[0][0]}`);
  const voids = rows(`SELECT id, reason, card_refund_pending::text, receipt_body->'transaction'->>'grand_total'
                        FROM transaction_voids WHERE transaction_id='${subject.id}'`);
  assert(voids.length === 1, `voids rows ${voids.length}`);
  assert(Number(voids[0][3]) === subject.grand, `frozen grand ${voids[0][3]} != ${subject.grand}`);
  const audit = rows(`SELECT count(*) FROM audit_events
                       WHERE event_kind='transaction_voided' AND entity_id='${subject.id}'`);
  assert(Number(audit[0][0]) === 1, `audit rows ${audit[0][0]}`);
  const exc = rows(`SELECT exception_code, status FROM register_session_exceptions
                     WHERE register_session_id='${activeRegisterSessionId()}'
                     ORDER BY created_at DESC LIMIT 1`);
  assert(exc.length === 1 && exc[0][0] === "transaction_void" && exc[0][1] === "consumed",
    `exception not burned as transaction_void: ${JSON.stringify(exc)}`);
  await page.screenshot({ path: `${WORKDIR}/web8-voided.png` });
  return {
    transactionId: subject.id, status: "voided", voidRows: voids.length,
    void: { reason: voids[0][1], cardRefundPending: voids[0][2], frozenGrand: voids[0][3] },
    auditRows: 1, exception: exc[0], notice,
    capturedAction: { url: voidPosts[0].url, hasException: typeof voidPosts[0].args[0].approvalExceptionId === "string" },
  };
});

// ── LEG 03: void-once — replay resolves; a NEW intent is refused ──────────
await leg("03 void-once-replay-and-refusal", async () => {
  assert(voidPosts.length >= 1, "no captured void POST");
  const cap = voidPosts[0];
  const out = await page.evaluate(async ({ url, actionId, body }) => {
    const r = await fetch(url, {
      method: "POST",
      headers: { "Next-Action": actionId, "Content-Type": "text/plain;charset=UTF-8", "Accept": "text/x-component" },
      body, credentials: "include",
    });
    return { status: r.status, text: await r.text() };
  }, { url: cap.url, actionId: cap.actionId, body: cap.body });
  assert(/"duplicate":true/.test(out.text), `same-intent replay did not resolve to the winning void: ${out.text.slice(0, 200)}`);
  // a DIFFERENT intent, with a FRESH valid approval, must be refused by the
  // store's once-guard itself (proves the rule lives below the approval layer).
  const sessionId = activeRegisterSessionId();
  const freshExc = sql(`INSERT INTO register_session_exceptions
      (id, register_session_id, exception_code, status, approved_by, approved_amount, expires_at)
    VALUES (gen_random_uuid(), '${sessionId}', 'transaction_void', 'pending', '${MANAGER_EMP}', NULL, now() + interval '10 minutes')
    RETURNING id`).split("\n")[0];
  const args2 = [ { ...cap.args[0], intentId: `e2e-second-intent:${Date.now()}`, approvalExceptionId: freshExc } ];
  const out2 = await page.evaluate(async ({ url, actionId, body }) => {
    const r = await fetch(url, {
      method: "POST",
      headers: { "Next-Action": actionId, "Content-Type": "text/plain;charset=UTF-8", "Accept": "text/x-component" },
      body, credentials: "include",
    });
    return { status: r.status, text: await r.text() };
  }, { url: cap.url, actionId: cap.actionId, body: JSON.stringify(args2) });
  assert(/already voided/i.test(out2.text), `second intent not refused by the store: ${out2.text.slice(0, 200)}`);
  // the refusal rolled back the burn too — approval atomicity
  const freshStatus = rows(`SELECT status FROM register_session_exceptions WHERE id='${freshExc}'`)[0][0];
  assert(freshStatus === "pending", `refused void consumed its approval (${freshStatus})`);
  const voids = rows(`SELECT count(*) FROM transaction_voids WHERE transaction_id='${subject.id}'`);
  assert(Number(voids[0][0]) === 1, `voids after replays ${voids[0][0]}`);
  const status = rows(`SELECT status FROM transactions WHERE id='${subject.id}'`);
  assert(status[0][0] === "voided", `status after replays ${status[0][0]}`);
  return { sameIntentDuplicate: true, secondIntentRefused: "already voided", approvalRolledBack: "pending", voidRowsAfter: 1, status: "voided" };
});

// ── LEG 04: the voided sale is gone from the returns desk ─────────────────
await leg("04 voided-sale-gone-from-returns-desk", async () => {
  await freshSelling();
  await page.getByRole("button", { name: /Returns/ }).first().click();
  await waitFor("return-desk");
  const qBox = T("return-query");
  const qInput = (await qBox.evaluate((el) => el.tagName)) === "INPUT" ? qBox : qBox.locator("input").first();
  await qInput.fill(subject.saleNumber);
  await T("return-lookup-btn").click();
  await page.waitForTimeout(1200);
  const err = (await T("return-error").innerText().catch(() => "")).replace(/\s+/g, " ").trim();
  assert(err.length > 0, "desk resolved a voided sale (no refusal shown)");
  assert(/not found|completed|voided/i.test(err), `refusal text unexpected: ${err}`);
  await T("return-close").click();
  await page.waitForTimeout(400);
  return { saleNumber: subject.saleNumber, refusal: err };
});

// ── LEG 05: no-sale lands a ledger row + audit; no money moves ────────────
await leg("05 no-sale-ledger-and-audit", async () => {
  const shiftId = activeShiftId();
  assert(shiftId, "no open shift");
  const before = Number(sql(`SELECT count(*) FROM shift_no_sales WHERE shift_id='${shiftId}'`));
  const res = await postCashDesk({ action: "no_sale", shift_id: shiftId, reason: "E2E web8 drawer check" });
  assert(res.status === 200 && res.json?.noSaleId, `no_sale refused: ${JSON.stringify(res)}`);
  const after = Number(sql(`SELECT count(*) FROM shift_no_sales WHERE shift_id='${shiftId}'`));
  assert(after === before + 1, `shift_no_sales ${before}->${after}`);
  const audit = rows(`SELECT count(*) FROM audit_events WHERE event_kind='shift_no_sale' AND payload->>'shift_id'='${shiftId}'`);
  assert(Number(audit[0][0]) >= 1, "no shift_no_sale audit");
  const money = rows(`SELECT count(*) FROM pay_in_outs WHERE shift_id='${shiftId}'`);
  assert(Number(money[0][0]) === 0, "no-sale moved money");
  return { noSaleId: res.json.noSaleId, rows: `${before}->${after}`, auditRows: Number(audit[0][0]), moneyRows: 0 };
});

// ── LEG 06: drop with a cash_payout approval lands ledger + audit ────────
// (approved leg runs FIRST: the route's 3-per-5-min limiter is shared with
// the refusal probe below, so the accepted drop must not race the bucket.)
await leg("06 drop-with-approval-lands", async () => {
  const shiftId = activeShiftId();
  const sessionId = activeRegisterSessionId();
  const excId = sql(`INSERT INTO register_session_exceptions
                      (id, register_session_id, exception_code, status, approved_by, approved_amount, expires_at)
                    VALUES (gen_random_uuid(), '${sessionId}', 'cash_payout', 'pending', '${MANAGER_EMP}', 200, now() + interval '10 minutes')
                    RETURNING id`).split("\n")[0];
  assert(excId, "exception mint failed");
  const res = await postCashDesk({
    action: "drop", shift_id: shiftId, amount: 40, reason: "E2E drop (approved)", approval_id: excId,
  });
  assert(res.status === 200 && res.json?.dropId, `approved drop refused: ${JSON.stringify(res)}`);
  const drop = rows(`SELECT direction, amount::text FROM pay_in_outs WHERE id='${res.json.dropId}'`);
  assert(drop.length === 1 && drop[0][0] === "drop" && Number(drop[0][1]) === 40, `drop row ${JSON.stringify(drop)}`);
  const audit = rows(`SELECT count(*) FROM audit_events WHERE event_kind='cash_drop' AND payload->>'pay_in_out_id'='${res.json.dropId}'`);
  assert(Number(audit[0][0]) === 1, `cash_drop audit ${audit[0][0]}`);
  const burned = rows(`SELECT status FROM register_session_exceptions WHERE id='${excId}'`);
  assert(burned[0][0] === "consumed", `exception not burned: ${burned[0][0]}`);
  await page.screenshot({ path: `${WORKDIR}/web8-cashdesk.png` });
  return { dropId: res.json.dropId, direction: "drop", amount: 40, auditRows: 1, exception: "consumed" };
});

// ── LEG 07: cashier drop without approval is refused ──────────────────────
await leg("07 drop-without-approval-refused", async () => {
  const shiftId = activeShiftId();
  const dropsBefore = Number(sql(`SELECT count(*) FROM pay_in_outs WHERE shift_id='${shiftId}' AND direction='drop'`));
  const res = await postCashDesk({ action: "drop", shift_id: shiftId, amount: 40, reason: "E2E drop (no approval)" });
  assert(res.status === 403, `expected 403, got ${res.status}: ${JSON.stringify(res)}`);
  assert(/approval/i.test(res.json?.error ?? ""), `refusal text: ${res.json?.error}`);
  const dropsAfter = Number(sql(`SELECT count(*) FROM pay_in_outs WHERE shift_id='${shiftId}' AND direction='drop'`));
  assert(dropsAfter === dropsBefore, `refused drop wrote a row (${dropsBefore}->${dropsAfter})`);
  return { http: res.status, error: res.json.error, dropRowsBefore: dropsBefore, dropRowsAfter: dropsAfter };
});

// ── LEG 08: drawer math + org scope + invariants + console ───────────────
await leg("08 drawer-math-and-invariants", async () => {
  const shift = rows(`SELECT id, opening_float::text FROM shifts WHERE organization_id='${ORG}' AND status='open' ORDER BY opened_at DESC LIMIT 1`);
  assert(shift.length === 1, "no open shift");
  const [shiftId, openingFloat] = shift[0];
  const cashTendered = Number(sql(`SELECT coalesce(sum(tt.amount),0)::text FROM transaction_tenders tt
      JOIN transactions t ON t.id=tt.transaction_id
     WHERE t.organization_id='${ORG}' AND t.register_session_id='${activeRegisterSessionId()}'
       AND t.status='completed' AND tt.tender_type='cash'`));
  const changeGiven = Number(sql(`SELECT coalesce(sum(change_due),0)::text FROM transactions
     WHERE organization_id='${ORG}' AND register_session_id='${activeRegisterSessionId()}' AND status='completed'`));
  const payIn = Number(sql(`SELECT coalesce(sum(amount),0)::text FROM pay_in_outs WHERE shift_id='${shiftId}' AND direction='pay_in'`));
  const payOut = Number(sql(`SELECT coalesce(sum(amount),0)::text FROM pay_in_outs WHERE shift_id='${shiftId}' AND direction <> 'pay_in'`));
  const expected = Number(openingFloat) + cashTendered - changeGiven + payIn - payOut;

  // the voided sale must contribute NOTHING on either side
  const voidedInCompleted = Number(sql(`SELECT count(*) FROM transactions WHERE id='${subject.id}' AND status='completed'`));
  assert(voidedInCompleted === 0, "voided sale still counted as completed");
  const voidedTenderInCompleted = Number(sql(`SELECT count(*) FROM transaction_tenders tt
      JOIN transactions t ON t.id=tt.transaction_id WHERE t.id='${subject.id}' AND t.status='completed'`));
  assert(voidedTenderInCompleted === 0, "voided sale's tender counted as completed");

  const windowRows = rows(`SELECT t.id, t.status, t.grand_total::text,
                                  count(tt.id)::text, coalesce(sum(tt.amount),0)::text
                             FROM transactions t LEFT JOIN transaction_tenders tt ON tt.transaction_id=t.id
                            WHERE t.organization_id='${ORG}' AND t.created_at >= '${runStart}'
                            GROUP BY t.id, t.status, t.grand_total ORDER BY t.created_at`);
  const bad = [];
  for (const [id, status, grand, trows, tsum] of windowRows) {
    if (Number(trows) < 1) bad.push(`${id}:no-tenders`);
    if (Math.abs(Number(grand) - Number(tsum)) > 0.005) bad.push(`${id}:sum=${tsum}!=grand=${grand}`);
    if (!["completed", "voided"].includes(status)) bad.push(`${id}:status=${status}`);
  }
  assert(bad.length === 0, `invariant failures: ${bad.join(",")}`);
  const foreign = Number(sql(`SELECT count(*) FROM transactions WHERE organization_id <> '${ORG}' AND created_at >= '${runStart}'`));
  assert(foreign === 0, `foreign tx rows ${foreign}`);
  // The only tolerated console noise is the INTENTIONAL 403 refusal leg 06
  // provoked (expected refusal is asserted there via HTTP status + message).
  const unexpectedErrors = consoleErrors.filter((e) => !/status of 403 \(Forbidden\)/.test(e));
  assert(unexpectedErrors.length === 0, `console errors: ${JSON.stringify(unexpectedErrors.slice(0, 3))}`);
  return {
    openingFloat: Number(openingFloat), cashTendered: Number(cashTendered.toFixed(2)),
    changeGiven: Number(changeGiven.toFixed(2)), payIn, payOut, expectedCash: Number(expected.toFixed(2)),
    voidedExcludedBothSides: true, windowTxRows: windowRows.length, invariantFailures: bad, foreignOrgRows: foreign,
  };
});

// ── close out ──────────────────────────────────────────────────────────────
const passed = legs.filter((l) => l.ok).length;
const results = {
  card: CARD, base: BASE_COMMIT, branch: BRANCH,
  server: "next start (prod build) :54332",
  db: "docker code-postgres-1 / bupos_test / org 5a1b…001",
  runStart, legs, passed, total: legs.length, consoleErrors,
};
writeFileSync(`${WORKDIR}/results-web8.json`, JSON.stringify(results, null, 2));
console.log(`\n${passed}/${legs.length} WEB-8 legs passed; results -> ${WORKDIR}/results-web8.json`);
await browser.close();
process.exit(passed === legs.length ? 0 : 1);
