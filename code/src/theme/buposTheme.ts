/**
 * BUPOS visual tokens (bupos-clean src/BuposClean.Shell/Theme/Palette.xaml,
 * main f346b488) mapped onto Astryx theme custom properties.
 *
 * Every value below is copied 1:1 from Palette.xaml — this file is the spike's
 * token bridge, not a new design system. Keys Astryx has no slot for (hub band,
 * tile hover/pressed, focus ring pair) are exported as raw tokens for
 * sellScreen.css and called out in the parity receipt.
 */
import { defineTheme } from '@astryxdesign/core/theme';
import { themes } from './astryx-themes';

export const buposRawTokens = {
  // Palette.xaml brushes with no direct Astryx slot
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
    '--color-background-body': '#F3F3F3', // SurfaceAppBrush
    '--color-background-card': '#FFFFFF', // SurfacePanelBrush
    '--color-background-muted': '#FAF9F8', // SurfacePanelMutedBrush
    '--color-background-teal': '#C8E2DE', // SurfaceHubBandBrush (Ready chip)
    // ── Brand / accent ────────────────────────────────────────────────────
    '--color-accent': '#0F766E', // SurfaceBrandPrimaryBrush
    '--color-on-accent': '#FFFFFF', // OnBrandTextBrush
    '--color-text-accent': '#0F766E',
    // ── Text ──────────────────────────────────────────────────────────────
    '--color-text-primary': '#1B1A19', // ContentTextBrush
    '--color-text-secondary': '#605E5C', // SecondaryTextBrush / ShortcutHint
    '--color-text-disabled': 'rgba(27, 26, 25, 0.4)', // DisabledOpacity 0.4
    '--color-icon-disabled': 'rgba(27, 26, 25, 0.4)',
    // ── State ─────────────────────────────────────────────────────────────
    '--color-success': '#107C10', // SuccessTextBrush
    '--color-text-success': '#107C10',
    '--color-error': '#A4262C', // ErrorTextBrush
    '--color-text-error': '#A4262C',
    '--color-warning': '#7A4B00', // WarningTextBrush
    '--color-warning-muted': '#FFF4E0', // WarningBackgroundBrush
    // ── Borders ───────────────────────────────────────────────────────────
    '--color-border': '#C8C6C4', // BorderSubtleBrush (Fluent neutralStroke2)
    '--color-border-emphasized': '#1B1A19', // BorderStrongBrush
    // ── Geometry (Windows 11 radius tokens) ───────────────────────────────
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
