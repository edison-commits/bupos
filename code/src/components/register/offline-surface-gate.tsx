"use client";

/**
 * OFF-5 (t_6c9aa2a8) — the UI half of the enforced degradation matrix.
 *
 * `OfflineSurfaceGate` renders the verdict of
 * `evaluateOfflineSurface` (@/lib/offline/degradation-matrix) for one
 * surface:
 *   - blocked  => the blocking panel with the EXACT operator reason string
 *     from the matrix (role=alert; the surface UI does not half-render);
 *   - degraded => the surface renders UNDER a visible advisory banner —
 *     the degraded state is the contract, never a silent fallback;
 *   - online   => children untouched (bit-identical path, ADR-0003 acc.4).
 *
 * Caps come from the live link probe (`useOnlineStatus`) and the
 * storage-honesty probe (`useStorageProbeResult` => `outboxSubstrateOk`):
 * the storage probe governs ENTRY — until the substrate verifies, no
 * surface promises the queue (WEB-9), and the gate says so in operator
 * language instead of failing quietly three steps later.
 */

import type { ReactNode } from "react";
import { useOnlineStatus } from "@/lib/offline/use-online-status";
import { outboxSubstrateOk, useStorageProbeResult } from "@/components/register/storage-probe";
import {
  DEGRADATION_MATRIX,
  evaluateOfflineSurface,
  type SurfaceId,
} from "@/lib/offline/degradation-matrix";

export function useOfflineGate(surface: SurfaceId) {
  const { isOnline } = useOnlineStatus();
  const probe = useStorageProbeResult();
  const substrateOk = outboxSubstrateOk(probe);
  const verdict = evaluateOfflineSurface(surface, { linkUp: isOnline, substrateOk });
  return { verdict, row: DEGRADATION_MATRIX[surface], substrateOk, linkUp: isOnline };
}

export function OfflineSurfaceGate({
  surface,
  children,
  onClose,
}: {
  surface: SurfaceId;
  children: ReactNode;
  /** When the blocked surface sits inside a dismissible host (modal), render its Close. */
  onClose?: () => void;
}) {
  const { verdict, row } = useOfflineGate(surface);

  if (!verdict.allowed) {
    return (
      <div
        role="alert"
        data-testid="offline-gate-blocked"
        data-offline-surface={surface}
        data-offline-mode={verdict.mode}
        className="rounded-2xl border border-amber-300 bg-amber-50 px-4 py-3 text-amber-950 shadow-sm"
      >
        <p className="font-black">{row.label} — offline</p>
        <p className="mt-1 text-sm font-medium text-amber-800">{verdict.reason}</p>
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            className="mt-2 rounded-lg border border-amber-300 bg-white px-3 py-1.5 text-xs font-semibold text-amber-900 hover:bg-amber-100"
          >
            Close
          </button>
        )}
      </div>
    );
  }

  // Degraded/read-only or substrate-caveat: the banner rides ABOVE the
  // surface; the surface stays usable. Online renders nothing extra.
  const banner =
    verdict.reason ??
    (!verdict.allowed || verdict.mode === "online"
      ? null
      : row.mode === "degraded_readonly"
        ? row.degradedNote ?? null
        : null);

  return (
    <>
      {banner && (
        <div
          data-testid="offline-gate-banner"
          data-offline-surface={surface}
          data-offline-mode={verdict.mode}
          role="status"
          className="rounded-2xl border border-sky-300 bg-sky-50 px-4 py-2 text-sm font-medium text-sky-950"
        >
          {banner}
        </div>
      )}
      {/* mode carrier: machine-readable verdict on the offline path (e2e/test hook), no layout impact */}
      {verdict.mode !== "online" && <span hidden data-offline-mode={verdict.mode} data-offline-surface={surface} />}
      {children}
    </>
  );
}
