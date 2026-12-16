# LAY-3 — `lightspeed` register theme, light-first LS-styled default (card t_6c273a76)

Date: 2026-12-16 · Branch: `web-register/lay3-t_6c273a76` (base `f18b823ac` = LAY-2 tip; master `dcc5f4383`) · Local-only, single commit.
Principle (London): "lighter theme… look like lightspeed pos". Skin-only: same token names as the bupos/qbpos theme contract, zero logic/DOM/geometry changes, admin routes untouched, 44/72px touch floors theme-invariant.

## Research (verified 12-15)

- Lightspeed X-Series Sell screen (lightspeed ZNZ support, "Sell screen" article): LIGHT is the default surface (dark only follows OS); white-dominant canvas, near-black ink, ONE restrained accent, hairline separators, flat cards. Product grid is the hero; cart pinned right.
- Designer case study (stephanye.design/experience-lightspeed): the rebuilt POS puts primary area = product grid + quick actions, checkout fixed right, nav own row; time-to-transaction the metric. Our LAY-1/LAY-2 layout already matches this macro-structure; this card is skin-only.
- LS brand red `#E81C1C` is marketing-site chrome, not POS chrome → rejected as UI accent; the POS surface is neutral.

## What landed

1. `src/theme/lightspeedTheme.ts` (NEW) — `defineTheme`, name `bupos-lightspeed`, extends neutral. Light-locked: plain color values, NO `light-dark()` pairs — the register stays light even under the app dark toggle; `.dark` mirror block in CSS re-pins the same values.
2. `src/app/register/register-theme-shell.tsx` — `lightspeed` added to `RegisterThemeSlug`; **default slug for /register (absent cookie) is now `lightspeed`** (was `qbpos` since 12-11). One-toggle rollback preserved: `?theme=bupos` (legacy) / `?theme=qbpos`. Cookie mechanics untouched (`bp-register-theme`).
3. `src/theme/register-tokens.css` — `.bp-theme-lightspeed` block: every `--bp-*` raw + aliases + `--cd-*` customer-display ramp re-pinned; `.dark` mirror = same values (light-lock). Surfaces `#FFFFFF` canvas / `#FAFAFA` card / `#EFEFF1`-family ramps; ink `#1D1D1F`; hairline `#E6E6E6`; rows flat with 1px separators (no zebra); radius 12/8/16; system font stack; senior type scale unchanged (20/26/18/16/32/44).
4. `src/components/register/register-shell.css` — LAY-3 bonus: clock-in toast (sonner, bottom-right default) overlapped the TAKE PAYMENT CTA (LAY-2 audit nit). `body:has(.bp-register-scope.bp-theme-lightspeed) [data-sonner-toaster][data-y-position='bottom'] { top:128px; bottom:auto; }` — lightspeed-scoped so bupos/qbpos rollback skins and admin routes render exactly as before. Sonner bottom-aligns to the container box; with `bottom:auto` the toast renders one toast-height ABOVE the declared top (measured 53.5px @1280x720) → toast body lands y≈74–128: under the 56px header, over nothing interactive. Specificity (0,3,1) over sonner (0,2,0). Live-probed: container top 128 → toast 74.5–128.
5. `src/theme/register-tokens.css` accent policy: focus rings + text links keep the BUPOS teal light pair (`#0F766E` family — brand continuity); primary CTA (TAKE PAYMENT + pay-pad confirm) LS charcoal `#1D1D1F`, hover `#000`, white label.
6. Product tiles: LS-tile feel via existing tokens only (`--bp-tilehover` neutral gray-green whisper); no new tile anatomy.

## Contrast (AA, both modes) — `register-token-contrast.test.ts`

Suite extended: lightspeed asserted like every variant, plain colors folded with the `.dark` mirror (one scope, light-locked). `nonColor` regex extended with `--shadow-` (shadow tokens aren't colors). **592/592** (was 444; +148 = 74 pairs × 2 modes).

Key measured ratios (sRGB → relative luminance): ink `#1D1D1F` on white 16.1; muted — `#6E6E73` 4.416 / 4.658 / 4.859 on `#EFEFF1`/`#F5F5F7`/`#FAFAFA` → **header muted darkened to `#6A6A70`** = 4.679 / 4.935 / 5.148 (AA ≥4.5 on the gradient end; comment in CSS). White on CTA `#1D1D1F` 15.5; teal focus `#0F766E` on white 4.9.

## Status semantics

ok/warn/info/error keep the bupos light values verbatim (token parity asserted in the same suite).

## Gates (all on the final tree)

| Gate | Result |
|---|---|
| eslint + tsc | clean |
| vitest | **2258/2258** (132 files) — contrast 592/592 incl. +148 lightspeed pairs |
| next build (prod) | ok |
| e2e-web9 | **14/14** legs; density census **2** (budget ≤15; blocks `bp-cartcols bp-carthead`, `bp-rate`) |
| auth1 bypass | **3/3** (A manager-tap-in-no-pin, B approval-no-pin w/ audit actor …0004, C admin-email-only) |
| visual mint + verify | mint `--update-snapshots` then clean verify: **103 passed**; 1 leg flaky in back-to-back full runs only (`zz z-draft panel light (qbpos)` kiosk, 180s timeout — rate-bucket exhaustion from consecutive full runs; **green in isolation twice** (3.2s / 1.5s). Evidence-shot leg, not a baseline carrier. |

CLS / h-overflow: skin-only change (colors/borders/radius/shadow + toast anchor); LAY-2 measured 0.0002 / 0 @1280·1024·kiosk and no geometry changed this card; the toast reposition was live-probed (74.5–128 band, no overlap) — not re-measured this card.

## Visual baseline accounting (md5 vs pre-change, 60 → 80 files)

- **NEW 20** `*-lightspeed-*` baselines (the new default's full matrix).
- **astryx 20/20, qbpos 20/20 byte-stable** (1 qbpos file differs by bytes only — pixels identical, encoder-level churn).
- **plain sell/sell-offline light + ALL plain dark re-minted** — the real default-flip delta (lightspeed rendering vs old qbpos default; dark legs prove the light-lock: dark app toggle, light register).
- **plain register-setup/clock-in/astryx-lab light byte-stable**: these quick-load legs capture the pre-hydration paint (theme-object vars land at hydration), which is theme-invariant — unchanged baselines are correct, not stale. The themed render of every page/mode is pinned by the slug-suffixed baselines (lightspeed set green; probe: no-cookie render pixel-matches the `lightspeed`-cookie baseline to 0.34% = clock mask only).
- Toast-affected dark sell legs (astryx/qbpos): toast position change is lightspeed-scoped → legacy suites render exactly as before (verified: final mint delta vs pre-change = pixel-equal on all 40 astryx/qbpos files).
- `docs/evidence/qb2/shots/*` re-generated by the zz evidence legs (clock/toast capture timing only, ≤2% px, right-edge bands) — committed as regenerated evidence.

## Shots (`docs/evidence/lay3/`)

- `sell-light-BEFORE-qbpos.png` → `sell-light-AFTER-lightspeed.png` (default flip, light)
- `sell-dark-BEFORE-qbpos-lightlock.png` → `sell-dark-AFTER-lightspeed-lightlock.png` (light-lock under app dark)
- `sell-light-lightspeed-cookie.png` (explicit-cookie render ≡ default render)

## Rollback

One toggle, no deploy flag: `?theme=bupos` (legacy skin) or `?theme=qbpos` (previous default) per terminal; cookie `bp-register-theme=<slug>`. Reverting the default = one-line `resolveSlug` in `register-theme-shell.tsx`.
