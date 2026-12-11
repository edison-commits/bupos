'use client';

/**
 * Client islands of the register shell chrome (WEB-4, card t_6c73cab6):
 * the live clock, the status pill (network × storage probe), and the parity
 * row-16 keycap strip. Everything here is hydration-safe by construction —
 * nothing time- or environment-dependent renders before mount.
 */

import { useEffect, useState } from 'react';

import { Kbd } from '@astryxdesign/core/Kbd';

import { useOnlineStatus } from '@/lib/offline/use-online-status';
import { getPendingTransactions, OUTBOX_CHANGED_EVENT } from '@/lib/offline/idb-store';

import { useStorageProbeResult } from './storage-probe';

/**
 * Register clock. Renders a placeholder on the server and the first client
 * render, then ticks every second — the org timezone comes from
 * `TimezoneBootstrap` (page.tsx), which sets the client default before this
 * mounts, so no hydration mismatch is possible and no tz prop is needed.
 * Parity row 20 trade: the clock never clips — it shrinks under `nowrap`
 * last, exactly like the spike header.
 */
export function ShellClock() {
  const [now, setNow] = useState<string | null>(null);

  useEffect(() => {
    const tick = () => setNow(new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }));
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, []);

  return (
    <time
      className="bp-shell__clock"
      data-testid="shell-clock"
      data-live={now ? 'true' : 'false'}
      aria-label="Register clock"
    >
      {now ?? '––:––:––'}
    </time>
  );
}

/**
 * Durable-queue depth, read-only: the sync chip's "n queued" figure. unlike
 * `useOutbox` this mounts NO reconciler — the chip is status chrome and must
 * not trigger replays as a side effect of rendering. It re-reads on the
 * outbox-changed event and on mount; IDB hiccups read as 0 (the probe/banners
 * carry the storage truth — the chip never lies by inventing a count).
 */
function useOutboxDepth(): number {
  const [depth, setDepth] = useState(0);
  useEffect(() => {
    let alive = true;
    const refresh = () => {
      getPendingTransactions()
        .then((entries) => {
          if (alive) setDepth(entries.length);
        })
        .catch(() => undefined);
    };
    refresh();
    window.addEventListener(OUTBOX_CHANGED_EVENT, refresh);
    return () => {
      alive = false;
      window.removeEventListener(OUTBOX_CHANGED_EVENT, refresh);
    };
  }, []);
  return depth;
}

/**
 * Register status chip (UX-1 P1.1, card t_34560e00): ONE quiet sync-state
 * chip — `● Sync OK` / `◆ Sync delayed` / `■ Offline · n queued`. The
 * persistent amber "storage degraded" banner is gone; a degraded probe (or
 * unsynced queue) reads here, and the banner slot keeps ONLY actionable hard
 * failures (see StorageDegradedBanner). The glyph SHAPE differs per state so
 * the state never rides on color alone (colorblind-safe contract); the chip
 * colors are the theme-neutral --status-* tokens.
 * `data-state` ok|warn|down is a consumed contract (e2e-web9 waiter) — kept.
 */
const STATUS_GLYPH = { ok: '\u25CF', warn: '\u25C6', down: '\u25A0' } as const;

export function RegisterStatusPill() {
  const { isOnline: online } = useOnlineStatus();
  const probe = useStorageProbeResult();
  const queued = useOutboxDepth();
  const probeDegraded = probe.state === 'degraded';

  const state = !online ? 'down' : probeDegraded ? 'warn' : 'ok';
  const label = !online
    ? queued > 0
      ? `Offline \u00B7 ${queued} queued`
      : 'Offline'
    : probeDegraded
      ? 'Sync delayed'
      : 'Sync OK';

  const title = !online
    ? 'Network offline — sales queue locally and replay on reconnect.'
    : probe.state === 'degraded'
      ? `Storage probe: ${probe.reasons.join(' \u00B7 ')}`
      : probe.state === 'ok'
        ? 'Storage probe ok — local persistence asserted at session open.'
        : 'Storage probe has not run yet (runs at session open).';

  return (
    <span
      className={`bp-status-pill bp-status-pill--${state}`}
      data-testid="register-status-pill"
      data-state={state}
      data-probe={probe.state}
      data-queued={queued}
      title={title}
    >
      <span className="bp-status-pill__glyph" aria-hidden="true">
        {STATUS_GLYPH[state]}
      </span>
      {label}
    </span>
  );
}

/**
 * Keycap strip — parity row 16 grammar (bottom, full width, 12 keycaps via
 * Astryx `Kbd`). Placeholder row: the WPF register's documented F-key set as
 * static hints; handlers are app-layer work (row 23 disposition, WEB-7).
 */
const KEYCAP_PLACEHOLDERS = [
  'F1',
  'F2',
  'F3',
  'F4',
  'F5',
  'F6',
  'F7',
  'F8',
  'F9',
  'F10',
  'F11',
  'esc',
] as const;

export function KeycapStrip() {
  return (
    <div className="bp-shell__keycaps" data-testid="shell-keycap-strip" aria-label="Keyboard shortcut bar (placeholder)">
      {KEYCAP_PLACEHOLDERS.map((key) => (
        <Kbd key={key} keys={key} className="bp-shell__keycap" />
      ))}
    </div>
  );
}
