# RS-3 deliverable B — `bupos-astryx` default-on: recommendation memo

Card `t_89230f3a` · **decision belongs to London — this card does not flip the
default.** The live `bupos` theme remains the default everywhere
(`register-theme-shell.tsx` `resolveSlug`; absent cookie ⇒ `bupos`).

## The toggle (rollback story, proven)

- Opt in: any register URL `?theme=astryx` — persists server-read
  `bp-register-theme` cookie (no post-hydration flash; RS-2 live-verified the
  cookie ⇒ `bp-theme-astryx` scope render).
- **Rollback: `?theme=bupos` on any register terminal, or clear the cookie.
  One toggle, no rebuild, no migration, per-terminal granularity**
  (RESTYLE-BRIEF non-negotiable 5; mechanics unchanged since RS-2).
- Default flip, when approved, is a one-line default change in
  `resolveSlug` (or a store-wide cookie set) — same rollback story inverts.

## Evidence FOR default-on

1. **Three gate phases, all green, zero behavior change.** RS-1/2/3 unit
   suites, guardrails (`check:all` rc0), prod build, and the visual suite are
   green on every phase; RS-1→3 diffs touch only theme files, flag plumbing,
   and harness — the behavioral suite never moved (1914 tests rc0 on RS-3
   final; e2e-off2 5/5 ×2 on the RS-3 union).
2. **AA is asserted, not eyeballed: 268 contrast assertions, both themes,
   both modes** — including every peripheral surface this card touched, and
   two pre-existing sub-AA live-theme spots the restyle fixed (header 3.74,
   badge 4.16 → now ≥4.5 everywhere asserted).
3. **Operator muscle memory protected by construction:** same token names,
   byte-identical type scale, 64/72px geometry floors, layout/IA untouched;
   48-shot visual suite + 44px touch audit green on both variants; kiosk
   800×600 covered per-phase.
4. **One visual language now spans operator + customer surfaces** (shared
   header grammar, tone system) — the astryx theme is complete, not a
   partial skin: register screens (RS-2) + every peripheral surface (RS-3).
5. **Offline parity unaffected:** OFF-lane e2e (web9 12/12 in RS-2/OFF
   receipts; off2 5/5 ×2 here) green under the union; the RS-3 lane even
   repaired the off2 click-through regression it inherited.

## Evidence AGAINST (honest gaps)

1. **Zero real-operator exposure.** Every green number is harness evidence;
   no cashier has run a shift on astryx. The trial-proven look is `bupos`.
2. **Brand character:** astryx is deliberately neutral/monochrome — the teal
   brand accent disappears from buttons/headers (customer display keeps the
   store's configured accent for money emphasis only). Whether that is
   desirable in front of customers is a brand call, not a QA call.
3. **Two visible live-theme changes ship with this card** (header darken to
   reach AA; badge wash) — small, but they touch the CURRENT default theme's
   surfaces, so the "no visible change until you opt in" story is not exact.
4. Figtree self-hosted font adds register-route payload (no observed CLS in
   the harness; fonts awaited before capture) — unmeasured on real hardware.

## Recommendation

**Default-on: yes — behind a one-terminal, one-week in-store pilot first.**
Concretely: flip one register terminal via `?theme=astryx`, run normal
operations, collect operator feedback + the error-boundary/offline logs for a
week, then flip the default store-wide (one line) with the same one-toggle
rollback standing. The engineering risk is low (gates above); the residual
risk is human factors and brand, which only the floor can answer. If London
prefers immediate uniformity, direct default-on is defensible on the evidence
— the rollback is one toggle per terminal either way.
