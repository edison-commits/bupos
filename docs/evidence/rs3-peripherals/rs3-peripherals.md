# RS-3 evidence — peripheral surfaces on the restyled theme + merged-tree reconciliation

Card `t_89230f3a` · lane web-register restyle (RS-3, final phase) ·
branch `web-register/rs3-t_89230f3a` (merged master `7d681b63` + RS-3 commits, local-only, no push).
Binding spec: `docs/web-register/RESTYLE-BRIEF.md` §RS-3 + non-negotiables 1–6.

## 0. Merged-tree visual reconciliation (step zero)

The RS-2 baselines predate OFF-3/OFF-4. Procedure: pixel-diff every re-mint
against the committed RS-2 baselines (changed px at |ΔRGB|>30, full frame),
then DOM-diff the render of `web-register/rs2-t_f710b1cc` vs merged master
(two prod servers, same minted store link, identical outline extraction).

Result — every changed px accounted for, nothing structural beyond:

| surface | drift | cause | verdict |
|---|---|---|---|
| sell / sell-offline (both variants, both modes) | z-draft trigger row + 38px aside shift | OFF-3 `z-draft-open` trigger (expected) | ✅ exactly the expected region |
| astryx-lab (8 shots) | boot-marker text only | `lab-note-marker` = server boot ms — harness nondeterminism | ✅ finding → fixed (masked, `81c5d39e` re-mask commit) |
| register-setup / clock-in | 0 changed px (byte re-encodes) | PNG encode only | ✅ |

Findings fixed during reconciliation:
1. **`z-draft-open` rendered 212×26** — failed the RS-2 ≥44px touch audit on
   merged master, both modes. Fix: inline-flex + `minHeight 44` + negative
   block margins (flow-neutral; DOM positions verified unchanged) `b7077d27`.
2. **astryx-lab baselines were boot-id-flaky** (marker unmasked) — mask added
   to the harness (`81c5d39e`).
3. **Infra (not product):** a stale `next-server` child survived its parent and
   held :3102 with a stale build manifest → ChunkLoadError offline + 500s on
   chunks; produced a false sell-offline crash in one run. Reaped by PID; the
   offline flow then verified clean end-to-end (pill flips, no boundary).

## 1. Scope shipped (token-mediated, both themes)

New token slots in `src/theme/register-tokens.css` — base block = the exact
hexes the replaced utilities resolved to (live `bupos` rendering unchanged
except the two AA fixes below); `.bp-theme-astryx` re-pins every slot to the
neutral ramp (RS-2 convention):

- `--bp-overlay/-panel-line/-line-faint/-panel-muted/-neutralbtn-bg(-hover)` —
  modal grammar (z-draft panel)
- `--bp-headergrad-from/-to, -header-fg(-muted)` — shared surface-header
  gradient (z-draft + customer display): one visual language across the
  operator and customer surfaces
- `--bp-badge-bg` (outbox op-type chip), `--bp-tone-error-bg` (error callout),
  `--bp-focus-ring` (auth focus wash)
- `--cd-*` (19 slots) — customer-display dark kiosk surface; bupos = prior
  hexes verbatim; astryx = neutral surfaces, success-hue money emphasis

Surfaces restyled (`c146a601` `78351d42` `af45f16a`):
z-draft panel (every zinc/teal/emerald/amber/red utility → tokens; brand CTAs
`bp-btn-brand` gains the previously missing hover floor; neutral buttons
`bp-btn-neutral`; blocking recon rows `bp-tone-error-row`), outbox op-type
badge, customer display + signup QR, register error boundary, shared
`ErrorFallback` (8 route boundaries; literal pre-RS-3 fallbacks so non-register
routes render identically), admin login + signup forms/pages.

Banner trio (status pill / staleness / storage-degraded): verified already
token-harmonized — pill, staleness and storage banners all read the same
`--color-warning` / `--color-warning-muted` pair in both themes
(`register-shell.css` lines 103–124); no collision, one visual language. No
new CSS needed; asserted, not restyled.

### AA fixes the new assertions flushed out (red-first, live theme)

- Header gradient `teal-600→700` carried white text at **3.74:1** on every
  z-draft / customer-display header. Bupos pair → `#0f766e→#115e59` (AA at
  both stops; deliberate visible darken). `605fd19e`
- Op-type badge `black/10` wash darkened the ok panel under the inherited
  dark fg (4.16). Badge → light wash (white 65% / 12%). `605fd19e`

## 2. Off2 scope addition (Atlas, mid-run)

e2e-off2 legs 02–04 were known-failing on merged master (selector/click drift,
`code/docs/evidence/off5/e2e-off2-base-union.log`, base==branch). Root cause
found by two-tree DOM reconciliation + in-driver instrumentation: the
`381f5d06` merge union kept BOTH the legacy unconditional `<ReturnDesk>` AND
OFF-2's `isOnline ? <ReturnDesk> : <OfflineReturnModal>` — offline, two
full-screen return dialogs stacked and the duplicate desk's row sat on top;
the driver's row-click looped on the wrong layer (leg 03/04 failures cascade).
Fix: keep exactly the paired branch, props identical (`0d5858fb`).

Result: **e2e-off2 5/5 legs, twice** (incl. once at final HEAD):
`e2e-off2/results.json` this branch; receipts below.

## 3. Verification gates (all fresh, final tree `605fd19e` + evidence commit)

| gate | command | result |
|---|---|---|
| guardrails | `npm run check:all` | rc0 (lint, tsc, schema/rls/pool/logs/ci-wiring/selftests) |
| full unit | `npx vitest run` | 130 files / **1914 passed**, rc0 |
| contrast (extended) | `npx vitest run src/__tests__/theme/register-token-contrast.test.ts` | **268/268** (both variants × both modes; every new pair) |
| visual suite | `playwright test --config playwright.visual.config.ts` ×2 | 48/48 run 1; run 2 47+1 flaky-retry pass; **baselines byte-stable, zero re-mint** (RS-3 touches no snapshotted surface) |
| touch audit | in visual suite | 4/4 green (incl. the fixed z-draft trigger, 44px) |
| prod build | `next build` | rc0, BUILD_ID `IJYv_NqianQBXhmJE2pTu`, served + health-checked |
| e2e-off2 | `node e2e-off2/run.mjs` ×2 | **5/5 legs, both runs** |
| receipts/print | `git diff 7d681b63..HEAD` over every `@media print` file + receipt-stub | **empty — untouched** (`receipts-print-untouched.txt`) |

## 4. Evidence artifacts

- `banner-matrix/` — degraded banner + offline pill, both themes × both
  variants (8 shots). Staleness-visible state: OFF-4's shots
  (`docs/evidence/off4/02..03*.png`) remain the visible-state record; the
  staleness banner shares the exact token pair (same css block, cited above).
- `customer-display-{bupos,astryx}.png` — restyled kiosk surface, both variants.
- `receipts/` — gate logs, print-untouched diff proof, drift tables.
- Reconciliation probes (scratch, not committed): pixel-diff/cluster/ASCII
  masks + two-server DOM diff; method summarized above.

## 5. Remaining risk / notes

- The bupos header darken and badge wash are **visible** changes on
  z-draft + customer display + outbox rows — intentional (AA), called out for
  the RS-3 review; both inside the restyle mandate (non-negotiable 3).
- astryx customer-display money emphasis keeps the success hue (the one
  chromatic the astryx register keeps) — documented in the token block.
- Login/signup consume the shared theme objects via token names with literal
  fallbacks; outside the register scope the astryx variant does not apply
  (by design — register-scoped), values render exactly as before on bupos.
