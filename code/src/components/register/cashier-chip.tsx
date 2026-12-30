'use client';

/**
 * Cashier chip (LAY-2, card t_24e2933a) — the header's ONE person/shift
 * control. Replaces the role-landing session strip's shift banner line and
 * the header's static `name · role · location` context text: the canvas
 * shows the sell loop, who is selling and the shift state live in this chip,
 * one tap deeper.
 *
 * Tap = shift menu: who/role/where, shift state (opened-at + float — the
 * exact figures the old banner strip carried, verbatim alternate path), and
 * Clock out through `clockAction`. The register session itself is untouched:
 * clock-out records the time-clock event, it does not end the session. Someone
 * back from lunch on the same session gets "Clock in" there instead.
 *
 * The cash drawer items hand over to CashDrawerDesk, which owns the flows.
 *
 * Menu-only rendering of the dynamic bits keeps hydration trivial: the chip
 * face is plain server-matched text, the popover mounts on click.
 */

import { useEffect, useRef, useState, useTransition } from 'react';

import { clockAction, clockStateAction } from '@/app/register/time-clock-action';
import { formatCurrency } from '@/lib/format';

import { requestDrawer, type DrawerRequest } from './cash-drawer-desk';
import { useStoreTime } from "@/components/system/store-time-zone";

export interface CashierChipProps {
  name: string;
  roleKey: string;
  locationName: string;
  /** Whether this role works a cash drawer (CashDrawerDesk is mounted). */
  drawer?: boolean;
  /** Present = shift open; the chip suffix and the menu's shift line derive from it. */
  shift: { openedAt: string; openingFloat: number } | null;
}

const ROLE_LABEL: Record<string, string> = {
  owner: 'Owner',
  manager: 'Manager',
  cashier: 'Cashier',
};

const DRAWER_ITEMS: { request: DrawerRequest; label: string; needsDrawer: boolean }[] = [
  { request: 'pay_in', label: 'Cash in', needsDrawer: true },
  { request: 'pay_out', label: 'Cash out', needsDrawer: true },
  { request: 'drop', label: 'Cash drop to safe', needsDrawer: true },
  { request: 'close', label: 'Count and close drawer', needsDrawer: true },
  { request: 'switch', label: 'Switch cashier', needsDrawer: false },
];

export function CashierChip({ name, roleKey, locationName, drawer = false, shift }: CashierChipProps) {
  const time = useStoreTime();
  const [open, setOpen] = useState(false);
  const [clockMsg, setClockMsg] = useState<string | null>(null);
  const [clockedOut, setClockedOut] = useState(false);
  const [pending, startTransition] = useTransition();
  const rootRef = useRef<HTMLDivElement | null>(null);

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

  // Asked each time the menu opens: signing in also starts the hours, and a
  // forgotten clock-out ends by itself. Offline, "Clock out" stays and says why it fails.
  useEffect(() => {
    if (!open) return;
    let current = true;
    clockStateAction().then((state) => { if (current) setClockedOut(state === 'clocked_out'); }, () => {});
    return () => { current = false; };
  }, [open]);

  const clock = () => {
    startTransition(async () => {
      try {
        const result = await clockAction(clockedOut ? 'clock_in' : 'clock_out');
        if (!result.ok) return setClockMsg(result.error);
        setClockMsg(clockedOut ? 'Clocked in.' : 'Clocked out. See you next shift.');
        setClockedOut(!clockedOut);
      } catch {
        setClockMsg('That was not saved. Check the connection and try again.');
      }
    });
  };

  return (
    <div className="bp-cashier" ref={rootRef}>
      <button
        type="button"
        className="bp-cashier__btn"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Cashier ${name} — shift ${shift ? 'open' : 'closed'} menu`}
        data-testid="cashier-chip"
        onClick={() => setOpen((v) => !v)}
      >
        <span className="bp-cashier__name">{name}</span>
        {shift ? <span className="bp-cashier__shift">Shift open</span> : null}
      </button>
      {open && (
        <div className="bp-cashier__menu" role="menu" aria-label="Shift and cashier" data-testid="cashier-menu">
          <p className="bp-cashier__who">
            {name} · {ROLE_LABEL[roleKey] ?? roleKey} · {locationName}
          </p>
          <p className="bp-cashier__shiftline" data-testid="cashier-shift-state" data-shift={shift ? 'open' : 'none'}>
            {shift
              ? `Shift open — opened ${time.dateTime(shift.openedAt)}, float ${formatCurrency(shift.openingFloat)}`
              : 'No shift open.'}
          </p>
          {drawer &&
            DRAWER_ITEMS.filter((item) => shift || !item.needsDrawer).map((item) => (
              <button
                key={item.request}
                type="button"
                role="menuitem"
                className="bp-cashier__item"
                data-testid={`cashier-${item.request}`}
                onClick={() => {
                  setOpen(false);
                  requestDrawer(item.request);
                }}
              >
                {item.label}
              </button>
            ))}
          <button
            type="button"
            role="menuitem"
            className="bp-cashier__item"
            disabled={pending}
            data-testid="cashier-clockout"
            onClick={clock}
          >
            {clockedOut ? 'Clock in' : 'Clock out'}
          </button>
          {clockMsg ? <p className="bp-cashier__msg" role="status">{clockMsg}</p> : null}
        </div>
      )}
    </div>
  );
}
