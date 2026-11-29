# t_ded5c1df — WEB-12-fix: Z expected-cash drop term (F-1) + trial-runbook errata

Branch `web-register/web12b-z-drop-fix`, fresh off master `067907c`. Closes the one product
defect and two runbook errata witnessed by the WEB-12 cash-trial (t_729ee792).

## F-1 — buildZReport expected cash ignored `direction='drop'`

`code/src/app/api/shift-close/route.ts` — `payRes` groups `pay_in_outs` by direction, but the
`expectedCash` formula read only `pay_in`/`pay_out`: WEB-8 `drop` rows (cash OUT to the safe)
were never subtracted. The ledger DRAWER re-derivation (`src/lib/reports/ledger.ts:496`) and
the shift-report route (`src/app/api/shift-report/route.ts:256`) both net drops — the Z surface
was the odd one out. Witnessed WEB-12: `/admin/shift-close` Expected **$290.06** vs ledger
**270.06** after the $20 leg-G drop — a phantom 20.00 drift; a cashier counting the drawer
after a real drop read "$20 short" on the Z page.

Fix: `drops` term added — the builder now reads the `drop` group and computes
`openingFloat + cashSales - cashChangeGiven + payIns - payOuts - drops` (ledger parity).
Every consumer flows from this one builder: POST close stores `closing_expected_cash`
straight from `report.expectedCash` (route.ts:201), the audit payload, the GET preview and
the admin Z page included. No shape change to `ZReportData`; no consumer updates needed.

### RED-GREEN (lane law)

- **RED** — `src/__tests__/integration/web8-money-desk.test.ts` →
  `WEB-12 F-1: Z-report expectedCash nets the drawer drop (cash sale + drop)`:
  the REAL `buildZReport` (now exported; driven through its R32-D1 external-client path with
  the test's orgTx client) over the web8 fixture — float 100 + cash sale 10 + `$20`
  `recordDrawerDropCore` drop. Observed on the pre-fix builder:
  `AssertionError: expected 110 to be 90` (the route builds the Z inside the same tx as the
  close, so this is the exact production arithmetic). 14/15 siblings green.
- **GREEN** — same suite **15/15** after the route fix. The suite's pin-helper
  `expectedCash(c)` ("pinned from src/app/api/shift-close/route.ts") re-pinned to the explicit
  three-direction shape (`pay_in` / `pay_out` / `drop`); numerically identical on the existing
  fixtures (its old `direction !== 'pay_in'` lumped drop into payOuts; those fixtures carry no
  drop rows — both assertions 110/100 unchanged and passing).

## Witnessed delta closed — full trial re-run on the fix: 12/12 PASS

`e2e-web12/trial.mjs` (the witness driver; this copy's leg-Z formula oracle updated to the
post-F1 shape — the witness-branch copy still encodes the PRE-fix no-drop arithmetic and its
`assert(buildZReport formula == stored)` fails against a fixed build by design) re-run against
the prod build of this branch: **12/12 PASS, rc0**.

Leg Z, identical trial shape (`openingFloat 0.00 + cashTendersNet 290.06 − changeDue 0 +
payIns 0 − payOuts 0 − drops 20`):

- UI **Expected Cash in Drawer $270.06** (was 290.06) == stored `closing_expected_cash`
  **270.06** == ledger re-derivation **270.06**
- declared 270.06 → variance **+$0.00 "Perfect match!"**
- `drawerDriftVsLedger: 0`, `finding: "none"` (witness run: drift 20.00)
- ledger DRAWER row (leg I): `expected 270.06 / counted 270.06 / variance 0.00`

The witnessed **290.06 → 270.06** delta is CLOSED — UI == stored == ledger to the penny, on
the same leg shapes the trial witnessed. Screenshots: `trial-Z-count.png` (Expected $270.06 +
Perfect match), `trial-Z-closed.png`, `trial-ledger-drawer.png`.

## Battery (this worktree; `node_modules` hardlinked from lane tip t_729ee792)

| gate | result |
|---|---|
| `npm run check:all` (lint, tsc, schema, rls, pool, pool-org-filter, logs, ci-wiring, selftest-coverage, eslint-guard, prod-drift) | **rc0** |
| `npm test` (unit) | 1529 passed / 2 failed — both pre-existing on untouched base `fdd7bbc` (re-verified there: `r36-findings > R36-H2 idempotency-loser ROLLBACK pin`, `r84-manager-pin-gate > register/page tz` — 2 failed / 41 passed in those files on base too) |
| `npm run test:integration` | **54/54 rc0** (after the canonical integration seed; web8 15/15 incl. the new F-1 leg) |
| `npm run build` (prod) | **rc0** |
| `e2e-web12/trial.mjs` re-run | **12/12 PASS rc0** |

Runbook errata (`docs/web-register/TRIAL-RUNBOOK.md`), note-only fixes:

1. **§2b reset one-liner**: dropped `-d bupos_test` (the file-header form was right; the SQL
   drops/recreates `bupos_test` itself, so `-d` died with `cannot drop the currently open
   database` and left the day un-reset). Why-note added inline.
2. **§4 G**: reworded to the agent-verified path (no cash-desk console on `/register` at
   `067907c` — rails unmounted, probe payOut/noSale/console testids 0/0/0): mint a
   `cash_payout` approval exception, `POST /api/cash-drawer {action:'drop',...}`; expected
   column states the `direction='drop'` row + `cash_drop` audit + consumed approval. The
   rails-mount alternative was declined (no-new-features default).

## Notes / follow-ups (deliberately NOT this card)

- Sibling same-class sites untouched: `register-console.tsx:31-40` and
  `register-console-client.tsx:388-389` re-derive expected cash without the drop term — the
  console rails are unmounted on `/register` (no live path); fix in the card that mounts them.
- Z card formula sub-label still reads "Opening + Sales - Refunds + Ins - Outs" (no Drops
  mention) — pre-existing copy simplification, cosmetic.
- `e2e-web12/trial.mjs` leg-Z oracle: post-F1 in this worktree's copy; sync the one-line
  `zFormula` change when the witness and fix branches marry.
- Unit base reds `r36-H2` / `r84` tz-pin: stale source-pins vs refactors, pre-existing on
  base; candidate follow-up card.
- Env gotcha that cost a cycle: a fresh worktree's `node_modules` must be hardlinked from a
  SAME-LANE worktree (lane lockfile), never the repo main checkout — the latter sits on
  `autonomy/bupos-test-harness-20260707` with drifted deps (`eslint-plugin-react-hooks`
  7.1.1 vs lane 7.0.1 → 8 phantom lint errors in untouched files).
- Integration battery needs the canonical order; this run: docker PG up → integration
  `seed.sql` → suites (the morning trial had left the DB sandbox-seeded only, and the
  cross-tenant / admin-product FK failures are the documented symptom of skipping it).

## Changed files

- `code/src/app/api/shift-close/route.ts` (F-1 fix + export for the integration test)
- `code/src/__tests__/integration/web8-money-desk.test.ts` (F-1 red-green leg + pin-helper
  re-pin + `server-only` vi.mock for the route import)
- `docs/web-register/TRIAL-RUNBOOK.md` (errata 1 + 2)
- `docs/evidence/t_ded5c1df.md` (this receipt)
