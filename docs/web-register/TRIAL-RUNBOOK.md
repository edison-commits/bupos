# BUPOS web-register — cash-trial runbook (WEB-11, card t_43dd7c3b)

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
