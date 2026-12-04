# RS-2 evidence — register screens on the restyled theme (flag-gated) + snapshot re-mint

Card `t_f710b1cc` · lane web-register restyle (RS-2 of RS-1→RS-2→RS-3) ·
branch `web-register/rs2-t_f710b1cc` (master `b8bda36` + RS-2 commits, local-only, no push).
Binding spec: `docs/web-register/RESTYLE-BRIEF.md`; RS-1 substrate: `docs/evidence/rs1-tokens.md`.

## Scope shipped

- Named theme `bupos-astryx` (`src/theme/buposAstryxTheme.ts`): same token contract as the live
  theme, Astryx values (neutral surfaces, monochrome accent, Figtree, 6/10/12px radii). Every raw
  `--bp-*` value re-pinned for `.bp-theme-astryx` in `register-tokens.css`, light+dark pairs.
- Selection: `bp-register-theme` cookie read SERVER-side in `register/layout.tsx` (no
  post-hydration flash); `?theme=astryx|bupos` on any register URL persists it. Absent cookie =
  live `bupos` theme, unchanged, still the default — rollback is one toggle (`?theme=bupos`),
  RESTYLE-BRIEF #5. Junk values coerce to `bupos`.
- astryx-lab third column (legacy | live | restyled) for side-by-side review.
- Visual harness: the 5-state suite now runs per mode BOTH as the live theme (snapshot names
  byte-identical to RS-1 — the diff pair is preserved) and as the restyled variant
  (`--astryx` snapshots). Plus a 44px touch-target audit (restyled) writing per-screen JSON.

Zero behavioral test changes; zero screen-component changes (`git diff master..HEAD --name-only`
touches only theme files, register layout/shell flag plumbing, astryx-lab, and test/harness
files) — the layout/IA invariant (#1) holds by construction, and is re-proven by the untouched
behavioral suite + the touch audit on the rendered DOM.

## Findings fixed during this card (both harness/flag bugs, not screen drift)

1. **Theme cookie was silently ignored server-side.** `REGISTER_THEME_COOKIE` was exported from
   the `'use client'` shell; in the server bundle every export of a client module is a
   client-reference stub, so `cookies().get(<stub>)` never matched and EVERY render — including
   the first astryx mint — took the `bupos` default. The variant never engaged; the first-mint
   "astryx" snapshots were byte-identical to classic (md5-verified). Fix: the constant moved to
   the server-safe plain module `src/app/register/register-theme-cookie.ts` (imported by both
   layout and shell). Verified live: cookie ⇒ `bp-register-scope bp-theme-astryx`, no cookie ⇒
   `... bp-theme-bupos`.
2. **Touch-target audit evaluated during the roster→sell transition** (sell panel mounts async
   after `register-shell` appears), so the "sell" audit JSON captured roster DOM (3
   `clock-in-name` buttons). Fix: audit now awaits the `scan-box` sell anchor first. Post-fix
   sell audit sees the real sell DOM (15 interactive elements).
3. **Classic astryx-lab baselines stale under the 2% diff tolerance.** The RS-2 lab column
   changes the classic lab page too; at 1280x720 that diff (~2.0%) sat just under
   `maxDiffPixelRatio: 0.02`, so `--update-snapshots` (changed-mode) skipped the 1280 pair while
   refreshing kiosk. All four classic lab baselines re-minted (`--update-snapshots=all`) so the
   committed lab baselines show the real 3-panel page. **RS-1 register-screen baselines are
   untouched** (verified: no classic register-*/sell-* baseline modified).

## Per-screen drift, RS-1 baseline vs restyled (changed px, |ΔRGB|>30)

Full gallery (baseline | changed-px overlay | restyled, per state/mode/viewport):
`gallery/`; machine-readable `drift-stats.json` / `drift-table.md`.

| state | mode | viewport | changed px | changed % |
|---|---|---|---|---|
| astryx-lab | dark | chromium-1280x720 | 44,967 | 4.88% |
| astryx-lab | dark | chromium-kiosk | 43,765 | 9.12% |
| astryx-lab | light | chromium-1280x720 | 48,554 | 5.27% |
| astryx-lab | light | chromium-kiosk | 47,552 | 9.91% |
| register-clock-in | dark | chromium-1280x720 | 39,906 | 4.33% |
| register-clock-in | dark | chromium-kiosk | 95,106 | 19.81% |
| register-clock-in | light | chromium-1280x720 | 149,007 | 16.17% |
| register-clock-in | light | chromium-kiosk | 176,120 | 36.69% |
| register-setup | dark | chromium-1280x720 | 42,729 | 4.64% |
| register-setup | dark | chromium-kiosk | 76,803 | 16.0% |
| register-setup | light | chromium-1280x720 | 150,644 | 16.35% |
| register-setup | light | chromium-kiosk | 149,744 | 31.2% |
| sell | dark | chromium-1280x720 | 175,884 | 19.08% |
| sell | dark | chromium-kiosk | 130,292 | 27.14% |
| sell | light | chromium-1280x720 | 255,573 | 27.73% |
| sell | light | chromium-kiosk | 237,057 | 49.39% |
| sell-offline | dark | chromium-1280x720 | 174,282 | 18.91% |
| sell-offline | dark | chromium-kiosk | 128,690 | 26.81% |
| sell-offline | light | chromium-1280x720 | 339,044 | 36.79% |
| sell-offline | light | chromium-kiosk | 232,677 | 48.47% |


Drift is token-value drift only (palette/radius/typeface), as the card expects; the OFF-1
outbox op-type badges ride inside the sell/sell-offline surfaces. No structural/layout drift:
no screen component changed, element geometry floors (`bp-controls.css`) untouched, and the
touch audit measured the rendered restyled DOM directly.

## Touch targets >= 44px (restyled rendering, real DOM)

| screen | mode | interactive elements | violations | min axis |
|---|---|---|---|---|
| sell | light | 15 | 0 | 47px |
| sell | dark | 15 | 0 | 47px |
| clock-in | light | 3 | 0 | 60px |
| clock-in | dark | 3 | 0 | 60px |

Raw receipts: `touch-targets--{sell,clock-in}--{light,dark}.json`. The Bp* geometry floors
(64/72px) are theme-invariant; the audit proves the rendered restyled DOM, per screen.

## Verification receipts (final tree)

| gate | result | receipt |
|---|---|---|
| `npm run check:all` | rc0 | `receipts/checkall.log` |
| full unit (`npm run test`) | 120 files / 1749 tests green | `receipts/unit.txt` |
| token inventory gate | CLEAN (0 undefined / 0 light-only-color) | `receipts/token-inventory.txt` |
| AA contrast suite (`src/__tests__/theme`) | 188/188 (94 pairs x both register themes x both modes) | `receipts/contrast.txt` |
| visual suite | 48/48 x2 consecutive on final tree | `receipts/visual.txt` |
| `npm run build` (prod) | rc0 | `receipts/build.txt` |

Suite composition: 5 states x {classic, restyled} x {light,dark} x {1280x720, kiosk} = 40
snapshot checks + 8 touch audits = 48. Restyled baselines: 20 committed
(`baseline-manifest.md`, sha256); RS-1 originals preserved as the diff pair.

## Non-negotiables check (RESTYLE-BRIEF)

- #1 layout/IA invariant: no screen component touched; behavioral suite green unchanged; touch audit on rendered DOM
- #2 token-mediated: variant values live only in `buposAstryxTheme.ts` + `register-tokens.css`; no hex/px one-offs in screens (none touched)
- #3 contrast AA: suite parameterized over BOTH register themes, 188/188
- #4 receipts/print + kiosk chrome: untouched (no files)
- #5 rollback = theme flag: `?theme=bupos` / absent cookie => live theme; default intact (verified via served HTML both ways)
- #6 evidence: this directory — per-screen gallery, drift stats, touch JSONs, contrast/inventory/build receipts, baseline manifest
- no push performed — Atlas gates/merges
