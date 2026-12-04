# OFF-6 evidence — deploy/rollout package (t_50050ca4)

Branch `web-register/off6-t_50050ca4` · base `off6b/master` = `381f5d06` (OFF-1..4 + RS-1/2 merged; verified `git rev-parse off6b/master` = `381f5d0645b0cb8954e16c23dd929f34e0089d4a` at branch cut) · local-only, no push · node_modules reused from t_6c9aa2a8 (`package-lock.json` md5 `395cc0335a53e29b6b6726a95f6c5d62` identical both trees).

## Commit walk

| sha | content |
|---|---|
| (this commit) | gate fix — `check-pool-org-filter` marker on the OFF-2 idempotency probe (`offline-sync/route.ts`, +2 comment lines; the check rc1'd on the merged base) + `DEPLOY-READINESS.md` finalized + this evidence + read-only smoke `scripts/smoke-off6-readonly.mjs` + logs under `docs/evidence/off6/` |

## Deviations / judgments (card-scoped)

- **Code touch on a docs card:** `offline-sync/route.ts` +2 lines (house marker comment `scoped-by-register-session-op-id`). The merged base `381f5d06` failed `check:all` at `check:pool-org-filter` (OFF-2's `c4f3b924` line predates the gate run); my card gates on `check:all` rc0. One-line annotation per the checker's own remedy; no behavior change. **hotspot note:** `offline-sync/route.ts` is OFF-5's active edit surface — Atlas should merge OFF-5 first or cherry-pick around the comment.
- **RS-3:** no such lane exists on this base (branch + evidence sweep across every workspace repo: `off1..off5`, `rs1`, `rs2` only). Recorded in DEPLOY-READINESS §5; flagged for Atlas rather than invented.
- **Unit count reconcile:** base card figure 1817; this branch runs **1817/1817, 128 files** — exact, since OFF-6 adds no tests (docs + a comment). OFF-5's additions reconcile on its branch per its own card.
- **"js-tests workflow":** no workflow by that name; the push-triggered pair is Guardrails (+`check` job) and Deploy. Documented as-is in DEPLOY-READINESS §3, including the standing policy that the full unit suite is a local pre-push gate, not CI.

## Gates on this branch (commands + rc, logs in `off6/`)

| Gate | Command | Result |
|---|---|---|
| check:all | `npm run check:all` | **rc0** — 11 ✓ checks (`gate-checkall.log`; lint 0E/2W pre-existing: unused `serializeOpForReplay` ×2) |
| unit (full) | `npx vitest run` | **rc0 — 128 files / 1817 tests** (`gate-unit.log`, 3.65s) |
| prod build | `npx opennextjs-cloudflare build` | **rc0** — 134-route manifest, no route added/removed vs base (`build-head-opennext.log`) |
| baseline build | same at detached worktree `ea17ed2` (`/srv/ai/cache/off6-base-wt`, hardlinked node_modules) | rc0 (`build-base-ea17ed2-opennext.log`) |

## Prod build delta — candidate vs prod anchor `ea17ed2`

Method: both trees built with the identical toolchain (only lockfile delta anywhere is devDep `fake-indexeddb@6.2.8` — **zero production dependency changes**); client graph = chunks referenced by `.next/server/app/register/page_client-reference-manifest.js` ∩ emitted `.next/static/chunks`, gzip-summed (`e2e-web8/bundle-measure.mjs`, the WEB-4-era house method; per-chunk JSONs in `off6/off6-bundle-{head,base}.json`).

| Measure | ea17ed2 | candidate (381f5d06+OFF6) | Δ |
|---|---|---|---|
| Register client graph | 180.2 KiB gz / 13 chunks | 194.1 KiB gz / 14 chunks | +13.9 KiB gz (+7.7%) |
| Routes | 134 | 134 | 0 |
| `.next/static` | 4.2 MiB | 4.3 MiB | +~0.1 MiB |
| server chunks raw | 35 MiB | 36 MiB | +~1 MiB |
| `.open-next` artifact | 50 MiB | 51 MiB | +~1 MiB |
| `.open-next/worker.js` | 2216 B | 2216 B | identical |

Cold-start reading: worker entry byte-identical + no runtime-dep changes ⇒ no new isolate-boot parse cost; +3% server-chunk growth is the sole input against the 30 000 ms `cpu_ms` budget; confirm via post-deploy `/api/health` latency + smoke.

## Smoke script — pre-deploy baseline run (2026-12-04, against live prod)

`node scripts/smoke-off6-readonly.mjs` (read-only GETs, no creds, no writes):

```
PASS  GET /  status=200
PASS  GET /login  status=200
FAIL  GET /register (scope + default theme bupos) ... theme=bupos:false
PASS  GET /register/customer-display  status=200
PASS  GET /register/astryx-lab  status=200
PASS  GET /api/health (json liveness)  status=200
smoke-off6-readonly: 5/6 PASS
```

The `/register` theme leg asserts the RS-2 slug class `bp-theme-bupos` (`register-theme-shell.tsx:66` — emitted as `bp-register-scope bp-theme-${slug}`, default `bupos`; render-pinned by the RS-2 contrast/snapshot suites). Live prod predates RS-2, so 5/6 is the expected pre-deploy state; **6/6 = the new release is live** tripwire post-deploy.

## Handoffs resolved here

- Kiosk persistent-profile (ADR-0003 acc.5, handed off by OFF-4): mechanism green in sandbox (`e2e-off4/kiosk-standin.json`); **physical-kiosk re-run staged as post-deploy checklist C** in DEPLOY-READINESS §4 — cannot be executed from this card (no kiosk attached to the DGX lane).
- OFF-5 dependency: its evidence sha is pinned below at finalization (card: only the evidence-index row waits).

## OFF-5 finalization pin

- OFF-5 branch tip at my finalization: `web-register/off5-t_6c9aa2a8` = `381f5d06` — worker observed mid-flight twice (2026-12-04 ~07:20Z: 11 dirty files; ~07:45Z: implementation grown — `degradation-matrix.ts`, `offline-surface-gate.tsx` + tests untracked, fresh e2e fail artifacts `e2e-web9/fail-6..12.png` being iterated). No off5 evidence file existed at pin time; **the OFF-5 row of DEPLOY-READINESS §5 must be re-pinned by the gate/merge that lands OFF-5** (its card carries the identical requirement). OFF-6's gates, sizes and rollback facts are independent of OFF-5's sha.
