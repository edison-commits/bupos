# WEB-9 evidence — offline/outage resilience: IndexedDB outbox, idempotent replay, loud degraded modes

Card: **t_02cbceea** · Lane: `web-register` · Base: master **45bbbd2** (WEB-8 merge) · Branch: `web-register/web9-offline-resilience` · Scope: **local-only** (no push/deploy; sandbox org `5a1b…001` only; production services never contacted). Sandbox DB: docker `code-postgres-1` / `bupos_test` (disposable harness). Spec: `docs/web-register/PHASE-PLAN-web-register-trial.md` WEB-9 + `ADR-0002-offline-outage-register.md` (binding), incl. the five WAL-drill lessons as acceptance rules.

The outage story is now code: a sale survives a power-cut/network-cut between *succeeded locally* and *server confirmed* — the committed intent is persisted to IndexedDB **before** the UI claims anything (ack-only-after-durable, lesson 2), reconnect/visibility/idle triggers replay pending keys through the **existing** checkout-action under the **same** WEB-6 once-per-cart idempotency key, duplicates resolve to the winner, and the queue drains exactly once. Repeated replays hold visibly instead of failing silently (poison-letter rule), and every degraded mode is operator-visible — the register never promises a sync it cannot guarantee.

## 1. Deliverables

| File | Change |
|---|---|
| `code/src/lib/offline/outbox-reconciler.ts` | **new** — single-flight reconciler: drains `pendingTransactions` FIFO through the existing checkout server-action, per-entry attempt counts, `POISON_ATTEMPTS = 3` → `held` (+`lastError`) instead of silent drop; duplicate:true → winner resolution; held entries retried only on explicit reconcile (`includeHeld`) |
| `code/src/lib/offline/use-outbox.ts` | **new** — React surface: `online` event / visibility-restore / 20 s idle pulse (pending-gated, no timer storm against held entries) / operator *Sync now*; coalesced through the reconciler's single-flight lock; listens on the IDB mutation event so the panel matches the queue the moment it changes |
| `code/src/lib/offline/idb-store.ts` | modified — `OUTBOX_CHANGED_EVENT` fired on every durable `pendingTransactions` mutation (enqueue / drain-delete / hold-release / purge); `releaseHeldEntry()` (operator-gated un-hold, attempts reset, lastError kept as history) |
| `code/src/lib/offline/sync-service.ts` | modified — legacy auto-sync path reconciled with the keyed reconciler (no double-drive of the same queue) |
| `code/src/lib/offline/use-online-status.ts` | modified — `autoSync?` option (register passes `false`; reconciler owns replay) via ref so the R34-D16 dep pair stays intact |
| `code/src/components/register/outbox-panel.tsx` | **new** — operator queue UI: pending/held counts (`data-pending`/`data-held`), per-entry state incl. `outbox-held-badge` + `outbox-entry-error`, `outbox-sync-now` (explicit reconcile incl. held), confirmed-after-replay note, rest state strip |
| `code/src/components/register/usePOSTerminal.ts` | modified — offline checkout branch: enqueue via `savePendingTransaction` **then** receipt (ack-only-after-durable); QUEUED marker receipt; card path enforces slip-first (`terminal_ref` on the entry); queue gate = `outboxSubstrateOk` (below); `autoSync:false` hook wiring |
| `code/src/components/register/storage-probe.tsx` | modified — **`outboxSubstrateOk()`**: the queue promises only when the IDB substrate is verifiably intact (openable at the pinned version, every store present); `idle`/`checking` count as not-ok (never promise without the assertion) |
| `code/src/components/register/sell-screen.tsx` / `receipt-stub.tsx` / `payment-pad.tsx`+`.css` | modified — outbox panel + QUEUED/confirmed receipt states; offline card-tender slip-reference gate in the live pad; offline sale error surface (`sell-error`) |
| `code/src/components/register/shell-chrome.tsx` | modified — **base-bug fix (WEB-4 latent)**: `RegisterStatusPill` consumed `useOnlineStatus()`'s object return as a boolean, so the pill could never render `down` — the degraded-mode matrix's most important state was unreachable. Now destructures `isOnline` like every other consumer |
| `code/src/app/api/offline-sync/route.ts` | modified — **carried bug 1**: replay inserts **applied-net** tender amounts (not the notes-given full amount) so `SUM(tender)=grand_total` holds on replayed overpays; **carried bug 2**: `$1::numeric` cast in the gift-card debit path (42P08 latent, WEB-6 fixed checkout-action only); change-due metadata per WEB-6 convention on replayed rows |
| `code/src/app/register/page.tsx` | modified — mounts the outbox panel state in the register tree |
| `code/src/__tests__/web9-outbox.test.ts` | **new** — 7 unit tests: reconciler attempt/hold ladder, winner resolution, single-flight, release semantics |
| `code/src/__tests__/offline/outbox-substrate.test.ts` | **new** — 8 gate tests: persist-advisory-only ⇒ queue promises; version/store/idle/forced-unavailable ⇒ refusal (the ADR "no durable queue ⇒ no promises" line, red=the E2E leg-02 refusal in the normal path, green=these) |
| `code/src/__tests__/integration/web9-offline-parity.test.ts` | **new** — 6 integration tests incl. the two carried-bug red/greens (route-level, against the real sync tx) |
| `e2e-web9/` | driver + artifacts: `run.mjs` (12 legs, in-process server lifecycle + Playwright context offline), `results.json`, logs, bundle JSONs — attached to the card |

Out of scope (documented): full offline catalog beyond the cached last-grid, background sync API, multi-location conflict merge — single-register assumption per ADR §scope.

## 2. The three cut windows (ADR lesson 3) — leg numbers from `e2e-web9/results.json` (12/12, rc0, runStart 2026-11-28 14:49:18)

- **(a) cut between local-ack and server-commit → legs 02+03.** Server killed after the durable enqueue: sale completes locally, receipt carries the QUEUED marker, panel `pending=1`, entry `attempts=0`. On restore the reconciler auto-drains (no manual sync): **exactly ONE transaction** (`keyInstanceCount=1` — proven key singleton in SQL), `status=completed`, `SUM(tender) 27.18 = grand 27.18`, strip returns to `Offline queue ready — nothing pending`.
- **(b) cut mid-replay → leg 05.** Reconcile fired, server SIGKILLed ~350 ms into the commit, restored: converged idempotently — `txDelta=1`, `tenderRows=1`, `instances=1`, no partial, no dup.
- **(c) cut during a normal sale → legs 01+06.** Online baseline and a normal online sale after the outage drills: `queue` stays 0 — nothing queued falsely; the online receipt carries no QUEUED marker.

Ledger coherence (leg 04): the replayed sale's tender rows are **type+amount+metadata-keys identical** to the direct online commit, change-due equal — the 058 exemption shape untouched.

Card path (legs 07+08): offline card tender without a slip reference is refused in the live pad (`Slip reference required — enter the terminal slip's reference…`); with `SBX-E2E-0917` captured FIRST, the replayed sale's tender row carries `terminal_ref` into the books (`card 27.18`, metadata survives) — the slip stays the reconciliation key.

## 3. Poison letter — behavior verbatim (leg 09)

Three forced reconcile failures against a dark server: `attempts` climbs 1→2→3 with `held=false` while under the threshold, then `held=true, attempts>=3`, panel `held=1`, `outbox-held-badge` visible, `outbox-entry-error` shown — **held + operator-visible, never silently dropped**. After the operator fixes the world and releases (explicit *Sync now*, `includeHeld`): the entry drains **once** (`drainTx b96ff6d6…`, `delta=1`, `dupInstances=1`, money exact `27.18`), `heldAfterDrain=0`, no duplicate.

## 4. Degraded modes — loud, per the ADR matrix

- **Server-reachable**: normal online sale (legs 01/06).
- **Unreachable**: cash sale completes locally w/ QUEUED receipt + panel pending (leg 02); card sale requires the slip first, refusal surfaced in the pad (leg 07).
- **Storage-degraded + offline (leg 10, `?probe_force=1`)**: the queue is **refused honestly** — sale stays on the tender screen, cart intact, no receipt, no panel promise; refusal verbatim: `Offline sale not queued — local storage is degraded (Forced unavailable fixture (storage lab) — this is the degraded banner). Reconnect or resolve storage; this sale has NOT been saved.`
- Gate semantics (`outboxSubstrateOk`): the ADR puts persist-grant/quota advisories in the **banner** (lesson 1 records, lesson 5 + residual-risk row: kiosk duty, watched — not a refusal); the queue refuses on a broken IDB substrate, and the enqueue put remains the durability boundary (lesson 2). The pill now renders `down` (base bug fixed, §1) so the matrix's offline state is operator-visible.

## 5. Acceptance ≤→ results map

| # (card) | Result |
|---|---|
| 1 cut-window (a), ONE tx, key singleton in SQL, money exact, UI confirmed-after-replay | legs 02+03 — `instances=1`, SQL census `txDelta` asserted, `SUM=grand=27.18`, strip at rest |
| 2 double-replay concurrency, one tx | parity suite + leg 05 converge (`instances=1`); WEB-6 winner pattern reused (same key, never a new one) |
| 3 offline sale e2e + receipt shape parity + card slip notice | legs 02/03/04 (shape identical) + 07/08 (slip gate + `terminal_ref` persisted) |
| 4 storage-degraded + offline ⇒ honest refusal | leg 10 (verbatim refusal above; no receipt, panel honest) |
| 5 poison 3 failures ⇒ held+visible, drain after fix, no dup | leg 09 (§3) |
| 6 carried-bug red/greens + full regression oracle | red `e2e-web9/red-carried-bugs-base-route.log` (4F/2P pre-fix) → green `green-carried-bugs-fixed-route.log` (6/6); battery below |

## 6. Gates (final tree)

| Gate | Command | Result |
|---|---|---|
| typecheck | `npm run typecheck` | **rc0** |
| lint (incl. Bp*-only register-import rule) | `npm run lint` | **rc0** (`e2e-web9/gate-static-final.log`) |
| guardrails | `npm run check:all` | **rc0** — full log `gate-checkall2.log`, re-run rc in `gate-static-final.log` |
| prod build | `e2e-web8/build.sh` (`next build`) | **rc0** (`build-prod4.log`) |
| unit | `vitest run` | **1528/1530** — the 2 failures are the standing pre-existing adversarial pins (`r36-findings` R36-H2, `r84-manager-pin-gate` tz) documented at WEB-8 as base-state, untouched here (`gate-unit-final.log`) |
| integration | `vitest --config vitest.integration.config.ts` | **45/45 rc0** = 39 standing corpus + 6 new web9 parity (`gate-integration-final.log`; seed re-applied first, `seed-final.log`) |
| WEB-6 money oracle | `node e2e-web8/run.mjs` | **16/16 rc0** (`oracle-web6-final.log`) |
| WEB-8 void/audit/cashdesk | `node e2e-web8/web8.mjs` | **9/9 rc0** (`oracle-web8-final.log`) |
| WEB-9 E2E | `node e2e-web9/run.mjs` | **12/12 legs, rc0** (`results.json`, `run-final.log`) |
| bundle delta (base 45bbbd2 vs head, same measure script, fresh detached base worktree w/ hardlinked node_modules) | `e2e-web8/bundle-measure.mjs` | 13 → 13 files, **+3,583 gz B** (176.7 → 180.2 KiB) — outbox panel/reconciler/gate entering the client graph (`bundle-base-web9.json` / `bundle-head-web9.json`) |

`consoleErrors` in leg 11 (44) are the expected in-window `ERR_INTERNET_DISCONNECTED` / `ERR_CONNECTION_REFUSED` resource lines from the deliberate cut legs — recorded, not asserted; the cuts are the test.

## 7. Notes / deviations

- No ADR-0002 appendix entry: no deviation from the ADR. The one interpretation call — persist-ungranted is banner+watched, not queue-refusal — follows the ADR's own text (lesson 1 = "operator-visible degraded-mode banner"; lesson 5 + Residual risks = kiosk persistent profile + watched), encoded in `outboxSubstrateOk` and tested.
- `shell-chrome.tsx` (WEB-4 surface) touched for the pill `down`-state base bug; the WEB-9 degraded matrix is unassertable without it. Flight-recorder fixes only; no WEB-4 behaviour change otherwise.
- Driver-side lessons fed back to the lane skill: `<details>-collapsed` locators resolve but are invisible (gate on visibility); the receipt backdrop (z-40, full-screen) covers the shell panel — operator flow is dismiss-then-queue; `register_sessions` end-state is `ended`+`ended_at` (no `closed_at` column); stock lives in `inventory_levels.on_hand` keyed `product_variants.id`.
