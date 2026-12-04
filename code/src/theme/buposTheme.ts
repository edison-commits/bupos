/**
 * BUPOS visual tokens (bupos-clean src/BuposClean.Shell/Theme/Palette.xaml,
 * main f346b488) mapped onto Astryx theme custom properties.
 *
 * Every light-side value below is copied 1:1 from Palette.xaml — this file is
 * the token bridge, not a new design system. Keys Astryx has no slot for
 * (hub band, tile hover/pressed, focus ring pair) live as raw tokens in
 * register-tokens.css.
 *
 * RS-1 (card t_6f17007e): every color token is a light-dark(A, B) pair — the
 * light side is the byte-identical pre-RS-1 value, the dark side is the RS-1
 * dark theme (surfaces aligned with the app-wide .dark palette in
 * app/globals.css). Mode resolution is color-scheme-driven; the register
 * scope pins it from the app theme toggle's `dark` class
 * (register-tokens.css). Geometry/typography tokens are mode-invariant.
 * AA for both modes is asserted by
 * src/__tests__/theme/register-token-contrast.test.ts.
 */
import { defineTheme } from '@astryxdesign/core/theme';
import { themes } from './astryx-themes';

export const buposRawTokens = {
  // Palette.xaml brushes with no direct Astryx slot (light values; dark
  // counterparts live in register-tokens.css as light-dark pairs)
  brandPrimary: '#0F766E',
  brandHover: '#115E59',
  brandPressed: '#134E4A',
  surfaceHubBand: '#C8E2DE',
  surfaceTileHover: '#D8EEE9',
  surfaceTilePressed: '#AFD3CD',
  focusRingOnSurface: '#0F766E',
  focusRingOnBrand: '#FFFFFF',
  successText: '#107C10',
  errorText: '#A4262C',
  warningText: '#7A4B00',
  warningBackground: '#FFF4E0',
  borderStrong: '#1B1A19',
  disabledOpacity: 0.4,
  radiusControl: '4px',
  radiusCard: '8px',
} as const;

export const buposTheme = defineTheme({
  name: 'bupos',
  extends: themes.neutral,
  tokens: {
    // ── Surfaces ──────────────────────────────────────────────────────────
    '--color-background-body': 'light-dark(#F3F3F3, #1F1F1F)', // SurfaceAppBrush / Win11 dark Mica
    '--color-background-card': 'light-dark(#FFFFFF, #2B2B2B)', // SurfacePanelBrush / Fluent dark card
    '--color-background-muted': 'light-dark(#FAF9F8, #333333)', // SurfacePanelMutedBrush
    '--color-background-teal': 'light-dark(#C8E2DE, #28413C)', // SurfaceHubBandBrush (Ready chip)
    // ── Brand / accent ────────────────────────────────────────────────────
    '--color-accent': 'light-dark(#0F766E, #14B8A6)', // SurfaceBrandPrimaryBrush / app dark accent
    '--color-on-accent': 'light-dark(#FFFFFF, #071E1A)', // OnBrandTextBrush / dark-on-teal
    '--color-text-accent': 'light-dark(#0F766E, #5EEAD4)',
    // ── Text ──────────────────────────────────────────────────────────────
    '--color-text-primary': 'light-dark(#1B1A19, #FFFFFF)', // ContentTextBrush
    '--color-text-secondary': 'light-dark(#605E5C, #C8C6C4)', // SecondaryTextBrush / ShortcutHint
    // DisabledOpacity 0.4 composited to < 4.5:1 on every register surface —
    // raised to the lowest whole-surface-passing alpha (RS-1 contrast report).
    '--color-text-disabled': 'light-dark(rgba(27, 26, 25, 0.62), rgba(255, 255, 255, 0.55))',
    '--color-icon-disabled': 'light-dark(rgba(27, 26, 25, 0.62), rgba(255, 255, 255, 0.55))',
    // ── State ─────────────────────────────────────────────────────────────
    '--color-success': 'light-dark(#107C10, #54B054)', // SuccessTextBrush / app dark status-ok
    '--color-text-success': 'light-dark(#107C10, #6EE7B7)',
    '--color-error': 'light-dark(#A4262C, #F1707B)', // ErrorTextBrush / app dark status-alert
    '--color-text-error': 'light-dark(#A4262C, #FCA5A5)',
    '--color-warning': 'light-dark(#7A4B00, #E2C286)', // WarningTextBrush
    '--color-warning-muted': 'light-dark(#FFF4E0, #3D3416)', // WarningBackgroundBrush
    // ── Borders ───────────────────────────────────────────────────────────
    '--color-border': 'light-dark(#C8C6C4, #3D3D3D)', // BorderSubtleBrush / app dark border-subtle
    '--color-border-emphasized': 'light-dark(#1B1A19, #8D8B88)', // BorderStrongBrush
    // ── Geometry (Windows 11 radius tokens — mode-invariant) ─────────────
    '--radius-element': '4px', // ControlCornerRadius
    '--radius-inner': '4px',
    '--radius-container': '8px', // CardCornerRadius
    // ── Typography: senior POS scale (Palette.xaml TypeScale*) ────────────
    '--font-family-body':
      "system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', sans-serif",
    '--font-family-heading':
      "system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', sans-serif",
    '--font-family-code': "Consolas, 'Liberation Mono', 'Courier New', monospace",
    '--text-body-size': '20px', // TypeScaleBody
    '--text-large-size': '26px', // TypeScaleHeading
    '--text-label-size': '18px', // TypeScaleLabel
    '--text-supporting-size': '16px', // TypeScaleSmall
    '--text-code-size': '32px', // TypeScaleTotal (money rows)
    '--text-display-1-size': '44px', // TypeScaleAmount (TOTAL / amount entered)
    '--text-display-1-weight': 'bold',
  },
});
