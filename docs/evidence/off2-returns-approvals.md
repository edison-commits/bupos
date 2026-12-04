# OFF-2 evidence — offline returns + approvals: replay branches, dead-letter reasons, resolution UI (t_c83bcb8d)

Card: `[BUPOS-web OFF-2]` · ADR: `docs/web-register/ADR-0003-full-offline-register.md` (§Offline approvals, §Returns) · Plan: `docs/web-register/PHASE-PLAN-full-offline.md` §OFF-2
Branch: `web-register/off2-t_c83bcb8d` (local-only; Atlas gates/merges/pushes) · Base: `0f0bb4e` (OFF-1 tip; `git merge-base HEAD origin/master` = `0f0bb4e` on this tree)
Workspace: `/srv/hermes/home/kanban/workspaces/t_c83bcb8d/work` — attempt 2 (attempt 1 timed out at the e2e stage with all static/unit gates already green; this attempt resumed per Atlas steer, did NOT re-run green gates mid-flight, and finished the e2e + evidence).

## Commits (per logical unit)

| sha | unit |
| --- | --- |
| `ddb7d51` | shared return-commit core — `/api/returns/process` tx body extracted verbatim to `src/lib/returns/commit-return.ts` (route gates + commit stay in the route; online path byte-identical) |
| `80c25c9` | offline-sync typed replay branches — `return` (shared core; `return_window` via policy module; `off2ret:<opId>` idempotency) + `approval_consume` (matrix-version gate ⇒ `approval_matrix_changed`; symmetric pending-row burn; R49 audit) + `stock_exhausted` on the sale stock 409; `DEAD_LETTER_REASONS` exact strings in `op-log.ts` |
| `9ff8fdf` | client typed replay — `typed-replay.ts` replaces the OFF-1 `op_replay_pending` stubs for `return`/`approval_consume` both lanes (`z_close_draft` keeps its hold for OFF-3); enqueue helpers (WEB-9-style keys, reconciler-owned FIFO); ack-time receipt cache + approval-matrix/receipt projection caches in the catalog store (no schema bump) |
| `7d1d9d6` | register UI — offline approval pad (cached-matrix consume, PIN verified at replay), offline return desk on cached receipts (verbatim totals; cash/`original_tender`), dead-letter resolution UI on the outbox row, G8 amendment in the register offline help text, online-commit receipt cache |
| `e31c35a` | fixtures — typed-replay engine pins (one-shot; verbatim dead-letter reasons; R34-D6 scrub), dispatch re-anchor (return/approval_consume replay live, z_close hold intact), route replay fixtures (burn symmetry, matrix gate, idempotent op id; return window / manager gate / cross-location / verbatim-total / idempotent `off2ret`) |
| `f3bad08` | adversarial re-anchor per house rule — source-pins re-pinned across the verbatim core move; web9 + dispatch idb mocks carry the OFF-2 projection-cache exports |
| `b06800f` | **reachability fix (this attempt)** — see §5 |
| `75404af` | e2e driver + run artifacts + dead-letter screenshot pair |

## 1. Route diff (line-cited, `src/app/api/offline-sync/route.ts`)

- Typed-op dispatch: `route.ts:361-362` — `return` → `replayReturnOp`, `approval_consume` → `replayApprovalConsumeOp`; unknown types keep the OFF-1 structured 400.
- **approval_consume** (`:128-`): matrix-version gate — a queued approval captured against matrix version N replays only when the server's live matrix still matches; mismatch ⇒ `409 {reason:"approval_matrix_changed", retriable:false}` (`:146`). The pending exception row is burned **symmetrically** with the online pad: the offline op inserts/burns pending→consumed in the SAME transaction shape the online approval uses, and the paired sale's replay finds it consumed (comment block `:121-126`; R49 manager_override audit parity `:200`; idempotent by op id `:226-227` — a client retry re-enters the duplicate branch, never double-burns).
- **return** (`:248-`): revalidates EVERYTHING from server state — the refund is rederived from the original sale's server rows, never from the op's claims (`:244-247` comment). Return window via `RETURN_WINDOW_DAYS` (`:22`, `:292`) ⇒ `commit-return.ts:189` `409 {reason:"return_window"}`. Idempotency key `off2ret:<opId>` (`:279`, `:291`) — a replayed op returns the existing return row (double-return dedupes by key).
- **stock_exhausted**: the sale-replay stock 409 now carries the structured non-retryable reason (`:1401-1406`) — two registers sold the last unit offline; the loser dead-letters instead of retrying forever.
- **Shared core**: `src/lib/returns/commit-return.ts` is the verbatim `/api/returns/process` tx body; the online path passes no window (`commit-return.ts:75-76` ⇒ historical no-window behavior bit-identical, `:176-181`).
- Exact strings (`src/lib/offline/op-log.ts:38-42`, fixture-pinned in `offline-sync-off2-replay.test.ts` + `typed-replay.test.ts`): `approval_matrix_changed` / `stock_exhausted` / `return_window`. Client `typed-replay.ts:62-64` holds on `{reason, retriable:false}` verbatim; retryable failures keep the R34-D6 scrub path.

## 2. Burn symmetry (offline → replay), asserted both unit and e2e

- Unit: `offline-sync-off2-replay.test.ts` — approval replay burns pending→consumed same-tx; matrix-version gate dead-letters with the exact string; idempotent op id.
- E2E leg 01: offline pad approve (PIN `654321`, rotated PBKDF2 hash in `auth_credentials` leg 00) queues `approval_consume` BEFORE the sale (FIFO); after drain, `register_session_exceptions` row for the op id is `consumed`, `approved_by`=manager, `exception_code=discount_threshold`, exactly one new exception row, and the R49 `manager_override` audit event carries `offline_replay:true` + `op_id`. Driver receipt: `{"exceptionStatus":"consumed","approvedAmount":"24.99","grand":27.18,"burn":"pending→consumed by paired sale replay; R49 audit same-tx"}`.

## 3. Returns (verbatim-total rule)

The sale picker lists the ack-time cached receipt (`outbox-reconciler.ts:190-216` `saveCachedReceipt` — the operator's receipt figures); the refund displayed offline is the cached total, while the REPLAY rederives the refund from server state and posts the negative tender on the source sale (house shape, R47-M4 — `/api/returns/process` verbatim). Restock happens at replay only. E2E leg 02: refund `13.04` = negative tender on the sale tx, `restock 98→99`, `returns` row +1, idempotent single row.

## 4. Dead-letter reasons → operator resolution (acceptance 3)

`outbox-panel.tsx:169-` renders the Resolve/Discard/Retry block keyed on `DEAD_LETTER_RESOLUTIONS[e.lastError]` — the entry's `lastError` must be the EXACT reason string.

**Gap found by e2e + fix (`b06800f`):** the OFF-2 UI (pad, offline return desk) had been wired into `pos-terminal.tsx`, but the routed `/register` page mounts `SellScreen` (`src/app/register/page.tsx:191`) — pad/return-desk were unreachable on the live surface, and the WEB-9 sale-lane hold stored the checkout redirect's friendly text, which the resolution map does not key. `b06800f`:
- `sell-screen.tsx:37-40,131-143` — session-start approval-matrix cache on the surface that actually mounts; `:628-641` approval branch `isOnline ? ApprovalModal : OfflineApprovalPad` (same hook state, same handlers); `:682-697` return-desk entry `isOnline ? ReturnDesk : OfflineReturnModal`. Online branches keep their exact prior props — **online path bit-identical**.
- `outbox-reconciler.ts:218-228` — the sale-lane catch classifies the checkout stock refusal (`/^Insufficient inventory for SKU /` redirect) to `DEAD_LETTER_REASONS.stockExhausted` and holds with the structured reason, engaging the same resolution UI as the typed lanes. record-retry ≠ charge-retry: classification only.

E2E leg 03 proves the full loop: offline sale claims 2 with 1 on hand → online interleave takes the last unit → replay 409 → entry HELD with `lastError:"stock_exhausted"` verbatim → row shows the reason → Resolve panel ("Item sold out…") → operator restocks → **Retry now from the row** drains the queue to `{pending:0,held:0}` and the sale completes (`releasedTo:"54.35"`). Screenshots: `e2e-off2/shots/deadletter-row.png` + `deadletter-resolve.png` (committed `75404af`).

`approval_matrix_changed` / `return_window` are exercised at the fixture level (route replay fixtures, exact-string pins); their UI path is the same `DEAD_LETTER_RESOLUTIONS` keyed block fixture-pinned in the panel tests.

## 5. G8 amendment

Register offline help text (`sell-screen.tsx`, `data-testid="register-offline-help"`, commit `7d1d9d6`): "Offline: sales, no-sales, returns and manager approvals queue and replay on reconnect — approvals use the rules cached at session start and never apply stale ones (ADR-0003)."

## 6. E2E (offline parity, prod build)

`node e2e-off2/run.mjs` — prod `next start :54333`, docker `code-postgres-1` PG :54329 (`bupos_test`, org `5a1b…001` ONLY), client outage via Playwright context offline (real online/offline events). **5/5 legs PASS** (final run, `75404af` tree):

| leg | result | key receipt |
| --- | --- | --- |
| 00 reset-pin-and-warm | PASS | stock 100, mgr pin rotated, outbox empty |
| 01 offline-approval-pad-burn-symmetric | PASS | exception consumed by paired sale replay, R49 audit same-tx |
| 02 offline-return-desk-verbatim-parity | PASS | refund 13.04 = −tender, restock +1, 1 return row |
| 03 stock-exhausted-held-then-release | PASS | held `stock_exhausted`, released via row UI, panel at rest |
| 04 ledger-invariants | PASS | SUM(tender)=grand_total, completed, ≥1 tender, refunds marked |

Artifacts: `e2e-off2/results.json`, `e2e-off2/shots/deadletter-{row,resolve}.png`. Known flake (outside the acceptance): leg 00 sell-root mount timed out once directly after a rebuild; immediate rerun clean — no code change implicated.

## 7. Suite receipts (branch tree `75404af`)

| gate | result |
| --- | --- |
| `npm run typecheck` | rc0, 0 errors |
| `npm run lint` | rc0, clean |
| focused offline/adversarial corpus | 73 files / 1324 tests rc0 |
| FULL `vitest run` | **121 files / 1582 tests rc0** |
| e2e offline-parity | 5/5 legs, receipts above |

Adversarial oracles: re-anchored ONLY where the verbatim core move / dispatch live-branch changed the pinned source shape (`f3bad08`), per the house rule — never loosened.

## 8. Atlas gate notes (master moved during the run)

OFF-3 + OFF-4 landed after this branch's base (`0f0bb4e`); expect a cherry-pick/rebase at the gate. Reconciliation notes:
- **idb v4 / ackedOps census + single-tx pending→acked drain**: OFF-2 does NOT touch the pending→acked transition — the ack-time receipt cache and projection caches write to the `catalog` store only (no schema bump, `9ff8fdf`); no twin-ack surface here.
- **z_close_draft**: OFF-3 replaced the OFF-1 hold-stub in both replay engines; OFF-2's `9ff8fdf` predates it and deliberately left the z_close branch untouched ("waits for OFF-3"). At merge, OFF-3's engine shape wins; OFF-2's return/approval_consume branches keep the same shape (revalidate from server state, idempotent dedupe, structured non-retryable reasons, record-retry ≠ charge-retry comments).
- The sale-lane dead-letter classification (`outbox-reconciler.ts:218-228`) is additive inside the existing catch; no conflict expected beyond context.
