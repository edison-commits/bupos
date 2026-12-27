"use client";

import { useEffect } from "react";

/**
 * Keyboard rules for a panel over the sell screen. Escape closes it, and keys
 * typed outside its fields stop here: the sell screen listens on the document
 * for barcode scans, and a scan must not add items to the cart behind a panel.
 */
export function usePanelKeys(onClose: () => void) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
        return;
      }
      const inField = e.target instanceof Element && e.target.closest("input, textarea, select");
      if (!inField) e.stopPropagation();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);
}
