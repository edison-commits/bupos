# RS-1 evidence — token audit, AA contrast pass, visual-baseline harness

Card `t_6f17007e` · lane web-register restyle (RS-1 of RS-1→RS-2→RS-3) ·
branch `web-register/rs1-t_6f17007e` (pinned master `380e36e` + 6 commits, local-only, no push).
Binding spec: `docs/web-register/RESTYLE-BRIEF.md` @ `dbcc9f7`.

## Commit stack

| commit | unit |
|---|---|
| `7f1ffa5` | `scripts/theme-token-inventory.mjs` — consumed-vs-defined token audit gate (CI-exit nonzero on gaps) |
| `43af2c1` | `register-tokens.css` + `buposTheme.ts` — every color token `light-dark(A,B)`; 7 consumed-but-undefined tokens defined; `--bp-tone-*` status sextet; `color-scheme` pinned per mode on `.bp-register-scope` |
| `80f75fd` | `src/__tests__/theme/register-token-contrast.test.ts` — 94-test WCAG AA suite over token pairs, both modes, alpha-composited |
| `0e0f29c` | `offline-status-bar.tsx` + `outbox-panel.tsx` token-mediated via `status-tones.css` (tailwind palette classes → `--bp-tone-*`); zero geometry changes |
| `752261d` | `astryx-lab` split view: LEFT `.bp-tokens-legacy` frozen pre-RS-1 values, RIGHT live theme — the side-by-side old/new review surface |
| `a8cd1e7` | Playwright visual-baseline harness: 20 committed snapshots (5 register states × light/dark × 1280×720 + 800×600 kiosk) |

## 1. Token inventory (gate: `node scripts/theme-token-inventory.mjs`)

Full output: `docs/evidence/rs1-token-inventory.txt` (rc0, `result: CLEAN`).

| class | count | notes |
|---|---|---|
| consumed by register screens/components | 44 | incl. legacy aliases `--color-card/--color-body/--text-*` |
| defined, light | 294 | globals + register-tokens + buposTheme + astryx neutral/core |
| defined, dark | 171 | post-RS-1: every color token now carries a dark side |
| consumed-but-never-defined | **0** | was 7 (`--bp-brandhover/--bp-brandpressed/--color-card/body/supporting/muted/teal-muted`) — closed in `43af2c1` as first-class tokens |
| consumed color tokens light-only (no dark) | **0** | was 25 — all `light-dark()` pairs now |

The gate resolves `var()` alias chains to fixpoint and classifies geometry/type/motion tokens as mode-invariant; it is committed as a permanent regression gate for RS-2/RS-3 (exits nonzero on any gap).

## 2. AA contrast suite (`npx vitest run src/__tests__/theme`)

94 assertions over token pairs in BOTH modes; rgba foregrounds are alpha-composited over their declared background (incl. two-layer stacks: outbox entry rows `bg-white/70`-equivalent over tone bg; action buttons over panel) so the asserted ratio is the rendered ratio. ≥4.5:1 body, 3.0:1 large-text tracked separately. Includes a completeness test: every color token must carry a value in the mode under test.

Red-first evidence (pre-RS-1 token values, captured before the fix): `docs/evidence/rs1-contrast-red-prers1.txt` — **42 failed / 52 passed**. Post-RS-1: **94/94 green**.

Named AA fixes carried (light unless noted):
- outbox queued-count `amber-600` 2.9:1 → tone-token pair 4.6:1
- dimmed label opacities (was `opacity-60/70/80`) → `--bp-*-fg-muted` ≥4.5:1 composited (light alpha ≥0.60 on white; worst bg `#faf9f8` needs ≥0.61 → 0.62 shipped)
- disabled states → `--color-text-disabled` pairs ≥4.5:1 both modes (dark ≥0.51 alpha on `#333333`)
- dark on-accent vs pressed: `#071e1a` chosen by candidate sweep — 6.97:1 on accent `#14b8a6`, 9.33:1 on hover `#2dd4bf`, pressed pair 4.64:1
- offline banner + outbox panel tone sextet (`ok/warn/info` × `bg/fg/fg-muted/border/dot/btn-*`) AA in both modes

## 3. Visual-baseline harness (`playwright.visual.config.ts` — separate from behavioral e2e)

- 5 states: `register-setup` (logged-out), `register-clock-in` (roster via signed store link; single-store sandbox lands on step 2), `sell` (cashier session over seeded catalog; storage-degraded banner live per ADR-0002 rule 1), `sell-offline` (header status pill flipped via context offline), `astryx-lab` (old|new compare)
- × light/dark × chromium-1280x720 + chromium-kiosk (800×600) = **20 baselines committed** in `code/e2e/visual/*-snapshots/` — the diff substrate RS-2 restyled snapshots check against
- determinism: production build (`scripts/visual-server.sh`; `node --env-file` breaks `next build` on Node 26 — execArgv leaks into worker NODE_OPTIONS), sandbox DB reseeded in globalSetup (local/test-only guard), shell clock masked, animations+caret disabled, fonts awaited
- verified: **20/20 passed on two consecutive clean runs** at HEAD; one earlier run's single flake (login-rate-limit wait vs 120 s test timeout) fixed by 300 s test timeout + in-helper 429 backoff (blocked calls don't record against the bucket)
- zero behavioral test changes, zero shared files with `playwright.config.ts` / `e2e/*.spec.ts`

## 4. astryx-lab review surface

`/register/astryx-lab` renders legacy (pre-RS-1, frozen in `.bp-tokens-legacy`) and live RS-1 themes side-by-side, independent per-panel state. Snapshots: `docs/evidence/rs1-lab/astryx-lab--{light,dark}-*.png` (both viewports).

## 5. Verification receipts (HEAD `a8cd1e7`)

| gate | result |
|---|---|
| `npm run check:all` (lint, tsc, schema, rls, pool, pool-org-filter, logs, ci-wiring, selftest-coverage, eslint-guard, prod-drift) | rc0 |
| `npm run test` | 117 files / 1625 tests green (incl. theme contrast 94/94) |
| token inventory gate | CLEAN rc0 |
| visual suite | 20/20 ×2 consecutive |
| existing e2e | untouched — no behavioral spec or tested module behavior modified (RS-1 touched: theme css/ts, 2 register components' class tokens, astryx-lab, new test/config files only) |

## 6. Non-negotiables check (RESTYLE-BRIEF)

- layout/IA invariant: color/class-token swaps only; no element added/removed/moved; geometry floors untouched (`bp-controls.css` untouched)
- token-mediated: all new values entered `register-tokens.css`/`buposTheme.ts`; components consume tokens; the `.bp-tokens-legacy` frozen block lives in the same token file
- both themes: every color token light+dark, asserted by suite + inventory gate
- receipts/print CSS + kiosk chrome: untouched
- rollback: theme flag per brief; RS-1 ships no default-on flip (RS-3 decision)
- no push performed — Atlas gates/merges
