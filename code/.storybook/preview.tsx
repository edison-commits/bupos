import type { Preview } from '@storybook/react';
import React from 'react';
import { Theme } from '@astryxdesign/core/theme';

import { buposTheme } from '../src/theme/buposTheme';

import '@astryxdesign/core/reset.css';
import '@astryxdesign/core/astryx.css';
// Register-scoped --bp-* raw tokens; same scope class the app's register
// route-group layout mounts (src/app/register/layout.tsx).
import '../src/theme/register-tokens.css';

const preview: Preview = {
  parameters: { layout: 'fullscreen' },
  decorators: [
    (Story) => (
      <div className="bp-register-scope" style={{ height: '100vh' }}>
        <Theme theme={buposTheme}>
          <Story />
        </Theme>
      </div>
    ),
  ],
};

export default preview;
