# ADR-0003: Full-offline register operation (op-log + precondition replay)

- Status: Accepted — London go 2026-12-03 fires ADR-0002 §Revisit trigger ("full offline POS") by owner decision.
- Supersedes: the deferral clause and the "no offline approvals / voids / refunds / Z-close" rows of ADR-0002's degraded-mode matrix. ADR-0002's invariants (ack-after-durable, single-writer puts, versioned one-way schema, record-retry ≠ charge-retry, storage honesty probe) carry over unchanged and remain normative. ADR-0001 G8 ("approvals online-only") is amended: approvals MAY be taken offline under §Offline approvals below.
- Plan: `PHASE-PLAN-full-offline.md` (cards OFF-1..OFF-6). Baseline: `master` at dispatch pin; web register live at basicuniformpos.com `ea17ed2`+.

## Decision (one sentence)

**Full offline operation as a typed local op-log with precondition-carrying entries replayed through the existing idempotent server authority — no local SQL ledger, no second books-of-record, no merge protocol**: every mutation the register can offer offline becomes a queued op carrying intent + the exact inputs captured at entry time + replay-preconditions; the server (single writer, unchanged) re-validates every precondition at replay exactly as it already re-prices and re-checks sales, and unresolved conflicts land in the existing dead-letter path with operator-gated resolution.

## Why this shape (anselling ADR-0002's "why not full offline")

ADR-0002 rejected full offline because it re-creates WPF-lane durability problems "spread across N browsers with a merge protocol on top". This ADR accepts the go but refuses the predicted cost structure:

- **No local ledger of money state.** The browser never becomes a books-of-record. It holds: (a) the op-log (intent + inputs, IDB, one atomic put per op — ADR-0002 rule 4), and (b) read-model projections (catalog, customers, approval thresholds, day-so-far aggregates) that are display/cache only, version-stamped, and never authoritative.
- **No merge protocol. Conflicts are precondition failures, not merges.** Each op carries the state assumptions made offline (price seen, stock seen, approval threshold version, balance computed-from); replay re-derives truth from the server and either commits, or fails the op with a structured precondition-mismatch reason into dead-letter. The operator resolves from the slip/paper exactly per the existing drill discipline. Two registers that sold the last unit offline both replay; one commits, one gets `stock_exhausted` — the same outcome as today's online race, made explicit instead of silent.
- **No new runtime deps. IDB is the op-log store.** The "local SQLite/WASM ledger" ADR-0002 named as the trigger's shape is declined: our local reads are key/value-shaped (cart, queue, projections) and the sale path already proves IDB durability under the kill matrix. A queryable local SQL engine buys nothing the projections don't, at the cost of a WASM runtime in the kiosk image and a second schema to version.

## The model

### Op-log (extends the outbox, same stores, same rules)

- Op types at full-offline GA: `sale` (exists), `no_sale` (exists), `cart_void` (exists as note-class), **`return`, `approval_consume`, `z_close_draft`**, each with: `op_id` (uuid, minted once per attempt — existing rule), `op_type`, `payload` (exact inputs), `capted_at`, `preconditions` (the entity versions/stamps captured at entry), `status` (`pending | sent | acked | dead`), `attempts`.
- Schema evolution follows ADR-0002's lesson: versioned one-way at open, `onversionchange` handled, bump + migration check pinned in tests.
- **Ack-after-durable extends to every op type**: no UI success state for an offline return/approval/Z until the op is durably put. The operator-visible queue (outbox panel) shows ALL pending ops with type, amount-if-any, and age — one queue, one truth, no side channels.

### Offline approvals (ADR-0001 G8 amendment)

- Session start caches the approval matrix + threshold version (alongside the catalog snapshot, same probe discipline: version + freshness asserted at open, stale = visible banner, never silent).
- Offline approval consumes against the cached matrix and enqueues `approval_consume`; replay burns symmetrically via the existing route path (`:844-863` semantics) against the **server's** current matrix. If the matrix changed since capture (threshold raised, approval revoked), the op dead-letters with `approval_matrix_changed` — the operator re-decides with the link up. An offline approval NEVER silently applies a stale threshold.

### Returns / voids offline

- `return` ops reference the original sale's server id + the totals the server issued (from the register's sale cache / receipt re-print data — the verbatim-receipt discipline, web side). Restock and ledger effects are computed at replay from authority, never locally. Preconditions: original sale exists, not already fully returned (idempotency key covers the pair), return window per policy version captured at entry.
- Committed-sale `void` offline: allowed only for same-device, same-session, not-yet-replayed sales (the queue entry is amended/withdrawn before first send — a local edit, not a server void). Server-side voids of replayed sales stay online-only; the UI states this plainly.

### Z-close offline

- Offline Z is a **draft**, clearly labeled: computed from day-so-far projection = server-acked sales (cached at last sync) + pending op aggregates + variance vs drawer count as counted. The draft never closes the day server-side; on reconnect the operator reviews draft vs the server Z (which the existing WEB-10 tie-out query produces) and the server Z remains the only close. Mismatch > tolerance blocks the server close until reconciled — the slip/tender tie-out rule extended to op coverage (`pending ops + acked == Z lines`, both directions).

### Replay (the existing route, extended)

- `offline-sync/route.ts` remains the single replay authority; new op types add typed branches with the same shape: re-validate everything from server state, dedupe by idempotency key, symmetric burns, structured non-retryable reasons (extends `:1318-1322`). `sync-service` retry/backoff/dead-letter semantics unchanged; the record/charge distinction is restated in code comments at each new branch (money movement still never auto-retries — refunds replay as records; the terminal rule is untouched).

## What stays online-only (bounded, stated)

- Catalog/customer/product edits, price changes, user/role admin, org settings, report configuration. Read models refresh on sync; stale-data sale risk stays bounded by server re-price exactly as ADR-0002 §matrix promised.

## Acceptance skeleton (normative for the phase plan)

1. Kill/cut matrix extends to every new op type: mid-entry / pre-ack / post-ack, census-asserted, on real kiosk hardware (ADR-0002 rule 3 wording, expanded).
2. Every new UI success state maps 1:1 to durable-put; no state between exists in code (review rule + a render-state test).
3. Precondition-failure paths have fixture tests producing dead-letter entries with the exact reason strings; operator resolution is UI-reachable from the dead-letter row.
4. Online behavior bit-identical when link is up: the op-log is bypassable (direct server action path preserved) — proven by the existing e2e suite green unchanged.
5. Storage-honesty probe covers new object stores at session open (rule 1 extended); kiosk persistent-profile check re-run in the deploy package (OFF-6).

## Verdict phrase for the gate record

Full offline via typed op-log + precondition replay on the existing authority; no local ledger, no merge protocol, no new runtime deps; ADR-0002's durability invariants normative throughout; server stays the single writer and the only books-of-record.
