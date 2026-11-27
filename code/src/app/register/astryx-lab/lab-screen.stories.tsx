import type { Meta, StoryObj } from '@storybook/react';

import LabScreen from './lab-screen';

/**
 * Composed-screen smoke story for the register Astryx runtime (WEB-2, card
 * t_cfadb264). Project Storybook rule: composed screens ONLY — Astryx
 * primitives stay in Astryx's own book (docs/design/ASTRYX-DECISION.md on
 * bupos-clean, mirrored rule for this repo).
 */
const meta = {
  title: 'Register/AstryxLab',
  component: LabScreen,
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof LabScreen>;

export default meta;

/** Deterministic initial state — the smoke image for the storybook build gate. */
export const Boot = {} satisfies StoryObj<typeof LabScreen>;
