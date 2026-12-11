'use client';

/**
 * Manager menu (UX-1 P3.2, card t_34560e00) — the header drop-down that
 * lifts the manager flows out of the sell column: Z DRAFT, EOD RECON, and
 * future admin entries. Role-gated to manager/owner; the cashier view renders
 * nothing here (the cashier's in-column Z DRAFT entry is unchanged).
 *
 * Both entries open the same Z draft / reconciliation surface today — the
 * OFF-3 panel IS the recon gate; distinct deep-links can split later without
 * a contract change (the event names are the seam). Keyboard: the F-key
 * shortcut map (keyboard-shortcuts.tsx) is untouched; Esc closes the menu,
 and arrow-less kiosk use is tap-first by design.
 */

import { useEffect, useRef, useState } from 'react';

/** Manager → sell-screen handoff: open the Z draft / EOD recon panel. */
export const MANAGER_OPEN_ZDRAFT_EVENT = 'bupos:manager-open-zdraft';
export const MANAGER_OPEN_EOD_EVENT = 'bupos:manager-open-eod';

function dispatch(name: string) {
  window.dispatchEvent(new CustomEvent(name));
}

export function ManagerMenu({ roleKey }: { roleKey: string }) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const isManager = roleKey === 'manager' || roleKey === 'owner';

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

  if (!isManager) return null;

  return (
    <div className="bp-manager" ref={rootRef}>
      <button
        type="button"
        className="bp-manager__btn"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label="Manager menu"
        data-testid="manager-menu-btn"
        onClick={() => setOpen((v) => !v)}
      >
        Manager
      </button>
      {open && (
        <div className="bp-manager__menu" role="menu" aria-label="Manager actions" data-testid="manager-menu">
          <button
            type="button"
            role="menuitem"
            className="bp-manager__item"
            data-testid="manager-zdraft"
            onClick={() => {
              setOpen(false);
              dispatch(MANAGER_OPEN_ZDRAFT_EVENT);
            }}
          >
            Z DRAFT
          </button>
          <button
            type="button"
            role="menuitem"
            className="bp-manager__item"
            data-testid="manager-eod"
            onClick={() => {
              setOpen(false);
              dispatch(MANAGER_OPEN_EOD_EVENT);
            }}
          >
            EOD RECON
          </button>
        </div>
      )}
    </div>
  );
}
