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
import { Text } from '@astryxdesign/core/Text';

import { BpButton } from '@/components/register/bp-button';

import * as stylex from '@stylexjs/stylex';
import { useEffect, useState } from 'react';

const styles = stylex.create({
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

export default function LabScreen() {
  const [taps, setTaps] = useState(0);
  const [marker, setMarker] = useState('booting');
  useEffect(() => {
    setMarker(hmrMarker());
  }, []);
  return (
    <main {...stylex.props(styles.panel)} data-testid="lab-root">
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
        taps: {taps} · doc: {marker}
      </Text>
    </main>
  );
}
