# OFF-1 evidence — op-log substrate: typed ops beyond the sale (t_876665e6)

Card: `[BUPOS-web OFF-1]` · ADR: `docs/web-register/ADR-0003-full-offline-register.md` · Plan: `docs/web-register/PHASE-PLAN-full-offline.md` §OFF-1
Branch: `web-register/off1-t_876665e6` (local-only; Atlas gates/merges/pushes) · Base: `origin/master` = `dbcc9f7` (`git merge-base --is-ancestor` verified at gate)
Worker workspace: `/srv/hermes/home/kanban/workspaces/t_876665e6/work` (clone of `/srv/hermes/repos/bupos`; spark user has no write on the shared checkout — the shared repo's `origin/master` ref already carried `dbcc9f7`, no fetch needed)

## Commits (per logical unit)

| sha | unit |
| --- | --- |
| `9655e8c` | typed op-log contract `src/lib/offline/op-log.ts` (OP_TYPES union, frozen precondition capture, per-type replay serializers, amount-if-any) + substrate pins + `fake-indexeddb` devDep |
| `076f1ad` | `idb-store` v3 — one-way migration + `byOpType` index + `enqueueTypedOp` + legacy-path `sale` stamp |
| `e785563` | storage probe pins v3 (provisions `byOpType` too); substrate oracle re-anchor 2→3; oldVersion hardening |
| `5c823c3` | outbox panel: mixed-type queue rows (type badge `data-op-type`, amount-if-any, age) |
| `b643863` | typed dispatch both lanes (sync-service + reconciler) + route structured unknown-type 400 + schema `opType` passthrough + dispatch pins |
| `38dab7b` | test hygiene (tsc/eslint), no behavior change |
| `2872926` | e2e run artifacts (branch-run receipts) |
| `771ca9f` | mixed-type queue render pin (server-render; panel invents no state) |

## 1. Schema diff (public APIs extended, none reworked)

- `idb-store.ts`: `DB_VERSION 2→3` (`idb-store.ts:21`). `PendingTransaction` gains optional `opType?: OpType`, `opPayload?`, `preconditions?` — additive; every existing field and function signature unchanged. New export `enqueueTypedOp` (`:214`) — additive.
- NEW `src/lib/offline/op-log.ts`: pure contract — `OP_TYPES = sale|no_sale|return|approval_consume|z_close_draft` (`:22`), `opTypeOf` (legacy=no sale-tag ⇒ `sale`; garbage ⇒ `null`), `captureOpPreconditions` (`:64`, frozen at entry), `serializeOpForReplay` (`:89`, per-type route shapes; sale/no_sale byte-parity with the legacy body), `opAmount` (`:140`, approvals ⇒ `null` → UI "—", never a fabricated 0), `OP_DEAD_LETTER_REASONS` exact strings.
- `storage-probe.tsx:28` `BP_IDB_VERSION = 3`; probe's fresh-profile upgrade now also creates `byOpType` (probe-first profiles otherwise never get the index — same-version open runs no upgrade).
- `schemas.ts` `offlineSyncSchema` + `opType: optionalString` (passthrough; known-value enforcement in the route so the rejection is structured, not a generic zod error).
- `route.ts:58-63`: unknown `opType` ⇒ `400 {error, reason:"unknown_op_type", opType}`. Absent opType = legacy body, handled exactly as before.
- `sync-service.ts:87-116`: dispatch by `opTypeOf` — sale/no_sale fall through to the UNTOUCHED legacy replay body (`{id,cart,tenders,approvedExceptions,timestamp}` — no opType leaks, pin `op-log-dispatch.test.ts "legacy sale body stays byte-identical"`); typed ops ⇒ held `op_replay_pending:<t>` (serialize-first against the route contract; **no network, no money path — record-retry ≠ charge-retry**, comments in place); unknown ⇒ held `unknown_op_type:<t>`.
- `outbox-reconciler.ts:136-141`: keyed non-sale/unknown ops hold with the same structured reasons — the checkout-action replay is sale-shaped; a non-sale op committed as a sale would double-book. sale/no_sale/legacy behavior unchanged.
- `outbox-panel.tsx:132-144`: per-row type badge (`data-testid=outbox-entry-type`, `data-op-type`), age (`outbox-entry-age`), amount via `opAmount`. Strip copy, `data-pending`/`data-held`, entry/testids untouched (e2e contract).

## 2. Migration proof (red-before-green) + store census

Test: `src/__tests__/offline/op-log-substrate.test.ts` (fake-indexeddb `FDBFactory`, real upgrade transaction, fresh module registry per test).

- **Red** (v2 store, `idb-store.ts` stashed to HEAD~): `2 failed | 16 passed` — migration + enqueue pins fail (`expected undefined to be 'sale'`).
- **Green** (v3): `18 passed` —
  - v2 DB (2 legacy rows, no tags) → open at 3: both rows stamped `opType:"sale"`, row data intact (`attempts`, `cart` deep-equal), `db.version===3`, `byOpType` index present (`:103-125` of the test);
  - fresh v3 open provisions all stores + index; `savePendingTransaction` stamps legacy callers `sale`; `enqueueTypedOp` preserves `return` + frozen preconditions w/ entry `capturedAt`; index live-queries `getAll("return")` ⇒ `["ret-1"]`;
  - `onversionchange` pin (R76-FE-M, previously unpinned): a v4 upgrade request completes while the module holds its cached v3 connection — handler releases it; `onblocked` would reject otherwise.
- One-way: migration only ever adds (`oldVersion < 3` guard, `idb-store.ts:116`); no downgrade path exists; probe reports unexpected versions loudly (`outbox-substrate.test.ts` wrong-version refusal re-anchored to `expected 3`, refusal behavior intact — re-anchor per house rule, never loosened; the only oracle touch).

Store census:

| | v2 (pre) | v3 (post) |
| --- | --- | --- |
| version | 2 | 3 |
| stores | `pendingTransactions(id)`, `catalog(key)`, `cartDrafts(key)` | unchanged (no store added/removed/renamed) |
| indexes | — | `pendingTransactions.byOpType → opType` |
| row shape delta | — | `opType` ("sale" stamped on legacy), optional `opPayload`, `preconditions` |
| probe assertion | `BP_IDB_VERSION=2` | `BP_IDB_VERSION=3` (`storage-probe.tsx:28`), fresh-profile upgrade provisions the index |

## 3. Suite receipts (all on the branch tree, `38dab7b`)

| gate | result |
| --- | --- |
| `npm run typecheck` (`tsc --noEmit`) | rc0, 0 errors |
| `npm run lint` (eslint) | rc0, 0 warnings (repo baseline) |
| focused: `op-log-substrate` + `op-log-dispatch` + `outbox-panel-render` + `web9-outbox` + `offline/*` + `api/offline-sync-payload` | 58/58 rc0 |
| FULL `vitest run` | **119 files / 1561 tests passed**, rc0 (incl. the mixed-type panel render pin, `outbox-panel-render.test.tsx`) |
| adversarial corpus | included in the full run (`src/__tests__/adversarial/**`) — green as-is; **no re-anchor needed**: no touched shape broke an oracle (the single oracle change is the documented substrate version re-anchor above) |

E2E (prod build `next build` rc0 on the branch; sandbox PG `code-postgres-1`/`bupos_test` :54329, org `5a1b…001`; server per `e2e-web8/serve.sh` / driver-managed):

| suite | result |
| --- | --- |
| `e2e-web9/run.mjs` — offline outbox, 3-cut drill, poison hold, degraded-storage refusal | **12/12 PASS** (`results.json` in the run dir) |
| `e2e-web8/run.mjs` — WEB-6 payment pad + idempotent commit (online/bypass path) | **16/16 PASS** |
| `e2e-web8/web8.mjs` — drawer/approval/drop + money invariants | **9/9 PASS** |

⇒ ADR-0003 acceptance 4 (online bit-identical, op-log bypassable): the WEB-6/8 online oracles and the WEB-9 offline drill are green UNCHANGED on the branch build; the legacy sync body is pinned byte-identical at unit level.

## 4. Line-cited route/store diff (HEAD)

- `code/src/app/api/offline-sync/route.ts:20` import `OP_TYPES`; `:58-63` structured unknown-type rejection (`reason:"unknown_op_type"`, 400, non-retryable client dead-letter).
- `code/src/lib/offline/idb-store.ts:21` `DB_VERSION=3`; `:112-137` one-way upgrade-transaction migration + `byOpType` (`oldVersion` from the versionchange event — portable across browsers/fake-IDB); `:214-224` `enqueueTypedOp` (preconditions frozen at the durability boundary); `:243` legacy-save sale stamp.
- `code/src/lib/offline/sync-service.ts:87` `dispatchOpType`; `:114-123` unknown ⇒ `unknown_op_type:<t>`, typed ⇒ serialize-then-hold `op_replay_pending:<t>`.
- `code/src/lib/offline/outbox-reconciler.ts:136-141` keyed typed/unknown hold (never a sale-shaped commit).
- `code/src/components/register/storage-probe.tsx:28` v3 pin + `byOpType` provisioning.
- `code/src/components/register/outbox-panel.tsx:137-143` type badge/age rendering, `data-op-type`.

## 5. Scope notes / known boundaries (for OFF-2/3)

- Typed-op replay is a **stub by design** (plan §OFF-1: "NO new server behavior yet"): `op_replay_pending:<type>` hold is the operator-visible terminal state until OFF-2 (returns/approvals) and OFF-3 (Z) wire the route branches. Producers also land there; OFF-1 ships the substrate only.
- `no_sale` sits in the union/serializer for symmetry; no offline producer until the drawer lane card.
- Dev-only: `fake-indexeddb@6.2.8` added as devDependency (test double for the real upgrade transaction; no runtime dep added — ADR-0003 "no new runtime deps" intact).
- Environment receipts (worker box): browser cache lacked the revisions `playwright@1.59.1` resolves (`chromium-1217/1234`); satisfied via symlinks to the installed `chromium-1243` arm64 build (launch verified 153.0.8010.12). `code/.env.sandbox` restored in the clone from the t_ded5c1df worktree copy (untracked by design, test values only).
