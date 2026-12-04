# RESTYLE-BRIEF: Web register visual restyle (cards RS-1..RS-3)

Standing decision being executed: Astryx adopted as the design language (lane record 12-01); full register restyle deferred then — now approved by London go 2026-12-03.

## Non-negotiables (binding on every RS card)

1. **Layout/IA invariant. Information architecture, element order, tap targets, and flow stay as shipped and trial-proven.** This is a skin change: color, elevation, spacing rhythm, typography scale within the existing component geometry. No screen gains, loses, or moves a primary control. Operator muscle memory from the live store is the regression surface.
2. **Token-mediated only.** All visual change flows through `src/theme/register-tokens.css` + `astryx-themes.ts` (and component-level token consumption); no hardcoded hex/px one-offs in screens. New tokens land in both themes (light/dark) or the card is incomplete.
3. **Contrast AA on register surfaces** (WCAG 1.4.3, both themes, incl. the offline banner, outbox panel, disabled states) — asserted by automated contrast checks over the token pairs, not eyeballed.
4. **Receipts/print CSS and kiosk chrome untouched** (RS-3 verifies, doesn't restyle).
5. **Rollback = theme flag.** The `register-theme-shell` toggle gains the restyled variant as a named theme; fallback to the current live theme is one toggle, proven, not a rebuild. Default-on is a separate, explicit later decision (RS-3), never silent.
6. Evidence: before/after Playwright visual snapshots per screen at 1280×720 + kiosk profile, diff images in `docs/evidence/`; a11y contrast report artifact; full unit+e2e green (visual-only diffs must not move behavioral tests).

## Cards

- **RS-1 — Token audit + AA pass in astryx-lab (S/M).** Inventory every token the register screens actually consume vs what the themes define; close gaps; fix AA failures in both themes; `astryx-lab` becomes the review surface with side-by-side old/new. Snapshot baseline tests land here (red-first where contrast fails). Evidence: `docs/evidence/rs1-tokens.md` + contrast report + lab screenshots.
- **RS-2 — Register screens on the restyled theme (M; blocked RS-1).** Sell, cart/summary, history/drill-down, admin shells, modals/pads adopt the restyled token set behind the theme flag; visual diffs reviewed screen-by-screen; no behavioral test changes; touch-target sizes re-measured (≥44px) after spacing changes. Evidence: per-screen diff gallery `docs/evidence/rs2-screens/`.
- **RS-3 — Peripheral surfaces + rollout decision (S/M; blocked RS-2).** Offline status bar, outbox panel, customer display, login/signup, error/empty states restyled; receipts/print verified untouched; then the default-on recommendation with rollout/rollback note for London decision (mirrors OFF-6 discipline; no default flip without explicit go).

Dispatch: RS-1 → RS-2 → RS-3, independent of the OFF lane; same house rules (branch, evidence, no push, Atlas gates).
