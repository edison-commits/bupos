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
 * Register status pill: network state × storage-probe state on one glanceable
 * chip (the shell's "status" half of parity row 16's status+keycap grammar).
 * `ok`    — online, probe ok (or not yet run: logged-out shell).
 * `warn`  — online, probe degraded.
 * `down`  — offline (probe state still shown via title).
 */
export function RegisterStatusPill() {
  const { isOnline: online } = useOnlineStatus();
  const probe = useStorageProbeResult();
  const probeDegraded = probe.state === 'degraded';

  const state = !online ? 'down' : probeDegraded ? 'warn' : 'ok';
  const label = !online ? 'Offline' : probeDegraded ? 'Storage degraded' : 'Ready';

  const title = !online
    ? 'Network offline — the register runs degraded until the link returns.'
    : probe.state === 'degraded'
      ? `Storage probe: ${probe.reasons.join(' · ')}`
      : probe.state === 'ok'
        ? 'Storage probe ok — local persistence asserted at session open.'
        : 'Storage probe has not run yet (runs at session open).';

  return (
    <span
      className={`bp-status-pill bp-status-pill--${state}`}
      data-testid="register-status-pill"
      data-state={state}
      data-probe={probe.state}
      title={title}
    >
      <span className="bp-status-pill__dot" aria-hidden="true" />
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
