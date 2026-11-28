# ADR-0001: Web register security parity — gap analysis (BUPOS phase-1 gate)

- Status: Proposed — phase-1 gate deliverable; register code on web stays blocked until the Atlas review of this ADR set closes the gate (per `docs/design/ASTRYX-DECISION.md` on bupos-clean, "Next gate before ANY register code on web").
- Date: 2026-11-26. Card: t_d7449bf9. Evidence receipt: `docs/evidence/t_d7449bf9.md` (same branch).
- Web baseline: repo `/srv/hermes/repos/bupos`, branch `master` at `c36ec559` (this ADR branch `docs/web-register` forks exactly there). Every web `file:line` below is read at that tree.
- WPF baseline: repo `/srv/ai/w4/bupos-clean`, branch `main` at `22f40e94`. Every WPF `file:line` below is read at that tree. The two rule receipts are `9cce6ca` (approval gates, t_a6b9d1ae) and `c6e50e1` (void/cash-events, t_a3caa670), both merged into that main.
- Drift note: `master..autonomy/bupos-test-harness-20260707` (=+37 commits, head `7051afd`) touches 42 files under `code/`. None of the files cited here is among them except `src/components/register/receipt-view.tsx` and `src/app/admin/{audit,shift-close,cash-drawer}/page.tsx`, which this ADR cites only by existence, never by line. Re-anchor line citations at implementation time if the base moves.

## 1. The WPF rules of record (what "parity" means)

The WPF register enforces money rules in the store layer, below the UI. Parity for the web register means: for every rule below, an equally non-bypassable web mechanism exists — server-side, not merely in React state.

| # | Rule (WPF behavior) | WPF anchor (bupos-clean `main` `22f40e94`) |
| --- | --- | --- |
| R1 | Action-level approval gate over five money mutations: committed-sale void, pay-in, pay-out, drop, and any discount over the policy threshold (default 10% = 1000 bps, manager-settable 0–100%). | `src/BuposClean.Pos/ViewModels/ApprovalGuard.cs:74` (default 1000 bps), `:70-72` (policy keys); gate surface `ApprovalGuard.cs:10` (ApprovalAction enum); role gate `src/BuposClean.Domain/Users/Access.cs:76-79` |
| R2 | Two approval paths: the signed-in manager/admin applies inline (`path=session`), or the cashier summons the approval pad and a manager PIN proves it (`path=pin`) — the cashier's own session and identity never change either way. | Receipt `docs/evidence/feat-approval-gates.md` (9cce6ca), "Surfaces" + acceptance map; request/resume shape `ApprovalGuard.cs:46` (`ApprovalRequest`), pad VM `ApprovalPadViewModel` |
| R3 | The pad locks per-approver after N misses for S seconds (defaults 5 / 60 s, policy-settable 1–99 / 10–86400); plaintext PINs never stored (PBKDF2 via `UserRepository.Authenticate`). | `ApprovalGuard.cs:75-76` (defaults), `:99-101` (clamped reads), `:79` (min lock seconds) |
| R4 | Every approval writes exactly one row into `audit_events` — append-only by trigger since schema v1, carrying actor, action, amount (minor), reason, timestamp. | `src/BuposClean.Persistence/SchemaV1.cs:100-110` (table + `audit_events_no_update`/`_no_delete` triggers), `src/BuposClean.Persistence/AuditLog.cs:87` (the single append), `src/BuposClean.Persistence/SchemaV5.cs:34` (actor FK) |
| R5 | Committed-sale void is a manager correction, whole-sale, inside one transaction; the once-guard lives in the store: `sale_voids.sale_id` UNIQUE — a sale voids once, ever. The `sales` row itself is never mutated. | `src/BuposClean.Persistence/SchemaV14.cs:27-37` (UNIQUE at `:29`); `src/BuposClean.Persistence/Sales.cs:561` (VoidSale tx entry), `:577` ("a sale voids once"), `:623` (INSERT inside the tx) |
| R6 | Void consequences unwind atomically: loyalty redemption returned / earn revoked (never below zero), gift-card redemptions restored card-for-card, stock credited 1:1 through the ledger (reason `return`), drawer cash excluded on BOTH sides (tender in and change out) for voided sales, card tender sets `card_refund_pending` (store flags the debt, only the terminal proves the refund), the void slip freezes the stored receipt body (reprint is byte-identical), voids are same-shift only and refused after the Z closes, and a return refuses a voided sale (and vice versa) — a sale is corrected once, by return or by void; every step lands `sale.voided` in the audit trail. | `Sales.cs:212-218` (contract), `:397-402` (return-refuses-void), `:556` + `:593` (same-shift enforcement), `:623` (card_refund_pending + receipt_body columns), `:689` (audit row); `Sales.cs:87` + receipt `feat-void-cash-events.md` store-invariants 33–57 (void-scoped totals, drawer math) |
| R7 | The drawer ledger: `cash_movements` (pay-in / pay-out / drop; amount > 0; reason mandatory; actor on the row, audit event `cash.movement`) and `no_sale_opens` (drawer opened, no money moved, audited `shift.no_sale`); X/Z carry `VOIDS n $…` and `NO SALE n` from store totals, never recomputed UI-side. | `src/BuposClean.Persistence/SchemaV6.cs:15` (kinds) `:45` (table); `src/BuposClean.Persistence/Shifts.cs:128-131` (validation), `:142-148` (insert + audit), `:318-329` (RecordNoSale + audit), `:180` (close writes expected/counted/variance) |
| R8 | Card-tender reconciliation discipline: the terminal slip is the reconciliation key (`TIME TERMINAL-REF LAST-4 AMOUNT [auth]`), captured BEFORE any further BUPOS touch; one slip = one charge; on a failed commit the tree in §5 of the runbook allows at most ONE re-commit and forbids the reflex re-charge ("a second terminal charge is allowed only when no slip exists for this sale"); end-of-day tie-out: credit-slip count == credit-tender count, no tender without a slip. | `docs/runbooks/CARD-RECONCILIATION-DRILL.md` §§2, 5, 6 + Appendix B code anchors (main `aa9d429` provenance, receipt t_5490d2ca) |

Roles under these rules (WPF): `UserRole { Admin=0, Manager=1, … }` (`Access.cs:8-9`); `UserFeature.VoidSales` and `UserFeature.AuditTrail` are manager/admin features (`Access.cs:76-83`); cashiers sell, return and read own sales (`Access.cs:39-40`).

## 2. Web current state (master `c36ec559`) — what already exists

The web app is not greenfield: the register domain, its money invariants, and a large part of the approval machinery already exist server-side.

Identity, roles, sessions:

- Five roles pinned in schema: `owner, manager, cashier, inventory_clerk, support` (`supabase/migrations/001_initial_schema.sql:47`). Sessions carry a scope CHECK `('admin','register')` (`001:380`); PIN credentials hash-only in `auth_credentials` (`001:363-372`); register login creates the scoped session via `register_login_create_session` (`supabase/migrations/040_auth_and_register_rpcs.sql:117`); PIN lockout hardening in `supabase/migrations/036_auth_credentials_pin_lockout.sql`.
- The permission matrix is code, not convention: `src/lib/domain/permissions.ts:4-12` defines the six `approval.*` keys; owner `:14-27` and manager `:28-41` carry them plus `audit.view` / `reports.export`; cashier is exactly `register.open` + `register.pin_login` (`:42-45`); inventory_clerk / support have **no** `register.open` (`:46-54`) — they cannot open a register at all. `hasPermission` (`:66-72`) is the single check.
- Server actions re-verify per call: `requireRegisterPermission` / `requireAdminPermission` (`src/lib/authz.ts:27`, `:16`) resolve the cookie-backed session and assert the permission server-side; admin mutation actions use it (`src/app/admin/{actions,stockshake…}.ts` — `src/app/admin/actions.ts`, `stocktake-actions.ts`, `store-credit-actions.ts`, `gift-card-actions.ts`, `transfer-actions.ts`, `behavior-actions.ts`, `layaway-actions.ts`). `middleware.ts` contributes CSP/nonce hardening (`middleware.ts:14-30`), not authorization — authorization lives in the actions and RLS, which is the correct layering for parity.

Approval gate (the direct analogue of R1–R3) — `src/app/register/approval-action.ts`:

- Eight approvable action types including `transaction_void`, `cash_payout`, `discount_threshold`, `price_override`, `store_credit` (`:14-31`, map `:42-51`).
- PIN verify is server-side PBKDF2 against stored hashes (`pgFindCredentialByPin`, `:161-183`; JSON path `:184-196`); the approver's permission is checked server-side (`:210-213`); self-approval is blocked unless owner (`:216-218`).
- Thresholds are re-derived SERVER-side, never trusted from the client (`:220-232`), and the approval binds the approved amount into the row (R38-A-F2, `:248-261`) so a $55 approval cannot unlock a $5,000 discount at checkout — the web is here *stricter* than WPF, which binds no amount.
 Brute-force defense is three-layered (memory bucket `:116-121`, KV per-cashier + org-aggregate `:123-139`, DB bucket `:140-149`) — different mechanism than WPF's per-approver lockout, same goal (see G4).
- The approval lands as a `register_session_exceptions` row (`status='pending'`, 10-minute expiry, `:237-267`) and the audit row `manager_override` is written INSIDE the same transaction (R49, `:269-292`) — the exact "exactly one audit row per approval, atomically with the grant" property of R4.
- Consumption is a terminal state: checkout burns pending exceptions to `status='consumed'` inside its transaction with a uniqueness-guarded UPDATE and redirects on double-consume (`src/app/register/checkout-action.ts:931-965`); the offline path re-burns symmetrically and un-burns on rollback so a failed commit never eats an approval (`src/app/api/offline-sync/route.ts:194-197`, `:844-863`). The CHECK evolution is pinned in `supabase/migrations/030_register_session_exceptions_allow_consumed.sql:1-10`.

Sale commit (the object most rules act on) — `src/app/register/checkout-action.ts`:

- Idempotent by construction: every commit carries an idempotency key (client-supplied or `cart:<org>:<cartId>`, `:28-42`) and inserts with `ON CONFLICT (organization_id, idempotency_key)` (`:657-667`), then reads back the winner (`:684-688`). Column provenance: `supabase/migrations/014_tax_exempt.sql:43`, re-asserted `024_round8_schema_and_rls_with_check.sql:29`.
- Concurrency is serialized where money is decided: register-session row lock `FOR UPDATE` (`:178`), shift/exception locks `FOR UPDATE SKIP LOCKED` (`:282-297`).
- Money invariants are DB-enforced, not UI-enforced: tender sum vs `grand_total` constraint trigger, completed-only, positive-sum, 0.01 tolerance, deferred to commit (`supabase/migrations/058_r28_m7_check_tender_sum.sql:56`, `:69`, `:82`); non-negative totals (`015_transaction_integrity.sql`); one open shift per employee / location / register session (`043_shifts_one_open_per_employee.sql:21-25`, `045_shifts_unique_per_register_session.sql:22`).
- Inventory decrements write `inventory_adjustments` rows (`reason='sale'`, resulting_on_hand snapshotted, `:837-851`) — the auditability R6 wants already exists for the sale path.
- Completion writes the `transaction_completed` audit event in-tx (`:726-735`, completion audit `:974-982`).

Isolation: RLS is enabled and FORCED on every money table — `transactions`, `audit_events`, `transaction_tenders`, `transaction_events`, `transaction_exceptions`, `pay_in_outs`, `register_sessions`, `shifts`, `register_session_exceptions` (`supabase/migrations/012_force_rls.sql:16-44`), org-isolation policies in `009_rls_policies.sql:63-71`, WITH CHECK added in `024`.

Offline substrates (consumed by ADR-0002): cart-draft + pending-transaction object stores with single-put atomicity (`src/lib/offline/idb-store.ts:102-103`, `:139-145`), backoff/retry/dead-letter sync (`src/lib/offline/sync-service.ts:7-16`, `:28-33`), and a server-side replay that re-validates pricing, ownership, stock, approvals and promo usage from authority (`src/app/api/offline-sync/route.ts:100-101`, `:292`, `:622`, `:796-800`, `:1010`, `:1188-1302`).

Audit surfaces: `audit_events` (org-wide, `001:327-337`, actor FK ON DELETE SET NULL per `039_audit_fk_set_null.sql:34-41`) + `transaction_events` (per-transaction lifecycle, `001:300-310`) + the /admin/audit desk (owner/manager per `RBAC_AND_AUDIT_IMPLEMENTATION.md:31,175-176`). Client-invoked lifecycle events (`src/app/register/event-action.ts:9-24`) are ownership-checked (`:74-90`) but cart-phase kinds are discarded on PG (`:48-52`) — see N1.

## 3. Gap register

Severity: HIGH = blocks register trial; MED = must land before live books; LOW = policy decision or back-office comfort. "Probe" = the exact command that settles a needs-discovery item.

### G1 — HIGH · Append-only audit is not enforced on web (R4 parity)

WPF: UPDATE/DELETE on `audit_events` raise aborts (`SchemaV1.cs:107-110`).
Web: the only `audit_events` policy is org-isolation `USING` (`009_rls_policies.sql:68-71`) — effectively ALL with no separate update/delete discipline; any session that can write the org can also rewrite its history. `012_force_rls.sql:17` forces RLS but force ≠ append-only.

Remediation (schema shape, migration + test):

```sql
-- replace the catch-all with explicit verbs (RLS default-dens the rest)
DROP POLICY IF EXISTS org_isolation ON audit_events;
CREATE POLICY audit_select ON audit_events FOR SELECT
  USING (organization_id = current_setting('app.current_org_id', true)::uuid);
CREATE POLICY audit_insert ON audit_events FOR INSERT
  WITH CHECK (organization_id = current_setting('app.current_org_id', true)::uuid);
-- no UPDATE/DELETE policy => app roles cannot mutate history;
-- belt-and-braces for service-role/maintenance paths:
CREATE FUNCTION audit_events_no_update_fn() RETURNS trigger
  AS 'BEGIN RAISE EXCEPTION ''audit_events is append-only''; END'
  LANGUAGE plpgsql;
CREATE TRIGGER audit_events_no_update BEFORE UPDATE OR DELETE ON audit_events
  FOR EACH ROW EXECUTE FUNCTION audit_events_no_update_fn();
```

Verify: red-before-green check that a client-context UPDATE/DELETE fails and INSERT/SELECT succeeds; repeat for `transaction_events` (same shape, `001:300-310`) — WPF's trail is append-only, its per-sale lens too.

### G2 — HIGH · No committed-sale void exists on web (R5/R6 parity)

The column and the event kind exist; the mutation does not. `transactions.status` admits `'voided'` (`001_initial_schema.sql:272`) and `transaction_voided` is a modeled event (`src/app/register/event-action.ts:24`), but no code path sets it: the returns pipeline explicitly reserves it ("any future code path flips status to 'voided'…" — `src/app/api/returns/process/route.ts:200`), and the register surface only voids the CART pre-commit (`cart_voided`, `src/components/register/usePOSTerminal.ts:742`). A committed mistake today is corrected by refund/return only, with no once-guard and no manager gate on the sale itself.

Remediation (server-action + schema shape; the web translation of R5/R6):

- `sale_voids` analogue: partial unique index `CREATE UNIQUE INDEX … ON transactions(organization_id) WHERE status = 'voided'` is wrong (many voided sales) — instead a dedicated `transaction_voids` table (`transaction_id UNIQUE`, `reason`, `shift_id`, `card_refund_pending`, `receipt_body` frozen at void time, `voided_by`, `occurred_at`) mirroring `SchemaV14.cs:27-37`; the sale row's money columns stay untouched, status flips once inside the same tx.
- Manager gate: new server action wrapped in `requireRegisterPermission("register.open")` + `approval-action` type `transaction_void` (already in the map, `approval-action.ts:45`) with the web convention that the *approver* may be the acting manager (owner excepted rule already at `:216-218`).
- Same-shift-only: refuse when `shifts.status <> 'open'` for the sale's shift (locks per `043`/`045` uniqueness; compare `Sales.cs:556,593`).
- Unwind, all inside the one tx: stock credit via `inventory_adjustments` reason `return` (row shape already exists, `checkout-action.ts:845-851`), loyalty/gift-card/store-credit restores via the existing ledger tables (`store_credit_ledger`, `gift_card_transactions` — the patterns to mirror are in `checkout-action.ts:1039-1089`), tender side untouched, and drawer math scopes voided sales by exclusion in the shift-close/report queries exactly as `Sales.cs:87` does for WPF (touch points: `src/app/api/shift-report/route.ts:109`, shift-close expected-cash formula in `src/app/api/shift-close/route.ts` — probe P3).
- `card_refund_pending`: column on `transaction_voids` + report fact; terminal clearing stays a payment-lane concern, same split as WPF (receipt `feat-void-cash-events.md`, "Known tails").
- X/Z lines `VOIDS n $…` from the store totals, never client arithmetic.
- Once-rule across corrections: a return refuses a voided sale and vice versa (mirror `Sales.cs:397-402`); interplay with the refund status model is probe P2.

### G3 — MED · Drawer ledger incomplete: no-sale missing, no drop kind (R7 parity)

Web `pay_in_outs` carries exactly `('pay_in','pay_out')` (`001_initial_schema.sql:346-356`) — WPF's third movement, the drawer drop (`SchemaV6.cs:15`), has no home, and there is no no-sale record at all (repo-wide `no_sale|noSale|no-sale` over `src` + `supabase/migrations` returns only the WPF-unrelated event kinds; probe P1 records the empty result). Pay-in/out writer exists (`src/app/api/cash-drawer/route.ts`, also referenced by `shift-close`/`shift-report`) but its authorization surface is unverified here (G7) and neither X nor Z prints `NO SALE n` / a drop line.

Remediation: either widen the `direction` CHECK to `('pay_in','pay_out','drop')` (one migration, backfill nothing) or keep drop-as-payout by written convention — decide in WEB-8, default widen; add `no_sale_opens`-equivalent (`shift_no_sales` table or `pay_in_outs` kind — prefer a dedicated table, amount-less by construction like `SchemaV14.cs:39-45`); both audited in-tx; Z/X report lines read from SQL totals.

### G4 — LOW · Lockout semantics differ (R3 parity), deliberate-or-not must be recorded

WPF locks the *approver* after N misses with a seconds countdown (`ApprovalGuard.cs:75-76,99-101`). Web rate-limits the *requesting cashier* plus an org aggregate (`approval-action.ts:116-149`) — a manager mistyping their own PIN on the pad is not the throttled actor. Same goal, different actor; a stolen-session grind against one manager PIN is covered by the KV/DB layers. Decision to record in WEB-8: accept as documented delta, or add the per-approver counter (small: reuse `checkDbRateLimit` keyed `approval-pad:<employeeId>`). Default: accept + document.

### G5 — LOW · Audit CSV export absent (R4 comfort parity)

WPF's audit desk exports CSV 1:1 with the filtered row set (receipt `feat-approval-gates.md`, acceptance map). The web desk (`src/app/admin/audit/page.tsx`) has filtering and pagination but export is a listed "future enhancement" (`RBAC_AND_AUDIT_IMPLEMENTATION.md:282`). Back-office scope — land with WEB-10, export must be generated from the same query object as the table (1:1, header apart), mirroring the WPF assertion.

### G6 — MED · Void/refund/return status model needs one coherent map before G2 lands

`transactions.status` CHECK is `('completed','voided','pending')` (`001:272`) while admin UI types carry `refunded` (`src/app/admin/transactions/page.tsx:13`) and the reports layer filters `status='completed'` to exclude voided rows (`src/app/api/reports/route.ts:172`, `:335`); refund rows are negative tenders exempted from the sum trigger (`058:36-44`). Before G2's once-rule can refuse "return on voided", the transition matrix (who may move `completed → voided | refunded` and in which order) must be written down and enforced in one place. Probe P2 enumerates every `UPDATE transactions SET status` site; the ADR for G2 then implements the matrix as a CHECK + transition function, mirroring `Sales.cs:397-402`'s "corrected once" rule.

### G7 — MED · Cash-drawer authorization surface unverified (R1 on the web cash desk)

`src/app/api/cash-drawer/route.ts` writes `pay_in_outs`, but this analysis did not verify which role gate guards it, whether payouts carry an approval exception, and whether an audit row lands in-tx. WPF gates pay-in/pay-out/drop behind the approval guard (`ShiftViewModel` wiring, receipt `feat-approval-gates.md`). Probe P4 below; likely remediation is routing payout creation through `approval-action` (`cash_payout` already modeled, `approval-action.ts:50`) if the route proves under-gated.

### G8 — MED · No offline approval path (cross-ref ADR-0002)

`verifyManagerApproval` needs the live DB (PBKDF2 verify + exception insert, `approval-action.ts:95-298`); an offline checkout that crosses a threshold cannot fetch an approval. The offline sync path handles already-granted approvals correctly (re-validate + symmetric burn, `offline-sync/route.ts:844-863`). ADR-0002 resolves this by policy: approvals are online-only in phase 1; offline cash sales that would need one stay uncommitted until the link returns. No code gap beyond the policy.

### Needs-discovery probes (exact commands, run from `/srv/hermes/repos/bupos/code`)

- P1 (G3 absence proof): `grep -rnE 'no_sale|noSale|no-sale|pay_in|pay_out|drop' src/app src/lib --include='*.ts' --include='*.tsx' | grep -v test` — enumerate every drawer-movement site; confirm no no-sale record and where `drop` would have to land.
- P2 (G6 transition map): `grep -rnE "UPDATE transactions SET|SET status *=" src/app src/lib --include='*.ts' | grep -i 'transaction'` — every status mutation site, feed the matrix.
- P3 (G2 drawer math): read `src/app/api/shift-close/route.ts` + `src/app/api/shift-report/route.ts` expected-cash composition; list which legs already exclude voided sales (`shift-report` does, `:109`) and which need the exclusion when G2 lands.
- P4 (G7): `sed -n 1,80p src/app/api/cash-drawer/route.ts` — record the auth guard, approval linkage, and audit write (or their absence) verbatim.
- P5 (admin page GET surface): `grep -rL requireAdminPermission src/app/admin/**/page.tsx`-style sweep — establish which admin pages render on GET without a server-side role check (client `RoleGate` reads localStorage, `RBAC_AND_AUDIT_IMPLEMENTATION.md:44,60-61`; mutations are guarded, page shells may not be). Low risk (RLS bounds data), record for the surface map's footnote.

Notes (no action, recorded so phase 1 does not re-litigate):

- N1 — Client-invoked cart-phase audit events are discarded on PG (`event-action.ts:48-52`) by design (perf); money facts are never client-logged — completion/approval/promo audits are in-tx server writes (`checkout-action.ts:974-982`, `approval-action.ts:275-291`, `:904`). Keep that boundary as a rule: the audit trail of record is server-written or it does not exist.
- N2 — Web blocks cashier==approver (owner excepted, `approval-action.ts:216-218`) — stricter than WPF's session path; keep.
- N3 — `transaction_lines` exists but is unused by app code (`047_transaction_lines_rls_enable_force.sql:8`) — G2's line-level restock must NOT assume it is populated; stock unwind keys off `inventory_adjustments`/cart snapshot, matching how checkout consumed stock.

## 4. Auth surface map at the register (worker vs manager vs owner)

Enforcement layers, in order: server action guard (`authz.ts:27`) → permission matrix (`permissions.ts`) → RLS org isolation + FORCE (`009`, `012`, `024`) → DB constraints (`058`, `015`, `043`, `045`). The browser is never trusted with amounts, thresholds, or approval state.

| Capability at the register | cashier | manager | owner | Enforcing anchor (web) |
| --- | --- | --- | --- | --- |
| Open register / sell / hold / recall cart | yes | yes | yes | `permissions.ts:42-45,28-41,14-27`; session scope `001:380` |
| Void the CART (pre-commit, no money moved) | yes | yes | yes | `usePOSTerminal.ts:742` (`cart_voided` lifecycle event) |
| Commit sale (cash / tendered) | yes | yes | yes | `checkout-action.ts:24` (guard inside via `requireRegisterPermission`) |
| Discount / price override / store credit under threshold | yes | yes | yes | threshold watch client-side, server re-verify `approval-action.ts:220-232` |
| The same above threshold; item/transaction void; cash payout; return override | trigger approval, cannot self-approve (unless owner) | approve (pad PIN or own session) | approve | `approval-action.ts:42-51,210-218`; web rule N2 |
| Committed-sale void (G2, to build) | — (approval-trigger only) | yes | yes | G2 shape; WPF parity `Access.cs:76-79` |
| Pay-in / pay-out / drop; no-sale ledger (G3, to build) | no-sale yes (no money); movements per G7 outcome | yes | yes | G3/G7; WPF parity `Shifts.cs:128-148` |
| Z-close / shift close | no | yes | yes | `/admin/shift-close` owner+manager (`RBAC_AND_AUDIT_IMPLEMENTATION.md:31`); one-open-shift constraints `043:21-25` |
| Audit desk read | no | yes | yes | `permissions.ts` `audit.view` on manager/owner only (`:22`,`:36`); clerk/support read-only contexts `:46-54` |
| Audit export (G5, to build) | no | yes | yes | `reports.export` manager/owner |
| Register config / approval thresholds | no | no (`pricing.manage` manager has? — settings page owner-only) | yes | admin map `RBAC_AND_AUDIT_IMPLEMENTATION.md:38`; threshold source `getRegisterConfig` (`approval-action.ts:225`) |

Footnotes: inventory_clerk and support cannot open a register (`permissions.ts:46-54`) — the web map is narrower than WPF's by design; P5 covers the page-GET residual. Manager-as-approver uses the pad PIN path without leaving the cashier session — functionally `path=pin` of R2; a manager working their own register session approving inline is `path=session`. Both audit identically (`manager_override` row, approver named).

## 5. The approve / tamper-evidence model for a browser client (normative summary)

1. Approval is a server fact, never a browser state: PIN → PBKDF2 verify server-side (`approval-action.ts:161-196`); permission and threshold re-derived server-side (`:210-232`); the grant is a row (`register_session_exceptions`, expiry 10 min, `:237-267`); consumption is terminal, atomic, and double-consume redirects (`checkout-action.ts:931-965`); rollback un-burns (`offline-sync/route.ts:194-197`). A replayed or stale approval cannot fire twice, and a client cannot mint one.
2. Amounts are bound at approval time and re-checked at use time (`:248-261` + checkout accumulation `:426-440`) — the compromised-client case the web explicitly designs for (R14-M-4 / R38-A-F2 lineage in-code).
3. Tamper-evidence = append-only + attribution + in-tx coupling, exactly WPF's threat model (parity, not gold-plating): G1's policies/trigger make history immutable to app roles; `039` keeps rows attributable across employee deletion; every money mutation writes its audit row inside the mutating transaction (already true for approval `:275-292`, completion `:974-982`, promo `:904-922`; G2/G3 extend it to void/no-sale/payout); N1 fixes the rule that client-invoked events are never the trail of record.
4. Session compromise posture: a stolen register-session cookie can sell and commit within the cashier role — identical to a walked-away WPF session; privileged mutations still require a second factor (manager PIN, rate-limited `:116-149`). CSP nonce + locked Supabase connect-src (`middleware.ts:14-30`) bounds the XSS surface that would make theft trivial.
5. Deliberately out of scope: cryptographic hash chains, client-side signing, WORM storage — WPF has none; parity is the bar.

## Verdict

No structural blocker: the web already holds the hard parts (server-side approval with bound amounts and terminal consumption, DB-enforced tender/total invariants, forced RLS, idempotent commit, offline re-validation). Parity for the phase-1 gate reduces to: land G1 (append-only) + G2 (committed-sale void, the one real build) + G3 (drawer ledger) with G6's status matrix settled first, record G4's delta, and fold G5/G7 into the back-office card — all pre-coded in the phase plan (`PHASE-PLAN-web-register-trial.md`, cards WEB-8/WEB-10). Register UI work may start once Atlas accepts this ADR set; none of it before.

## 6. WEB-8 implementation record — the settled matrices (t_ab10a320, branch `web-register/web8-hardening`)

Amendments recorded on the branch that implements G1/G2/G3/G6 — never silent.

### 6.1 G6 — `transactions.status` transition matrix (enforced in ONE place)

The only status-writing sites are the sale/return commits and the WEB-8 void commit. The matrix now lives in `095_web8_g6_status_transition_matrix.sql` as a BEFORE UPDATE trigger (`transactions_status_transition_guard()`); illegal moves raise `illegal transaction status transition` regardless of role. Legal moves:

| from \ to | pending | completed | voided | refunded | partial_refund |
| --- | --- | --- | --- | --- | --- |
| **pending** | no-op | ✅ commit | ✅ pre-commit correction | ⛔ | ⛔ |
| **completed** | ⛔ | ✅ no-op | ✅ **G2 void, once** | ✅ full-return settlement (reserved) | ✅ partial-return settlement (reserved) |
| **voided** | ⛔ | ⛔ terminal | ✅ no-op | ⛔ corrected once | ⛔ corrected once |
| **refunded** | ⛔ | ⛔ terminal | ⛔ corrected once | ✅ no-op | ✅ partial-return settlement |
| **partial_refund** | ⛔ | ⛔ | ⛔ corrected once | ⛔ | ✅ no-op |

Red-green proof: `web8-money-desk.test.ts` G6 leg — 6 legal / 9 refused, scripted table, named refusals (receipt §2).

### 6.2 G2 — void: store-enforced once, approval per §5.1

`transaction_voids.transaction_id` UNIQUE is the once-guard; the void row freezes `receipt_body` from the BOOKS at void time; `card_refund_pending` flags the card debt; the sale row's money columns never change and `status` flips once through 6.1's guard. Voided sales vanish from the WEB-7 return lookup (`status='completed'`-scoped), and a sale is corrected once — prior returns block a void and a prior void refuses a return. Approval row (amends §5.1's "Committed-sale void (G2, to build)"): the actor needs `approval.void_transaction` (manager/owner) **or** the books' `grand_total` must sit strictly below `approvalThresholds.transactionVoidOver` ($20 default) — a cashier self-voids below it; at/above, the pad PIN path is required. The server re-derives the threshold and re-reads the amount from `transactions` (client claims never trusted). Approval consumption is a guarded UPDATE in the same transaction as the void; a refused void rolls the burn back (E2E leg 03).

### 6.3 G3 — cash desk: the third movement, `drop`

`pay_in_outs.direction` widened to `('pay_in','pay_out','drop')`; drops are cash OUT of the drawer in every expected-cash formula (`shift-close`, `shift-report` cash section + window report, `cash-drawer` status/history sums). No-sale is amount-less by design → its own `shift_no_sales` ledger + `shift_no_sale` audit. Both write `cash_drop`/`shift_no_sale` audit rows in-tx. G7 residual from P4: drop was added on the existing `cash-drawer` route with per-employee rate limiting (3/5 min, shared bucket with pay-out), `FOR UPDATE` shift serialization, and the `cash_payout` approval exception for non-managers (bound to ≥ amount, burned in-tx).

### 6.4 G1 deviation (recorded, not silent)

061's trigger aborted **every** UPDATE, which made 039's `ON DELETE SET NULL` RI action unreachable (a hard employee delete aborted inside the cascade). 094 replaces the body with a **content-immutable** guard: pure no-op updates and updates whose changed columns all land NULL (exactly the RI SET-NULL shape) pass; every other UPDATE raises `… is append-only (no content UPDATE; only FK ON DELETE SET NULL passes)` (42501); DELETE/TRUNCATE stay strict aborts. Policies for both event tables are split to SELECT/INSERT (`audit_select`/`audit_insert`, `tevents_select`/`tevents_insert`), and `app_user` loses UPDATE/DELETE grants (client-context verbs refuse with permission-denied, never silent zero-row). The maintenance escape stays 061's auditable DDL path: `ALTER TABLE … DISABLE TRIGGER USER` inside the maintenance transaction. `scripts/docker-migrate.sh` re-asserts the REVOKE after its blanket grant so a dev re-run cannot re-widen the tables.
