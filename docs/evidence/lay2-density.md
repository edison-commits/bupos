# LAY-2 — register density pass: sell-loop-only canvas (card t_24e2933a)

Date: 2026-12-16 · Branch: `web-register/lay2-t_24e2933a` (base master `dcc5f4383`, LAY-1 full-bleed) · Local-only, single commit.
Principle (London): "too much information on the screen… look like quickbooks pos or lightspeed pos" — the canvas shows ONLY the sell loop (find item → cart → pay); everything else demotes to header popovers/menus or settings, each with a verified alternate path. Zero logic changes: every menu item invokes the same handler the removed surface invoked; tokens, receipts/print, offline op-log (ADR-0003), and admin routes untouched.

## Demote / remove map (alternate path verified)

| Removed from canvas | Alternate path (verified how) | Handler |
|---|---|---|
| Scan box + helper hint + filter section + both hint lines | ONE full-width `Scan or search items` input (`scan-box` testid kept): exact SKU/barcode on Enter, else top filter hit adds; category chip row filters inline | same `addFromVariant` / filter memo |
| Per-line action button grid (6 always-visible buttons) | Row kebab `⋯` (44px) → Remove line / Discount line / qty steppers unchanged; `remove-line` + new `line-discount` testids | `removeLine` / `lineDiscountRequest` unchanged |
| 6-button cart utility grid + dashed undo strip | Slim utility row: inline `Removed N <product> · Undo` chip (copy oracle `Removed 3 …` preserved), Returns, Clear cart | same undo/return/clear handlers |
| Tender-pad explainer paragraph | Deleted — pad self-explains (pad-open shot) | — |
| Status pill w/ text (`● Sync OK`) | Icon-only 44px dot; glyph shape still varies by state (no color-only); tap = popover (state/label/detail/queued). `data-state` contract kept | same probe state |
| Shift banner strip | Header cashier chip → menu: who/role/location, shift opened-at + float (verbatim banner copy), Clock out via `clockAction` | `clockAction` unchanged |
| Offline-queue green banner | Sync dot state + popover (queue counts); outbox panel mounted but `data-quiet` hidden at rest | same outbox state |
| Z DRAFT / EOD RECON text block + z-link | Header kebab menu (`register-kebab`) → Z draft / EOD recon entries (cashier-gating preserved: manager/owner via menu, z-link rule intact) | same `zDraftOpen` path |
| F-key legend bar (always on) | Hidden by default; settings toggle `Show function keys` → `localStorage.bp_register_show_fkeys`; resolved PRE-PAINT by the nonce'd root-layout head script (`html.bp-fkeys-on`, CSP-safe) → zero CLS either way; nothing deleted | same `KeycapStrip` |

## Density census (new gate)

Empty-cart register, visible top-level label/hint nodes (leg 13 `lay2-density-budget`, e2e-web9): **3** (budget ≤ 15). Census selector list in `e2e-web9/run.mjs`; hard-asserted every run.

## Measurements (prod build, `next start` :3102, sandbox org)

| Check | 1280x800 | 1024x768 | kiosk 800x1280 |
|---|---|---|---|
| h-overflow (doc / sell-root) | 0 / 0 | 0 / 0 | 0 / 0 |
| CLS (load, no recent-input) | 0.0002 | 0.0003 | 0.0002 |
| page scroll | top | top | top |

CLS note: the fkeys strip hide originally ran in a layout effect at hydration
(0.0012 measured, over the 0.001 gate); moved to the pre-paint head script → 0.0002.
A 0.023-style entry seen during probing was a probe artifact (unreferenced
PerformanceObserver GC) — persistent-ref probes read 0.0002 stably.

Touch: 44px floors kept on dot / chip / kebab / menu items / category chips (touch-audit legs green after the register-shell.css restore — see carrying-fixes below).

## Shots (`docs/evidence/lay2/`)

- `before-1280x800.png` — master `dcc5f4383` (= LAY-1 after state, reused verbatim)
- `after-1280x800.png` / `after-kebab-open-1280x800.png` / `after-pad-open-1280x800.png`

## Carrying-fixes found on the way (same card, same principles)

1. `register-shell.css` had been reduced to 7 lines by the first pass (chip/dot/banner styles lost → astryx touch-audit 3 violations, unstyled chrome). Restored from HEAD + re-applied LAY-2 blocks; audit green.
2. The fkeys bootstrap first lived in the shell as a nonce-less inline script → blocked by the strict CSP (`script-src 'nonce' 'strict-dynamic'`); moved into the root-layout head script (nonce from `x-nonce`, the R35-P7 pattern). Verified: `html.bp-fkeys-on` present, strip `flex` with flag on, zero console errors.
3. Stale sell-error toast from legs 10/11 intercepted the leg-12 kebab tap → leg clears it first (test-flow only).
4. e2e drivers re-anchored to the kebab flow (`web9` leg 12, `auth1` leg B, `zz-visual` z-draft path) — handlers/asserts unchanged, one tap deeper.

## Gates (final tree)

- `tsc --noEmit` clean; `eslint` 0/0
- vitest **2110/2110** (132 files), zero test changes needed
- `next build` ✓ (turbopack, 134 pages)
- e2e-web9 **14/14** (13 prior + new `13 lay2-density-budget`), auth1 bypass **3/3**
- visual: full re-mint on final build + clean check run (see final section result)
- CLS 0.0002 ≤ 0.001; h-overflow 0 @1280/1024/kiosk; density census 3 ≤ 15
