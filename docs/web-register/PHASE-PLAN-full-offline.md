# PHASE-PLAN: Full-offline register (cards OFF-1..OFF-6)

Contract ADR: `ADR-0003-full-offline-register.md` (normative invariants; this plan operationalizes it). House rules: worker cards branch from the pinned master, land evidence under `docs/evidence/`, commit per logical unit, no push — Atlas gates and merges (Path D-local web variant: re-verify, ff-only/cherry-pick per skill, then push once per landed phase set; push = CI deploy to the live register).

Baseline pin at plan creation: master `380e36e` (plus the direction-docs commit that carries this file — cards cite the pin Atlas gives them at dispatch).

---

## OFF-1 — Op-log substrate: typed ops beyond the sale (S/M)

Scope: generalize the outbox entry to the typed-op shape (ADR-0003 §Op-log): `return`, `approval_consume`, `z_close_draft` op types added beside `sale`/`no_sale`; IDB store version bump with one-way migration + `onversionchange` test; precondition capture helpers (entity stamps at enqueue); queue UI (outbox panel) renders all types with type/amount/age; sync-service dispatch table extended with typed branches stubbed to the existing route contract. NO new server behavior yet beyond route acknowledgment of unknown-type rejection into dead-letter with structured reason.

Acceptance: store vN+1 migration test red-before-green; round-trip put/replay-serialize for each type; outbox panel shows mixed-type queue; online e2e suite green unchanged (bypass path intact per ADR-0003 acceptance 4).

Verify: `npm run typecheck && npm run lint && npm run test -- outbox idb sync` + full unit suite; adversarial corpus re-anchor ONLY if a touched shape breaks an oracle (re-anchor rule per skill, never loosen).

Evidence: `docs/evidence/off1-op-log.md` — schema diff, migration proof, census of stores pre/post, suite receipts.

## OFF-2 — Offline returns + approvals (M; blocked by OFF-1)

Scope: returns UI on the op-log (sale picker from cached receipts; verbatim-total rule; restock computed at replay) + offline approval Pad against cached matrix with `approval_consume` ops + symmetric burn extension in `offline-sync/route.ts` + `approval_matrix_changed` / `stock_exhausted` / `return_window` precondition-failure reasons → dead-letter rows with operator resolution UI (ADR-0003 §Offline approvals, §Returns).

Acceptance: fixture tests for each dead-letter reason (exact strings); approval burn symmetric offline→replay asserted; double-return of the same sale dedupes by key; G8 amendment reflected in the register's offline help text.

Verify: unit + integration (`web9-offline-parity` extended to returns/approvals), adversarial approval tests re-run green, full suite.

Evidence: `docs/evidence/off2-returns-approvals.md` incl. route diff walk (line-cited) and dead-letter UI screenshot pair (playwright).

## OFF-3 — Offline Z draft + EOD tie-out extension (M; blocked by OFF-1, parallel with OFF-2)

Scope: day-so-far projection (acked cache + pending aggregates) + Z draft UI labeled DRAFT (never server-closes); server Z reconciliation view on reconnect: `acked + pending == Z lines` both directions, variance > tolerance blocks server close with the blocking rows listed (WEB-10 semantics extended per ADR-0003 §Z-close).

Acceptance: projection arithmetic property tests (pending+acked identity under injected op orders); blocking variance path e2e; draft survives kill/cut at pre-ack window (census).

Verify: unit + the WEB-10 report suite extended; full suite.

Evidence: `docs/evidence/off3-z-draft.md`.

## OFF-4 — Read-model freshness + staleness UX (S; parallel, no deps)

Scope: catalog/customer/customer-display projections carry captured-at + source version; session-open probe extended to all projection stores (ADR-0002 rule 1); staleness banner thresholds + forced-resync gate for price-sensitive flow config; kiosk persistent-profile check documented result.

Acceptance: probe failure → visible degraded banner (render test); stale > threshold blocks nothing but states the risk in operator language; no online-path change.

Verify: unit + render tests; full suite.

Evidence: `docs/evidence/off4-projections.md`.

## OFF-5 — Full kill/cut + offline-day E2E matrix (M; blocked by OFF-2, OFF-3)

Scope: the ADR-0002 three-window matrix executed for every op type on real kiosk hardware (VM per house flags `-smp4`, taskset 5-9 if guest needed), census-asserted per the powerloss-drill discipline; an "offline day" scenario: sell/return/approve/no-sale offline → link restores → replay → Z tie-out clean, plus one injected precondition conflict resolved from dead-letter.

Acceptance: zero lost acked ops across the matrix; every census matches; the offline-day script runs green end-to-end once and its transcript is the receipt.

Verify: scripted matrix runner + artifacts under `docs/evidence/off5-matrix/`.

## OFF-6 — Deploy readiness + go package (S; blocked by OFF-5)

Scope: mirror the `ea17ed2` readiness package for the offline build: workerd/OpenNext bundle gate, prod backup discipline, staged rollout note (feature flags if any), rollback = prior deploy + IDB forward-compat statement (old register version reading a vN+1 store: degrade loudly per rule 1, never recreate), kiosk image re-check, London go/no-go summary.

Acceptance: `npx opennextjs-cloudflare build` green with route manifest proof; readiness doc complete; no deploy without London go (Atlas pushes on approval per lane rule).

---

Dispatch order: OFF-1 → {OFF-2 ∥ OFF-3 ∥ OFF-4} → OFF-5 → OFF-6. Atlas gates each at completion; successor cards cite the gate receipt.
