# WEB-2 — Astryx runtime integration + day-one HMR proof (card t_cfadb264)

- Status: complete, local-only (no push, no deploy, no live-data writes; production cloud project untouched).
- Branch: `web-register/web2-astryx-runtime` (fresh worktree `/srv/hermes/repos/bupos/.worktrees/t_cfadb264`, base `master` @ `50d2e38` exactly). The pilot worktree and the main checkout were not touched.
- Spike pins honored from `/srv/hermes/home/projects/bupos-web-astryx-spike` @ `240b7b6` (package.json is truth): `@astryxdesign/core` 0.7.17, `@astryxdesign/theme-neutral` 0.7.17, `@stylexjs/stylex` 0.19.2, `storybook` + `@storybook/react-vite` 10.6.9 — all exact (no ranges), lockfile updated, install via `npm install --prefer-offline` (resolved offline-first, 927 packages).

## Result

| Gate | Result |
| --- | --- |
| `npm run typecheck` | rc0 |
| `npm run lint` | rc0, 0 warnings (warning-free parity with master restored after adding the storybook output dir to eslint ignores) |
| `npm run check:all` | rc0 (final tree; all 9 guardrails) |
| `next build` | rc0 (final tree) |
| `storybook build` | rc0 — exactly one composed-screen story in the build index: `register-astryxlab--boot` (Register/AstryxLab · Boot); composed-screens-only rule upheld |
| `npx astryx doctor` (in-app) | rc0 — `pass: 12, warn: 1, fail: 0` ("No failures"); the single warn is `agent-docs` ("no Astryx section markers" in AGENTS.md/CLAUDE.md — fixing it means editing agent docs, outside this card's path scope; left as a noted follow-up, not a failure) |
| Register route bundle delta | **+133.4 KiB gz** vs pre-Astryx `master` (js +39.3, css +94.1) — ≤ +300 KiB gate met with ~55% headroom |
| Day-one HMR proof | proven, 3 legs, timestamped dev-server lines + no-reload/state-preserved assertions (below) |
| Consumer `xstyle` authoring | compiles in-app (the spike's untested DX claim, now closed in this tree) |

## What landed (tree)

Sanctioned paths:

- `code/package.json`, `code/package-lock.json` — exact pins above plus the support deps the spike matrix implies: `@astryxdesign/cli` 0.7.17 (in-app `astryx doctor`), `@stylexswc/nextjs-plugin` + `@stylexswc/postcss-plugin` 0.19.2 (consumer-StyleX toolchain, version-matched to the runtime pin), `vite` 8.4.0 + `@vitejs/plugin-react` 6.3.0 (storybook react-vite peer chain, spike-identical). `allowScripts` mirrors the spike (`@astryxdesign/core@0.7.17`, `esbuild@0.28.2`); npm 12's install-scripts allowlist blocks only print-a-nudge postinstalls otherwise (verified harmless: esbuild 0.28.1 binary + astryx CLI both work).
- `code/src/theme/` (new) — `buposTheme.ts` ported from the spike **verbatim except one import line** (`'../astryx-themes.js'` → `'./astryx-themes'`; forced by the directory move; token payload byte-identical, `git diff` vs spike shows the single line) + `astryx-themes.ts` (the `astryx theme`-generated bridge, ported as-generated) + `register-tokens.css` (the `--bp-*` extras: hub band, tile hover/pressed, focus pair `--bp-focus-onsurface/--bp-focus-onbrand`, plus the remaining raw tokens the spike composition consumes — values = `buposRawTokens` literals, scoped to `.bp-register-scope`).
- `code/src/app/register/layout.tsx` + `register-theme-shell.tsx` — the Astryx `Theme` provider + reset/astryx/theme stylesheets wrap ONLY `/register/**`; client shell so theme tokens live in the client graph (HMR leg B depends on it). No global provider, no non-register route touched, no second design system.
- `code/src/app/register/astryx-lab/` — placeholder register page (`page.tsx` → `lab-screen.tsx`, client) + composed-screen smoke story. `lab-screen.tsx` carries the consumer `stylex.create` composition (panel/chip styles + `xstyle={styles.accentTap}` on an Astryx `Button`) and is the HMR probe surface. Register screens themselves remain WEB-3+; the existing `/register` page is wrapped but otherwise unmodified.
- `code/.storybook/main.ts`, `preview.tsx` — spike-pattern config, stories glob narrowed to `src/app/register/**` (composed-screens-only), `Theme`+scope decorator.

Documented deviations (each forced, minimal, and noted here per house rules):

1. `code/next.config.ts` — wrapped with `@stylexswc/nextjs-plugin/turbopack` (`rsOptions: aliases '@/*'→'./src/*', unstable_moduleResolution commonJS`, exactly per `astryx docs styling/tokens-and-setup`). Consumer `stylex.create` cannot compile without a StyleX toolchain; the SWC path keeps Turbopack (Next 16 default) and `next/font` alive (no `.babelrc`). The Turbopack variant of the plugin was used because the default export only hooks webpack, which Next 16 no longer drives by default.
2. `code/postcss.config.mjs` — added `@stylexswc/postcss-plugin` (dev-flagged) before `@tailwindcss/postcss`. Under Turbopack the swc loader compiles but does NOT extract CSS (`@stylexswc/nextjs-plugin` README, "Using with Turbopack"); the PostCSS plugin is the extraction half, and it emits at the `@stylex;` at-rule which lives in `register-tokens.css` — i.e. app-compiled StyleX CSS is delivered register-scoped, same as the tokens.
3. `code/eslint.config.mjs` — `storybook-static/**` added to `globalIgnores` (minified build output; without it lint regresses from the repo's 0-warning baseline). `code/.gitignore` — `storybook-static/` ignore line, same reason.
4. `code/src/theme/register-tokens.css` carries the `@stylex;` marker (see #2) — noted here because the file is otherwise pure custom properties.

Non-repo artifacts: `code/.env.sandbox` recreated byte-for-byte from the committed `.env.sandbox.example` (the WEB-1 worktree that held the copy is pruned; the file is git-ignored, test values only, docker PG :54329 `bupos_test`). Driver + evidence JSON + screenshots live OUTSIDE the repo in the card workspace (`/srv/hermes/home/kanban/workspaces/t_cfadb264/hmr/`) per lane rule.

## Day-one HMR proof (the point of the card)

Harness: Playwright (chromium-1234 full, headless) against `next dev` (Turbopack) on :54331 with the sandbox env; one-time per-document marker (`window.__bpLabHmr`, minted in a `useEffect`) + `performance.timeOrigin` as the no-full-reload oracle; React state = a tap counter driven through the Astryx `Button`.

State at proof time: `taps: 2` (two clicks), marker `boot-1795777932346`, title `rgb(15, 118, 110)`, chip bg `rgb(200, 226, 222)` (= `--bp-hubband` #C8E2DE — register-scoped stylesheet live), chip padding 12px.

| Leg | Edit (real file write on disk) | Hot update applied | Preserved (marker / timeOrigin / taps / navigations) | Dev server log (timestamped) |
| --- | --- | --- | --- | --- |
| A component | `lab-screen.tsx` `LAB v1`→`LAB v2` | note text flipped <1 s | ✓ / ✓ / `taps: 2` / 1 | `03:12:13 ✓ Compiled in 315ms` |
| B theme token | `buposTheme.ts` `--color-text-accent` `#0F766E`→`#7A4B00` | scope var `#7A4B00` + computed title `rgb(122, 75, 0)` (StyleX custom-property path) | ✓ / ✓ / `taps: 2` / 1 | `03:12:14 ✓ Compiled in 326ms` |
| C stylex css | `lab-screen.tsx` chip `paddingLeft` 12→16 | computed `16px` (app-compiled StyleX CSS HMR) | ✓ / ✓ / `taps: 2` / 1 | `03:12:15 ✓ Compiled in 267ms` … `03:12:16 ✓ Compiled in 364ms` |

All edits were reverted in the same run; `sha256` (first 16 hex) of both files identical before/after (`lab 45a5cd0b74cca420`, `theme c5d43e5b4ae8be37`). Full machine record: `hmr/hmr-evidence.json`; screenshots `01-initial.png`, `02-tapped-before-edits.png`, `03-after-component-edit.png`, `04-after-theme-token-edit.png`, `05-after-stylex-css-edit.png` (attached to the card).

Known cosmetic: the leg-C restore (16→12 seconds after the first edit) needed a reload to show in that already-open page — the stylex watcher rebuild lagged on the quick second edit; cold load verifies `12px` (probe in evidence JSON `restore: lagging`, final tree canonical). Forward-direction HMR (what the lane cares about) was clean on all three legs.

## Bundle delta — method + numbers

`next build` (Turbopack) on the card tree vs a detached worktree at `master` `50d2e38` (`base-wt`, own `npm ci`), same machine/node. Route set = every `static/chunks|css/*.(js|css)` referenced by `.next/server/app/register/page_client-reference-manifest.js` (the client graph Next ships for `/register`, shared chunks included — a mild over-count, which is the conservative direction for a ≤ gate). Sizes = gzip of each artifact on disk, summed; both sides measured identically from their own `.next/`.

- with-Astryx: 15 files — js 82.5 KiB gz, css 116.8 KiB gz
- base `50d2e38`: 10 files — js 43.2 KiB gz, css 22.7 KiB gz
- **delta: +133.4 KiB gz (js +39.3, css +94.1)** — gate ≤ +300 KiB met

(`hmr/bundle-delta.json` holds the file lists + raw byte counts. The css mass is `astryx.css` + theme stylesheet + tokens — per-entry component imports kept the JS delta at +39 KiB.)

## Dev-loop findings (for WEB-3+ and the lane memory)

1. **Next 16.4.6 dev blocks `/_next/hmr` for non-`localhost` origins** — `⚠ Blocked cross-origin request to Next.js dev resource /_next/hmr from "127.0.0.1".` With the socket dead, the whole app hydrates to a static shell: no effects, no click handlers, zero console errors. Every probe against `127.0.0.1:54331` looked like a broken build; the same server via `localhost:54331` is fully interactive. The repo's own `.env.sandbox.example` documents a `127.0.0.1`-flavored dev invocation — worth a one-line fix in a docs-touching card (`allowedDevOrigins` or `localhost` in the example).
2. Turbopack StyleX = loader (compile) + PostCSS plugin (extract) + `@stylex;` marker in a served stylesheet; miss any of the three and stylex classes render with NO css and no error (`background: rgba(0,0,0,0)`, padding 0). The astryx docs' "no compiler needed for the published packages" holds — core ships precompiled; only app-authored `stylex.create` needs the chain.
3. StyleX object keys are physical/`paddingStart`-style — `paddingInline` is silently dropped (no error, class emitted, declaration absent).
4. Node parity: dev verified on node 22.21.1 AND 26.9.0 (identical behavior; the earlier "node 26" suspicion was the origin gate, not the runtime). Box default remains 26.9.0; CI pins 22.
5. `astryx doctor` warn (`agent-docs` markers) — one `npx astryx init --features agents` in a future docs-touching card closes it.

## Verification ledger (commands → results, final tree)

- `npm run typecheck` → rc0
- `npm run lint` → rc0, 0 warnings
- `npm run check:all` → rc0 (`/tmp/web2-final-checkall.log`)
- `npm run build` → rc0 (`/tmp/web2-final-build.log`)
- `npx storybook build` → rc0; `storybook-static/index.json` = single entry `register-astryxlab--boot`
- `npx astryx doctor` → rc0, `pass: 12, warn: 1, fail: 0`
- HMR harness → `HMR_PROOF_OK`, 3/3 legs `preserved {okMarker, okOrigin, okTaps, navCount:1}`
- bundle delta → +133.4 KiB gz ≤ 300
