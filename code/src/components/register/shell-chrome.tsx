'use client';

/**
 * Client islands of the register shell chrome (WEB-4, card t_6c73cab6):
 * the live clock, the status pill (network × storage probe), and the parity
 * row-16 keycap strip. Everything here is hydration-safe by construction —
 * nothing time- or environment-dependent renders before mount.
 */

import { useEffect, useLayoutEffect, useRef, useState } from 'react';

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
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLSpanElement | null>(null);
  const probeDegraded = probe.state === 'degraded';

  const state = !online ? 'down' : probeDegraded ? 'warn' : 'ok';
  const label = !online
    ? queued > 0
      ? `Offline \u00B7 ${queued} queued`
      : 'Offline'
    : probeDegraded
      ? 'Sync delayed'
      : 'Sync OK';

  const detail = !online
    ? 'Network offline \u2014 sales queue locally and replay on reconnect.'
    : probe.state === 'degraded'
      ? `Storage probe: ${probe.reasons.join(' \u00B7 ')}`
      : probe.state === 'ok'
        ? 'Storage probe ok \u2014 local persistence asserted at session open.'
        : 'Storage probe has not run yet (runs at session open).';

  // LAY-2 (t_24e2933a): the chip demotes to an icon-only sync dot; the state
  // words + probe/queue detail moved one tap deeper into the popover (same
  // data, quieter canvas). data-state stays the consumed e2e contract.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    const onPointer = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onPointer);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onPointer);
    };
  }, [open]);

  return (
    <span className="bp-statuspill-root" ref={rootRef}>
      <button
        type="button"
        className={`bp-status-pill bp-status-pill--${state}`}
        data-testid="register-status-pill"
        data-state={state}
        data-probe={probe.state}
        data-queued={queued}
        aria-label={`Sync status: ${label}`}
        aria-expanded={open}
        title={label}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="bp-status-pill__glyph" aria-hidden="true">
          {STATUS_GLYPH[state]}
        </span>
      </button>
      {open && (
        <div className="bp-statuspopover" role="dialog" aria-label="Sync status detail" data-testid="status-popover">
          <p className="bp-statuspopover__state">{label}</p>
          <p className="bp-statuspopover__detail">{detail}</p>
          <p className="bp-statuspopover__detail">
            Offline queue: {queued} pending{queued > 0 ? ' \u2014 replays on reconnect' : ''}
          </p>
        </div>
      )}
    </span>
  );
}

/**
 * F-key bar visibility setting (LAY-2, t_24e2933a): the keycap strip is
 * OFF by default — canvas shows the sell loop, not static hints. The header
 * menu's "Show function keys" entry persists `bp_register_show_fkeys = on`
 * (localStorage, reversible, nothing deleted) and fires REGISTER_FKEYS_EVENT;
 * the strip re-reads in a LAYOUT effect so the flip lands pre-paint (no CLS),
 * and `storage` events keep a second register tab honest.
 */
export const FKEYS_STORAGE_KEY = 'bp_register_show_fkeys';
export const REGISTER_FKEYS_EVENT = 'bupos:register-fkeys-changed';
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
  // null = pre-mount: render the server shape, resolve pre-paint in the
  // layout effect (same pattern as the sell screen's anchored flag).
  const [show, setShow] = useState<boolean | null>(null);

  useLayoutEffect(() => {
    const read = () => {
      try {
        setShow(window.localStorage.getItem(FKEYS_STORAGE_KEY) === 'on');
      } catch {
        setShow(false);
      }
    };
    read();
    window.addEventListener(REGISTER_FKEYS_EVENT, read);
    window.addEventListener('storage', read);
    return () => {
      window.removeEventListener(REGISTER_FKEYS_EVENT, read);
      window.removeEventListener('storage', read);
    };
  }, []);

  if (show === false) return null;

  return (
    <div className="bp-shell__keycaps" data-testid="shell-keycap-strip" aria-hidden={show === null ? 'true' : undefined} aria-label="Keyboard shortcut bar (placeholder)">
      {KEYCAP_PLACEHOLDERS.map((key) => (
        <Kbd key={key} keys={key} className="bp-shell__keycap" />
      ))}
    </div>
  );
}
