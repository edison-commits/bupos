'use client';

/**
 * BpTouchInput — the house touch-scale text input (WEB-3, card t_4a763c60).
 *
 * Phase-plan decision D6, decided here in code: Astryx TextInput forbids plain
 * `style`/`className` at the type level (FieldInputForbiddenStyleProp) and
 * splits container vs control styling across paired props (spike parity row
 * 26). This wrapper absorbs that split once, so no register screen ever
 * fights it:
 *
 * - `style` / `className` land on the CONTROL (the touch surface) — mapped to
 *   `controlStyle` / `controlClassName`. The container stays reachable via
 *   `containerStyle` / `containerClassName`; stylex authoring via
 *   `controlXstyle`. All three pass through untouched.
 * - `label` stays required — Astryx enforces the accessible name, a net a11y
 *   win per the spike receipt. `isLabelHidden` DEFAULTS TO TRUE here (register
 *   kiosk inputs hide the visible label); pass isLabelHidden={false} to show it.
 * - 64px control floor (Palette TouchTargetMin) via `.bp-input-control` in
 *   bp-controls.css.
 *
 * Register house rule (lint-enforced, eslint.config.mjs): register code
 * imports inputs ONLY via this wrapper.
 */

import { TextInput, type TextInputProps } from '@astryxdesign/core/TextInput';
import type { CSSProperties } from 'react';

import './bp-controls.css';

export type BpTouchInputProps = TextInputProps & {
  /** Plain style for the input CONTROL (the 64px touch surface). */
  style?: CSSProperties;
  /** Extra class for the input control, merged after `bp-input-control`. */
  className?: string;
};

export function BpTouchInput({
  style,
  className,
  isLabelHidden = true,
  controlXstyle,
  containerStyle,
  containerClassName,
  ...rest
}: BpTouchInputProps) {
  return (
    <TextInput
      isLabelHidden={isLabelHidden}
      controlStyle={style}
      controlClassName={className ? `bp-input-control ${className}` : 'bp-input-control'}
      controlXstyle={controlXstyle}
      containerStyle={containerStyle}
      containerClassName={containerClassName}
      {...rest}
    />
  );
}
