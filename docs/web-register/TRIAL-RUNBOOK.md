# BUPOS register rehearsal runbook

- **Part 1: full-day rehearsal in the store.** On the store's own computer, printer and cash drawer. Start here.
- **Part 2: 20-minute sandbox trial.** The older scripted check on a developer machine. Run it first if the register code has changed.

---

# Part 1: Full-day rehearsal in the store

**Goal:** run one complete trading day, open to close, with the store's real products on the store's
real equipment, before any customer depends on it. Allow a full day, with one cashier and one manager.
Keep the current system (QuickBooks POS) as the real till all day. BUPOS runs beside it.

**Status: not yet run.** Written 2026-12-26, updated 2026-12-27, from a read of the code. The steps marked **[unproven]**
have never been tried on store equipment, so finding out is the point of the step.

## 1.1 What the register cannot do yet

Checked in the code on 2026-12-27. Plan around these rather than discovering them at the counter.

| Missing on the register screen | What to do during the rehearsal |
|---|---|
| Print, email or reprint a receipt | Write down each sale's receipt code. Try step 9 for printing. |
| Open the cash drawer | Use the drawer key. |
| Look up a customer, discount a whole sale, hold a sale, promo codes, layaway | Note each time you needed one. |

If a missing item would stop the store trading, that is a **FIX FIRST** result. Do not work around it silently.

## 1.2 Before the day

**There is no practice mode.** Every sale rung on the live site is recorded for good. Use a store account
that holds no real sales, and never the account whose sales history matters.

1. **Confirm the import fix is live.** Back office → **Products** → **Import CSV**. The dialog must say "Adds new items with their prices and stock counts." If it does not, stop.
2. **Export from QuickBooks POS.** Item List → **I Want To** → **Export to Excel**, all inventory items. Include item number, item name, department, attribute, size, cost, regular price, UPC and on-hand quantity.
   Before saving, format the UPC column as a number with no decimals, or Excel shortens the barcodes. Then **Save As → CSV UTF-8**. Keep the original file.
3. **Try 10 rows first.** Make a copy with only 10 items and import it. Before pressing Import, read **Columns matched** and **Columns not used**. The QuickBooks column names were matched from public descriptions, not from this store's file, so this is the check that they are right.
   Compare price, size, color, barcode and stock with QuickBooks for all 10.
4. **Import the full file.** Items already loaded are skipped, so the first 10 are safe to include. Write down:

   | | QuickBooks | BUPOS |
   |---|---|---|
   | Number of items | | |
   | Total units in stock | | |
   | Rows skipped, and why | | |

   - Stock below zero comes in as 0. Count those items by hand.
   - Stock goes to the location you are working in. The result message names it.
   - Items that already exist are never changed, so a second import does not correct prices or stock.
     To set stock, costs, reorder points or item numbers on items already loaded, use **Update from CSV** on the same page.
     It finds each item by UPC or item number, and asks which store the stock belongs to. Prices are compared and reported, not changed.
   - The site allows three password checks in five minutes. If it says there were too many, wait five minutes, then press **Continue**.
5. **Set up the register computer.** Back office → **Settings** → copy the register terminal link, and open it in Chrome or Edge in a normal window, not a private one. Go through [KIOSK.md](KIOSK.md) checks 1 to 7. Set the computer to sleep **never**.
6. **Test the equipment outside BUPOS.** Print a Windows test page on the receipt printer. Open the drawer with its key. Scan a barcode into Notepad: the digits must match the label, and the cursor should drop to a new line.

## 1.3 The day

Fill in **PASS**, or write exactly what you saw. Keep a paper tape: time, receipt code, total, cash or card.

### Opening

| # | Do this | Expected | Result |
|---|---|---|---|
| 1 | Restart the computer and open the register link. | The tap-your-name screen appears with the right store and staff. | |
| 2 | Count the starting cash. The cashier taps their name and enters it. Try leaving it blank first. | Blank is refused. After a real amount the selling screen opens. | |
| 3 | Scan 10 items from different shelves, then clear the cart. | Each scan adds the right item, size and price. | |
| 4 | Search for an item with no barcode. | It is found by name and by SKU. | |
| 5 | Compare the stock on 5 items with the shelf. | It matches what QuickBooks said. If no counts are loaded, every item shows 0 and can still be sold. | |
| 6 | From the cashier menu, record $20 cash in, then $20 cash out. | Both are accepted, with a manager's approval if the amount needs one. | |

### Trading

| # | Do this | Expected | Result |
|---|---|---|---|
| 7 | Ring a cash sale with change due. Take the cash, open the drawer with the key, give change. | Change on screen matches the change you count out. | |
| 8 | Ring a card sale. Charge the card on the store's own terminal, then record it as **CREDIT (external terminal)**. | Both show the same amount. BUPOS does not charge the card itself. | |
| 9 | **[unproven]** On a finished receipt press **Ctrl+P** and choose the receipt printer. | Write down what comes out, including nothing useful. This decides whether receipt printing must be built before opening. | |
| 10 | Pay one sale part cash, part card. | One receipt with two payment lines. | |
| 11 | Return one item from sale 7. Then exchange another item for a dearer one, paid in cash. | The refund is right, and stock on that item goes up by one. The exchange asks only for the difference, and the receipt lists both items. | |
| 12 | Void a sale. The manager approves it with their PIN. | The sale shows as voided. | |
| 13 | Compare the tax on 3 sales with QuickBooks. Include an item taxed differently, if the store has one. | Same tax to the cent. | |
| 14 | Unplug the internet and ring 2 cash sales. Plug it back in. | Both queue, then send themselves within a minute. Each appears once. | |
| 15 | With one item in the cart, close the browser and open it again. | You can carry on selling and no finished sale is lost. | |
| 16 | At the busiest hour, copy every real QuickBooks sale into BUPOS for 30 minutes. | The cashier keeps up. Note anything slower than QuickBooks. | |
| 17 | Use the cashier menu to switch to a second cashier, then sell. | The drawer stays open, and the new sale shows the second person's name. | |

### Closing

| # | Do this | Expected | Result |
|---|---|---|---|
| 18 | Check the register for unsent sales. | It says nothing is pending. | |
| 19 | Work out the cash from the paper tape: starting cash, plus cash sales and cash in, less change, cash refunds and cash out. For an exchange, count only the difference that changed hands. | Write the figure down before looking at the screen. | |
| 20 | On the register, open the cashier menu and choose to count and close. Count the drawer and enter the amount, but do not confirm yet. | The expected cash matches step 19 to the cent. | |
| 21 | **[unproven]** Before closing, open `/admin/shift-close` in the back office, press **Print Z-Report** and choose the receipt printer. | It prints and can be read. | |
| 22 | Confirm the close on the register. | The over or short amount equals the real difference. | |
| 23 | Open `/admin/reports/ledger` → **Today** → **Run**. Compare with the paper tape, then **Export CSV**. | Sales, returns and voids all match, and the file opens in Excel. | |
| 24 | Check the stock of 5 items you sold. | Opening stock, less sales, plus returns. | |

## 1.4 Result

| | |
|---|---|
| Date, store, cashier, manager | |
| Computer, browser, printer and drawer models | |
| Steps passed, out of 24 | |
| Cash variance | |
| Did the ledger match the tape? | |
| Did receipts print? Did anything open the drawer? | |
| Features missed, and how often | |
| **Verdict: OPEN / FIX FIRST** | |

Any wrong total, lost or doubled sale, wrong tax, or stock that does not add up means **FIX FIRST**,
whatever the other steps say.

## 1.5 Afterwards

- Practice sales have moved the stock counts, and importing again will not reset them. Before real
  trading, use **Products** → **Update from CSV** with a fresh export and tick "Also replace counts that
  changed in BUPOS", or do a stocktake.
- Export from QuickBooks again as close to opening day as possible, because its counts keep changing.
- To stop at any time, close the browser. QuickBooks is still the real till.

---

# Part 2: 20-minute sandbox trial

**Cash-trial runbook (WEB-11, card t_43dd7c3b)**

**Read this top to bottom. No prior knowledge assumed. Total trial time: ~20 minutes.**
Everything below runs on the **local sandbox only** — see *Rollback / blast radius* at the end.

---

## 1. What you are testing

The web register (sell → pay → refund/void → cash desk → day close → back-office ledger) on the
`web-register/web11-cash-trial-rehearsal` branch of `/srv/hermes/repos/bupos`, worktree
`/srv/hermes/repos/bupos/.worktrees/t_43dd7c3b`, base master `af6d484`. The full trial-day script
below was **rehearsed end-to-end by the agent on a clean sandbox: 12/12 legs PASS**, day
`SALES 4 $331.59 · RETURNS 1 $27.18 · VOIDS 1 $32.61 · NO SALE 1`, drawer Z variance `0.00`
(evidence: `docs/evidence/t_43dd7c3b.md`, `e2e-web11/results.json`). Your pass is the human
confirmation tap-for-tap.

## 2. One-time setup (per trial session)

Open a terminal **in the worktree**:

```bash
cd /srv/hermes/repos/bupos/.worktrees/t_43dd7c3b
```

**a) Sandbox database up** (docker Postgres, container `code-postgres-1`, db `bupos_test` —
already running on this machine; if it was stopped: `docker start code-postgres-1`).

**b) Fresh trial day (optional but recommended)** — resets all sales/shifts to pristine:

```bash
docker exec -i code-postgres-1 psql -U postgres \
  < e2e-web11/bin/reset-db.sql
cd code && PATH=../e2e-web11/bin:$PATH npm run docker:migrate && unset NODE_OPTIONS; set -a; . ./.env.sandbox; set +a
node supabase/seed/sandbox-seed.mjs; cd ..
```
(Expect `98` migrations applied and a `[sandbox-seed] OK {...}` line. The reset psql runs
WITHOUT `-d bupos_test`: the script drops and recreates `bupos_test` itself, so connecting
to it would fail with `cannot drop the currently open database` and leave the day un-reset.)

**c) Build (skip if `code/.next/BUILD_ID` already exists):**

```bash
e2e-web11/build.sh            # ~1–2 min, ends with the route table
```

**d) Serve (leave running — this is the till):**

```bash
e2e-web11/serve.sh            # serves the prod build on http://localhost:54333
```

## 3. The URLs and logins (the whole secret sheet)

| Surface | URL | Who | Credential |
|---|---|---|---|
| Register (till) | `http://localhost:54333/register?store=rs1.5a1b0000-0000-4000-8000-000000000001.36KZIpaHQ4pOYmWYrOHwYsECiTOkEFNOymPY-Z-NY_k` | Cashier **Casey C.** | tap the name — no PIN needed in the sandbox seed (PIN `1234` also works if a pad asks) |
| Manager approvals (in-register pad) | — | **Morgan M.** | PIN `135790` |
| Owner / back office | `http://localhost:54333/login` → `/admin/...` | **Olivia O.** | email `owner@bupos-sandbox.test`, password `Sandbox!Owner1`, PIN `246810` |
| Manager back office (alt) | same `/login` | **Morgan M.** | email `manager@bupos-sandbox.test`, password `Sandbox!Manager1` |

The long `?store=…` token is the device-pairing token (HMAC of the org id under
`CUSTOMER_DISPLAY_SECRET` in `code/.env.sandbox`). If it ever stops working, mint a fresh one:

```bash
node -e 'const{createHmac}=require("crypto");const O="5a1b0000-0000-4000-8000-000000000001",S=process.env.CUSTOMER_DISPLAY_SECRET;const b=x=>Buffer.from(x).toString("base64").replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"");console.log("rs1."+O+"."+b(createHmac("sha256",S).update("bupos-register-store-v1\0"+O).digest()))'
```
(run with the env from step 2b still exported; then reload the register URL with the new token).

**Kiosk posture (from `docs/web-register/KIOSK.md` — 60-second version):**
- Use a **regular (non-private) browser window with a persistent profile** — the offline queue,
  cart drafts and device binding live in the browser's IndexedDB/localStorage; private mode
  silently drops them. The session-open probe must show the status pill **Ready**.
- **One browser window per register.** Keep the OS clock synced (the header clock shows drift).
- Losing the session is normal: you land back on the tap-your-name screen with a notice — just
  sign in again; never bypass that screen.

## 4. The trial script — tap list. Fill the Results column as you go.

`PASS` = the step behaved exactly as described. Any deviation: write what you saw, verbatim, in Notes.

Open the **register URL** from §3 in the browser. Sale prices come from the seeded catalog
(Hoodie $59.99, Tee $24.99, Beanie $29.99, +8.75 % tax).

| # | Step — do exactly this | Expected | Result PASS/DEV | Notes (verbatim) |
|---|---|---|---|---|
| A | Tap **Casey C.** → console opens. Tap **Heavyweight Hoodie**, **Classic Crew Tee**, **Wool Beanie** → **TAKE PAYMENT** → numpad shows due → tap the **0** quick-key (exact) → **Confirm payment**. | Receipt stub: total **$125.03**, change **$0.00**, tender CASH. | | |
| B | **New sale** → ring the same 3 items → **TAKE PAYMENT** → type `126.03` on the numpad → pad shows change **$1.00** → **Confirm payment**. | Receipt: change **$1.00**; tender row shows cash 126.03 / change 1.00. | | |
| C | **New sale** → ring **Classic Crew Tee twice** (total $54.35) → **TAKE PAYMENT** → type `40` → balance shows $14.35 → **CREDIT (external terminal)** → **Record credit** → balance $0.00 → **Confirm payment**. | One receipt, TWO tender rows: CASH 40.00 + CARD 14.35, change $0.00. | | |
| D | **Returns / Exch (desk)** → enter sale A's number (the 8-character code under the receipt barcode, e.g. `XXXXXXXX`) → **Look up sale** → on the Tee line tap **+** once (qty 1) → **Continue** → reason `trial` → **Commit return**. | Refund ≈ **$27.18 to CASH**; desk confirms; selling screen tile stock for the Tee is **one higher** than before (tile counts refresh within ~30 s — reload the page once if it looks stale). | | |
| E | In the returns desk again for sale A: try to return **more units of the Tee line than remain** (the stepper caps at the exact remainder — the server re-verifies on every commit and refuses any excess). | The desk/stepper enforces the exact remaining count; a committed excess is refused with **“Only N of \<name\> remain available”**. | | |
| F | Ring one **Wool Beanie** sale → on its receipt **Void Sale** → reason `trial` → **Confirm** → the manager pad raises → type **135790** → **Approve**. Then open the returns desk and look up that sale's number. | Notice **“Sale voided”**; sale status `voided`; the returns desk refuses it (**“No completed sale matches that number”**). A second void of the same sale is refused (once-only). | | |
| G | **No cash-desk console exists on `/register` in this build** (the End-of-day / Close-shift / Pay in-out rails are not mounted; WEB-11). Execute the drop the agent-verified way — the path `e2e-web11/results.json` leg G proves: mint a `cash_payout` approval exception for the register session, then `POST /api/cash-drawer` with `{"action":"drop","shift_id":"<shift>","amount":20,"reason":"bank deposit","approval_id":"<exception id>"}`. | Drop recorded: a `pay_in_outs` row `direction='drop'` amount **20.00** plus the `cash_drop` audit; the approval exception is consumed; drawer expected cash drops by $20. | | |
| H | Kill the server: in the serve terminal press `Ctrl-C`. On the still-open register, ring a **Classic Crew Tee** → **TAKE PAYMENT** → exact → **Confirm**. The commit fails offline — the sale **queues** (receipt/outbox shows the queued state). Restart `e2e-web11/serve.sh`, wait ≤30 s. | After the server returns, the queue **drains by itself** and the sale appears completed exactly once (outbox pill: “nothing pending”). | | |
| I | Log in at `/login` as Olivia → open `http://localhost:54333/admin/reports/ledger` → preset **Today** → **Run**. Compare against your paper tape (A,B,C + H sales; D refund; F void). Then **Export CSV** on the DAY view and open the file. | Headline **SALES 4 · RETURNS 1 · VOIDS 1 · NO SALE 1** with the same dollar totals as your tape; the ledger numbers tie to the tape; the CSV opens and matches the on-screen table. | | |

**Optional Z (owner, proves the drawer close):** `/admin/shift-close` → *Expected Cash in Drawer*
is shown → count = type the same number in **Cash Counted in Drawer** → variance must read
**+$0.00 / Perfect match** → **Close Shift** → confirm with Olivia's password. The DRAWER tab on
the ledger then shows the closed shift with variance `0.00`.

## 5. Results summary (fill in)

| Trial | Result | Deviations (verbatim) |
|---|---|---|
| Date / time | | |
| Steps PASS (of A–I) | | |
| Day totals tie to tape? | | |
| Ledger CSV opens & matches? | | |
| Overall verdict (SHIP / FIX FIRST) | | |

## 6. Rollback / blast radius

- **Nothing is deployed.** No push, no production, no cloud — the branch
  `web-register/web11-cash-trial-rehearsal` is local to this repo, the sandbox serves from the
  worktree on port 54333 only.
- **The sandbox is disposable.** The database `bupos_test` inside docker container
  `code-postgres-1` can be wiped and rebuilt at any time with the three commands in §2b; nothing
  outside that container and the worktree directory is touched.
- To stop: `Ctrl-C` the serve terminal. To forget the trial ever happened: re-run §2b
  (fresh DB → migrations → seed) — a pristine trial day, every time.

*Runbook card: t_43dd7c3b · rehearsed 2026-11-28 · 12/12 legs · battery: lint/tsc/check:all rc0 ·
unit 1529/1531 (2 documented standing pins) · integration 53/53 · oracles 16/16 + 9/9 + 12/12 ·
prod build rc0.*
