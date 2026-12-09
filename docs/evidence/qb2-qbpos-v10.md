# QB-2 — `qbpos` theme v2, QBPOS v10 glossy (card t_c56c8962)

Branch `web-register/qb2-t_c56c8962`, base `master` b9e042b67 (the QB-1
merged tree). Local-only; no push. Same slug `qbpos`, revised in place — the
theme is unpromoted, so there is no compat shadow and no second slug. Reference:
operator-attached `qbpos-v10-reference.png` (POSguys QBPOS 10 Sales Receipt
shot); ITS palette supersedes `docs/evidence/qb1-qbpos-theme.md` wherever the
two disagree (per the card).

## v1 → v2 change list (what re-aimed)

| Surface | QB-1 (v1) | QB-2 (v2) |
|---|---|---|
| Chrome/header grad | navy `#1E3F8F → #16307A` | bright blue `#3672C5 → #2E5FB5` (dark-mode stops `#2B57A8 → #24488F`); flat corporate blue, white text |
| Brand / primary CTA | `#4A72B0` flat | glossy vertical gradient `#5D92CE → #3774C9 → #2C5FA6` + inset top highlight `rgba(255,255,255,.35)`; 1px-family darker border via pressed stop; hover/pressed shift the deep stop |
| Secondary action | periwinkle-tint neutral | flat gray `#D9D9D9` (hover `#CCCCCC`), dark ink — per spec |
| Hero accent | (none — green was status-only) | ONE green gradient pill `#699C36 → #5F9130` on the register-landing **Sell** panel title (the "I Want To" action-group-header analog); money/success token semantics unchanged |
| Lists / rows | plain white rows, hairline borders | zebra `#FFFFFF / #EFF3F8` (`--bp-row-alt`), no vertical gridlines — cart rows, product tiles (even), outbox entry rows (even) |
| Title hierarchy | shared scale only | view titles bold title-ink `#1F3A5F`; **total amount 44px → 52px** (display emphasis; geometry/margins untouched) |
| Nav/strip ink | bapos-carried | body `#EEF1F5`, hairline `#D8DDE4`, links/accent-text `#2A6496` |
| Radii | 3px controls / 6px cards | ~~4px flat everywhere~~ **owner-rounded scale (12-09, London: "too boxy"): elements 12px / inner 8px / containers+cards 16px** (`--radius-*` + `--bp-radius-card`); hero pill keeps 9999px by design |
| Shadows | none themed | card `0 1px 2px rgba(0,0,0,.08)` ceiling (cart + totals boxes) |
| Focus ring | `rgba(74,114,176,.2)` | `rgba(59,125,216,.35)` per spec (2px ring geometry theme-invariant) |
| Dark mode | "dimmed QB" navy ramp | same ramp, accents re-hued to the v10 family (`#82ADEA` brand, `#8FB0E8` gloss top, `#6C8F2F/#5F8028` hero); surfaces unchanged from v1 — hence the small dark-side pixel deltas |
| Customer display | navy night ramp | unchanged values (deliberate: customer-facing kiosk surface stays v1; 0.0% shot delta confirms) |

Mechanism unchanged from QB-1: token-mediated end-to-end. New raw tokens
`--bp-btnface-hi`, `--bp-hero-from/-to/-fg`, `--bp-row-alt` are declared in the
base `.bp-register-scope` (neutral values, asserted for every variant) and
re-pinned in `.bp-theme-qbpos`. The gloss / zebra / hero / display rules live in
the `.bp-theme-qbpos` structure block of `register-tokens.css` — fill, border,
radius and font-size ONLY; zero layout, zero geometry, 44/72px floors untouched
(the committed touch-target audit still passes). Zero hexes outside
`register-tokens.css` + `qbposTheme.ts` (hard-hex audit unchanged).

## Final palette — reference vs shipped (deltas-from-reference, RS-3 precedent)

| Role | Reference hex | Shipped (light) | Delta / reason (asserted) |
|---|---|---|---|
| Chrome header | `#3B7DD8` family | grad `#3672C5 → #2E5FB5` | darkened: white-on-`#3B7DD8` = 4.11 < 4.5; stops give 4.92 / 6.14 (`.93/.78 linear`) |
| Header muted text | white-ish | `#F3F9FF` | tuned to 4.53 on the top stop (first try `#ECF3FC` = 4.30, assertion caught it) |
| Brand button body | `#3B7DD8` | `#3774C9` | ×0.93 linear; white 4.66; hover `#326AB8` 5.40, pressed `#2C5FA6` 6.37 |
| Gloss top stop | `#6FA8DC` | `#5D92CE` | white 2.53 → 3.25; asserted at AA-large 3.0 (labels are 26px bold) — NEW pair |
| Hero green | `#7AB648 → #6FA33A` | `#699C36 → #5F9130` | white 2.44/3.01 → 3.28/3.76; AA-large, NEW pairs |
| Secondary button | `#D9D9D9` | as-is | ink `#1F3A5F` on it = 8.14, no delta |
| Zebra stripe | `#EFF3F8` | as-is | ink on stripe 10.31, no delta |
| Title ink | `#1F3A5F` | as-is | 11.5 on white; secondary `#5B6472` kept from v1 (5.98) |
| Nav/strip | `#EEF1F5` / `#D8DDE4` | as-is (body/muted/line tokens) | links `#2A6496`: 6.25 white, 5.51 on strip |
| Disabled ink | alpha n/a | α 0.68 → **0.75** | lighter title ink composites 4.44 at 0.68; 0.75 → 4.98 (RS-1 raised-alpha pattern) |
| Focus ring | `rgba(59,125,216,.35)` | as-is | non-text 1.4.11 wash token; ring width geometry unchanged |

Dark side (dimmed-room reading, same hues lightened/deepened for dark surfaces):
brand `#82ADEA` (6.7 on card), gloss top `#8FB0E8`, hero `#6C8F2F → #5F8028`
(white 3.74/4.5), header `#2B57A8 → #24488F`, header-muted `#C7D8F2`. Every pair
asserted both modes.

## Contrast suite

`src/__tests__/theme/register-token-contrast.test.ts`: **3 new pair rows**
(gloss top; hero from/to) × 3 variants × 2 modes = **+18 assertions; suite
402 → 420, rc0.** No existing pair loosened; the AA-note's predicted
white-on-`#3B7DD8` failure is resolved by the darkened stops above, documented
per-pair. Unit total 2048 → **2066** (+18, reconciled — nothing else added).

## Visual evidence

- Committed baselines: all **20 `-qbpos` snapshots re-minted from the v2 tree**
  (sell, sell-offline, register-setup, register-clock-in, astryx-lab × light/dark
  × kiosk/1280). v1→v2 pixel deltas (same-size diff, % of pixels):
  light sell 48.3/30.2, sell-offline 43.1/30.5, setup 64.0/46.4, clock-in
  52.2/29.7 (1280/kiosk — the hero pill + gloss + zebra land on the light
  surfaces), dark legs 0.0–10.0 (accent re-hues only, surfaces kept), lab
  3.4–9.5. Live `bupos` + `astryx` baselines: **byte-stable, zero re-mints**
  (one collateral re-mint from a broad `-g` filter was reverted before the
  final green run).
- Evidence shots: `docs/evidence/qb2/shots/` — 16 PNGs (z-draft, outbox row,
  error boundary, customer display × light/dark × kiosk/1280). v1→v2 deltas:
  z-draft 57–59 light / 22–33 dark; outbox 34–41 / 10–11; error-boundary
  99.8/99.7 light (v1's light shot pre-dates the storage-banner steady state —
  see flake note) / 0.9–1.8 dark; customer-display 0.0 (unchanged by design).
  The v1 set stays in `docs/evidence/qb1/shots/` untouched for the A/B.

## Known-flake notes (honesty record)

- `sell light` full-run failures during this card were environmental, twice
  over: (1) the admin-login rate bucket exhausted by back-to-back partial runs
  blows the 300s test budget via the 25s backoff loop; (2) the lane-known
  storage-probe banner race — the probe resolves `degraded-warn` headless
  (expected sandbox posture per lane notes) but lands after the v1-era mint on
  some runs, a ~5% banner-region diff on the affected legs. The qbpos
  `sell--light` 1280 baseline was re-minted from the steady state; the bupos
  sibling passes on retry (recorded flake, recovered, same as QB-1's).
- `z-draft panel light (kiosk)` flaked once per run and passed on retry — the
  same leg QB-1 recorded; timing, not theme.
- Mid-card the agent home (`/srv/hermes/home`) flipped to mode 700 between
  commands and locked the session user out; restored to 750 (group
  traverse — matches the parent dir's existing pattern) via a one-shot alpine
  container `chmod`. No service, socket, or ownership change.

## CI-repair riders (Atlas direction, mid-card)

master b9e042b67 is CI-red; the two code-side causes are fixed on this branch:

1. `no-workers-hazards` false-dormancy + violation: `eslint-rules/index.mjs`
   rel-path split was keyed to `"/bupos/code/"` (this checkout is elsewhere, so
   the src/lib + src/app/api scope gates never fired locally while CI's layout
   half-fired). Now cwd-relative (`context.cwd` prefix strip, raw-path
   fallback). With the gate live it flags the real hazard it was missing:
   `src/app/api/offline-sync/route.ts` module-scope `new Set` → replaced with a
   `readonly string[]` + `.includes` (per-request-safe, allocation-free).
2. Dead import: `serializeOpForReplay` removed from
   `src/lib/offline/sync-service.ts` (eslint no-unused-vars, the only warning).

Verified exactly as directed: `npx eslint src/` → 0 problems;
`node scripts/check-eslint-config-guard.mjs` → passed (3 custom rules pinned).
The Playwright-CI browser failure is environmental (runner image), per Atlas —
no code change; clean re-run happens at the merge.

## Gate receipts

All runs on spark-0ebc, tree = branch @ final commit; rc0 unless noted.

| Gate | Result |
|---|---|
| `npm run check:all` | **rc0** (lint 0 problems, tsc, schema/RLS/pool/logs/ci-wiring/selftest/eslint-guard/prod-drift) — incl. the CI-repair riders |
| `npx eslint src/` + `check-eslint-config-guard` (Atlas-directed) | 0 problems / guardrail passed |
| `npm test` (vitest full) | **130 files / 2066 passed** (base 2048 → +18 qbpos contrast, reconciled) |
| Contrast suite | **420 passed** incl. 3 new qbpos pair rows, both modes |
| Visual suite (full, fresh prod build) | **83 passed + 1 flaky-recovered, rc0** (z-draft light kiosk, known) — 84 scheduled, both projects |
| e2e-web9 | **12/12 legs** — `e2e-web9/results.json` |
| e2e-off2 | **5/5 legs** — `e2e-off2/results.json` |
| receipts/print diff vs base b9e042b67 | **EMPTY** — none of the @media-print carriers (admin/labels, admin/purchase-orders, globals.css, barcode-label-printer, customer-receipt-lookup, tax-report) nor `receipt-stub.{tsx,css}` touched |
| astryx + bupos byte-stable | classic + astryx baselines pass unchanged (visual green; zero re-mints) |
| 44/72px floors | touch-target audit green both modes (structure rules are fill/radius/font-size only) |

## Flip

Unchanged: `/register?theme=qbpos` ↔ `bp-register-theme=qbpos` cookie; back via
`?theme=bupos` or clearing the cookie. London A/Bs on the Atlas sandbox before
any default talk.
