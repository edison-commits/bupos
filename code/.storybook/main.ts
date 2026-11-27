import type { StorybookConfig } from '@storybook/react-vite';

const config: StorybookConfig = {
  // Composed BUPOS screens ONLY — Astryx primitives stay in Astryx's own
  // Storybook (docs/design/ASTRYX-DECISION.md on bupos-clean; mirrored rule
  // for this repo). WEB-2 ships the single register composed-screen smoke
  // story; later register screens land under the same glob.
  stories: ['../src/app/register/**/*.stories.tsx', '../src/app/register/**/*.stories.ts'],
  framework: '@storybook/react-vite',
  addons: [],
  staticDirs: [],
};

export default config;
