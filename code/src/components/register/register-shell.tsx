import type { ReactNode } from 'react';

import './register-shell.css';

import { PracticeBanner } from './practice-banner';
import { PracticeScope } from './practice-scope';
import { CashierChip, type CashierChipProps } from './cashier-chip';
import { StorageDegradedBanner, StorageProbeProvider, StorageProbeStateTag } from './storage-probe';
import { StalenessBanner } from './staleness-banner';
import { KeycapStrip, RegisterStatusPill, ShellClock } from './shell-chrome';

/**
 * Register shell (WEB-4, card t_6c73cab6) — the frame every /register screen
 * lives in, inside the Astryx provider chain laid by
 * `src/app/register/layout.tsx` (`RegisterThemeShell` → `.bp-register-scope`).
 *
 * Grammar per the spike parity ledger row 16: header carries the clock
 * (right, clip-last — row 20) and the status pill; the keycap strip runs
 * full-width at the bottom (LAY-2: hidden by default, settings-toggled);
 * the middle is a plain content slot the route fills.
 *
 * LAY-2 (t_24e2933a) density pass: the header is the status surface — store
 * name, cashier/shift chip, sync dot (icon + popover), layout toggle slot,
 * clock. Nothing else lives on the canvas that a header menu can host.
 *
 * Floors: 800x600-first — see register-shell.css. The storage probe mounts
 * here so the ADR-0002 rule-1 assertion runs exactly once per session open
 * (`sessionKey` = register session id; absent on the logged-out shell).
 * The shell itself stays a server component: everything dynamic is one of
 * the three client islands, so server children keep their RSC stream.
 */
export default function RegisterShell({
  children,
  sessionKey,
  contextLine,
  probeForce,
  managerSlot,
  storeName,
  cashier,
  practice = false,
}: {
  children: ReactNode;
  /** Register session id — presence arms the storage probe (session-open assertion). */
  sessionKey?: string;
  /** One-line who/where for the header's context slot (legacy/lab surfaces; the
   * LAY-2 sell header carries who/shift in the CashierChip instead). */
  contextLine?: string;
  /** Force the probe's unavailable branch (storage lab fixture only). */
  probeForce?: boolean;
  /** UX-1 P3.2: role-gated header slot (ManagerMenu island; page passes it). */
  managerSlot?: ReactNode;
  /** LAY-2 (t_24e2933a): header shows the STORE name — no app-title duplication. */
  storeName?: string;
  /** LAY-2: cashier/shift chip (page passes it for any sessioned surface). */
  cashier?: CashierChipProps;
  /** Practice mode: permanent banner and frame, separate offline storage. */
  practice?: boolean;
}) {
  return (
    <StorageProbeProvider sessionKey={sessionKey} forceUnavailable={probeForce}>
      {/* First in the tree: it picks the offline database for everything below. */}
      <PracticeScope practice={practice} signedIn={Boolean(sessionKey)} />
      <div className={practice ? 'bp-shell bp-shell--practice' : 'bp-shell'} data-testid="register-shell">
        {practice ? <PracticeBanner /> : null}
        <header className="bp-shell__header" data-testid="register-shell-header">
          <div className="bp-shell__identity">
            {/* LAY-2: the brand slot carries the store name when the page knows
                it; the bare app title remains only for unprovisioned shells. */}
            <span className="bp-shell__brand">{storeName ?? 'BasicUniformPOS — Register'}</span>
            {contextLine && !cashier ? <span className="bp-shell__context">{contextLine}</span> : null}
          </div>
          <div className="bp-shell__header-right">
            {managerSlot}
            {cashier ? <CashierChip {...cashier} /> : null}
            {/* LAY-1 (t_ea9d9e66): portal mount for the sell-screen layout
                toggle — the anchored-mode control lives in the header cluster
                next to the sync chip instead of overlapping the cart header
                row. Empty (zero-size) on every non-sell surface. */}
            <span id="bp-shell-header-slot" data-testid="shell-header-slot" />
            <RegisterStatusPill />
            <ShellClock />
          </div>
        </header>
        <StorageDegradedBanner />
        {/* OFF-4: read-model staleness in operator language — informs, never blocks. */}
        <StalenessBanner />
        <main className="bp-shell__content">{children}</main>
        <footer className="bp-shell__footer">
          <KeycapStrip />
        </footer>
        <StorageProbeStateTag />
      </div>
    </StorageProbeProvider>
  );
}
