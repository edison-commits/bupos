# QB-3 — `qbpos` theme v3, "authentic QBPOS chrome" (card t_bad4a800)

Branch `web-register/qb3-t_bad4a800`, base `master` bc4cc8bd3 (CI-green,
deployed). Local-only; no push; tree clean at completion. Same slug `qbpos`,
revised in place — unpromoted theme, no compat shadow.

Input: two-model design consult (DeepSeek + Codex/gpt-6.2-sol, consensus spec
in the card; outputs `/tmp/qb-deepseek-out.md`, `/tmp/qb-codex-out.md`) against
the QBPOS 10 Sales Receipt reference. Both consultants' diagnosis, independently:
v2's residual "off" is structural, not radius — floating elevated cards where QB
has a flat white stage, scattered warm accents where QB has exactly ONE, and no
bevel craft. v3 fixes structure.

## v2 → v3 change list

| # | Surface | v2 | v3 (consensus) |
|---|---|---|---|
| 1 | Yellow CTA | glossy blue TAKE PAYMENT | **yellow exception**: `#FDE94E→#E8C400` gradient, `#1C3F95` bold label, 1px `#1C3F94` keyline — on `TAKE PAYMENT` (sell rail + payment pad) and the shell clock chip ONLY. Amber is gone: storage/staleness banners + warn tone re-pinned to navy chrome (`#E8EEF7` surface / `#1C3F95` ink / `#D6DEEC` hairline; error family keeps its `#B00020`-side red, and the hook error toast now wears the asserted error pair). Status pills lose chip/fill → plain bold navy ink, transparent bg+border (box preserved). |
| 2 | Stage, not cards | cart/totals float `0 1px 2px` | **pure `#FFFFFF` stage, zero elevation** (v2 card shadow removed); zebra `#FFFFFF/#EFF3FA` w/ 1px `#D6DEEC` hairlines (row-token driven); product tiles = flat white cells, hairline ring (box-shadow — zero geometry), radius 3px, navy bold label. Codex's list-row kiosk alternative: NOT built (phase-2 toggle per card). |
| 3 | Button system | 12px gloss pills, accent-only gradient | **ONE beveled system** on every register action button (`BpButton` accent+tile, brand CTA): vertical `#4264AC→#2A4E9E` (Codex's AA darkening of reference `#5B7FD0` — kept, documented below), inset 1px `#8FA9E0` top highlight, 1px `#1C3F94` keyline **ring** (box-shadow — geometry untouched), `0 1px 2px rgba(0,0,0,.25)` drop, bold label w/ `0 1px 0 #18346F` glyph shadow. Yes, radius goes back DOWN; the bevel carries the craft. |
| 4 | Chrome bands | blue gradient header | header band `#E8EEF7` + existing 1px hairline bottom, title ink `#1F3A5F` (bold per existing scale); payment/action tray `#F0F2F5` behind the tender row w/ inset 1px hairline top (zero geometry); shared surface header (z-draft / customer-display chrome) re-pinned to the band. Nav/strip ink unchanged from v2 where already v10 (`#EEF1F5` body, `#D6DEEC` lines, `#2A6496` links). |
| 5 | Type | system-ui stack | `Tahoma, Verdana, sans-serif` (theme font tokens; code/mono clock face kept for tabular digits). Bold 700 on button labels (structure rule) per QB. Totals stay RIGHT-aligned; big-total emphasis stays **52px** — Codex's 24px suggestion NOT taken; the senior-readable floor wins (documented delta). |
| 6 | Dark "dimmed QB" | v2 navy ramp | remap per Codex: row zebra `#18243A/#202F48`, band surfaces `#273750`, gridlines `#405477`, primary text/links `#E8EEF7`; yellow CTA keeps `#1C3F95` ink in BOTH modes (same ramp); bevel gradient darkens ~10% (`#3C5A9A→#26468E`). Disabled alpha raised 0.55→**0.62** dark (band-muted surface needs it; same RS-1 raised-alpha pattern). |

Radius: element/inner/container **4px** (theme layer) **and** the W11 base-layer
levers `--radius-control/--radius-card` **4px** in `.bp-theme-qbpos` — per the
operator field note from the bc4cc8bd3 radius debug, the astryx `--radius-*`
vars never reach `.touch-button` / `button.rounded-*` / `.card` (globals.css
base tokens win that cascade), so BOTH layers must pin 4px. `--bp-radius-card`
follows the stage rule (4). Pills keep 9999. Hero pill (landing "Sell" title,
v2) unchanged — not in the six.

Verification of the two-layer pin (operator-mandated computed-style probe, real
element not scope node): prod build, `bp-theme-qbpos` scope,
`.touch-button` → `border-radius: 4px` computed (probe transcript in the run
receipt; scope vars `--radius-control/--radius-card` = 4px).

## Mechanism

Unchanged from QB-1/QB-2: token-mediated end-to-end. New raw tokens
`--bp-cta-from/-to/-to-hover/-to-pressed/-fg`, `--bp-bevel-edge/-keyline/-glyph`,
`--bp-band`, `--bp-tray` declared in base `.bp-register-scope` (neutral/bupos-hued
values, asserted for every variant) and re-pinned in `.bp-theme-qbpos`. All
structure rules live in the `.bp-theme-qbpos` block of `register-tokens.css` —
fill/border-radius/box-shadow/font-weight/text-shadow and ONE chrome exception
(clock chip inline padding, a non-interactive label; no tap target, no floor).
Zero layout/IA/tap-geometry change; 44/72px floors untouched (visual suite
touch-target legs green both modes). Zero hexes outside `register-tokens.css` +
`qbposTheme.ts`; **zero component edits** — the diff is the two token files, the
contrast suite (+6 pair rows), the qb3 evidence-shot redirect in
`zz-visual-qbpos-extras.spec.ts`, and the qb2 doc radius-pointer row.

## Final palette — reference vs shipped (deltas-from-reference, RS-3 precedent)

| Role | Reference | Shipped light | Delta / reason (asserted) |
|---|---|---|---|
| Bevel top stop | `#5B7FD0` | `#4264AC` | Codex AA darkening; white 5.75 (ref would be ~3.8 <4.5 on 16–20px labels) — kept per card |
| Bevel mid / hover / pressed | `#2A4E9E` family | `#3A5CA8` / `#4468B4` / `#2A4E9E` | white 6.41 / 5.41 / 7.83 |
| Yellow CTA | `#FDE94E→#E8C400`, ink `#1C3F95` | verbatim | 7.72 / 5.62 — no delta; hover/pressed ends `#D8BC00`/`#CDB300` (5.06 / 4.58) |
| Bevel edge / keyline / glyph | `#8FA9E0` / `#1C3F94` / `#18346F` | verbatim | decoration; dark side dims w/ room (`#5674B8` / `#142E75`) |
| Header band | `#E8EEF7` + `#D6DEEC` hairline | verbatim | ink `#1F3A5F` 9.85 |
| Tray | `#F0F2F5` | verbatim | primary 10.24, secondary 5.33 |
| Zebra stripe | `#EFF3FA` | verbatim (v2 was `#EFF3F8`; spec hex wins) | ink 10.32 |
| Gridline | `#D6DEEC` | verbatim (border/muted/panel-line tokens) | hairline |
| Warn→navy chrome | n/a (QB has no amber) | `#E8EEF7` bg / `#1C3F95` ink / `#D6DEEC` line | 9.85; muted α.85 comp 5.71; btn 9.57 |
| Dark remap | n/a | zebra `#18243A/#202F48`, bands `#273750`, lines `#405477`, ink/links `#E8EEF7` | 13.31 / 11.53 / 10.3; disabled α.62 = 5.01 on band-muted |
| Dark bevel | — | `#3C5A9A→#26468E` (~−10%) | white 6.73–8.94 |
| Big total | Codex 24px | **52px kept** | documented delta: senior-readable floor (operator invariant) wins over the reference's 16px-era proportion |

## Contrast suite

`src/__tests__/theme/register-token-contrast.test.ts`: **+6 pair rows** (CTA
from/to/hover; band; tray primary/secondary) × 3 variants × 2 modes = **+36
assertions; suite 420 → 456, rc0.** No existing pair loosened; one re-pin side
effect reconciled: qbpos dark `--color-text/icon-disabled` α 0.55 → 0.62 (the
new band-muted `#273750` surface dropped the old composite to 4.31; 0.62 → 5.01).

## Visual evidence

- Committed baselines: **19 `-qbpos` snapshots re-minted** from the v3 tree
  (sell, sell-offline, register-setup, register-clock-in, astryx-lab ×
  light/dark × kiosk/1280); `register-clock-in--dark-qbpos--1280` verified
  byte-stable (the clock-in roster surface is component-tailwind-colored, the
  v3 token surfaces don't render there — zero-delta leg, re-mint unnecessary).
- Lab-refresh re-mints (RS-2 `lab refresh` precedent, NON-theme surfaces): the
  astryx-lab compare frame renders a LIVE qbpos panel column, so the classic +
  astryx-variant `astryx-lab--{light,dark}--chromium-kiosk` baselines
  legitimately drift (classic light measured 3.0% > the 2.0% band → failed the
  confirming run; same frame dark). Those 4 re-minted; every drifted pixel is
  the embedded qbpos panel. All other bupos/astryx baselines: **byte-stable,
  zero re-mints** (green against committed baselines in the final run).
- Evidence shots: `docs/evidence/qb3/shots/` — 8 PNGs (z-draft, outbox row,
  error boundary, customer display × light/dark, kiosk 1280). The v2 set stays
  in `docs/evidence/qb2/shots/` for the A/B; qb2 doc radius row now points here.

## Known-flake notes

- Full-run #1 stalled ~35 min in global-setup: the previous run's `next start`
  orphan (`next-server` on :3102) held idle pool connections and the seed's
  TRUNCATE waited on it (lane-known orphan trap). Killed the orphan (own pid,
`kill -9`); run completed normally. Subsequent full run: 5.8 min.
- `z-draft panel light (kiosk)` flaked once and passed on retry — the same leg
  QB-1/QB-2 recorded; timing, not theme.

## Gate receipts

All runs on spark-0ebc, tree = branch @ final commit; rc0 unless noted.

| Gate | Result |
|---|---|
| `npm run check:all` | **rc0** (lint 0 problems / 0 warnings, tsc, schema/RLS/pool/logs/ci-wiring/selftest/eslint-guard/prod-drift) |
| `npm test` (vitest full) | **130 files / 2102 passed** (base 2066 → +36 qbpos contrast rows, reconciled; nothing else added) |
| Contrast suite | **456 passed** incl. 6 new qbpos pair rows, both modes |
| Visual suite (full, fresh prod build) | **83 passed + 1 flaky-recovered, rc0** (z-draft light kiosk, known) — 84 scheduled, both projects |
| e2e-web9 | **12/12 legs** — `e2e-web9/results.json` |
| e2e-off2 | **5/5 legs** — `e2e-off2/results.json` |
| `next build` | **rc0** (explicit run, plus the visual harness prod build) |
| receipts/print diff vs base bc4cc8bd3 | **EMPTY** — all 8 @media-print carriers + `receipt-stub.{tsx,css}` byte-identical |
| bupos + astryx byte-stable | classic + astryx register baselines pass unchanged; the only non-qbpos deltas are the 4 lab-refresh kiosk frames (embedded qbpos panel, above) |
| 44/72px floors | touch-target audit legs green both modes (structure rules fill/radius/shadow/font-weight only) |
| radius two-layer probe | `.touch-button` computed `border-radius: 4px` under qbpos (operator field note) |

## Flip

Unchanged: `/register?theme=qbpos` ↔ `bp-register-theme=qbpos` cookie; back via
`?theme=bupos` or clearing the cookie. Atlas gates/merges/pushes; London A/Bs on
the sandbox before any default talk.
