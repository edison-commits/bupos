'use client';

/**
 * Register staleness banner (OFF-4, t_c2f4fd33) — ADR-0002 rule 1's honesty
 * contract extended to the read models: when a projected section (catalog /
 * customers / customer-display config) is past its staleness threshold, the
 * banner says so in operator language — what is old, since when, and what
 * the risk IS (stale price on a manually-adjusted item) — and blocks
 * nothing. The server re-prices at replay; the banner never gates a sale.
 *
 * Split of duties with the storage probe: the probe is the SESSION-OPEN
 * honesty record (its census lands in the machine-readable state tag); this
 * banner is the LIVE view — it re-reads the projection stamps periodically
 * and on connectivity changes, so a gate-triggered or manual resync turns
 * the banner off without a session reload. Read-only everywhere: a missing
 * or legacy snapshot is `unknown` and stays silent — the banner reports
 * what IS there, never invents or repairs (no background re-create).
 */

import { useEffect, useState } from 'react';
import { readProjectionStamps, type ProjectionStampsView } from '@/lib/offline/idb-store';
import { agePhrase, classifyFreshness, worstLevel } from '@/lib/offline/read-models';

const SECTIONS: { key: keyof ProjectionStampsView; label: string }[] = [
  { key: 'catalog', label: 'Prices & inventory' },
  { key: 'customer', label: 'Customer details' },
  { key: 'customerDisplay', label: 'Customer-display messaging' },
  { key: 'customerDisplayBranding', label: 'Customer-display branding (second screen)' },
];

export interface StalenessBannerProps {
  /** Injectable stamps (tests); defaults to the live IDB read. */
  stamps?: ProjectionStampsView | null;
  /** Injectable clock (tests). */
  nowMs?: number;
}

export function StalenessBanner({ stamps: stampsProp, nowMs: nowMsProp }: StalenessBannerProps) {
  const [liveStamps, setLiveStamps] = useState<ProjectionStampsView | null>(null);
  // Clock lives in state (lazy init + interval bump) — render stays pure.
  const [clockMs, setClockMs] = useState(() => Date.now());

  useEffect(() => {
    if (stampsProp !== undefined) return; // injected — no live reading
    let cancelled = false;
    const read = () => {
      readProjectionStamps()
        .then((view) => {
          if (!cancelled) setLiveStamps(view);
        })
        .catch(() => {
          if (!cancelled) setLiveStamps(null);
        });
    };
    read();
    // Each read yields a fresh view object, so the re-render recomputes the
    // ages against the current clock — no separate ticker needed.
    const interval = window.setInterval(read, 60_000);
    window.addEventListener('online', read);
    return () => {
      cancelled = true;
      window.clearInterval(interval);
      window.removeEventListener('online', read);
    };
  }, [stampsProp]);

  useEffect(() => {
    const interval = window.setInterval(() => setClockMs(Date.now()), 30_000);
    return () => window.clearInterval(interval);
  }, []);

  const stamps = stampsProp !== undefined ? stampsProp : liveStamps;
  const nowMs = nowMsProp ?? clockMs;
  if (!stamps) return null;

  const classified = SECTIONS.map(({ key, label }) => {
    const freshness = classifyFreshness(stamps[key], nowMs);
    return { key, label, freshness };
  });
  const level = worstLevel(classified.map(({ freshness }) => freshness.level));
  // unknown-only => nothing stale to state; the banner stays silent
  if (level !== 'aging' && level !== 'stale') return null;

  const worst = classified.find(({ freshness }) => freshness.level === level);
  return (
    <div
      className="bp-staleness-banner"
      role="status"
      aria-live="polite"
      data-testid="staleness-banner"
      data-level={level}
    >
      <div className="bp-staleness-banner__head">
        <span className="bp-staleness-banner__title">
          {level === 'stale' ? 'Register data is stale' : 'Register data is aging'}
        </span>
        <span className="bp-staleness-banner__sub">
          {worst?.freshness.operatorLine}
        </span>
      </div>
      <ul className="bp-staleness-banner__list" data-testid="staleness-sections">
        {classified.map(({ key, label, freshness }) => (
          <li key={key} data-projection={key} data-level={freshness.level}>
            {label}:{' '}
            {freshness.ageHours === null
              ? 'no local snapshot yet'
              : `last captured ${agePhrase(freshness.ageHours)}${freshness.level === 'current' ? ' — current' : ''}`}
            {stamps[key] ? (
              <span className="bp-staleness-banner__version"> ({stamps[key]!.sourceVersion})</span>
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  );
}
