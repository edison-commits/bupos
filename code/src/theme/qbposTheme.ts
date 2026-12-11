/**
 * QB-3 (card t_bad4a800): `bupos-qbpos` — the QuickBooks Point of Sale register
 * theme, v3 "authentic QBPOS chrome" (two-model consensus: DeepSeek + Codex).
 * v2's glossy blue pass re-read as structure, not hue: ONE warm accent (the
 * yellow TAKE PAYMENT / clock chip), flat white stage instead of elevated
 * cards, one beveled 4px button system, QB chrome bands, Tahoma. Values below;
 * structure rules in register-tokens.css `.bp-theme-qbpos`. Deltas from the
 * reference hexes documented in docs/evidence/qb3-qbpos-authentic.md.
 *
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
    '--color-background-body': 'light-dark(#EEF1F5, #141C2B)',
    '--color-background-card': 'light-dark(#FFFFFF, #18243A)', // v3 stage: dimmed-QB row base
    '--color-background-muted': 'light-dark(#E8EEF7, #273750)', // v3 band surface
    '--color-background-teal': 'light-dark(#D8E2F0, #2A3B55)', // band/chip surface
    // ── Brand / accent (QB v10 bright blue; AA-darkened, see header) ──────
    '--color-accent': 'light-dark(#3A5CA8, #345397)', // v3 bevel body (Codex AA ramp #4264AC->#2A4E9E)
    '--color-on-accent': 'light-dark(#FFFFFF, #FFFFFF)', // v3 dark bevel is dark navy -> white label
    '--color-text-accent': 'light-dark(#2A6496, #E8EEF7)', // links; dark side per dimmed-QB remap
    // ── Text ──────────────────────────────────────────────────────────────
    '--color-text-primary': 'light-dark(#1F3A5F, #E8EEF7)', // title navy / dimmed-QB ink
    '--color-text-secondary': 'light-dark(#5B6472, #A9B6C9)',
    // DisabledOpacity composited to >= 4.5 on every register surface
    // (0.75 light — raised for the lighter ink; 0.62 dark — raised for the
    // v3 band-muted surface, same RS-1 raised-alpha pattern).
    '--color-text-disabled': 'light-dark(rgba(31, 58, 95, 0.75), rgba(232, 238, 247, 0.62))',
    '--color-icon-disabled': 'light-dark(rgba(31, 58, 95, 0.75), rgba(232, 238, 247, 0.62))',
    // ── State (QB green money/success; semantics unchanged from QB-1) ─────
    '--color-success': 'light-dark(#1E7A12, #6FBF5A)',
    '--color-text-success': 'light-dark(#1E7A12, #8FD47E)',
    '--color-error': 'light-dark(#B3261E, #F08C7D)',
    '--color-text-error': 'light-dark(#B3261E, #F5A496)',
    '--color-warning': 'light-dark(#1C3F95, #B8CCF0)', // v3: banners/pills read navy chrome, not amber
    '--color-warning-muted': 'light-dark(#E8EEF7, #273750)', // v3 navy-chrome banner surface
    // ── Borders (v10 hairline gray-blue) ──────────────────────────────────
    '--color-border': 'light-dark(#D6DEEC, #405477)', // v3 hairline grid
    '--color-border-emphasized': 'light-dark(#B7C1CF, #52648A)',
    // ── Geometry: QB-3 stage scale — element/inner/container 4px (borderless
    // stage; the bevel carries the craft, per consensus). Pills set their own;
    // the globals.css layer (--radius-control/card) is pinned to the same 4px
    // in register-tokens.css `.bp-theme-qbpos` ──────────────────────────────
    '--radius-element': '4px',
    '--radius-inner': '4px',
    '--radius-container': '4px',
    // ── Typography: system stack over the UNCHANGED senior POS scale ──────
    '--font-family-body': 'Tahoma, Verdana, sans-serif', // QB-3 desktop-era stack
    '--font-family-heading': 'Tahoma, Verdana, sans-serif',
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
