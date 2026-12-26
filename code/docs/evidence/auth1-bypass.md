# AUTH-1 — flag-gated pin/password bypass (`BP_AUTH_BYPASS`)

Card t_8f264894 · 2026-12-15 · branch `web-register/auth1-t_8f264894` (base master `059c332e2`) · LOCAL-ONLY

London directive 12-15: *"temporarily remove all pin and passwords til I say add it back"*.
One env flag — `BP_AUTH_BYPASS` (any non-empty value) — relaxes every secret check.
**Absent flag = today's behavior, byte for byte. Restore = unset env + redeploy. No code action.**

## Surface × flag matrix

| # | Surface | Entry points | Flag OFF | Flag ON |
|---|---------|--------------|----------|---------|
| 1 | Manager/owner clock-in PIN | `signInRegisterByEmployee` (src/lib/auth/session.ts), roster `store-clock-in.tsx` | PIN pad + PBKDF2 verify (unchanged) | PIN pad skipped client-side; server skips pin presence + `verifySecret` only. Row resolution, org bind (SEC-AUDIT7-CRIT1), `register.pin_login`/`register.open` permissions, session issuance, device-bind all unchanged |
| 2 | Approval modal PIN | `verifyManagerApproval` (src/app/register/approval-action.ts), `approval-modal.tsx` | PIN → employee resolve + PBKDF2 | SESSION user is the approver; RBAC permission check + server-side threshold check still run; `manager_override` audit event + `register_session_exceptions.approved_by` record the session user. Self-approval (different-manager) rule skipped while bypassed — no second PIN holder exists in the loop |
| 3 | Legacy pin-roster `signInRegister(pin, locationId)` | session.ts RPC + column-fallback + JSON paths; `POST /api/auth/register-login`; `registerLoginAction` | empty pin rejected; candidates PBKDF2-verified in order | empty pin acceptable: first candidate with a PIN credential wins (same first-match order as the verified loop); non-empty pins still verify. Location/org/permission checks unchanged |
| 4 | Admin/owner dashboard login | `signInAdmin` (3 paths: RPC, column fallback, JSON), `loginAction`, `POST /api/auth/login` | email+password, hash compare | email-only: empty password accepted; existence/active/role checks unchanged; `verifySecret` skipped. Rate limiting unchanged |
| 4b | Step-up password re-entry | `requireStepUp` (src/lib/auth/step-up.ts) — all password-gate consumers (gift cards, customers delete, email receipt override, employees PATCH, stocktake, store credit, transfers, layaway, …) | password required + verified | short-circuit `{ok:true}`; session is the proof of identity. Caller-side permission/org/audit checks unchanged |
| 5 | Client required-fields | `login-form.tsx`, `store-clock-in.tsx`, `approval-modal.tsx`, `password-gate.tsx` | `required` attrs + length guards active | `required={!authBypass}` / length guards skip. Flag reaches clients ONLY via `AuthBypassProvider bypass={isAuthBypass()}` rendered by server components (`/login` page, `register/layout.tsx`, `admin/layout.tsx`) — zero `process.env` reads in client bundles |

Every touchpoint carries the dated marker
`AUTH-1 2026-12-15: temporary BP_AUTH_BYPASS relaxes this check (London directive); remove on restore`.
All pre-existing SEC-AUDIT comments untouched.

## Invariants (verified)

- Session issuance, device-bind, org scoping, RBAC role checks, audit emission: unchanged (flag only wraps secret compares / client required attrs).
- Failed-path redirects: flag-off code paths untouched (full 2100-test suite green pre-existing + 10 new).
- No schema changes; no secrets printed; env read server-side only.

## Gates

| Gate | Result |
|------|--------|
| `npm run typecheck` | PASS (0 errors) |
| `npm run lint` | PASS (0 findings) |
| `npx vitest run` | 132 files / **2110 passed** (2100 pre-existing untouched + 10 new `src/__tests__/auth1-bypass.test.ts`) |
| `npx next build` | PASS (prod build, twice — pre/post approval-modal disable fix) |
| `node e2e-web9/run.mjs` (flag OFF default) | **13/13 legs PASS** |
| `node e2e-web9/auth1-bypass.mjs` (flag ON, `BP_AUTH_BYPASS=***`) | **3/3 PASS**: A manager tap-in no-pin → register (`pin-keypad` never shown); B empty-pin approval → exception `discount_threshold` + `manager_override` audit actor == session user, sale completed $13.59; C email-only admin login → `/admin` |
| Visual suite | SKIPPED — flag-off DOM/CSS is byte-identical (changes are flag-gated attributes/logic only; flag-on manager row reuses the existing pinless cashier-row markup, no new styles). Baselines minted flag-off remain valid |

## Sandbox trial (flag ON)

- **URL for London: `http://spark-0ebc:3101`** (LAN IP may vary; ssh tunnel `ssh -L 3101:localhost:3101 spark-0ebc` works too).
- NOTE: the card named :3100, but :3100 is held by a long-lived server owned by the `hermes` user (not killable from this session) — the trial runs on **:3101** instead, same build, env `BP_AUTH_BYPASS=***`, branch build from this workspace.
- Trial flow: manager/owner tap-in with no PIN → register; discount > $5 → Approve with empty pad; `/login` with email only.
- Production flag (`dokploy BP_AUTH_BYPASS=***`) is set at Atlas push time, per operator directive (auto-push approved, no sandbox-preview stop).

## Restore runbook

> **Status, 2026-12-26:** the flag was removed from `code/wrangler.jsonc`, which sets the vars for the
> production Worker. A test in `src/__tests__/auth1-bypass.test.ts` fails if it comes back. Any other host
> that sets `BP_AUTH_BYPASS` in its own environment (step 1) still has to be cleared there.

1. Remove `BP_AUTH_BYPASS` from the dokploy service env (and sandbox env if desired).
2. Redeploy. Every gate returns to full pin/password verification — no code action, no migration, no data change.
3. The dated `AUTH-1 ... remove on restore` comments mark every touched line for the cleanup pass whenever London says re-add.
