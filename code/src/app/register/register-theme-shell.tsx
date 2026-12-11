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
 *
 * RS-2 (card t_f710b1cc): the shell carries the RESTYLED variant as a NAMED
 * theme — `bupos` (live, default) | `astryx` (buposAstryxTheme). Selection is
 * the `bp-register-theme` cookie read server-side by layout.tsx and passed in
 * as `themeSlug`; `?theme=astryx|bupos` on any register URL persists it
 * (explicit `bupos` = the one-toggle rollback, RESTYLE-BRIEF #5). The slug
 * class `bp-theme-<slug>` lands beside `.bp-register-scope` on the same
 * element, which is the hook register-tokens.css uses for the --bp-* variant
 * values. The scope div lives here (not in layout) so slug class + provider
 * are chosen in one place; the rendered DOM is unchanged.
 */
import { Theme } from '@astryxdesign/core/theme';
import { useRouter } from 'next/navigation';
import { useEffect } from 'react';
import type { ReactNode } from 'react';

import { buposTheme } from '@/theme/buposTheme';
import { buposAstryxTheme } from '@/theme/buposAstryxTheme';
import { qbposTheme } from '@/theme/qbposTheme';

import { REGISTER_THEME_COOKIE } from './register-theme-cookie';

export type RegisterThemeSlug = 'bupos' | 'astryx' | 'qbpos';

function resolveSlug(raw: string | undefined | null): RegisterThemeSlug {
  if (raw === 'astryx') return 'astryx';
  if (raw === 'qbpos') return 'qbpos'; // QB-1 (t_a2b07c6a)
  if (raw === 'bupos') return 'bupos'; // explicit rollback cookie must win
  // DEFAULT = qbpos since 12-11 (London A/B verdict: v2 over v3) — the
  // default-on pilot. One-toggle rollback per RESTYLE-BRIEF #5: any terminal
  // can pin the classic look with ?theme=bupos (persists via cookie).
  return 'qbpos';
}

export default function RegisterThemeShell({
  children,
  themeSlug,
}: {
  children: ReactNode;
  /** Server-read `bp-register-theme` cookie value; absent = live `bupos`. */
  themeSlug?: string;
}) {
  const slug = resolveSlug(themeSlug);
  const router = useRouter();

  // One-toggle flag: `?theme=astryx` opts the terminal in, `?theme=bupos`
  // reverts. Persist to the cookie the server layout renders from, then
  // refresh so SSR and client agree (no post-hydration theme swap).
  useEffect(() => {
    const param = new URLSearchParams(window.location.search).get('theme');
    if (param !== 'astryx' && param !== 'qbpos' && param !== 'bupos') return;
    if (param === slug) return;
    document.cookie = `${REGISTER_THEME_COOKIE}=${param}; path=/; max-age=31536000; samesite=lax`;
    router.refresh();
  }, [slug, router]);

  const theme =
    slug === 'astryx' ? buposAstryxTheme : slug === 'qbpos' ? qbposTheme : buposTheme;

  return (
    <Theme theme={theme}>
      <div className={`bp-register-scope bp-theme-${slug}`}>{children}</div>
    </Theme>
  );
}
