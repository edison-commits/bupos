import type { ReactNode } from 'react';

import RegisterThemeShell from './register-theme-shell';

// Astryx base layers + the register-scoped BUPOS raw tokens. The bupos/neutral
// theme stylesheets ride in through src/theme/astryx-themes.ts (imported by
// buposTheme.ts inside the client shell); these three are the explicit base.
// All of it is register-scope only — no other route loads this layout.
import '@astryxdesign/core/reset.css';
import '@astryxdesign/core/astryx.css';
import '@/theme/register-tokens.css';

/**
 * Register route-group layout (WEB-2, card t_cfadb264): the ONLY place the
 * Astryx provider + stylesheets enter the app. Wraps every /register/** route;
 * the .bp-register-scope class is the hook the register-scoped token stylesheet
 (src/theme/register-tokens.css) hangs its --bp-* custom properties on.
 */
export default function RegisterLayout({ children }: { children: ReactNode }) {
  return (
    <RegisterThemeShell>
      <div className="bp-register-scope">{children}</div>
    </RegisterThemeShell>
  );
}
