import { hasPermission } from '@/lib/domain/permissions';
import { formatCurrency } from '@/lib/format';
import { formatDateTime } from '@/lib/utils/date';

import type { ReactNode } from 'react';
import type { RegisterSessionContext } from '@/lib/persistence/types';

import './role-landing.css';

/**
 * Post-login landing surface (WEB-4, card t_6c73cab6) — the ADR-0001 §4 role
 * matrix rendered as structure, in placeholder depth. The register SCREENS
 * land in WEB-5+; what WEB-4 guarantees is that each role lands on exactly
 * the surface the matrix grants:
 *
 * - cashier: the sell path placeholder, nothing else;
 * - manager: sell + the manager approval/ledger tiles, gated-but-inert;
 * - owner: manager's set + the owner-only register-config tile.
 *
 * Every extra tile is inert by construction (no controls to activate) and
 * visibly gated (role chip + the phase that will implement it), so a
 * wrong-role landing is a rendering fact, not a behavior to exercise.
 */

interface ExtraTile {
  key: string;
  label: string;
  /** Minimum role that sees this tile per ADR-0001 §4. */
  scope: 'manager' | 'owner';
  note: string;
}

const EXTRA_TILES: readonly ExtraTile[] = [
  {
    key: 'approvals',
    label: 'Approvals pad',
    scope: 'manager',
    note: 'Above-threshold discounts / overrides, item and transaction void, payout approval. Arrives with the sell flow (WEB-5/7); server-side guard is already live (approval-action).',
  },
  {
    key: 'void-committed',
    label: 'Committed-sale void',
    scope: 'manager',
    note: 'G2 — lands WEB-8.',
  },
  {
    key: 'cashdesk',
    label: 'Pay in / pay out / drops · no-sale ledger',
    scope: 'manager',
    note: 'G3 / G7 — lands WEB-8. (Cashier no-sale stays part of the sell flow.)',
  },
  {
    key: 'zclose',
    label: 'Z-close / shift close',
    scope: 'manager',
    note: 'Manager+owner per the matrix; lands WEB-8.',
  },
  {
    key: 'audit',
    label: 'Audit desk read · export',
    scope: 'manager',
    note: 'audit.view is manager+owner today; CSV export is G5 — WEB-8/10.',
  },
  {
    key: 'config',
    label: 'Register config · approval thresholds',
    scope: 'owner',
    note: 'Owner-only (admin map) — WEB-10.',
  },
] as const;

const ROLE_LABEL: Record<string, string> = {
  owner: 'Owner',
  manager: 'Manager',
  cashier: 'Cashier',
};

export function RoleLanding({
  context,
  tz,
  sell,
}: {
  context: RegisterSessionContext;
  tz?: string;
  /** WEB-5: the live sell screen node; absent keeps the WEB-4 placeholder. */
  sell?: ReactNode;
}) {
  const role = context.employee.roleKey;
  const canOpenRegister = hasPermission(role, 'register.open');
  const isManagerUp = role === 'manager' || role === 'owner';
  const shift = context.activeShift;

  return (
    <div className="bp-landing" data-testid="role-landing" data-role={role}>
      {/* LAY-2 (t_24e2933a): the session/shift banner strip demotes when the
          sell screen is present — who/role/location + shift state (opened-at,
          float) live in the header CashierChip's menu now (same figures,
          alternate path verified in docs/evidence/lay2-density.md). The
          placeholder (no-register) landing keeps the strip: it IS its content. */}
      {!sell && (
      <section className="bp-landing__session" data-testid="session-strip">
        <div className="bp-landing__who">
          <span className="bp-landing__name">
            {context.employee.firstName} {context.employee.lastName}
          </span>
          <span className="bp-landing__role-chip" data-testid="landing-role">
            {ROLE_LABEL[role] ?? role}
          </span>
        </div>
        <span className="bp-landing__where">{context.location.name}</span>
        <span className="bp-landing__shift" data-testid="shift-state" data-shift={shift ? 'open' : 'none'}>
          {shift
            ? `Shift open — opened ${formatDateTime(shift.openedAt, tz)}, float ${formatCurrency(shift.openingFloat)}`
            : 'No shift open — count the starting cash to open one.'}
        </span>
      </section>
      )}

      {!canOpenRegister ? (
        <section className="bp-landing__panel" data-testid="no-register-note">
          <h2>This role does not open a register</h2>
          <p>
            Per the register access matrix, {ROLE_LABEL[role] ?? role} accounts work the back office only. Ask a
            manager or owner to sign in to this register.
          </p>
        </section>
      ) : null}

      <section className="bp-landing__panel bp-landing__panel--sell" data-testid="sell-panel">
        {sell ? (
          sell
        ) : (
          <>
            <h2 className="bp-landing__panel-title">Sell</h2>
            <p className="bp-landing__panel-sub">
              The sell screen — catalog grid, cart, tender pad — lands in WEB-5 on this exact slot. Session, shift and
              role state under it are live today.
            </p>
            <dl className="bp-landing__facts">
              <div>
                <dt>Register session</dt>
                <dd>Active</dd>
              </div>
              <div>
                <dt>Shift</dt>
                <dd>{shift ? 'Open' : 'None (opens with the starting cash count)'}</dd>
              </div>
              <div>
                <dt>Location</dt>
                <dd>{context.location.name}</dd>
              </div>
            </dl>
          </>
        )}
      </section>

      {/* Notes about unbuilt screens: never under a live sale. */}
      {isManagerUp && !sell ? (
        <section className="bp-landing__extras" data-testid="role-extras">
          <h2 className="bp-landing__extras-title">Manager desk</h2>
          <p className="bp-landing__panel-sub">
            Gated preview of the manager/owner surface — placeholders are inert until their phase lands.
          </p>
          <ul className="bp-landing__tiles">
            {EXTRA_TILES.filter((tile) => (tile.scope === 'owner' ? role === 'owner' : true)).map((tile) => (
              <li
                key={tile.key}
                className="bp-landing__tile"
                data-testid="extra-tile"
                data-extra={tile.key}
                data-scope={tile.scope}
              >
                <span className="bp-landing__tile-head">
                  <span className="bp-landing__tile-label">{tile.label}</span>
                  <span className="bp-landing__tile-gate">{tile.scope === 'owner' ? 'Owner' : 'Manager'}</span>
                </span>
                <span className="bp-landing__tile-note">{tile.note}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
