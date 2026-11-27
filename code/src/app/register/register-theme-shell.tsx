'use client';

/**
 * Astryx theme provider for the register route group ONLY (WEB-2, card
 * t_cfadb264).
 *
 * Client component on purpose: the bupos theme object then lives in the client
 * graph, so a buposTheme.ts token edit hot-reloads through Fast Refresh with
 * component state below this boundary intact — the day-one HMR proof's
 * theme-token leg. Non-register routes never render this file (the provider
 * and its stylesheets are mounted by src/app/register/layout.tsx alone); there
 * is no global provider and no second design system.
 */
import { Theme } from '@astryxdesign/core/theme';
import type { ReactNode } from 'react';

import { buposTheme } from '@/theme/buposTheme';

export default function RegisterThemeShell({ children }: { children: ReactNode }) {
  return <Theme theme={buposTheme}>{children}</Theme>;
}
