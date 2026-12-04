# Web register — deploy readiness package (offline + restyle lanes; London go/no-go)

**Prepared:** 2026-12-04 (OFF-6, card t_50050ca4) — pre-flight only, **no deploy performed**; Atlas pushes on your go.
**Release candidate:** `web-register/off6-t_50050ca4` (base `381f5d06` = OFF-1..4 + RS-1/2 merged; + OFF-6 docs/gate fixes)
**Prod anchor:** `ea17ed2` (last deploy-readiness, live at basicuniformpos.com) — 55 commits behind the candidate, all reviewed lane landings + gate receipts in `docs/evidence/`.
**Verdict: PRE-FLIGHT GREEN — recommend GO, staged (theme pilot after observation window). Details §6.**

---

## 1. Flag map & rollback

| Surface | Flag / control | Default at deploy | Blast radius | Rollback (one line) |
|---|---|---|---|---|
| Restyled register theme | `bp-register-theme` cookie (`bupos` \| `astryx`), server-read in `register/layout.tsx`; `?theme=astryx\|bupos` on any register URL persists it (`max-age=1y, samesite=lax`) | `bupos` — the live theme; **deploy is visually a no-op** | Only `/register/*` chrome on cookies set to `astryx` | `?theme=bupos` (one toggle, instant, no redeploy) or clear the cookie |
| Offline op-log / offline sell-return-approve-Z | **No flag — structural.** Surfaces engage by connectivity (`use-online-status`); online path is bypassable and bit-identical (ADR-0003 acc.4, web9 12/12) | Active (dormant while link is up) | Appears only when the link drops or ops queue; online sale path unchanged | Code rollback: `npx wrangler rollback` (prior worker version, instant) |
| Read-model staleness / storage-honesty banners | No flag — always-on honesty UX (ADR-0002 rule 1) | Active | Banner chrome only; blocks nothing (OFF-4: gates proceed-always) | `npx wrangler rollback` |
| Console theme (pre-existing) | `pos-theme` localStorage (`dark`\|`high-contrast`) | unchanged | unchanged | unchanged |

No environment-variable feature flags exist in the offline/restyle code (verified: no `FEATURE_*`/`NEXT_PUBLIC_*` gates in `src/lib/offline/*`, `register/layout.tsx`).

## 2. Migration / ordering notes

**IndexedDB — one-way, versioned at open (`src/lib/offline/idb-store.ts`, `DB_VERSION = 4`):**

- v2→v3 (OFF-1): every legacy `pendingTransactions` row stamped `opType:"sale"` + `byOpType` index (legacy entries were sales by construction). One-way; never downgraded or recreated.
- v3→v4 (OFF-3): **adds `ackedOps` + `zMeta` stores only — no data migration** (fresh empty stores; acked/penny partition written in the same tx that drains the pending op, kill/cut census-exact).
- **What a pre-OFF client sees:** a tab still running the pre-OFF bundle opens the DB at its old `DB_VERSION=3` → after the upgrade it receives `VersionError` on reopen and the storage probe **degrades loudly with a banner — it never recreates or wipes** (ADR-0002 rule 1). Remedy is a page reload, which serves the new bundle at v4. A stale tab holding the old connection during upgrade gets `onversionchange` → connection closed, next op reopens clean; a blocked upgrade surfaces "close other POS tabs and retry" (R76-FE-M). The server, not the browser, remains the only books-of-record — a wiped/reloaded kiosk loses at most un-acked queue ops, which is the existing drill discipline.
- Ordering: none required. Deploy is the single CI-owned push (§3); kiosk browsers pick it up on next load. No server data backfill.

**Server DB migrations:** exactly one new file since the prod anchor — `094_web8_g1_append_only_rls.sql` (additive: content-immutable audit triggers + explicit SELECT/INSERT RLS policies on the audit pair; idempotent `IF NOT EXISTS`/`CREATE OR REPLACE` style, applied by the tracked `_migrations` runner, `ON_ERROR_STOP=1`, drift-checked post-deploy). No destructive or data-moving migration in this release.

## 3. CI / deploy path (what `git push origin master` runs)

1. **Guardrails** (`.github/workflows/guardrails.yml`, `push: master`): `check` job — lint, typecheck, schema-drift (+self-test), RLS force-matching, pool-query org-filter, no-raw-err-log, CI-wiring, selftest-coverage, eslint-config guard, prod schema-drift, workers-runtime smoke, `test:runtime`, adversarial fixture corpus; `integration` job — PG17 + full migration + cross-tenant suite; `playwright` job — browser e2e.
2. **Deploy** (`.github/workflows/deploy.yml`): waits for the Guardrails run **on the same SHA** (fail-closed, 25-min cap) → asserts required Worker secrets (names only) → applies `code/supabase/migrations/*.sql` in order (tracked, idempotent) → `tsc --noEmit` → `npm run deploy` = `opennextjs-cloudflare build && wrangler deploy` (pins identical to prod: opennextjs/cloudflare 1.20.18-era lockfile, wrangler 4.x — zero runtime-dep changes this release, §below) → **prod Playwright smoke** (`scripts/smoke-test.js`, login walk) → Telegram ✅/❌ + `drift-check` (prod schema vs freshly-migrated reference; pages on drift).

> Card note: the "js-tests workflow" is the Guardrails check job above. The **full unit suite (`vitest run`, 1817 tests) is a local pre-push gate by standing policy** — CI carries the runtime/adversarial/integration/e2e subsets. This package re-ran the full suite rc0 (§evidence). If CI-owned full-unit coverage is wanted, that's a one-line guardrails change — flagged, not done here.

**Prod build size & cold-start delta** (candidate `381f5d06`+OFF6 vs prod anchor `ea17ed2`; same node/toolchain — the only lockfile change is devDep `fake-indexeddb@6.2.8`; **zero production dependency changes**):

| Measure (identical method both sides) | ea17ed2 | candidate | Δ |
|---|---|---|---|
| Routes (build manifest) | 134 | 134 | none added/removed |
| `/register` client graph (page manifest ∩ emitted chunks, gzip-summed — house WEB-4 method) | 180.2 KiB gz / 13 chunks | 194.1 KiB gz / 14 chunks | **+13.9 KiB (+7.7%) — the entire offline+restyle client cost** |
| `.next/static` | 4.2 MiB | 4.3 MiB | +~0.1 |
| server chunks (raw) | 35 MiB | 36 MiB | +~1 MiB (~+3%) |
| `.open-next` deploy artifact | 50 MiB | 51 MiB | +~1 MiB |
| worker entry `.open-next/worker.js` | 2216 B | 2216 B | byte-identical |

Cold-start: worker entry byte-identical and no new runtime deps → no dependency-parse change at isolate boot; the +3% server-chunk growth is the only input, against a 30 000 ms `cpu_ms` Workers Paid budget. Post-deploy `/api/health` latency + smoke (§4) are the confirmation gates.

## 4. Post-deploy smoke — basicuniformpos.com (kiosk-safe)

**Automated, read-only, no creds, no data writes:** `node scripts/smoke-off6-readonly.mjs [base-url]` — legs: `/` 200 · `/login` 200 · `/register` 200 + `bp-register-scope` + `bp-theme-bupos` (the RS-2 marker: green only once the new bundle serves — it is the "new release is live" tripwire; against the current prod it reads 5/6 by design) · `/register/customer-display` 200 · `/register/astryx-lab` 200 · `/api/health` 200 + JSON liveness. Pre-deploy baseline run recorded in `docs/evidence/off6-deploy-package.md`.

**CI-owned:** the deploy workflow's prod Playwright smoke (`scripts/smoke-test.js` — authenticated walk: login, store pick, PIN gate render) runs automatically; ❌ pages via Telegram.

**Witnessed (operator, optional but recommended before the theme pilot):**
- **A — offline drill on ONE kiosk:** airplane-mode → sell + line-item return + approval + no-sale → census in outbox panel → link back → replay → Z tie-out clean (the OFF-5 matrix transcript is the template). Writes are real sales the operator would make anyway — **no test-mode sale path exists in the app** (OFF-6 finding, stated per card).
- **B — dead-letter resolution:** inject one precondition conflict, resolve from the row UI (OFF-2).
- **C — kiosk persistent-profile re-check (carried from OFF-4 per ADR-0003 acc.5):** sandbox stand-in is green (`e2e-off4/kiosk-standin.json`: device id stable across restart, probe re-runs, banner path as documented); the **physical-kiosk re-run is a post-deploy hand-step** (grant persistent storage once per kiosk, `pos_device_id` stable, probe census intact) — required before step 2 of the rollout below.

## 5. Evidence index (one line each; full receipts in-tree)

| Lane | Evidence | Verdict |
|---|---|---|
| OFF-1 op-log substrate | `docs/evidence/off1-op-log.md` | Typed ops (`return`/`approval_consume`/`z_close_draft`) on the outbox; v2→v3 one-way migration proven red-green; unknown-type → structured dead-letter; dispatch stubbed both lanes; online e2e unchanged. |
| OFF-2 returns + approvals | `docs/evidence/off2-returns-approvals.md` | Typed replay live for return/approval_consume (symmetric approval burn, verbatim-total returns); exact dead-letter reasons `approval_matrix_changed`/`stock_exhausted`/`return_window` with operator resolution UI; e2e 5/5. |
| OFF-3 Z draft + tie-out | `docs/evidence/off3-z-draft.md` | Draft-only offline Z (never server-closes); acked+pending day identity property-tested (200-seed); blocking variance both directions; draft survives kill/cut pre-ack (census); e2e 6/6 ×2. |
| OFF-4 freshness + honesty | `docs/evidence/off4-projections.md` | Per-section captured-at/version stamps; staleness banner operator-copy, blocks nothing; probe extends to all projection stores, degraded≠recreate; web9 12/12 on branch prod build; kiosk hand-off → this package §4C. |
| OFF-5 kill/cut matrix | `docs/evidence/off5-kill-cut.md` | Per-surface enforced degradation matrix (works/degraded/hard-blocked w/ exact operator strings); offline-day e2e + census matrix; **lands at gate — sha pinned in `off6-deploy-package.md` at finalization.** |
| RS-1 tokens/contrast | `docs/evidence/rs1-tokens.md` | Token inventory gate CLEAN (44 consumed / 0 undefined / 0 light-only-color); automated AA contrast suite both modes; 20 committed visual baselines. |
| RS-2 restyled screens | `docs/evidence/rs2-screens/rs2-screens.md` | `bupos-astryx` behind `bp-register-theme` (live default); server-safe cookie read; snapshot re-mint vs RS-1 baselines; 44 px touch-target audit. |
| RS-3 | — | **No RS-3 lane exists on this base** (branch/evidence sweep across all workspaces: off1..off5, rs1, rs2 only). If an RS-3 card was planned it never landed on `381f5d06`; not a blocker — flagged for Atlas. |

Local gates on THIS branch (reconciled): `npm run check:all` rc0 (11 checks ✓; 2 pre-existing eslint warnings, 0 errors) · unit **128 files / 1817 tests rc0 — exactly the base 1817** (docs+1 marker-comment only; OFF-5's union reconciles on its own branch) · `opennextjs-cloudflare build` rc0, 134-route manifest.

## 6. Go/no-go memo (for London)

**Recommendation: GO**, staged —

1. **Deploy now with `bupos` default.** Visible change: none (theme flag untouched). Behavior change: none while the link is up (offline path dormant; online bit-identical, proven). Risk concentrates in the link-down path, which is exactly what OFF-1..5 tested (kill/cut census, zero lost acked ops).
2. **Observe 24–48 h**: CI smoke ✅ + `drift-check` clean + `/api/health` latency flat + witness drill A once.
3. **Pilot `astryx` on ONE register** (`?theme=astryx` at the register, kiosk profile) after C passes; widen per-register at your pace. Rollback per register is the one-toggle `?theme=bupos`.

**Blast radius of the whole release:** register surfaces only; admin/site routes untouched (zero route diff); one additive DB migration; no runtime deps; no secrets touched.

**Revert times:** theme — instant, per register, no redeploy. Code — `npx wrangler rollback`, previous worker version, ~1 min, no rebuild. Data — nothing to reverse: IDB v4 is forward/back-compatible (old bundle reads v4 with a loud banner → reload; v3→v4 added empty stores only), and migration 094 is additive policy/trigger DDL that the next deploy re-applies idempotently. Optional belt-and-braces: pre-push `pg_dump` — say the word.

**Decision ask:** go / no-go on (1); and whether to pre-stage the `pg_dump`.
