/**
 * QB-1 (card t_a2b07c6a): `bupos-qbpos` — the QuickBooks Point of Sale register
 * theme, carried behind the register-theme-shell flag as a named theme. The
 * live `bupos` theme stays the default; rollback is one toggle
 * (`?theme=bupos` / clearing the `bp-register-theme` cookie), never a rebuild
 * (RESTYLE-BRIEF non-negotiable #5).
 *
 * Token contract: EXACTLY the same token names as buposTheme — the register
 * screens are untouched; only the values differ. Values are sampled from real
 * QuickBooks POS (2013 desk app; evidence run705 `poshome` screenshot), the
 * "chrome + density + borders" desk-app read:
 *
 *   chrome/header   -> navy #1E3F8F, white text (shared surface header grad)
 *   nav/strip       -> periwinkle #C6D3E5 zone (hub band, tiles, muted surfaces)
 *   accent          -> #4A72B0 (links / active / primary CTA face)
 *   surfaces        -> cool #F4F7FB body, white cards, #A8BDD6-family borders
 *   ink             -> near-black #1F2937 primary, cool-gray secondary
 *   money/success   -> QB green family, hue kept, shade AA-adjusted
 *
 * Per-pair AA deltas from the sampled values (documented in
 * docs/evidence/qb1-qbpos-theme.md): light text-secondary darkened
 #6B7280 -> #5B7280-family #5B6472 (4.5 on the muted surface), success green
 * darkened #2CA01C -> #1E7A12 as TEXT (4.5 on white; #2CA01C stays as the ok
 * DOT, a non-text cue), dark badge wash flipped to black/18 (the bupos
 * white/12 wash went 4.31 dark on the lighter navy info panel), disabled
 * alpha raised 0.62 -> 0.68 (RS-1 pattern). White-on-#4A72B0 asserted 4.86:1 —
 * no darken needed. Every pair is asserted by
 * src/__tests__/theme/register-token-contrast.test.ts, both modes.
 *
 * Dark mode is the "dimmed QB" interpretation: same hues, navy-tinted surfaces
 * (#141C2B body ramp), lighter accent periwinkle for dark-surface contrast.
 *
 * Geometry/typography: the senior POS type SCALE is kept byte-identical to
 * buposTheme (20/26/18/16/32/44 px + weights — operator muscle memory, ≥44px
 * touch geometry); the family stays the system stack (the QB desk-app read
 * comes from chrome/density/borders, not a new face). Radii tighten into the
 * QB 3–6px band (3px controls / 6px cards, vs bupos 4/8).
 */
import { defineTheme } from '@astryxdesign/core/theme';
import { themes } from './astryx-themes';

export const qbposTheme = defineTheme({
  name: 'bupos-qbpos',
  extends: themes.neutral,
  tokens: {
    // ── Surfaces (cool QB content area / white cards) ─────────────────────
    '--color-background-body': 'light-dark(#F4F7FB, #141C2B)',
    '--color-background-card': 'light-dark(#FFFFFF, #1B2536)',
    '--color-background-muted': 'light-dark(#E9EEF5, #232F44)',
    '--color-background-teal': 'light-dark(#C6D3E5, #2A3B55)', // periwinkle band (Ready chip)
    // ── Brand / accent (QB blue) ──────────────────────────────────────────
    '--color-accent': 'light-dark(#4A72B0, #7FA3D8)',
    '--color-on-accent': 'light-dark(#FFFFFF, #0F1B30)',
    '--color-text-accent': 'light-dark(#3E63A0, #9FBCE4)',
    // ── Text ──────────────────────────────────────────────────────────────
    '--color-text-primary': 'light-dark(#1F2937, #EDF1F7)',
    '--color-text-secondary': 'light-dark(#5B6472, #A9B6C9)',
    // DisabledOpacity composited to >= 4.5 on every register surface
    // (0.68 light / 0.55 dark — RS-1 raised-alpha pattern).
    '--color-text-disabled': 'light-dark(rgba(31, 41, 55, 0.68), rgba(237, 241, 247, 0.55))',
    '--color-icon-disabled': 'light-dark(rgba(31, 41, 55, 0.68), rgba(237, 241, 247, 0.55))',
    // ── State (QB green money/success; AA-shaded) ─────────────────────────
    '--color-success': 'light-dark(#1E7A12, #6FBF5A)',
    '--color-text-success': 'light-dark(#1E7A12, #8FD47E)',
    '--color-error': 'light-dark(#B3261E, #F08C7D)',
    '--color-text-error': 'light-dark(#B3261E, #F5A496)',
    '--color-warning': 'light-dark(#7A4B00, #E2C286)',
    '--color-warning-muted': 'light-dark(#FFF4E0, #3D3416)',
    // ── Borders (cool QB hairlines) ───────────────────────────────────────
    '--color-border': 'light-dark(#A8BDD6, #33415C)',
    '--color-border-emphasized': 'light-dark(#6E82A0, #52648A)',
    // ── Geometry: QB desk-app radii (mode-invariant) ──────────────────────
    '--radius-element': '3px',
    '--radius-inner': '3px',
    '--radius-container': '6px',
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
