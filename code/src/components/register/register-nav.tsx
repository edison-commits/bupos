"use client";

import { useSyncExternalStore } from "react";
import { createPortal } from "react-dom";

export interface RegisterNavItem {
  id: string;
  label: string;
  current?: boolean;
  onSelect: () => void;
}

const never = () => () => undefined;

/** The register's main tabs. They render into the shell header, beside the store name. */
export function RegisterNav({ items, disabled = false }: { items: RegisterNavItem[]; disabled?: boolean }) {
  const slot = useSyncExternalStore(never, () => document.getElementById("bp-shell-nav-slot"), () => null);
  if (!slot) return null;
  return createPortal(
    <nav className="bp-regnav" aria-label="Register">
      {items.map((item) => (
        <button
          key={item.id}
          type="button"
          className="bp-regnav__item"
          aria-current={item.current ? "page" : undefined}
          disabled={disabled}
          onClick={item.onSelect}
          data-testid={`nav-${item.id}`}
        >
          {item.label}
        </button>
      ))}
    </nav>,
    slot,
  );
}
