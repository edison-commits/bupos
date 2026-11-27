'use client';

/**
 * BpButton — the house touch-scale button (WEB-3, card t_4a763c60).
 *
 * Phase-plan decision D5, decided here in code: Astryx 0.7.x sizes top out at
 * 36px height and there is no `size='touch'` variant (spike parity row ), so
 * the register's 64/72px floors are enforced by this wrapper instead of
 * per-instance styles:
 *
 * - size 'touch' (default) → min-height 64px (Palette TouchTargetMin).
 * - size 'primary'         → min-height 72px (Palette TouchPrimaryAction) plus
 *   the WPF PrimaryButton dress (heading size, bold). 'primary' implies
 *   variant 'primary' (brand teal) unless `variant` is passed explicitly.
 * - min-width floor 72px — the narrowest touch target the spike geometry gave
 *   any button (numpad Clear); widen per instance via style/xstyle, exactly
 *   like the spike's cart row (120–180px).
 * - D1 hover/pressed tints (parity row 21) live here — the override point:
 *   variant 'primary' hovers/presses to SurfaceBrandHover/Pressed
 *   (#115E59 / #134E4A); every other variant to SurfaceTileHover/Pressed
 *   (#D8EEE9 / #AFD3CD). Rules in bp-controls.css; rest states stay Astryx's
 *   (the spike proved those exact).
 *
 * Register house rule (lint-enforced, eslint.config.mjs): register code
 * imports buttons ONLY via this wrapper — never
 * `@astryxdesign/core(/Button)` directly.
 */

import { Button, type ButtonProps as AstryxButtonProps } from '@astryxdesign/core/Button';

import './bp-controls.css';

/** Register touch scale — Astryx's sm/md/lg cannot express it (D5). */
export type BpButtonSize = 'touch' | 'primary';

export type BpButtonProps = Omit<AstryxButtonProps, 'size'> & {
  size?: BpButtonSize;
};

export function BpButton({ size = 'touch', variant, className, ...rest }: BpButtonProps) {
  const resolvedVariant = variant ?? (size === 'primary' ? 'primary' : 'secondary');
  const cls = [
    'bp-button',
    size === 'primary' ? 'bp-button--primary' : 'bp-button--touch',
    resolvedVariant === 'primary' ? 'bp-button--accent' : 'bp-button--tile',
    className,
  ]
    .filter(Boolean)
    .join(' ');
  return <Button variant={resolvedVariant} className={cls} {...rest} />;
}
