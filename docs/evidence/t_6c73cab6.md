# WEB-4 Evidence Receipt — t_6c73cab6 — Register shell, session + kiosk posture

Date: 2026-11-27 (America/Los_Angeles)
Lane: BUPOS web-register phase, card WEB-4 (after WEB-3 ACCEPTED).
Branch: `web-register/web4-shell-session` @ master **c84b4a1 + 1** (this commit; fresh worktree, scratch workspace — the prior crashed attempt's worktree was reused: it was exactly the pinned base, clean at c84b4a1).
Mode: local-only. No push, no deploy, no live-data writes; sandbox = docker PG17 `code-postgres-1` :54329 `bupos_test`.

## 0. Deliverables (repo changes on the branch — exactly the pinned touch set)

| File | Change |
|---|---|
| `code/src/components/register/register-shell.tsx` | NEW — server shell: header (identity/context · status pill · clock) + degraded-banner slot + content slot + keycap footer; mounts the storage probe (`sessionKey` = register session id ⇒ ADR-0002 rule 1 "assert at session open"). |
| `code/src/components/register/register-shell.css` | NEW — chrome styles on bupos theme tokens; 800x600-first floors (wrap-not-overflow header/keycaps, single content scroll container). Stylex-free ⇒ Storybook-safe (WEB-3 note honored, no new deviation). |
| `code/src/components/register/shell-chrome.tsx` | NEW — client islands: `ShellClock` (hydration-safe, ticks 1 s), `RegisterStatusPill` (network × probe: ok/warn/down), `KeycapStrip` (12 Astryx `Kbd`, parity row 16 grammar; handlers stay WEB-7 per row 23 disposition). |
| `code/src/components/register/storage-probe.tsx` | NEW — probe + context: IDB `basicuniformpos` v2 + the 3 stores (`pendingTransactions`/`catalog`/`cartDrafts`) with the canonical upgrade, `navigator.storage.persisted()/persist()`, `estimate()` quota; hard-failures ⇒ `StorageDegradedBanner` (role=status, aria-live) + machine-readable `StorageProbeStateTag`. Constants mirrored from `lib/offline/idb-store.ts` (lib untouched — touch-set pin); mismatch is reported, never recreated. |
| `code/src/components/register/role-landing.tsx` + `.css` | NEW — post-login landing per ADR-0001 §4: session strip (name/role/location/shift), sell panel placeholder (WEB-5 slot) for every role; manager/owner gated-but-inert extra tiles (`approvals`, `void-committed`, `cashdesk`, `zclose`, `audit`; `config` owner-only). Cashier lands sell-only ⇒ wrong-role landing is a rendering fact per role. |
| `code/src/app/register/page.tsx` | REWORK — chrome swapped to `RegisterShell`; logged-out branch keeps `StoreClockIn` verbatim (PIN pads / tap-name untouched); **new**: stale-register-cookie detection (`bupos_r` / legacy present, session unresolvable) ⇒ `session-ended-notice` on the PIN screen. Session flow unchanged: same `getRegisterSession` / `readStore` / `TimezoneBootstrap` / `runWithTimeZone` / roster query / store-token gate; `register_login_create_session` + `usePOSTerminal` untouched. |
| `code/src/app/register/storage-lab/page.tsx` | NEW — forced-unavailable fixture: the real shell with `probeForce`, deterministically producing the degraded banner (ADR-0002 rule 1 proof without breaking a real profile). |
| `docs/web-register/KIOSK.md` | NEW — kiosk config checklist per ADR-0002 rule 5: persistent profile, no private/ephemeral mode, `storage.persist` grant, auto-relogin posture (PIN screen with notice is the honored path — no credential scripting), crash recovery, clock, single-instance; failure-signature ↔ probe-reason table. Documentation only. |

Untracked local (lane-standard, not repo changes): `code/.env.sandbox` (rebuilt from `.env.sandbox.example`; the WEB-1 worktree holding the original no longer exists).

## 1. Verification bar (final committed tree 05209f9)

| Command | Result |
|---|---|
| `npm run typecheck` | rc=0 |
| `npm run lint` | rc=0 (Bp*-only rule green; `local/no-hand-rolled-currency` caught the landing's first-draft float formatting → now `formatCurrency`) |
| `npm run check:all` | rc=0 (lint, typecheck, schema, RLS, pool, org-filter, logs, ci-wiring, selftest-coverage, eslint-guard, prod-drift) |
| `npx next build` (prod, Turbopack) | rc=0; `/register` + `/register/storage-lab` present in route table |
| `npx storybook build` | rc=0 ("Storybook build completed successfully"; no new stories — existing two remain stylex-free) |

## 2. E2E — WEB-4 acceptance legs (prod build :54332, `.env.sandbox`, chromium-1234 headless)

Driver: workspace `e2e/web4-e2e.mjs` (WEB-1 smoke pattern; leg 0 = the skill's volatile-state reset — shifts closed + register sessions expired via UPDATE-only SQL). Verbatim driver output, final run:

```
PASS volatile-state-reset         shifts closed + register sessions expired (UPDATE-only)
PASS admin-token-mint             http://localhost:54332/register?store=rs1.<org>.<sig>
PASS cashier-landing-matrix       tiles=[] shift=open role=cashier
PASS cashier-shell-chrome         pill=warn keycaps=12 clockLive=true probe=degraded reasons=[Persistent storage not granted — the browser may evict register data under quota pressure]
PASS cashier-800x600-no-hscroll   scrollWidth=800
PASS cashier-scale-1024x768       scrollWidth=1024
PASS cashier-scale-1280x800       scrollWidth=1280
PASS manager-landing-matrix       tiles=[approvals,void-committed,cashdesk,zclose,audit] shift=open role=manager
PASS manager-shell-chrome         pill=warn keycaps=12 clockLive=true probe=degraded reasons=[Persistent storage not granted — the browser may evict register data under quota pressure]
PASS manager-800x600-no-hscroll   scrollWidth=800
PASS manager-scale-1024x768       scrollWidth=1024
PASS manager-scale-1280x800       scrollWidth=1280
PASS owner-landing-matrix         tiles=[approvals,void-committed,cashdesk,zclose,audit,config] shift=open role=owner
PASS owner-shell-chrome           pill=warn keycaps=12 clockLive=true probe=degraded reasons=[Persistent storage not granted — the browser may evict register data under quota pressure]
PASS owner-800x600-no-hscroll     scrollWidth=800
PASS owner-scale-1024x768         scrollWidth=1024
PASS owner-scale-1280x800         scrollWidth=1280
PASS storage-lab-forced-banner    pill=warn text="Register storage is degradedSales still commit to the server, but local offline ..."
PASS expiry-returns-to-pin        roster+notice=true pinPad=true noticeStill=true

19/19 checks passed
WEB4-E2E: ALL PASS
```

**Expiry-redirect target:** the expired session's reload of the register URL renders the login surface — name roster **with** `session-ended-notice` ("Your register session ended. Enter your name to sign in again."), and tapping the name opens the PIN keypad with the notice still visible. Never a raw error page (`error.tsx` remains for genuinely broken renders only). demonstrated in `expiry-pin-notice.png`.

Screenshots (workspace `e2e/`): `{cashier,manager,owner}-landing-{800x600,1024x768,1280x800}.png`, `storage-lab-degraded-banner.png`, `expiry-pin-notice.png`; machine results `e2e/results.json`.

Notes carried from the runs:
- Real-probe signature on a fresh headless profile: `persisted()` false → `persist()` false ⇒ degraded "Persistent storage not granted" — honest per ADR-0002 rule 1/5 (a profile must earn persistence; KIOSK.md checklist 3 is the operator fix). IDB v2 + 3 stores assert clean.
- The `✓ Clocked in` toast over the landing is the root layout's `NoticeToaster` (sonner, `?notice=`) — pre-existing global behavior, transient, cosmetic; landing chrome must expect overlay toasts (relevant to WEB-5).
- Login-surface regression oracle: `StoreClockIn` untouched; the E2E logged all three roles through the real UI (cashier tap-through, manager/owner PIN pads `135790`/`246810`) — the WEB-1 flow passes unchanged on the rebuilt shell.

## 3. Register bundle delta vs c84b4a1 (record only — no cap this card)

Method (identical both sides): client chunks referenced by the register segment's built client-reference manifest (`.next/server/app/register/page_client-reference-manifest.js`), intersected with that tree's emitted `.next/static/chunks`, gzip-summed (`bundle-measure.mjs`, workspace). Base tree = fresh detached worktree at c84b4a1, own `npm ci` + `next build` rc0.

| Tree | Files | Total |
|---|---|---|
| c84b4a1 (base) | 10 | 84,931 B gz |
| 05209f9 (WEB-4) | 9 | 76,182 B gz |
| **delta** | −1 file | **−8,749 B gz (−8.7 KiB, −10.3 %)** |

The route gets *lighter* while gaining the shell: the legacy console's client graph (`RegisterConsoleClient` → dynamically-imported `PosTerminal`) left the initial page set when the landing became shell + role surface; the shell/landing islands are smaller than the chunk they displaced. Per-chunk lists: workspace `bundle-measure` outputs (base/wt). Cross-method note: WEB-3's receipt records 204.9 KiB gz / 15 files for the route under a different (fatal-to-compare) chunk-set definition — same-method delta above is the card's number; WEB-5 should re-use this script for continuity.

## 4. ADR / pin compliance

- Astryx pins untouched (`@astryxdesign/core` 0.7.17; theme files unread). New core imports: `Kbd` only (lint's Button/TextInput restriction respected; buttons/inputs still only via `Bp*` — none needed in the shell).
- `register_login_create_session`, `/api/auth/register-login`, `usePOSTerminal.ts`, `register-console*`, `pos-terminal.tsx`: untouched (WEB-5 port source).
- Touch set = exactly the pinned paths; no push/deploy; prod cloud never contacted.

## 5. Findings for WEB-5+

1. Landing slot contract: `RoleLanding` renders in `.bp-shell__content`; the sell screen replaces the sell-panel section only — shell chrome (probe/pill/clock/keycaps) persists above it.
2. `NoticeToaster` overlays landing content transiently (sonner) — design overlays with top-right clearance.
3. The probe's persist-grant banner will show on any profile where `persist()` hasn't been granted — kiosk images must run checklist item 3 (KIOSK.md) or wear the banner by design.
4. `page_client-reference-manifest.js` + `bundle-measure.mjs` is the cheap standing bundle probe for the lane (no second build needed for the base once c84b4a1's numbers here stand).
