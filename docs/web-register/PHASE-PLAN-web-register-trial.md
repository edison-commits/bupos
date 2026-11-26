# Phase plan — first cash-only web-register trial on a sandbox store (BUPOS phase-1 gate)

- Status: Proposed — deliverable C of the phase-1 gate (card t_d7449bf9). Preconditions: ADR-0001 (security parity) and ADR-0002 (offline/outage), same branch; ADOPT verdict + spike receipt t_69237762 (bupos-clean main).
- Rule for every card below: **sandbox store only — never live books**. The trial store is a dedicated sandbox org/location (WEB-1); no card points the register at the production location, and promotion to live traffic is a separate post-trial decision for London/Atlas, not part of this plan.
- House rules inherited from the lane: local-only (no push/deploy from worker cards), evidence receipt per card under `docs/evidence/`, red-before-green for check-bearing cards, register code touches nothing outside `code/src/app/register/**`, `code/src/components/register/**`, `code/src/lib/{offline,register-*}/**`, `code/supabase/migrations/*` (new files), and the shared files named per card.
- Estimation: S ≤ 1 session, M = 2–3, L = 4+ (worker sessions, incl. verification + receipt).

## Dependency order

```text
WEB-1 (sandbox) ──> WEB-2 (astryx runtime + HMR day-one) ──> WEB-3 (D5/D6 wrapper)
                                                                  │
        WEB-4 (shell/session) <───────────────────────────────────┘
                  │
                  ├──> WEB-5 (sell screen + cart) ──> WEB-6 (payment pad + commit)
                  │                                        │
                  │                                        ├──> WEB-7 (keyboard/a11y/touch audit)
                  │                                        ├──> WEB-8 (money-desk parity: void/no-sale/payout + G1)
                  │                                        └──> WEB-9 (offline contract per ADR-0002)
                  │                                                  │
                  └────────────> WEB-10 (back-office reports) <──────┤
                                                       WEB-11 (sandbox trial gate) <── all
```

| # | Card | Size | Depends on |
| --- | --- | --- | --- |
| 0 | t_d7449bf9 — this gate (ADRs + plan + receipt) | — | done |
| 1 | WEB-1 Sandbox store + seed | S | — |
| 2 | WEB-2 Astryx runtime integration + day-one HMR proof | M | WEB-1 |
| 3 | WEB-3 Touch-scale wrapper layer (D5/D6 decision built) | S | WEB-2 |
| 4 | WEB-4 Register shell, session + kiosk posture | M | WEB-3 |
| 5 | WEB-5 Sell screen + cart operations | L | WEB-4 |
| 6 | WEB-6 Payment pad + cash commit path | L | WEB-5 |
| 7 | WEB-7 Keyboard, focus + touch audit pass (D1–D4) | M | WEB-6 |
| 8 | WEB-8 Money-desk parity: void / no-sale / payout + audit hardening | L | WEB-6 |
| 9 | WEB-9 Offline contract per ADR-0002 | M | WEB-6 |
| 10 | WEB-10 Back-office reports + reconciliation surface | M | WEB-8, WEB-9 |
| 11 | WEB-11 Sandbox trial: e2e, drill, go/no-go | M | WEB-7, WEB-10 |

---

## WEB-1 — Sandbox store + seed (S)

- Purpose: a disposable org/location that behaves like production (RLS, RPCs, migrations) but shares no books with it.
- Shape: dedicated Supabase project (or staging instance) created from `code/supabase/migrations` + `code/supabase/seed` via the documented docker/CI path (`scripts/`, `docker-compose.yml`); seed one org + one location + minimal catalog (≈20 variants w/ barcodes) + 3 employees (owner/manager/cashier PINs, test values only); `.env`-level switch so the register build can point at either env, never hardcoded.
- Acceptance: migrations+seed apply clean on a fresh database; login as all three roles works against the sandbox; a smoke checkout via the EXISTING register page writes only to the sandbox org (verify org id in every inserted row); nothing in the production project changed (row-count diff receipt).
- Depends: —. Size: S.

## WEB-2 — Astryx runtime integration + day-one HMR proof (M)

- Purpose: the pinned Astryx stack lives in the app and the dev loop is proven, closing the spike's one untested DX claim (consumer `xstyle` authoring + HMR).
- Shape: add `@astryxdesign/core`, `@astryxdesign/theme-neutral` at the spike's pins (0.7.17) + `@stylexjs/stylex` 0.19.2 to `code/package.json` (exact versions, lockfile updated offline-cache-aware); port `src/buposTheme.ts` from the spike repo (`/srv/hermes/home/projects/bupos-web-astryx-spike` @ `240b7b6`) into `code/src/theme/` with the `--bp-*` extras (hub band, tile states, focus pair) into a register-scoped stylesheet; Astryx provider wraps the register route group only; project Storybook (10.6.9 pin, composed-screens-only rule per `docs/design/ASTRYX-DECISION.md` — primitives stay in Astryx's book).
- Acceptance: `npm run typecheck` + `npm run lint` rc0; `astryx doctor` clean in-app; register route bundle delta ≤ +300 KiB gz over the pre-Astryx route (measure, record); **day-one HMR check: edit → hot-reload round-trip on a register route demonstrated and logged (timestamped dev-server output in the receipt) — no full reload, state preserved**; one throwaway `xstyle` composition compiles (the untested consumer path).
- Depends: WEB-1. Size: M.

## WEB-3 — Touch-scale wrapper layer; D5/D6 decided in code (S)

- Purpose: turn the spike's two API rough edges into house components so no register screen fights Astryx defaults.
- Decision (recorded here, implemented in this card): a local wrapper layer — `BpButton` (size `touch`=64 / `primary`=72, min-width floors, brand hover/pressed tints from D1 as the override point) and `BpTouchInput` (D6 container/control split handled once, label + `isLabelHidden` normalized). Upstream `size='touch'` variant request: optional follow-up note to Astryx, not a blocker; wrapper stays canonical for 0.7.x.
- House rule this card installs: `code/src/app/register/**` and `code/src/components/register/**` import buttons/inputs only via `Bp*` — lint rule or review-checklist line, pick one, enforce.
- Acceptance: wrappers in Storybook with the three kiosk widths; geometry probe (Playwright) shows 64/72px floors + D1 hover tints computed; spike parity rows 9/10/21/25/26 re-verified against the wrappers, results in receipt.
- Depends: WEB-2. Size: S.

## WEB-4 — Register shell, session + kiosk posture (M)

- Purpose: the frame the screens live in — session, roles, 800x600-first layout, storage honesty probe.
- Shape: `/register` route rebuilt on the Astryx shell: PIN login → existing `register_login_create_session` flow (no new auth code), device-lock + session semantics untouched (`usePOSTerminal` contract preserved where possible); header = clock/status/keycap strip skeleton (parity rows 16); layout floors 800x600, scale checks at 1024x768/1280x800; kiosk config checklist in repo docs (persistent browser profile, auto-relogin) per ADR-0002 rule 5; role surface exactly per ADR-0001 §4 table (cashier lands on sell; manager extras gated).
- Acceptance: all three roles log in on sandbox; wrong-role landing matches the matrix; session loss/expiry returns to PIN, not error; 800x600 render with no horizontal scroll at rest; storage-probe banner fires when `navigator.storage.persist` is unavailable (forced in dev).
- Depends: WEB-3. Size: M.

## WEB-5 — Sell screen + cart operations (L)

- Purpose: the parity centerpiece — the spike's `SellScreen` composition, live.
- Shape: port the spike composition onto real sandbox data: catalog grid (tiles 170x110, 2-line clamp, no-price dimmed/untouchable), cart rows (64px pitch, selection), right rail 400px w/ pinned totals incl. 0.00 state, empty-cart overlay, tender-strip skeleton; cart ops (add/qty/remove/line discount under threshold) wired to existing cart state machine (`usePOSTerminal` cart actions; approval-threshold watch triggers the pad flow where the ADR-0001 matrix says so); customer attach explicitly OUT (cash-only trial, tracked for later card).
- Acceptance: parity ledger rows 1–20 of the spike receipt re-verified against live data (checklist in receipt, each row pass/fail); discount-over-threshold raises the approval pad and commits only post-approval (server-side verify per ADR-0001 §5.1); cart survives reload (draft restore); Playwright geometry probe green at 800x600.
- Depends: WEB-4. Size: L.

## WEB-6 — Payment pad + cash commit path (L)

- Purpose: money moves — the D7 payment pad and the real commit, cash-first.
- Shape: payment pad overlay per the WPF grammar (spike row 27): CASH amount pad (exact / next-dollar / quick amounts), tender chips + applied-tender list, balance-due line, TAKE PAYMENT 72px, undo; card = "charge terminal, capture slip" flow recording `terminal_ref` into tender metadata (slip-first, runbook §2 — the field G2/WEB-10 reconciles on); commit via `checkoutAction` with the cart idempotency key, receipt view from the committed transaction; approval pad (manager PIN) invoked per ADR-0001 — server action, not client state.
- Acceptance: cash sale end-to-end on sandbox: commit → `transactions`+`transaction_tenders`+`transaction_events` rows correct, tender-sum trigger satisfied (`058`), inventory adjustment rows written, audit `transaction_completed` in-tx; split cash+card sale reconciles slip↔tender 1:1; double-take on TAKE PAYMENT cannot double-commit (idempotency key, `:657-667`); receipt prints/displays and matches stored totals; the WPF keyboard skeleton (Enter commit, Esc back) minimally mapped — full pass is WEB-7.
- Depends: WEB-5. Size: L.

## WEB-7 — Keyboard, focus + touch audit pass; D1–D4 closed or dispositioned (M)

- Purpose: the senior-UI ergonomics bar, proven not eyeballed.
- Shape: full keybind map vs `SellView.xaml` (`:15-16`, `:404-407` anchors in the drill's Appendix B): F-keys/Ctrl set → web equivalents table (every WPF bind: mapped / intentionally-dropped w/ reason); D2 focus-ring pair via theme tokens on all interactives; D4 disabled 0.4 opacity; D1 hover/pressed tints finalized in `BpButton`; focus trap + restore in pad/overlay modals; `prefers-reduced-motion` honored.
- Acceptance: automated tap-target audit (port of the spike `tools/shoot.mjs` logic into the app's Playwright rig): 0 interactive elements <48px, primaries ≥64, key pad ≥72 — at 800x600 across empty/line-items/tender states; keyboard-only walk completes a sale (tab order + Enter/Esc); focus visible on every focusable in the three states; the bind table ships in the receipt with dispositions.
- Depends: WEB-6. Size: M.

## WEB-8 — Money-desk parity: committed-sale void, no-sale/payout ledger, audit hardening (L)

- Purpose: close ADR-0001 G1+G2+G3 (+G6 matrix, G7 finding) — the rules that make the web till a real till.
- Shape: implement exactly the ADR-0001 remediations: G1 append-only policies+trigger for `audit_events`/`transaction_events` (migration + red-before-green check); G6 status-transition matrix (one migration: CHECK + guarded transition, from probe P2's census); G2 `transaction_voids` table + manager-gated server action (same-shift only, once by unique, in-tx unwind: stock credit `inventory_adjustments` reason `return`, store-credit/gift restores, `card_refund_pending` column, frozen `receipt_body`, `sale.voided`-equivalent audit row, return↔void once-rule); G3 `shift_no_sales` table + payout/drop decision (default: widen `pay_in_outs.direction`) + X/Z lines from SQL totals; G7 cash-drawer route gated per probe P4's findings.
- Acceptance: VoidCashChecks-equivalent vitest suite (the WPF suite's store-invariant list, receipt `feat-void-cash-events.md` checks 33–57, ported as far as the web model differs knowingly — divergences listed, not silent): dup-void refused at the store, void-after-close refused, return-on-void refused + vice versa, drawer math excludes voided sales both sides, every step audited, zero client-trusted amounts; suite red before green, green after; `npm run check:all` rc0.
- Depends: WEB-6. Size: L.

## WEB-9 — Offline contract per ADR-0002 (M)

- Purpose: make the ADR's promises mechanical before the trial relies on them.
- Shape: queue entries carry `terminal_ref` + business timestamp; boot integrity gate (version/integrity check, loud degraded banner — ADR-0002 rule 1) + storage-probe wiring from WEB-4; dead-letter UX with reason + slip-ref resolution (edit-before-send, operator-gated send); sync triggers `online` + manual only; slip/tender metadata captured at queue time (WEB-6 field, consumed here); NO offline approvals/voids (policy banner when attempted offline).
- Acceptance: scripted cut matrix on real hardware per ADR-0002 rule 3 — kill/power-cut in the three windows (mid-ring / post-enqueue-pre-sync / post-ack), reboot, census: drafts restorable, queued entries intact exactly once, acked sales in the books, zero duplicates after forced double-sync (idempotency proof); dead-letter path demonstrated end-to-end once on purpose; receipt records the matrix results.
- Depends: WEB-6 (queue path), ADR-0002. Size: M.

## WEB-10 — Back-office reports + reconciliation surface (M)

- Purpose: the owner sees the till without the register — and the drill's tie-out becomes a screen.
- Shape: Today/summary + X/Z pages under `/admin` (role-gated owner/manager) reading store totals: sales/tender split, `VOIDS n $…` + `NO SALE n` lines (WEB-8 tables), expected/closed/variance cash from the existing shift-close chain; audit desk CSV export 1:1 with the filtered query (G5); **daily reconciliation view: per tender type, slip-ref count vs tender count with both mismatches listed (runbook §6 as SQL), surfaced on the Z**.
- Acceptance: numbers agree with the DB when cross-checked by raw query on sandbox (spot receipts); voided/no-sale legs excluded/included exactly per the G6 matrix; CSV export byte-matches the table's row set on full/filtered/empty; reconciliation view flags a seeded mismatch correctly.
- Depends: WEB-8, WEB-9. Size: M.

## WEB-11 — Sandbox trial: e2e suite, live-leg drill, go/no-go (M)

- Purpose: the gate before anyone calls the web register a register.
- Shape: Playwright e2e on sandbox: sell→pay cash→commit→receipt; sell→void committed sale (manager)→books correct; split sale→offline→reconnect→single commit; approval-pad paths; Z close w/ variance; plus the operator script for a supervised sandbox till session (cash-only, fake float, the card-drill live-leg MANDATORY on the sandbox terminal per runbook §7/Appendix D pattern — slip captured, failure injected per the validated benign method or observation legs, verdict recorded).
- Go criteria (all, evidenced): e2e suite green x2 consecutive; day-one-HMR-class dev loop still clean; kill-matrix (WEB-9) green; reconciliation view zero unexplained mismatches across the trial day; Atlas review of the trial receipt. NO-GO items feed a follow-up card, never a silent live promotion — live-store traffic is a separate card after London/Atlas sign-off, with its own gate.
- Depends: WEB-7, WEB-10. Size: M.

---

## Standing verification bar (every code card)

`npm run typecheck` + `npm run lint` + `npm run check:all` rc0 from a clean tree; new checks red-before-green; no secrets/env values in receipts; evidence receipt under `code/..`/`docs/evidence/` per lane rule with commands→results tables; register bundle delta re-measured when Astryx surface grows. Deviations from an ADR are recorded as ADR amendments on this branch — never silent.
