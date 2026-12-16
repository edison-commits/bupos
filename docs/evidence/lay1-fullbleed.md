# LAY-1 — register full-bleed viewport shell + collision/starvation fixes (card t_ea9d9e66)

Date: 2026-12-15 · Branch: `web-register/lay1-t_ea9d9e66` (base master `7c4539023`) · Local-only, single commit.
Scope: layout/CSS/JSX-position only. No logic, state-machine, receipt/print, or admin-route changes. Token set untouched.

## Defect -> fix map

### D3 -> F1 full-bleed shell
Before (1280x800, anchored): sell root boxed at x181..1099 (918px inside the
`.bp-landing { max-width: 960px }` card, 160px gutters) and a **77px dead
strip** between the root and the F-key bar (the old `height: calc(100vh - 308px)`
chrome budget under-estimated the real chrome).

Fix (`sell-screen.css`, all scoped `:has(.bp-root)` — bp-root renders only in
the sell screen, so login/labs/other routes keep their exact geometry):
- `.bp-shell:has(.bp-root)` locks to `100dvh` — fixed header row, flexing
  content row, fixed footer F-key bar; the footer is now always visible and
  content scrolls internally (below 1100px the stacked layout keeps its
  behavior, now full-height with no dead strip: footer pinned, page scroll 0).
- `.bp-landing:has(.bp-root)` drops the 960px cap; the sell panel drops its
  card chrome (border/bg/padding -> 0) on /register only; shell content
  padding 16px -> 8px hairline gutter. Surface tokens unchanged.
- anchored root fills the content row (`flex: 1`) instead of the fixed
  `100vh - 308px` budget; the two fixed-height-era `:has` padding reclaims
  removed (they had become pure padding).

Measured (prod build, `next start` :3102): root x8 w1264 (full bleed minus
hairline), dead strip 77px -> **8px**, page scroll 0 at 1280x800.

### D1 -> F2 layout toggle out of the cart header
Before: the anchored-mode toggle (`Stacked layout`) absolutely overlaid the
cart header row (toggle x956..1079 y221 vs header y215+, `DESCRIPTION` under it).

Fix: `register-shell.tsx` header-right gains a zero-size portal mount
(`#bp-shell-header-slot`, next to the sync chip); `sell-screen.tsx` portals the
toggle there in the same pre-paint `useLayoutEffect` pass that resolves
anchored mode (one commit, no extra CLS). 44px icon+label floor kept; testid
`anchored-toggle-cart` and handler unchanged; the in-cart button remains only
as the fallback for isolated (storybook-style) renders without the shell.
Measured: toggle y8..52 h44 inside `.bp-shell__header-right`, zero overlap
with the cart header; cart header row regains full width.

### D2 -> F3 cart column starvation + chip names
Before: cart box 352px wide against 618px of grid tracks -> DISC/TOTAL header
region clipped, `DESCRIPTION` data ellipsized to slivers; product-tile name
boxes painted past the 170px tile edge (`overflow:hidden` clipped long names
mid-glyph — the "stock only, name hidden" chip).

Fix:
- anchored split `minmax(0,3fr) minmax(0,2fr)` -> `minmax(0,11fr) minmax(380px,9fr)`
  (cart >= 380px floor; ~45% share at 1280).
- cart grid tracks sized to real content floors, header/row templates kept
  aligned: `176px 56px 1fr 72px 56px 76px` (stepper 64+64+34 = 170 <= 176;
  unit price `$124.99` = 70 <= 72); header row explicit 13px (the register
  scope inflates `--text-label-size` to 18px — 6 headers x 18px cannot fit
  any realistic cart track; same explicit-px precedent as the UX-1.1 empty-cart fix).
- `.bp-tileinner` name/price constrained `max-width: 100%` — long names now
  wrap into the existing 2-line clamp instead of clipping.

Measured (1280, cart box 553px): all six header cells unclipped
(`scrollWidth <= clientWidth`), head grid 537<=537, box scroll==client (no
horizontal overflow); stepper buttons 64px intact (44px floor); all 5 product
tiles show name (contained in tile) + stock badge, no name/stock overlap.

## Overflow / geometry matrix (prod build)

| viewport  | mode     | h-overflow | page scroll | dead strip | cart W | headers |
|-----------|----------|-----------|-------------|------------|--------|---------|
| 1280x800  | anchored | 0         | 0           | 8px        | 552.6  | no-clip |
| 1024x768  | stacked  | 0         | 0 (internal)| footer pinned | 572  | no-clip |
| 800x1280 kiosk | stacked | 0     | 0 (internal)| footer pinned | 348  | n/a (stacked templates) |

## Gates

- `tsc --noEmit` clean; `eslint` clean (exit 0).
- Unit: **2110/2110** (132 files) — exact baseline.
- `next build` clean.
- e2e-web9: **13/13 legs PASS** (+AUTH-1 flag legs **3/3 PASS**, `BP_AUTH_BYPASS=1`).
- Visual suite: sell/sell-offline baselines re-minted — **24 shots** (the shell
  geometry change is theme-agnostic, so the qbpos, plain AND astryx-theme sell
  variants re-mint together); the 36 non-sell baselines (register-setup,
  register-clock-in, astryx-lab — no `bp-root`, untouched geometry) verified
  **byte-identical** in a no-update run (36/36). Full verify pass: 27 passed +
  1 flaky-on-retry-pass (the known sell-leg storage-banner race, per lane skill).
- CLS (1280x800, PerformanceObserver, no-recent-input): prod load **0.0006**,
  +0.000 across add/toggle/undo interactions (ux1 recorded 0.0236 anchored /
  0.153 stacked -> unchanged-or-better).
- No-horizontal-overflow: 0px at 1280, 1024, kiosk 800x1280 (table above).
- 44/72 floors: toggle 44px, TAKE PAYMENT 72px visible + hit-testable at 1280x800,
  pane-overlap assert clean (`docs/evidence/lay1/`, probe logs in run receipt).

## Shots

`docs/evidence/lay1/`: before-1280x800 / before-kiosk (master build, dev
server), after-1280x800 / after-1024x768 / after-kiosk (this branch, prod
build). The card's original repro shot `/tmp/reg-full.png` shows the same
before-state defects D1-D3.
