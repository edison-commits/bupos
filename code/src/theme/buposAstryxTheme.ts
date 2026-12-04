/**
 * RS-2 (card t_f710b1cc): `bupos-astryx` — the RESTYLED register theme, carried
 * behind the register-theme-shell flag as a named theme. The live `bupos`
 * theme (buposTheme.ts) stays the default; rollback is one toggle
 * (`?theme=bupos` / clearing the `bp-register-theme` cookie), never a rebuild
 * (RESTYLE-BRIEF non-negotiable #5).
 *
 * Token contract: EXACTLY the same token names as buposTheme — the register
 * screens are untouched; only the values differ. Values are the Astryx design
 * language (lane decision 12-01), taken verbatim from
 * `@astryxdesign/theme-neutral` 0.7.17 wherever a slot exists:
 *
 *   surfaces/text/borders  -> neutral background / text / border tokens
 *   accent                 -> neutral accent (monochrome #1b1b1b/#f1f1f1)
 *   status                 -> neutral success/error/text-*) rows
 *   family/radius          -> neutral Figtree stacks + 6/10/12px radii
 *
   Deliberate divergences (documented per RESTYLE-BRIEF #1 — geometry/IA
 * invariant): the senior POS type SCALE is kept byte-identical to buposTheme
 * (20/26/18/16/32/44 px + weights) — only the family changes; sizes are
 * operator muscle memory and the ≥44px touch geometry depends on them. Dark
 * `--color-background-card` uses neutral's elevated surface #262626 (neutral's
 * own card == body #1b1b1b would sink every register panel into the page
 * body; the register reads panels, not documents).
 *
 * AA for every pair, both modes: asserted by
 * src/__tests__/theme/register-token-contrast.test.ts (parameterized over
 * both themes by this card).
 */
import { defineTheme } from '@astryxdesign/core/theme';
import { themes } from './astryx-themes';

export const buposAstryxTheme = defineTheme({
  name: 'bupos-astryx',
  extends: themes.neutral,
  tokens: {
    // ── Surfaces (neutral background-*) ───────────────────────────────────
    '--color-background-body': 'light-dark(#f1f1f1, #1b1b1b)',
    '--color-background-card': 'light-dark(#ffffff, #262626)', // neutral elevated surface (see header)
    '--color-background-muted': 'light-dark(#f1f1f1, #303030)', // neutral muted / background-gray dark
    '--color-background-teal': 'light-dark(#a9e2d6, #28413c)', // neutral background-teal (Ready chip)
    // ── Brand / accent (neutral monochrome accent) ────────────────────────
    '--color-accent': 'light-dark(#1b1b1b, #f1f1f1)',
    '--color-on-accent': 'light-dark(#ffffff, #111111)',
    '--color-text-accent': 'light-dark(#1b1b1b, #f1f1f1)',
    // ── Text (neutral text-*) ─────────────────────────────────────────────
    '--color-text-primary': 'light-dark(#000000, #ffffff)',
    '--color-text-secondary': 'light-dark(#474747, #9e9e9e)',
    // neutral #919191 is 3.2:1 on white — below the suite's 4.5 floor; the
    // alpha-composited pair keeps the astryx gray hue at AA (RS-1 pattern).
    '--color-text-disabled': 'light-dark(rgba(0, 0, 0, 0.58), rgba(255, 255, 255, 0.62))',
    '--color-icon-disabled': 'light-dark(rgba(0, 0, 0, 0.58), rgba(255, 255, 255, 0.62))',
    // ── State (neutral status rows) ───────────────────────────────────────
    '--color-success': 'light-dark(#198100, #64af4c)',
    '--color-text-success': 'light-dark(#2f7d33, #90ca90)',
    '--color-error': 'light-dark(#c9303a, #ff705d)',
    '--color-text-error': 'light-dark(#c0262c, #ffaea7)',
    // neutral --color-warning #ffce2f is a dot/badge yellow (1.5:1 on white);
    // the register consumes --color-warning as TEXT -> neutral text-yellow.
    '--color-warning': 'light-dark(#4b3900, #eec448)',
    '--color-warning-muted': 'light-dark(#fae19e, #453a1c)', // neutral background-yellow
    // ── Borders (neutral border-*) ────────────────────────────────────────
    '--color-border': 'light-dark(rgba(0, 0, 0, 0.08), rgba(255, 255, 255, 0.1))', // #00000014/#ffffff1A
    '--color-border-emphasized': 'light-dark(#d4d4d4, #525252)',
    // ── Geometry: neutral radii (mode-invariant) ──────────────────────────
    '--radius-element': '0.625rem', // 10px
    '--radius-inner': '0.375rem', // 6px
    '--radius-container': '0.75rem', // 12px
    // ── Typography: Figtree (neutral) over the UNCHANGED senior POS scale ─
    '--font-family-body':
      'Figtree, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif',
    '--font-family-heading':
      'Figtree, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif',
    '--font-family-code':
      'ui-monospace, "SF Mono", Monaco, Consolas, "Liberation Mono", "Courier New", monospace',
    '--text-body-size': '20px',
    '--text-large-size': '26px',
    '--text-label-size': '18px',
    '--text-supporting-size': '16px',
    '--text-code-size': '32px',
    '--text-display-1-size': '44px',
    '--text-display-1-weight': 'bold',
  },
});
