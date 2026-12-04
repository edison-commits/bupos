# OFF-4 evidence — read-model freshness, staleness UX, storage-honesty probe extension

Card `t_c2f4fd33` · branch `web-register/off4-t_c2f4fd33` (base = OFF-1 tip `0f0bb4e`, local-only, no push) · contracts: `ADR-0002` §rule 1 + §rule 5, `ADR-0003` acceptance 5, `PHASE-PLAN-full-offline.md` §OFF-4.

## What landed (commit walk)

| Commit | Content |
| --- | --- |
| `255c291` | Honesty substrate: `src/lib/offline/read-models.ts` (pure: stamps, thresholds, operator copy, resync gate); snapshot carries `customers` + `customerDisplay` sections with per-section `capturedAt`/`sourceVersion` (optional fields — pre-OFF-4 rows stay readable); `readProjectionStamps()` read-only census; probe imports the store's own DB constants (mirror retired), asserts the OFF-1 `byOpType` index, records census + index in the machine-readable tag; substrate oracle re-anchored, gate semantics unchanged |
| `f3cafe3` | POS captures the full projection set; forced-resync gate on the price-sensitive entry points (price-override request, promo apply): stale/unknown + online ⇒ one cooldown-throttled `router.refresh()`, proceeds always |
| `21885df` | `StalenessBanner` (operator language, per-section age + source version, live re-read, silent on current/unknown, blocks nothing) mounted in the register shell; themed CSS; register page supplies the customer-display section; customer-display client projects its branding with an honesty stamp |
| `55c372f`, `01a00c9` | Tests (+1 hygiene) |

## Design decisions (owner-recorded)

- **sourceVersion formats** — entity projections (`catalog`, `customer`): `v1;n=<count>;max=<newest updatedAt>` (every domain record carries `BaseRecord.updatedAt`, so any server edit moves the version; deterministic, human-readable in the tag). Config projection (`customerDisplay`, display branding): `v1;h=<fnv1a(canonical json)>` (key-order-insensitive — property order must not manufacture a phantom update).
- **`unknown` is silent** — no snapshot / legacy row ⇒ the banner says nothing; it reports what IS there, never invents a freshness. Legacy rows census as `catalog = { capturedAt: cachedAt, sourceVersion: "legacy" }`, other sections null.
- **Probe vs banner split** — the probe is the session-open honesty RECORD (census frozen into the hidden `storage-probe-state` tag); the banner is the LIVE view (re-reads stamps on a 60s interval + `online`), so a resync clears it without a session reload. Both read-only; the probe never writes, never recreates (source-pinned: no `deleteDatabase`, exactly one `createObjectStore` — the canonical upgrade).
- **Resync gate never blocks** — `gatePriceSensitiveResync` returns `proceed: true` in every branch (unit-pinned matrix); offline ⇒ no network attempt, the banner carries the risk instead. 60 s cooldown lives in the hook (`RESYNC_COOLDOWN_MS`).
- **No new IDB version** — the new sections ride the existing `catalog` row / store; v3 and the OFF-1 migration are untouched (no v4, no re-migration risk).

## Probe matrix per store (session-open, ADR-0002 rule 1 / ADR-0003 acc. 5)

Observed on the sandbox prod build (headless chromium, fresh profile, `e2e-off4/probe-census.json`):

| Check | Expected | Observed |
| --- | --- | --- |
| DB version | 3 (`DB_VERSION`, shared constant) | `3` ✅ |
| `pendingTransactions` | present, `byOpType` index (OFF-1 v3 op-log shape) | present, index ✅ (`byOpTypeIndex: true`) |
| `catalog` | present; projection row stamped | present; `catalog {capturedAt, v1;n=48;max=…}` ✅ |
| `cartDrafts` | present | present ✅ |
| `customer` section stamp | captured w/ session | `{capturedAt, v1;n=0;max=-}` ✅ (sandbox org has 0 customers — the count is honest) |
| `customerDisplay` section stamp | captured w/ session | `{capturedAt, v1;h=8a0bb07e}` ✅ |
| `customerDisplayBranding` (2nd screen) | null until that surface opens | `null` (recorded, not invented) ✅ |
| `navigator.storage.persist` | status recorded; not granted ⇒ banner line, queue still promises | `persistGranted: false` + reason line ✅ (headless advisory; banner-only per WEB-9 gate) |
| `storage.estimate()` | quota+usage recorded | quota 10.7 GB, usage 1.9 MB ✅ |
| mismatch handling | degraded banner reasons, NEVER silent recreate / background wipe | render-pinned (`off4-banner-render.test.tsx`), source-pinned read-only probe |

First-session note: on a virgin profile the census reads nulls (the debounced capture lands ~2 s after mount, the probe at mount) — the recorded history is still exact; the next session-open shows the previous capture, which is the honesty contract working as designed (leg A asserts exactly this).

## Staleness UX (operator language, blocks nothing)

Aged-stamp runs against the real build (`e2e-off4/run.mjs` legs B/C; stamps aged via the real IDB row, then reload):

- **stale (>72 h), light**: "Register data is stale — This register has not refreshed prices or customer details for 3 days ago. Before selling, double-check prices on high-value or manually-adjusted items with the customer — the server re-checks every price when the sale commits and flags any difference for resolution." → `02-staleness-stale-light.png`
- **aging (24–72 h), dark**: "Register data is aging — … The till re-checks them against the server when a sale commits — no action needed." → `03-staleness-aging-dark.png`
- Per-section census lines carry label, human age, and the literal source version; unstamped sections read "no local snapshot yet".
- current/unknown ⇒ banner absent (render-pinned).

### Probe-failure ⇒ visible degraded banner (both themes)

`/register?...&probe_force=1` (the WEB-4 lab fixture through the production shell): `04-storage-degraded-light.png`, `05-storage-degraded-dark.png`; the render pin also drives the real context with the OFF-4 index-missing reason and asserts the banner carries it.

## Kiosk persistent-profile check — documented result

`ADR-0002` rule 5 / `KIOSK.md`. Sandbox stand-in run (headless chromium `launchPersistentContext`, the `--user-data-dir` analog; `e2e-off4/kiosk-standin.json`):

- persistent profile ⇒ `pos_device_id` survives a full browser restart unchanged (`5fa839c7-…94d4` both boots) — checklist #1 ✅
- probe re-runs at each session open; IDB v3 + `byOpType` + projection census intact after restart — #2/#5 shape ✅
- `persisted() === false` on the headless profile ⇒ the banner path is the steady state the doc describes; #3's grant step remains a per-kiosk hand-step

**The kiosk-image re-run itself stays with OFF-6** per `ADR-0003` acceptance 5 ("kiosk persistent-profile check re-run in the deploy package") — this card documents the mechanism and the sandbox result, no code hope, no kiosk claim.

## Regression + gates

- **Online path unchanged**: OFF-1's web9 e2e battery re-run on THIS branch's prod build (`next build` rc0): **12/12 legs PASS** (`e2e-web9/results.json`, run log 2026-12-04) — online baseline sale, cut-a/cut-b idempotent replay, parity, poison-hold, degraded-refuse, money invariant.
- `npm run typecheck` rc0 · `npm run lint` 0E/0W · full unit **122 files / 1586 tests** rc0 (OFF-1 left 1561; +25 OFF-4 tests, net re-anchor 0 removed).
- New/changed tests: `read-models.test.ts` (12), `projection-snapshot.test.ts` (5, fake-indexeddb), `off4-banner-render.test.tsx` (8); `outbox-substrate.test.ts` re-anchored for the two added recorded probe fields (gate semantics unchanged).

## E2E justification (touched-file list)

Behavior files WERE touched, so the e2e battery was run (not skipped): `idb-store.ts`, `usePOSTerminal.ts`, `storage-probe.tsx`, `staleness-banner.tsx` (new), `register-shell.tsx/.css`, `register/page.tsx`, `customer-display-client.tsx`, `read-models.ts` (new). The off4 driver (`e2e-off4/run.mjs`) adds the OFF-4-specific browser legs A–E above; no e2e spec asserts changed contracts (the probe tag gained fields — additive JSON; the panel/strip e2e contract is untouched).

## Residual notes for the gate

- The projection snapshot remains write-capture; offline READ consumers for it land with later cards (OFF-2 sale picker / OFF-5) — this card's contract is honesty + freshness UX, per scope.
- `customer.n=0` in sandbox is the org's real customer count (empty ledger), not a capture bug; the customer cutover was verified by unit round-trip (`projection-snapshot.test.ts`).
