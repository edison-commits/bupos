'use client';

/**
 * WEB-2 day-one HMR probe surface (card t_cfadb264) — placeholder register
 * screen under the Astryx provider. NOT a register feature: the real /register
 * page is rebuilt in WEB-4; this route exists so the dev loop is proven in-app
 * (component-edit hot update + theme-token hot update, no full reload, state
 * preserved) and so the consumer-side `xstyle` composition — the spike's one
 * untested DX claim — compiles in app code.
 *
 * The stylex.create below is compiled by @stylexswc/nextjs-plugin (turbopack
 * variant) from this very file; the Button override lands through Astryx's
 * `xstyle` prop. Token references use the two sanctioned forms from
 * `astryx docs styling/tokens-and-setup`: var() strings and the register-scoped
 * --bp-* raw tokens from src/theme/register-tokens.css.
 */
import { Theme } from '@astryxdesign/core/theme';
import { Text } from '@astryxdesign/core/Text';

import { buposAstryxTheme } from '@/theme/buposAstryxTheme';
import { qbposTheme } from '@/theme/qbposTheme';

import { BpButton } from '@/components/register/bp-button';

import * as stylex from '@stylexjs/stylex';
import { useEffect, useState } from 'react';

const styles = stylex.create({
  compareRow: {
    display: 'flex',
    gap: 24,
    flexWrap: 'wrap',
    alignItems: 'flex-start',
    margin: 24,
  },
  compareCol: {
    flex: 1,
    minWidth: 320,
    margin: 0,
  },
  compareHeading: {
    fontSize: 'var(--text-supporting-size)',
    color: 'var(--color-text-secondary)',
    marginBottom: 8,
  },
  panel: {
    backgroundColor: 'var(--color-background-card)',
    color: 'var(--color-text-primary)',
    borderColor: 'var(--color-border)',
    borderStyle: 'solid',
    borderWidth: 1,
    borderRadius: 'var(--radius-container)',
    padding: 24,
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'flex-start',
    gap: 12,
    maxWidth: 480,
    margin: 24,
  },
  chip: {
    backgroundColor: 'var(--bp-hubband)',
    color: 'var(--color-text-primary)',
    borderRadius: 9999,
    paddingLeft: 12,
    paddingRight: 12,
    paddingTop: 4,
    paddingBottom: 4,
    fontSize: 'var(--text-supporting-size)',
  },
  accentTap: {
    minHeight: 64, // senior touch floor (Palette TouchTargetMin); also enforced by BpButton (WEB-3)
    backgroundColor: 'var(--bp-brand)',
  },
});

/** One-time-per-document marker: a Fast Refresh keeps it; a full reload mints a new one. */
function hmrMarker(): string {
  const w = window as typeof window & { __bpLabHmr?: string };
  if (w.__bpLabHmr === undefined) {
    w.__bpLabHmr = `boot-${Date.now()}`;
  }
  return w.__bpLabHmr;
}

function LabPanel({
  scopeClass,
  heading,
}: {
  scopeClass: string;
  heading: string;
}) {
  const [taps, setTaps] = useState(0);
  return (
    <div>
      <div {...stylex.props(styles.compareHeading)}>{heading}</div>
      <main {...stylex.props(styles.panel)} className={scopeClass} data-testid={`lab-panel-${scopeClass}`}>
      <Text size="sm" color="secondary" data-testid="lab-note">
        BUPOS · Astryx runtime lab (WEB-2) — component marker LAB v1
      </Text>
      <Text size="lg" color="accent" data-testid="lab-title">
        Register shell is live
      </Text>
      <span {...stylex.props(styles.chip)} data-testid="lab-chip">
        hub band token --bp-hubband
      </span>
      <BpButton
        label={`Tapped ${taps}x`}
        variant="primary"
        xstyle={styles.accentTap}
        clickAction={() => setTaps((t) => t + 1)}
      />
      <Text size="sm" data-testid="lab-taps">
        taps: {taps}
      </Text>
    </main>
    </div>
  );
}

export default function LabScreen() {
  const [marker, setMarker] = useState('booting');
  useEffect(() => {
    setMarker(hmrMarker());
  }, []);
  return (
    <div data-testid="lab-root">
      {/*
        RS-1 (card t_6f17007e): side-by-side old/new review surface.
        Left = the pre-RS-1 token values pinned by .bp-tokens-legacy
        (register-tokens.css); right = the live RS-1 theme
        (light-dark pairs; this frame follows the register mode toggle).
      */}
      <div {...stylex.props(styles.compareRow)}>
        <LabPanel scopeClass="bp-tokens-legacy" heading="OLD — pre-RS-1 tokens (legacy frame)" />
        <LabPanel scopeClass="" heading="NEW — RS-1 tokens (live theme)" />
        {/*
          RS-2 (card t_f710b1cc): the restyled variant, side-by-side. A nested
          Theme provider emits the bupos-astryx token values for this column
          only; the .bp-theme-astryx class pins the --bp-* raw tokens from
          register-tokens.css. The live column still follows the shell flag.
        */}
        <Theme theme={buposAstryxTheme}>
          <LabPanel scopeClass="bp-theme-astryx" heading="RS-2 — astryx restyled variant" />
        </Theme>
        {/*
          QB-1 (card t_a2b07c6a): the QuickBooks POS variant, side-by-side. Same
          nested-Theme pattern; .bp-theme-qbpos pins the --bp-* raw tokens.
        */}
        <Theme theme={qbposTheme}>
          <LabPanel scopeClass="bp-theme-qbpos" heading="QB-1 — qbpos (QuickBooks POS) variant" />
        </Theme>
      </div>
      <Text size="sm" style={{ margin: 24 }} data-testid="lab-note-marker">
        hmr doc marker: {marker}
      </Text>
    </div>
  );
}
