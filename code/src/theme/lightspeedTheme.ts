/**
 * LAY-3 (card t_6c273a76): `bupos-lightspeed` — the Lightspeed X-Series
 * register theme, LIGHT-LOCKED. London: "lighter theme... look like lightspeed
 * pos". Reference = the Lightspeed X-Series Sell screen (light is the default
 * there; dark only follows the OS): white-dominant canvas, near-black ink,
 * ONE restrained accent, hairline separators, flat cards, generous padding.
 * The product grid is the hero; cart pinned right — the macro-structure LAY-1/
 * LAY-2 already deliver; this theme is SKIN-ONLY (fill/border/shadow).
 *
 * LS brand red #E81C1C is marketing-site chrome, not POS chrome — the UI stays
 * neutral. The one accent concession to brand continuity: focus rings and text
 * links keep the BUPOS teal light pair (#0F766E family). The PRIMARY CTA (the
 * sell TAKE PAYMENT button and the pay-pad confirm) is the LS checkout
 * treatment: solid charcoal #1D1D1F, pure #000 hover, white label.
 *
 * Token contract: EXACTLY the same token names as buposTheme — the register
 * screens are untouched; only the values differ (RS-2 convention).
 *
 * LIGHT-LOCKED: this theme IS the lighter theme — every value is a plain
 * (mode-invariant) color and the scope pins `color-scheme: light` (see the
 * `.bp-theme-lightspeed` block in register-tokens.css, which also re-pins the
 * dark-toggle globals under `.dark` so the register never flips modes). There
 * is NO dark variant in this card; per-pair AA is asserted by
 * src/__tests__/theme/register-token-contrast.test.ts (lightspeed variant,
    both modes resolve to these same values).
 *
 * Geometry/typography: the senior POS type SCALE stays byte-identical to
 * buposTheme (operator muscle memory, 44/72px touch floors theme-invariant);
      radius card 8px / control 6px per the LS flat-card grammar.
 */
import { defineTheme } from '@astryxdesign/core/theme';
import { themes } from './astryx-themes';

export const lightspeedTheme = defineTheme({
  name: 'bupos-lightspeed',
  extends: themes.neutral,
  tokens: {
    // ── Surfaces (LS: white canvas, #FAFAFA cards, hairline-separated) ────
    '--color-background-body': '#FFFFFF',
    '--color-background-card': '#FAFAFA',
    '--color-background-muted': '#F5F5F7',
    '--color-background-teal': '#E8EDEC', // chip/band surface — neutral gray-green whisper
    // ── Brand / accent (LS checkout-C charcoal; links stay BUPOS teal) ────
    '--color-accent': '#1D1D1F',
    '--color-on-accent': '#FFFFFF',
    '--color-text-accent': '#0F766E', // links — brand continuity, LS-neutral chrome
    // ── Text (near-black ink / Apple-gray secondary) ───────────────────────
    '--color-text-primary': '#1D1D1F',
    '--color-text-secondary': '#6E6E73',
    // Disabled composited >= 4.5 on card/body/muted (asserted).
    '--color-text-disabled': 'rgba(29, 29, 31, 0.75)',
    '--color-icon-disabled': 'rgba(29, 29, 31, 0.75)',
    // ── State (semantics unchanged from bupos light) ───────────────────────
    '--color-success': '#107C10',
    '--color-text-success': '#107C10',
    '--color-error': '#A4262C',
    '--color-text-error': '#A4262C',
    '--color-warning': '#7A4B00',
    '--color-warning-muted': '#FFF4E0',
    // ── Borders (LS hairline) ──────────────────────────────────────────────
    '--color-border': '#E6E6E6',
    '--color-border-emphasized': '#1D1D1F',
    // ── Geometry: LS flat-card radius — card 8px / control 6px ─────────────
    '--radius-element': '6px',
    '--radius-inner': '4px',
    '--radius-container': '8px',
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
