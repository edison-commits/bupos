# Web register — deploy readiness package (for London's go/no-go)

**Prepared:** 2026-11-29 (autonomous pre-stage; no deploy performed)
**Tip:** `master` @ 63479773 + docs commit — 17 commits ahead of `origin/master` (4c19c25, = current prod)
**Verdict: PRE-FLIGHT GREEN — awaiting your witness PASS on `TRIAL-RESULTS.md`, then a single go/no-go.**

## What "go" does (one command, fully CI-owned)

`git push origin master` triggers the `Deploy` workflow (github.com/edison-commits/bupos), which:

1. Waits for the **Guardrails** run on the same SHA — fail-closed, 25-min cap (verified: `guardrails.yml` triggers on `push: master`, so the wait will find it).
2. Syncs/asserts all required Worker secrets (names only; hard-fails if any missing).
3. Runs DB migrations — iterate `code/supabase/migrations/*.sql` in order, tracked in `_migrations`, idempotent (`IF NOT EXISTS` / `CREATE OR REPLACE` / guarded `DO`), `ON_ERROR_STOP=1`.
4. `tsc --noEmit`, then `npm run deploy` = `opennextjs-cloudflare build && wrangler deploy` (stack pins identical to prod: opennextjs/cloudflare 1.20.18, wrangler 4.166.0).
5. Playwright smoke against **prod** (`scripts/smoke-test.js`) — real post-deploy backstop.
6. Telegram ack (✅/❌) + `drift-check` job: prod schema diffed against a freshly-migrated reference DB; pages on drift.

No manual steps, no DNS/TLS changes — `basicuniformpos.com` already terminates on this Worker via CF (custom-domain-only, `workers_dev: false`, WAF/rate-limit path, Workers Paid `cpu_ms: 30000`). The register routes ship with the same Worker the site already uses.

## Verification ledger (all green, where proven)

| Gate | Status | Evidence |
|---|---|---|
| Cash-trial | 12/12 PASS | `TRIAL-RESULTS.md` (independent re-derivation + vision) |
| F-1 Z-drop fix | closed, red-green | `a39793ee` + `63479773` oracle sync; Z 270.06 == stored == ledger, drift 0 |
| Local CI-equivalent (`check:all`) | clean at WEB-8 + re-run on final tree | commit history / card receipts |
| **Workerd preview smoke (11-20 lesson: mandatory for dep-shifted locks)** | **GREEN 11-29** | lockfile drifted heavily since prod (11k lines) → ran it: `opennextjs-cloudflare build` rc0; `wrangler dev` (local workerd, :54334) → `/`, `/login`, `/register`, `/customer-signup` all HTTP 200 |
| Guardrails triggers on push | verified in `.github/workflows/guardrails.yml` (`push: master`) | deploy's fail-closed wait will bind |
| Worker secrets | asserted by CI every deploy (11-20 deploy proved the set) | `deploy.yml` assert step |

Residual (documented, accepted): DB-path behavior **under workerd** is first fully exercised by the post-deploy prod smoke (step 5) — the local workerd smoke proves build+serve shape, not DB round-trips. If that smoke fails, CI marks the deploy ❌ and pages; fix-forward + re-run.

## Rollback

- Worker: `npx wrangler rollback` (previous version persists on CF) — instant, no rebuild.
- Code: `git revert` + push (same pipeline).
- Schema: migrations are additive/idempotent by policy; there is no auto down-migration. `drift-check` guards divergence. A pre-push `pg_dump` of prod is optional belt-and-braces — say the word and it happens before the push.

## Known deferrals riding along (non-blocking, in receipts)

- Console-rails drop omission in Z expected-cash (fix when those rails mount); cosmetic Z-card label.
- Full-offline mode deferred per ADR-0002 (online-first + IDB outbox shipped; revisit trigger documented).

## Decision ask (one line each)

1. **Witness PASS** on `TRIAL-RESULTS.md` — glance, declare PASS.
2. **Deploy go/no-go** — on go: push `master`, watch CI, report the ✅/❌ + drift-check here. Optional pre-push `pg_dump`: yes/no.
