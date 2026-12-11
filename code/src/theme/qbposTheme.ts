/**
 * QB-2 (card t_c56c8962): `bupos-qbpos` — the QuickBooks Point of Sale register
 * theme, v2. Re-aim of the QB-1 palette (t_a2b07c6a) at the QBPOS v10
 * "Web 2.0 glossy" reference (operator-attached POSguys product shot of the
 * QBPOS 10 Sales Receipt screen): bright medium-blue chrome, glossy gradient
 * primary actions, ONE green hero accent, zebra list rows, heavy title/total
 * hierarchy. Supersedes the QB-1 v11-navy read; the theme is unpromoted so the
 * slug `qbpos` is revised in place — no compat shadow, no second slug.
 *
 * Token contract: EXACTLY the same token names as buposTheme — the register
 * screens are untouched; only the values differ. Reference values are London's
 * spec hexes; where AA forced a change the delta is documented in
 * docs/evidence/qb2-qbpos-v10.md (RS-3 darken-and-document precedent) and the
 * pair is asserted by src/__tests__/theme/register-token-contrast.test.ts.
 *
 *   chrome/header   -> bright blue #3B7DD8 family (flat, NOT the QB-1 navy);
 *                      AA-lightened stops below
 *   primary action  -> glossy vertical gradient, light top stop, inset white
 *                      highlight (structure rules live in register-tokens.css,
 *                      `.bp-theme-qbpos` block — fill/border only, geometry
 *                      untouched, 44/72px floors hold)
 *   hero accent     -> ONE QB-green gradient pill (the register-landing "Sell"
 *                      panel title = the action-group header analog); money/
 *                      success token SEMANTICS unchanged
 *   lists           -> zebra rows #FFFFFF / #EFF3F8, no vertical gridlines
 *   ink             -> title navy #1F3A5F primary; cool-gray secondary
 *   radii           -> 4px flat (pills excepted); shadows via structure rules,
 *                      card 0 1px 2px rgba(0,0,0,.08) max
 *
 * Per-pair AA deltas from the reference hexes:
 * - brand #3B7DD8 darkened to #3774C9: white-on-#3B7DD8 is 4.11:1, the suite
 *   asserts 4.5 on every label stop; #3774C9 = 4.66:1 (0.93 linear scale).
 * - gradient top stop #6FA8DC (2.53 w/ white) darkened to #5D92CE = 3.25:1,
 *   asserted at the AA-large 3.0 bar (button labels are 26px bold).
 * - hero green white-on-#7AB648 = 2.44:1 -> pill stops #699C36/#5F9130
 *   (3.28/3.76), asserted AA-large (the pill is a large bold panel title).
 * - disabled alpha raised 0.68 -> 0.75: the lighter title ink composites
 *   under 4.5 at 0.68 (RS-1 raised-alpha pattern).
 *
 * Dark mode is the "dimmed room" reading of the SAME scheme: blue chrome
 * lightened for dark surfaces (#82ADEA), green pill deepened (#6C8F2F ramp),
 * surfaces keep the QB-1 navy-tinted ramp. Every pair asserted, both modes.
 *
 * Geometry/typography: the senior POS type SCALE stays byte-identical to
 * buposTheme (20/26/18/16/32/44 px + weights — operator muscle memory, >=44px
 * touch geometry); the family stays the system stack. The v2 "big title /
 * oversized total" hierarchy is done in the qbpos structure rules
 * (register-tokens.css), scoped, so the shared scale never moves.
 */
import { defineTheme } from '@astryxdesign/core/theme';
import { themes } from './astryx-themes';

export const qbposTheme = defineTheme({
  name: 'bupos-qbpos',
  extends: themes.neutral,
  tokens: {
    // ── Surfaces (light gray chrome field / white cards) ──────────────────
    // UX-1 P1.5 (t_34560e00): flat semantic surface ramp — light canvas
    // #F1F5F9 / dark canvas #0F172A, dark surface #1E293B (Codex set). The
    // light card stays #FFFFFF; the light ink stays the QB navy (identity).
    // Every pair re-asserted by the contrast suite.
    '--color-background-body': 'light-dark(#F1F5F9, #0F172A)',
    '--color-background-card': 'light-dark(#FFFFFF, #1E293B)',
    '--color-background-muted': 'light-dark(#E7EBF1, #232F44)',
    '--color-background-teal': 'light-dark(#D8E2F0, #2A3B55)', // band/chip surface
    // ── Brand / accent (QB v10 bright blue; AA-darkened, see header) ──────
    '--color-accent': 'light-dark(#3774C9, #82ADEA)',
    '--color-on-accent': 'light-dark(#FFFFFF, #0F1B30)',
    '--color-text-accent': 'light-dark(#2A6496, #9FC1EF)', // links
    // ── Text ──────────────────────────────────────────────────────────────
    '--color-text-primary': 'light-dark(#1F3A5F, #F8FAFC)', // title navy ink; dark = UX-1 slate ink
    '--color-text-secondary': 'light-dark(#5B6472, #A9B6C9)',
    // DisabledOpacity composited to >= 4.5 on every register surface
    // (0.75 light — raised for the lighter ink; 0.55 dark — RS-1 pattern).
    '--color-text-disabled': 'light-dark(rgba(31, 58, 95, 0.75), rgba(237, 241, 247, 0.55))',
    '--color-icon-disabled': 'light-dark(rgba(31, 58, 95, 0.75), rgba(237, 241, 247, 0.55))',
    // ── State (QB green money/success; semantics unchanged from QB-1) ─────
    '--color-success': 'light-dark(#1E7A12, #6FBF5A)',
    '--color-text-success': 'light-dark(#1E7A12, #8FD47E)',
    '--color-error': 'light-dark(#B3261E, #F08C7D)',
    '--color-text-error': 'light-dark(#B3261E, #F5A496)',
    '--color-warning': 'light-dark(#7A4B00, #E2C286)',
    '--color-warning-muted': 'light-dark(#FFF4E0, #3D3416)',
    // ── Borders (v10 hairline gray-blue) ──────────────────────────────────
    '--color-border': 'light-dark(#D8DDE4, #33415C)',
    '--color-border-emphasized': 'light-dark(#B7C1CF, #52648A)',
    // ── Geometry: rounded scale per London ("too boxy") — buttons 12, inner
    // 8, containers 16 (mode-invariant; pills set their own) ──────────────
    '--radius-element': '12px',
    '--radius-inner': '8px',
    '--radius-container': '16px',
    // ── Typography: system stack over the UNCHANGED senior POS scale ──────
    '--font-family-body':
      "system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', sans-serif",
    '--font-family-heading':
      "system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', sans-serif",
    '--font-family-code': "Consolas, 'Liberation Mono', 'Courier New', monospace",
    '--text-body-size': '20px',
    '--text-large-size': '26px',
    '--text-label-size': '18px',
    '--text-supporting-size': '16px',
    '--text-code-size': '32px',
    '--text-display-1-size': '44px',
    '--text-display-1-weight': 'bold',
  },
});
