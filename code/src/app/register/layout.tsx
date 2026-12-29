import { cookies } from 'next/headers';
import type { ReactNode } from 'react';

import RegisterThemeShell from './register-theme-shell';
import { REGISTER_THEME_COOKIE } from './register-theme-cookie';
// AUTH-1 2026-12-15: server-derived BP_AUTH_BYPASS flag for register client surfaces
// (clock-in roster, approval modal). Env read HERE, server-side only.
import { skipsStaffSecrets } from '@/lib/auth/site-access-server';
import { AuthBypassProvider } from '@/components/auth/auth-bypass-context';

// Astryx base layers + the register-scoped BUPOS raw tokens. The bupos/neutral
// theme stylesheets ride in through src/theme/astryx-themes.ts (imported by
// the theme objects inside the client shell); these three are the explicit base.
// All of it is register-scope only — no other route loads this layout.
import '@astryxdesign/core/reset.css';
import '@astryxdesign/core/astryx.css';
import '@/theme/register-tokens.css';

/**
 * Register route-group layout (WEB-2, card t_cfadb264): the ONLY place the
 * Astryx provider + stylesheets enter the app. Wraps every /register/** route;
 * the .bp-register-scope class is the hook the register-scoped token stylesheet
 * (src/theme/register-tokens.css) hangs its --bp-* custom properties on.
 *
 * RS-2 (card t_f710b1cc): the theme variant (`bupos` live default | `astryx`
 * restyled) is the `bp-register-theme` cookie, read here server-side so the
 * rendered theme never flips post-hydration; register-theme-shell.tsx owns the
 * `?theme=` opt-in/revert toggle and the scope element.
 */
export default async function RegisterLayout({ children }: { children: ReactNode }) {
  const themeSlug = (await cookies()).get(REGISTER_THEME_COOKIE)?.value;

  return (
    <RegisterThemeShell themeSlug={themeSlug}>
      {/* AUTH-1 2026-12-15: bypass flag threaded from the server (remove on restore). */}
      <AuthBypassProvider bypass={await skipsStaffSecrets()}>{children}</AuthBypassProvider>
    </RegisterThemeShell>
  );
}
