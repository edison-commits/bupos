# OFF-5 — Offline degradation kill/cut matrix (enforced per-surface contract)

Card `t_6c9aa2a8` · ADR-0003 · `PHASE-PLAN-full-offline.md` OFF-5 · branch `web-register/off5-t_6c9aa2a8` (base `off5b/master` = `381f5d06`, OFF-1..4 + RS-1/2 union). LOCAL-ONLY; no push; tree clean at handoff.

## What landed

1. `src/lib/offline/degradation-matrix.ts` — the machine-readable contract. One row per register surface: mode (`oplog` / `local` / `degraded_readonly` / `hard_blocked`), ADR provenance (`basis`), the enforcing file (`enforcement`), and for hard-blocks the EXACT operator reason string (`OFFLINE_BLOCK_REASONS`, :70). `evaluateOfflineSurface` (:248) is the single gate: link up => online passthrough (bit-identical, ADR-0003 acc.4); link down => matrix mode; storage-honesty governs ENTRY — `substrateOk:false` blocks every `oplog` surface (`substrateDown` :80; WEB-9: no durable queue => no offline promise) and forces the loud `substrateAdvisory` (:83) onto read-only/local surfaces. Never a silent recreate: the probe reports, the gate speaks.
2. `src/components/register/offline-surface-gate.tsx` — the UI half: `useOfflineGate` (:31) binds `useOnlineStatus` + the storage probe (`outboxSubstrateOk`); `OfflineSurfaceGate` (:39) renders `data-testid="offline-gate-blocked"` (:55, role=alert, reason verbatim) for hard-blocks and `data-testid="offline-gate-banner"` (:89) above children for degraded/caveat states.
3. Mountings (blocking states ship; no dead buttons): session open `store-clock-in.tsx:134` + `:218`; session close `shift-close-modal.tsx:384` (body becomes the blocked state, `onClose` keeps dismiss); email receipt `email-receipt-button.tsx:101`; receipt reprint degraded advisory `receipt-view.tsx:64` (print path itself device-local).
4. Base-union gate repair: `offline-sync/route.ts:175-177` idempotency probe now carries the house marker `check-pool-org-filter: scoped-by-row-id-uuid` — `npm run check:all` was rc1 on the merged base at this site; rc0 across the union now.

## THE MATRIX

| # | Surface | Offline mode | Operator-visible contract | Enforced at |
|---|---------|--------------|---------------------------|-------------|
| 1 | Sale checkout | works — oplog | Queued `sale` op; ack-only-after-durable; replay re-prices from server | `outbox-reconciler.ts`; e2e-web9 legs 02-05 |
| 2 | No-sale | works — oplog | Queued `no_sale` op | `outbox-reconciler.ts` |
| 3 | Void of not-yet-replayed sale | works — oplog (local amend) | Queue entry amended before first send; server voids of replayed sales online-only | `offline-ops.ts`; ADR-0003 Returns/voids |
| 4 | Returns | works — oplog | Offline return desk on cached verbatim receipts; `return` op; restock/ledger at replay | `pos-terminal.tsx:499`; `offline-return-modal.tsx`; `offline-ops.ts:42` |
| 5 | Approvals consume | works — oplog | Pad consumes cached matrix; `approval_consume` burns symmetrically at replay; `approval_matrix_changed` dead-letters, never a silent stale threshold | `pos-terminal.tsx:660`; `offline-approval-pad.tsx`; `offline-ops.ts:82` |
| 6 | Manager override (PIN exception) | works — oplog | PIN captured offline, verified at REPLAY vs live credentials; matrix change => operator re-decides | same pad lane; ADR-0003 Offline approvals |
| 7 | Z close | works — oplog, DRAFT-only | `z_close_draft` durably queued, UI labeled Z DRAFT — NOT SUBMITTED; server Z the only close; variance blocks till reconciled | `z-draft-panel.tsx:4-18`; OFF-3 |
| 8 | Cart hold / autosave drafts | works — local | Device-local IDB drafts; recovery banner on remount; nothing to replay | `idb-store.ts` saveCartDraft; `cart-autosave.ts:31` |
| 9 | Customer display | works — local | Device-local BroadcastChannel mirror (validated R27-H7); no server dependency | `customer-display/page.tsx:17` |
| 10 | Prices on selling screen | degraded — read-only | OFF-4 freshness banner VISIBLE (`staleness-banner.tsx:90`); server re-prices at replay | `read-models.ts` classifyFreshness / gatePriceSensitiveResync:173 |
| 11 | Stock on selling screen | degraded — read-only | Same banner; races surface as `stock_exhausted` dead-letter rows, the online race made explicit | `read-models.ts`; route stock 409 branch |
| 12 | Receipt reprint | degraded — read-only | Own device reprints its OFF-2 ack-cache copy verbatim (`usePOSTerminal.ts:1269`, `outbox-reconciler.ts:215`); other registers' copies wait for the link; advisory `receipt-view.tsx:64` | `receipt-view.tsx`; `idb-store.ts` getCachedReceipt |
| 13 | Email receipt | hard-blocked | OFFLINE_BLOCK_REASONS.emailReceipt — server send; printed copy offered instead; sale already queued | `email-receipt-button.tsx:101` |
| 14 | Session open (clock-in) | hard-blocked | ...sessionOpen — server row; unlock waits for the link; nothing recorded yet | `store-clock-in.tsx:134,218` |
| 15 | Session close (shift close) | hard-blocked | ...sessionClose — server row; offline Z draft keeps counting; distinct from row 7 | `shift-close-modal.tsx:384` |
| 16 | Catalog/customer/price/admin edits | hard-blocked | ...backofficeEdits — register never authors master data (ADR-0003 What stays online-only) | `register/page.tsx` server actions |
| 17 | Dead-letter resolution | works — local, operator-gated | Resolution UI keyed on exact reason strings; NO auto-resolve in the reconciler | `op-log.ts` DEAD_LETTER_RESOLUTIONS; `outbox-panel.tsx` |

### Non-negotiables, enforced

- record-retry != charge-retry: restated in source at every replay lane — `offline-sync/route.ts:45,226,278,1402`, `sync-service.ts:84,139`, `outbox-reconciler.ts:147,151,164,238` — pinned by test; money never auto-retries, one attempt per drive.
- Dead-letter rows resolve by operator only: every DEAD_LETTER_REASONS key has operator resolution copy (pinned); no auto-resolve path exists.
- No local ledger of record: stated normatively in the matrix module (server stays the single writer); every row is queue/cache/projection, never a second book.
- IDB one-way versions: unchanged — probe asserts DB v4 + store census + byOpTypeIndex at open, reports never repairs (`storage-probe.tsx:9-27`); the gate consumes that verdict, never bumps schema.

## Failing-then-fixed receipts

- `off5/pre-green-unit.log` — red state: both new suites fail (Cannot find package .../offline-surface-gate; transform error) before implementation existed.
- Final unit: 1834/1834 rc0 across 130 files = base 1817 + exactly the 17 new OFF-5 tests (degradation-matrix 12, offline-surface-gate 5). Union reconciles with the card base count (`off5/unit-full.log`).
- `npm run check:all` rc0 (`off5/check-all.log`; rc1 on the base union at check:pool-org-filter — repaired, item 4).
- `next build` rc0 (`off5/next-build.log`).
- e2e web9: 12/12 legs PASS rc0 on this branch (`off5/e2e-web9.log`) — full ADR-0002 three-cut drill + storage-degraded refusal + money hygiene on the gated tree. First attempt 5/12 during a sibling-tenant build; clean rerun passed, zero code delta between runs.
- e2e off2: 2/5 on this branch == 2/5 on pristine base 381f5d06 (`off5/e2e-off2.log` vs `off5/e2e-off2-base-union.log`): legs 02-04 (offline-return-desk click-through) fail identically with every local change stashed — pre-existing union-interplay (atlas merge-drill sell-screen/return pair x RS-2 astryx theme), not an OFF-5 regression. Carried; candidate follow-up card.

## Test inventory (new)

- `src/__tests__/offline/degradation-matrix.test.ts` — matrix totality (exact surface set; mode/basis/enforcement per row; enforcement files exist), exact reason-string pins, gate truth table (online passthrough / hard-block verbatim / substrate-down blocks oplog + advisories reads), record-retry!=charge-retry source pins, dead-letter operator-resolution coverage, no-local-ledger pin, gate-mounting source pins.
- `src/__tests__/offline/offline-surface-gate.test.tsx` — render contract: online children untouched; hard-block panel (role=alert, exact reason, no half-render); oplog+substrate-ok children with mode carrier; substrate-down blocks oplog with the probe reason; degraded children UNDER the visible advisory banner.

## Residual risk

- e2e-off2 legs 02-04 carried failure (pre-existing; base==branch receipts). The offline return desk logic is covered by unit + route fixtures; the drift is runner/theme interplay post-union.
- navigator.storage.persisted() false remains the expected sandbox posture (banner-only, WEB-4 lesson 1); kiosk persistent-profile re-check stays an OFF-6 deploy-gate item.
- Blocked states key off the probe verdict; cold register offline-at-mount reports online until the first health ping — same first-paint contract as the existing offline status bar (no hydration split).
