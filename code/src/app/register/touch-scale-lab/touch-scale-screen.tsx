'use client';

/**
 * WEB-3 composed probe surface (card t_4a763c60): register control grammar
 * built ONLY from the house wrappers — BpButton floors (touch 64 / primary 72)
 * with the D1 hover/pressed tints, BpTouchInput 64px control with the D6
 * container/control split absorbed. The Storybook story renders this at the
 * three kiosk sizes; the Playwright geometry probe asserts floors + tint hexes
 * (docs/evidence/t_4a763c60.md).
 *
 * Deterministic: fixed labels, no clock, no randomness. Widths mirror the
 * spike geometry (cart actions 120–170, TAKE PAYMENT 370 — spike
 * SellScreen.tsx / receipt row 6).
 */

import { Text } from '@astryxdesign/core/Text';

import { BpButton } from '@/components/register/bp-button';
import { BpTouchInput } from '@/components/register/bp-touch-input';

import type { CSSProperties } from 'react';

/**
 * Layout chrome is inline style objects ON PURPOSE: the Storybook (Vite) pipeline
 * has no stylex compile step (the SWC plugin is Turbopack-only — runtime
 * `stylex.create` throws there; see docs/evidence/t_4a763c60.md), and the
 * things under probe — wrapper geometry + D1 tints — live in bp-controls.css.
 * The app-side consumer-xstyle proof stays in astryx-lab/lab-screen.tsx
 * (compiled by the Next/Turbopack chain).
 */

const panelStyle: CSSProperties = {
  backgroundColor: 'var(--color-background-card)',
  color: 'var(--color-text-primary)',
  padding: 24,
  display: 'flex',
  flexDirection: 'column',
  gap: 12,
  width: 560,
  margin: 24,
};

const rowStyle: CSSProperties = {
  display: 'flex',
  gap: 12,
  flexWrap: 'wrap',
};

export default function TouchScaleScreen() {
  return (
    <main style={panelStyle} data-testid="ts-root">
      <Text size="sm" color="secondary" data-testid="ts-note">
        BUPOS touch-scale wrappers (WEB-3) — floors touch 64 / primary 72 / input control 64 · D1
        hover #D8EEE9, pressed #AFD3CD
      </Text>
      <BpTouchInput
        data-testid="ts-input"
        label="Scan or type SKU"
        value=""
        placeholder="Scan or search"
        size="lg"
        style={{ width: '100%' }}
      />
      <div style={rowStyle}>
        <BpButton data-testid="ts-btn-remove" label="Remove selected line" style={{ minWidth: 170 }} />
        <BpButton data-testid="ts-btn-discount" label="Discount the selected line" style={{ minWidth: 150 }} />
        <BpButton data-testid="ts-btn-clear" label="Clear cart" style={{ minWidth: 120 }} />
      </div>
      <BpButton data-testid="ts-btn-charge" label="Charge $54.13" variant="primary" style={{ width: '100%' }} />
      <BpButton data-testid="ts-btn-take" label="TAKE PAYMENT" size="primary" style={{ width: 370 }} />
      <BpButton data-testid="ts-btn-void" label="Void sale (manager)" variant="secondary" isDisabled />
    </main>
  );
}
