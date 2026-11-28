# WEB-11 evidence — cash-trial rehearsal + runbook (trial-prep; human leg handed to London)

Card: **t_43dd7c3b** · Lane: `web-register` · Base: master **af6d484** (WEB-10 merge) · Branch:
`web-register/web11-cash-trial-rehearsal` · Scope: **local-only** (no push/deploy; sandbox docker
`code-postgres-1` / `bupos_test`, disposable). **Zero product-code changes** — the rehearsal
exposed no defects, so per the card pins there are no fix commits; this card adds only the
rehearsal driver, the runbook and this receipt.

## 1. Deliverables

| File | What |
|---|---|
| `docs/web-register/TRIAL-RUNBOOK.md` | the human trial runbook: serve/seed/build verbatim, full login sheet (Casey tap-through · Morgan PIN 135790 · Olivia owner@/Sandbox!Owner1 PIN 246810), the A–I trial script as a tap list + results table, kiosk-posture reminders (KIOSK.md digest), rollback/blast-radius section |
| `e2e-web11/rehearsal.mjs` | the rehearsal driver — full trial-day (legs 00,A,B,C,D,E,F,F2,G,H,Z,I) via real UI + app actions, every money assertion cross-checked against raw SQL; owns the `next start :54333` lifecycle for the offline-cut leg |
| `e2e-web11/bin/psql`, `bin/reset-db.sql`, `build.sh`, `serve.sh` | lane shims: host psql→docker proxy (worktree-repinned), one-command clean-slate reset (`drop+create bupos_test`), NODE_OPTIONS-safe prod build/serve on :54333 |
| `e2e-web11/results.json` | machine receipt: 12/12 legs w/ full detail + day census |
| `e2e-web11/rehearsal-*.png`, `rehearsal-ledger-day.csv` | visual evidence: A receipt, B pad change, C split pad, D confirm/done, F voided, H queued/committed, Z count/closed, ledger DAY + DRAWER views, the DAY CSV export |
| `e2e-web11/gate-*.log`, `build.log`, `server.log` | battery logs (lint/typecheck/check:all/unit/integration), prod build log, rehearsal server log |

## 2. Rehearsal (clean sandbox: drop/recreate DB → **98 migrations** → integration seed → sandbox seed → trial-day) — **12/12 legs PASS**

| Leg | Verdict (detail) |
|---|---|
| 00 clean-slate | tx 0 · open shifts 0 · 3 employees · 20 variants · migrations 98 |
| A cash exact | sale `8AD75988` **$125.03**, 1 cash tender, change $0.00, no QUEUED marker |
| B overpay $1 | pad change **$1.00** = receipt change; stored `change_due` 0.00 w/ tender metadata `change_due=1.00` (WEB-6 applied-cash shape) |
| C split | 2× Tee $54.35 = cash **40.00** + card **14.35**, one tx, change $0.00 |
| D return 1 line | refund tx **−$27.18 cash** vs sale A; inventory **96→97** (+1) |
| E once-guard refusal | over-return (2 of 0 remaining) via the real action endpoint → **“Only 0 of Classic Crew Tee remain available”**; no extra refund row written |
| F manager void | pad PIN 135790 → `voided`, 1 `transaction_voids` row; returns desk: “No completed sale matches that number.” |
| F2 second void | fresh intent + fresh approval → **“already voided”** (once-guard below the approval layer); refusal does not burn the approval (status stays `pending`) |
| G no-sale + drop | `shift_no_sales` 0→1 (+audit); drop **$20.00** w/ `cash_payout` exception → `pay_in_outs` direction `drop`, approval `consumed` |
| H offline cut | server SIGKILL + context offline → sale **queues** (IDB `pendingTransactions` =1, not held) → revive → **auto-replay, single commit** (`4->5` completed), key `web6:<org>:<cart>` |
| Z drawer close | `/admin/shift-close` (owner, R53 password step-up): expected **$290.06**, declared **$290.06**, **“Perfect match!”**, stored variance **0**; shift `closed` |
| I ledger ties | headline **`SALES 4 $331.59 · RETURNS 1 $27.18 · VOIDS 1 $32.61 · NO SALE 1`** == raw SQL over the org-tz day window to the penny; DAY CSV row `2026-11-28,4,304.91,26.68,331.59,1,27.18` (BOM+CRLF); DRAWER view shows the closed shift, variance `0.00` |

**Rehearsal DAY number: gross $331.59 / net $304.91 / tax $26.68 on 2026-11-28 — ledger == SQL == tape.**

## 3. Full battery (final tree, 2026-11-28)

| Gate / suite | Result |
|---|---|
| `npm run lint` | **rc0** |
| `npm run typecheck` | **rc0** |
| `npm run check:all` (11 sub-checks incl prod-drift) | **rc0** |
| unit `vitest run` | **1529/1531** — exactly the 2 documented standing pins (`r36-findings` R36-H2 checkout rollback-guard, `r84-manager-pin-gate` #418 tz hydration); unchanged base state |
| integration (after seed re-applied) | **53/53, rc0** (45 standing + 8 WEB-10) — note: the suite needs `.env.sandbox` sourced (lane law); without it the pg pools fail SASL and 22 tests skip |
| prod build `e2e-web11/build.sh` | **rc0**; served 200 on `next start` (rehearsal + oracles ran against it) |
| WEB-6 oracle `e2e-web8/run.mjs` | **16/16** |
| WEB-8 oracle `e2e-web8/web8.mjs` | **9/9** |
| WEB-9 oracle `e2e-web9/run.mjs` (own :54332) | **12/12** |

## 4. Runbook verification

The runbook's every command is one this card ran verbatim: reset SQL (`e2e-web11/bin/reset-db.sql`
through the docker shim), `docker:migrate` (98/98), `sandbox-seed.mjs`, `build.sh`, `serve.sh`
(:54333), the store token (minted + proven live in the rehearsal/probe), the three logins from
`code/supabase/seed/sandbox-seed.mjs`. Rollback statement (sandbox disposable, production cloud
untouched, nothing deployed/pushed) is §6 of the runbook.

## 5. Notes / deviations (machine legs vs human taps)

- **E (over-return):** the desk's stepper caps at the exact remainder, so a *pure-UI* excess commit
  is only stageable via a stale intent; the rehearsal drives the real `return-commit` action
  endpoint with a fresh UUID intent (the lane's web8-leg03 pattern) and asserts the exact-remaining
  refusal text. The runbook's E row describes the UI truth (cap + server re-verification).
- **Z:** the register console carries no Z/EOD control (`register-console-client` rails are not
  mounted on `/register`); the sanctioned close is the back-office **/admin/shift-close** with
  R53 password step-up — the runbook's optional Z step documents exactly that flow.
- **G:** no-sale/drop have no register/UI surface (cash-desk API actions, WEB-8 ledger/audit
  treatment — proven in leg G + WEB-8 oracle legs 05–07); the human leg uses the Pay out pad w/
  approval, and the ledger's NO SALE / adjustments census carries the machine-verified rows.
- **D tile freshness:** the 30 s stale-while-revalidate read cache means the tile count updates on
  the next refresh after ≤30 s — noted in the runbook row so it doesn't read as a defect.
- Agent-run legs used the lane's proven mechanics throughout (WEB-6/8/9 drivers); no new
  patterns were invented, no product code touched.
