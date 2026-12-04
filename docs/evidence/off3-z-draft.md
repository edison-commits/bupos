# OFF-3 evidence — offline Z draft + EOD tie-out (t_0f3c3eee)

Card: `[BUPOS-web OFF-3]` · ADR: `docs/web-register/ADR-0003-full-offline-register.md` §Z-close · Plan: `docs/web-register/PHASE-PLAN-full-offline.md` §OFF-3
Branch: `web-register/off3-t_0f3c3eee` (continuation lane; local-only, Atlas gates/merges/pushes) · Base: OFF-1 head `0f0bb4e` on `origin/master dbcc9f7`
Worker workspace: `/srv/hermes/home/kanban/workspaces/t_0f3c3eee/work`

## Commits (this task, oldest→newest)

| sha | unit |
| --- | --- |
| `56d95b0` | day projection + Z-recon arithmetic: commutative contribution monoid (`contributionOf` counts sale/no_sale/return/typed/legacy/unknown), `projectDay` = baseline+acked+pending, `reconcileAgainstServerZ` both directions, cent-exact blocking (`toCents`, `Z_RECON_TOLERANCE=0.005` float-dust grace only); 200-seed shuffle/partition/regroup property tests 10/10 |
| `201e303` | IDB v4 substrate: `ackedOps` census + `zMeta` baseline stores, one-way v3→v4 empty-create; `ackPendingOp` drains pending→acked in ONE transaction (kill/cut lands on exactly one side; twin-ack idempotent); logout `clearDayProjection` keeps unsynced ops; storage probe pins v4 + provisions; substrate oracles re-anchored 3→4 (documented, not loosened); 56/56 offline |
| `917dc42` | `z_close_draft` replay handoff replaces the OFF-1 stub in BOTH engines (sync-service + web9 reconciler): drafts park `z_draft_awaiting_review` — resolved by the operator, never retried as money; server Z stays the only close; 57/57 |
| `a2e8145` | Z draft surface: composer labeled Z DRAFT–NOT SUBMITTED (enqueue at durability boundary, never server-closes), recon view acked+pending vs live server Z both directions, blocking rows disable the close CTA; close drives production `closeShiftEnhancedAction` then acks via census; optional `opPayload.tenderKind` return attribution; 61/61 |
| `f572474` | live entry: `z-draft-open` trigger in the sell-screen status strip (register-console-client is desk-only, not on the live `/register` path); panel owns its server close via `closeShiftEnhancedAction` + live `expectedCash` — single close path, no prop indirection; affected 129/129 |
| `38ac228` | day claim = **merged** baseline+delta: `projectDay` carries `delta` and `totals`; `contributionFromServerZ` lifts Z lines into the monoid; recon/composer tie the merged claim so a re-baselined register converges; compose/re-drift property case; 62/62 |
| `1770048` | `data-testid="numpad-key-<label>"` on shared `virtual-numpad.tsx` (additive; payment pad `pad-key-*` untouched) |
| `138bacd` | `data-testid="numpad-done"` on the shared numpad's close button (additive) — e2e must dismiss the bottom-sheet or it intercepts every later click |
| `fc72a07` | durable-put receipt (`z-draft-recorded`) renders in BOTH panel modes — the outbox event flips composer→reconciliation the instant the put lands, so the ack note must live above the mode switch (found by e2e leg02) |
| `dab9dec` | `e2e-off3/` driver + run artifacts (2× 6/6) + evidence screenshots |

## Verification gates (this task, final state)

| gate | result | receipt |
| --- | --- | --- |
| `tsc --noEmit` | rc0 | clean, all tasks |
| `eslint --max-warnings 0` (full `npm run lint`) | rc0 | clean |
| full unit `vitest run` | **122 files / 1583 tests, 0 fail** (OFF-1 close: 119/1561 → +22 net) | `e2e-off3` run log |
| offline suites | 8 files / 62 tests | incl. property, substrate, render pins |
| e2e-off3 (prod build, :54333) | **6/6 legs, twice consecutively** | `e2e-off3/results.json` |
| `next build` (prod, turbopack) | rc0 | rebuilt after `fc72a07` |

## Property-test matrix (projection identity)

`src/__tests__/offline/z-day-projection.test.ts` — deterministic LCG, 200 seeds:
- permutation identity: any shuffle of the day's ops folds to the same contribution;
- partition identity: acked/pending split at ANY point ⇒ same day totals (acked+pending identity);
- regroup identity: move ops between partitions ⇒ totals invariant;
- compose/re-drift: rebaseline from server Z then re-drift ⇒ merged claim converges to server truth + new delta.
Count rows tie at exact equality; money rows block on any surviving whole-cent diff after `toCents` rounding.

## e2e-off3 — 6 legs (prod `next start`, sandbox `bupos_test`, org `5a1b…001`)

| leg | proof |
| --- | --- |
| 00 reset+login | clean shift; status pill `ok` |
| 01 online cash sale | $27.18; server Z grand-total == sale to the cent |
| 02 offline Z draft | server killed + context offline; composer labeled Z DRAFT–NOT SUBMITTED, **no server-close CTA in composer**; drawer $40 recorded → draft op durably queued (`pending 1 / acked 0`); panel auto-flips to reconciliation and names the reconnect gate offline |
| 03 kill/cut pre-ack | tab closed+reopened (context/profile/IDB survive, page does not): census `drafts 1 / acked 0`, drawer count `$40` intact — durability across process death at the pre-ack window |
| 04 recon blocking variance | reconnect: acked+pending ($0 local ops) vs server Z ($27.18) → **3 blocking rows** (transactions, gross sales, tender:cash); close CTA verified `disabled` while variance stands; `evidence-recon-blocking.png` |
| 05 resolve → server close | re-baseline ⇒ 0 blocking rows ⇒ CTA enabled → production `closeShiftEnhancedAction` → shift `closed`, note `Reconciled with server Z [off3: clean]`, draft census `acked 1` (single-transaction drain, idempotent); `evidence-post-close.png` |

Run artifacts: `e2e-off3/results.json` (machine), `e2e-off3/evidence-recon-blocking.png`, `e2e-off3/evidence-post-close.png`.

## Deviations / decisions worth the reviewer's eyes

1. **Kill/cut leg = tab death, not network-cut reload.** With no service worker, a page reload against a dead server + offline context cannot render at all (app gates hydration: "Offline / Reconnect and refresh"). The offline durability is proven by leg02's panel flip + census; leg03 kills the tab at the pre-ack window and reopens — the ADR's concern (IDB census survives process death, exactly-one-side drain) is what leg03 asserts.
2. **Server close lives in the panel, driven by the live report** (`closeShiftEnhancedAction` + `expectedCash`), not a prop from the desk console — the desk console is not mounted on the live register path.
3. **Recon compares merged totals (baseline+delta) vs server Z**, not bare delta, so a re-baselined register still converges and only true drift blocks.
4. **The draft never closes the day**: composer renders no close CTA; close appears only in the recon view, only when unblocked; the op is acked solely after the production close resolves (ack-only-after-durable, census drain in one IDB transaction).

## Remaining risk

- Step-up/manager-PIN close flow not exercised in e2e (admin-close path uses the session's step-up bucket; panel call signature verified by unit pins + the e2e close in leg05 succeeding against the prod route).
- Multi-day / timezone-edge projection carry not in scope (OFF-4 per plan).
