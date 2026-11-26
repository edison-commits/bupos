# ADR-0002: Offline / outage operation for the web register (BUPOS phase-1 gate)

- Status: Proposed — phase-1 gate deliverable, decided here so register code has a contract to build against.
- Date: 2026-11-26. Card: t_d7449bf9. Sibling: `ADR-0001-security-parity-gap-analysis.md` (approval/audit parity); plan: `PHASE-PLAN-web-register-trial.md` (card WEB-9 implements this ADR).
- Baselines as in ADR-0001: web `master` `c36ec559`; bupos-clean `main` `22f40e94`. Durability evidence: `docs/evidence/powerloss-drill.md` (t_adf44393) and `docs/evidence/feat-wal-pragmas.md` (t_4a44757f) on bupos-clean; card-drill runbook `docs/runbooks/CARD-RECONCILIATION-DRILL.md`.

## Decision (one sentence)

**Online-first with a durable local outbox and idempotent server-side commit — not a full offline POS**: the register always sells from the live catalog and commits through the server action when reachable, persists the sale to IndexedDB *before* the UI acknowledges when the link or commit fails, and replays FIFO under per-entry idempotency keys the server deduplicates on the existing `transactions (organization_id, idempotency_key)` unique path — accepting that during an outage only cash (plus slip-annotated card tenders via the drill's terminal-first flow) can be taken and no approval-gated mutation is offered, in exchange for zero double-charge risk, no second books-of-record to reconcile, and no offline sync engine to maintain.

Tradeoffs, stated plainly:

- Accepted: degraded (not full) offline function — no offline approvals/voids/refunds/payouts, no offline catalog edits, card only with a physical slip (the terminal is standalone and keeps its own record; the slip remains the reconciliation key exactly as today).
- Accepted: sales taken offline land in the books minutes-to-hours late; until replay acks them they exist only in that browser's IndexedDB (device-bound, operator-visible in the queue UI).
- Bought: no merge/conflict surface (one writer, the server, with client keys only), no offline-first data layer, no second truth to repair after a crash — the failure modes the 0.6.x lane spent a drill matrix and a WAL hardening card taming stay solved *once*, server-side.
- Revisit trigger (full offline POS): extended multi-day WAN loss becomes routine, or a second store runs web-registers where a day-long outage would strand the till; then a local SQLite/WASM ledger with a real sync protocol is a new ADR, not an extension of this one.

## Why not full offline POS (the rejected alternative, briefly)

A full offline POS (local ledger, eventual sync) re-creates every problem the WPF lane already had to drill for — power-cut durability, hot-journal recovery, once-only correction guards — now spread across N browsers with a merge protocol on top. The web stack already ships the expensive half: idempotent commit (`checkout-action.ts:657-688`), a server-side replay that re-validates price/stock/approval/promo from authority (`offline-sync/route.ts` throughout), and durable client queues (`idb-store.ts`). Until the constraint changes, the marginal win of full offline does not pay for a second books-of-record.

## The model

### Online path (the default, unchanged)

Sell → `checkoutAction` (server) with the per-cart idempotency key (`checkout-action.ts:35-42`) → `ON CONFLICT` insert (`:657-667`) → ack → receipt. The UI success state means: committed, durable, visible in the books. No change.

### Outage path (link down, or the commit server action fails)

1. The cart was never at risk: drafts autosave to the `cartDrafts` store keyed per cart (`idb-store.ts:102-103`; restore guard `usePOSTerminal.ts:11` `isRestorableCartDraft`).
2. The cashier completes payment as normal — cash counted, or card charged on the standalone terminal **with the slip captured first** (runbook §2 discipline, unchanged offline).
3. Commit fails / no link → the exact attempt is enqueued: `queueOfflineAndBuildReceipt` writes one `pendingTransactions` entry (cart + tender lines + client id) in a single object-store put — atomic, all-or-nothing (`idb-store.ts:139-145`; entry minted once per attempt at `usePOSTerminal.ts:26-39`) — and only then does the UI show the receipt-marked-queued state. **Ack-after-durable-write is the invariant**: no sale is ever acknowledged as done in any sense until it is either server-committed or durably in the queue.
4. The queue entry carries `terminal_ref` metadata for card tenders (slip reference) so the replayed tender row reconciles against the slip by construction (see Reconciliation).
5. Offline, the cashier keeps selling (each sale = one more queue entry). No-sale events, cart voids, and shift-local notes queue alongside; approval-gated mutations and Z-close do not happen offline (ADR-0001 G8 policy).

### Reconciliation on reconnect (the drill's semantics, mechanized)

- Sync triggers: `online` event and a manual "sync now" (register UI), never a timer storm; entries replay in insertion order per register session (`sync-service.ts:35+` loop).
- The server replay is the already-built `offline-sync` route: it re-resolves the cookie-backed session (`:100-101`), recomputes tax/modifiers/totals from authority — the client's numbers are display-only (`:292`, `:622`) — re-checks org/stock/customer/promo state (`:796-800`, `:1010`, `:1188-1302`), re-validates and symmetrically burns/un-burns approvals (`:844-863`, `:194-197`), and deduplicates by idempotency key so a retried replay can never double-insert.
- Drill mapping (runbook §5 tree → web):
  - Branch A (cart + tender still on screen == queue entry pending): fix the cause, sync; exactly one commit by key. The "Ctrl+Enter ONCE" rule becomes mechanical — the queue retries the *record*, never the *charge*.
  - Branch B/C (app died / unsure): on boot the register restores the cart draft and lists pending entries with amounts and slip refs; the operator matches against the paper slip exactly as §4 — the slip's amount is the truth for the tender; the entry is editable-before-send, send is operator-gated on mismatch.
  - Branch D (amounts disagree / entry keeps failing): the entry goes to dead-letter with a stated reason after `MAX_RETRY_ATTEMPTS` (`sync-service.ts:7-9`, `:28-33`; route emits non-retryable reasons `:1318-1322`); the operator resolves from the slip and the queue UI — the sale is finished on paper, entered once healthy; **no automatic re-charge exists anywhere in the chain**.
- The record-retry/charge-retry distinction is normative: `sync-service` may retry an insert ten times with backoff because a record insert is idempotent and moves no money (`053`-hardened cleanup; `008:1-3` intent); the *terminal* keeps the WPF rule — a second card charge only when no slip exists (runbook §5 guard line). The web never auto-retries a charge; there is nothing to retry — the charge happened at the terminal, offline, before the queue existed.
- End-of-day tie-out (runbook §6) becomes a query, not a squint: credit-slip refs captured in tender `metadata` vs credit tender rows for the day must count equal, both directions, on the Z report (built in WEB-10; the report treats a slip-less tender or tender-less slip as a close blocker, mirroring "a tender without a slip must not exist").

### Degraded-mode matrix (what offline operation IS, phase 1)

| Function offline | Available? | Notes |
| --- | --- | --- |
| Ring cart, edit quantities, cart-void | yes | local; autosaved drafts survive kill/crash (`idb-store.ts:102-103`) |
| Cash sale complete → queued commit | yes | ack only after durable enqueue; replayed FIFO with dedupe |
| Card sale with captured slip → queued commit | yes | slip FIRST (runbook §2); `terminal_ref` on the entry; reconciliation per above |
| Look up products/prices | yes | catalog cached to IDB at session start (`usePOSTerminal.ts:349`); server re-prices at replay anyway |
| No-sale drawer event | queued | ledger row created at replay (G3 table), event time preserved from the entry |
| Manager approval Pad / threshold approvals | no — online only (ADR-0001 G8) | a cash sale needing approval waits for the link; overrides never apply offline |
| Committed-sale void / refund / return / payout / Z-close | no — online only | server-side by definition (ADR-0001 §5); queues hold only sale facts |
| New/changed prices, items, customers | no | last-synced catalog; stale price risk bounded by server re-price at replay |

Nothing double-charges, by construction: the terminal is touched once per slip (operator drill rule, unchanged), records dedupe on `(organization_id, idempotency_key)` at the DB (`checkout-action.ts:667`), replay burns approvals symmetrically, and the only "retry" loops in the system retry idempotent record inserts — never money movement.

### Power-cut vs link-cut — the two failure classes, kept separate

- Link cut (server unreachable, device alive): the queue path above; recovery is automatic on `online`.
- Power cut (device dies mid-anything): on next boot the register reopens its queue and drafts from IndexedDB — the analog of the WPF store surviving `kill -9` via journal replay. Boot-time integrity gate: version-check + count the object stores, and on a corrupted/unopenable DB fail LOUD with an operator notice and a re-sync path — never silently recreate (lesson 1 below). Whatever was acked before the cut is in the books (server) or durable in the queue (IDB); the loss boundary is the current keystroke, nothing acked.

## What carries over from the 0.6.x WAL / power-cut lessons

The WPF lane's durability posture (`feat-wal-pragmas.md`, `powerloss-drill.md`) translates to five standing rules for the PWA:

1. **A silently degraded store is an open failure, not a quiet downgrade** (the WAL readback-assertion lesson, `feat-wal-pragmas.md` "a store that silently lost WAL is an open failure"): the register asserts its persistence at session open — object stores present, versions as expected, `navigator.storage.persist()` status and quota estimate recorded; any mismatch is an operator-visible degraded-mode banner, never a background recreate.
2. **Ack only after durable** (drill round-3: the acked-then-cut sale survived with drawer math intact): the UI's committed/queued states map 1:1 to server-ack / durable-put; nothing between is ever shown as done.
3. **The three cut windows stay the test matrix** (mid-tender / pre-commit / post-ack-pre-print, `powerloss-drill.md` guest matrix): for the web they are cart-keystroke (draft put), pre-ack (queue put), post-ack (nothing to lose) — WEB-9's acceptance is a scripted kill/cut matrix over exactly those three windows on real hardware, asserted by entry census the way the drill's 118 checks did.
4. **Single-writer atomic boundaries** (the sidecar/`-shm` hygiene + hot-wal replay checks): one object-store put per state transition (`idb-store.ts:102-103`, `:139-145` — already true, keep it a review rule), no multi-store money state, no localStorage twins of queue data.
5. **Local-disk constraint → storage honesty** (`feat-wal-pragmas.md` "WAL requires the store on a local disk"): the browser analog is quota/eviction — private-mode and evicted-storage setups are flagged at session open (rule 1's probe) and kiosk images must run a persistent profile; the deployment check lands in WEB-4's kiosk config, not in code hope.

Plus the meta-lesson the lane already paid for: schema evolution of the queue is versioned and one-way at open (`onversionchange` handled, `idb-store.ts:75-81`) — the `user_version` race never gets a web sequel.

## Residual risks (accepted, watched)

- Device loss with unacked queue entries (theft, disk wipe): sales exist only in that browser → the Z's slip/tender tie-out and the queue-aging indicator make the gap visible the same day; operator re-enters from paper in the drift window. Bounded by same-day sync discipline, same as the WPF slip window.
- Clock skew on queued entries (offline device clock): replay preserves event time from the entry but server `created_at` is authoritative for reporting; the Z ties on business date — acceptable, noted for WEB-10's report semantics.
- Browser storage eviction under quota pressure: mitigated by rule 1's probe + kiosk persistent profile; worst case degrades to the paper drift path above, never to a double charge.

## Verdict phrase for the gate record

Online-first with durable local outbox + idempotent server commit; full offline POS explicitly deferred with a named revisit trigger; the drill's slip discipline, once-only correction, and EOD tie-out carry over as mechanism, not paperwork.
