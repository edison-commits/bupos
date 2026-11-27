import type { Meta, StoryObj } from '@storybook/react';

import TouchScaleScreen from './touch-scale-screen';

/**
 * Composed-screen story for the WEB-3 touch-scale wrapper layer (card
 * t_4a763c60). Project Storybook rule: composed screens ONLY — Astryx
 * primitives stay in Astryx's own book (docs/design/ASTRYX-DECISION.md). This
 * story is the geometry-probe surface: the Playwright probe renders it at
 * 800x600 / 1024x768 / 1280x800 and asserts the 64/72/64 floors and the D1
 * hover/pressed tint hexes (docs/evidence/t_4a763c60.md).
 */
const meta = {
  title: 'Register/TouchScaleLab',
  component: TouchScaleScreen,
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof TouchScaleScreen>;

export default meta;

/** Deterministic register control strip — the geometry-probe artifact. */
export const Controls = {} satisfies StoryObj<typeof TouchScaleScreen>;
