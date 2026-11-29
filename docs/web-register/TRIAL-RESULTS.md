# BUPOS web-register — cash-trial RESULTS (WEB-12, card t_729ee792)

**Executed by Atlas (agent-driven taps, Playwright against the real register UI) — 2026-11-29,
sandbox `docker code-postgres-1` / `bupos_test`, prod build (`next build` + `next start :54333`),
base master `067907c`, branch `web-register/web12-cash-trial-witness`, driver `e2e-web12/trial.mjs`
(fresh DB: reset → **98 migrations** → sandbox seed; re-verified in leg 00).**

**VERDICT: 12/12 legs PASS — every behavior the TRIAL-RUNBOOK claims held, to the penny.
One non-blocking product defect witnessed (F-1 below, fix card spun off).**

## Runbook §5 — results summary (FILLED)

| Trial | Result | Deviations (verbatim) |
|---|---|---|
| Date / time | 2026-11-29 11:38–11:52 America/Los_Angeles (sandbox clock) | — |
| Steps PASS (of A–I) | **9 / 9** (+ sub-legs 00 / F2 / Z: 12/12 driver legs) | F2/Z: see findings D2/D3 — none blocked a step |
| Day totals tie to tape? | **YES** — ledger `SALES 4 $331.59 · RETURNS 1 $27.18 · VOIDS 1 $32.61 · NO SALE 1` == tape (A 125.03 + B 125.03 + C 54.35 + H 27.18; refund 27.18; void 32.61) == raw SQL over the org-tz day window, to the penny | — |
| Ledger CSV opens & matches? | **YES** — `day,sales,net,tax,gross,returns,refunded` + `2026-11-29,4,304.91,26.68,331.59,1,27.18`; UTF-8 BOM + CRLF; net 304.91 + tax 26.68 = gross 331.59; matches headline and SQL | — |
| Overall verdict (SHIP / FIX FIRST) | **PASS — ship-able; carry defect F-1 (Z drop term) as a queued fix** | F-1 below |

## Per-step results (runbook §4 tap list)

| # | Step | Verdict | Proof (assertion + exact numbers) | Evidence |
|---|---|---|---|---|
| A | 3-item cash sale, exact tender | **PASS** | receipt total **$125.03**, change **$0.00**, 1 × `cash` tender, status `completed`, no QUEUED marker; sale `1AA82E48` | `trial-A-receipt-cash.png` |
| B | overpay +$1 → change | **PASS** | pad change **$1.00** == receipt change; stored `change_due` **0.00** with tender metadata `change_due=1.00` (WEB-6 applied-cash shape); given 126.03 | `trial-B-pad-change.png` |
| C | split $40 cash + card | **PASS** | one tx, TWO tender rows: cash **40.00** + card **14.35** (2× Tee $54.35); pad balance $14.35 → $0.00; change $0.00 | `trial-C-split-pad.png` |
| D | return 1 line → cash refund + stock | **PASS** | refund tx **$27.18 cash** vs sale A; inventory **96→97** SQL **and on the selling screen** (`96 in stock` → `97 in stock` in the variant picker after the ~30 s refresh window) | `trial-D-confirm.png`, `trial-D-stock-tile.png` |
| E | over-return refused, exact remainder | **PASS** | 2 units of the emptied line via the real commit action → **“Only 0 of Classic Crew Tee remain available”**; still exactly 1 refund tx for sale A (refused attempt wrote nothing) | `trial-E-refusal-context.png` |
| F | manager void w/ PIN; gone from returns desk | **PASS** | sale `06A3B143` $32.61 → void reason modal → manager pad PIN **135790** → status `voided`, 1 `transaction_voids` row; returns desk: **“No completed sale matches that number.”** | `trial-F-voided.png` |
| F2 | second void refused (once-guard) | **PASS** | fresh intent + fresh approval via the real action endpoint → **“already voided.”**; still 1 void row; refusal does not burn the approval (`pending`) | results.json `F2` |
| G | no-sale + $20 drop w/ approval | **PASS** (per runbook’s own agent-verified footnote — see D2) | `shift_no_sales` 0→1 **+ audit event**; drop **$20.00** `pay_in_outs.direction='drop'` with `cash_payout` approval exception pending→**consumed** | `trial-G-console.png` |
| H | server kill → queued sale → revive → auto-commit | **PASS** | SIGKILL + context offline → sale queues: receipt QUEUED marker + outbox badge **“1 queued sale — replays automatically”** (`data-pending=1`) → revive → **auto-replay, single commit** (`2d9a0e40…`, completed 3→4), strip → **“Offline queue ready — nothing pending”**; queued sale $27.18 lands in the day ledger | `trial-H-queued-receipt.png`, `trial-H-queued-badge.png`, `trial-H-committed.png` |
| I | owner ledger DAY ties to tape; CSV parses | **PASS** | headline **`SALES 4 $331.59 · RETURNS 1 $27.18 · VOIDS 1 $32.61 · NO SALE 1`** == tape == SQL (org-tz day window) == CSV row, all to the penny | `trial-ledger-day.png`, `trial-ledger-day.csv` |
| Z | drawer close, variance 0 (runbook optional) | **PASS** (with finding F-1 witnessed) | `/admin/shift-close`: expected **$290.06**, counted same, **“Perfect match!”**, R53 password step-up, stored variance **0.00**, shift `closed`; DRAWER tab shows the closed shift | `trial-Z-count.png`, `trial-Z-closed.png`, `trial-ledger-drawer.png` |

## Day ledger tie-out (the numbers)

- Tape: A `1AA82E48` $125.03 cash · B $125.03 cash (given 126.03, change 1.00) · C $54.35 (40 cash + 14.35 card) · H $27.18 cash (offline-queued, auto-committed) → **sales gross $331.59**; D refund **$27.18 cash**; F void **$32.61**; no-sale 1; drop $20.
- Ledger DAY headline: `SALES 4 $331.59 · RETURNS 1 $27.18 · VOIDS 1 $32.61 · NO SALE 1` — equals raw SQL (`status='completed'` positive/negative + `transaction_voids` + `shift_no_sales` over the org-tz day bounds) and the tape, to the penny.
- DAY CSV: header `day,sales,net,tax,gross,returns,refunded`; row `2026-11-29,4,304.91,26.68,331.59,1,27.18` (BOM+CRLF; net+tax=gross exact).
- Drawer Z: opening float $0.00 + net cash movements $290.06; declared $290.06; **variance $0.00** (`Perfect match!`); shift closed; DRAWER row `2026-11-29 11:50 | expected 270.06 | counted 290.06 | variance 0.00` (see F-1 for the 270.06).

## Deviations & findings (verbatim)

- **D1 — runbook erratum (cosmetic, setup only).** §2b’s reset one-liner pipes the reset SQL into
  `psql … -d bupos_test`; the file’s own header says run it **without** `-d`. As printed it emits
  `ERROR: cannot drop the currently open database` + `ERROR: database "bupos_test" already exists`
  and leaves the DB un-reset. The header form (`docker exec -i code-postgres-1 psql -U postgres <
  e2e-web12/bin/reset-db.sql`) is correct and was used.
- **D2 — runbook vs built UI (method note, pre-sanctioned).** §4 G says “Console: Pay out”, but the
  register page renders **no** cash-desk controls at `067907c` (live DOM probe: `payOutButtons: 0,
  noSaleButtons: 0, consoleTestids: 0` — the console rails are not mounted on `/register`). The
  runbook’s own G footnote pre-declares these ledger events agent-verified; leg G followed it, with
  the approval path exercised for real (exception consumed) and the manager PIN pad itself proven
  under F.
- **F-1 — product defect (non-blocking, fix queued): the Z-report’s Expected Cash ignores
  `direction='drop'`.** `buildZReport` (`src/app/api/shift-close/route.ts:396`) computes
  `expected = opening + cashSales − changeGiven + payIns − payOuts` where `payOuts` reads only
  `pay_in`/`pay_out` rows — the WEB-8 `drop` direction is never subtracted. The ledger’s DRAWER
  re-derivation (`src/lib/reports/ledger.ts:496`) **does** subtract drops. Witnessed numbers: after
  the leg-G $20 drop, the Z page showed expected **$290.06** (drop not netted) while the ledger
  re-derivation gives **$270.06** — the DRAWER row renders `expected 270.06 / counted 290.06 /
  variance 0.00`, a phantom 20.00 drift, and a cashier physically counting the drawer post-drop
  would read “$20.00 short” on /admin/shift-close. Every runbook Z claim still held (declared ==
  UI expected ⇒ `Perfect match!`, stored variance 0.00); the two surfaces just disagree once a
  drop exists. Fix card spun off from this task.

## Recommendation

**PASS.** All nine runbook steps plus the drawer-Z behaved exactly as documented, the day ledger
ties to the tape and to raw SQL and to the CSV export to the penny, and the offline cut
self-healed with a single commit. Ship decision on basicuniformpos.com is London’s; the only
carried defect is F-1 (Z expected-cash drop term) — fix queued, not trial-blocking.

---

*Driver: `e2e-web12/trial.mjs` (12 legs, real UI taps; server lifecycle in-driver for the H cut).
Machine receipt: `e2e-web12/results.json`. Lane receipt: `docs/evidence/t_729ee792.md`.*
