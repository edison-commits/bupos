"use client";

import { useEffect, useState } from "react";
import { clockInAction } from "@/app/register/actions";
import { BackToRealRegister } from "@/components/register/practice-entry";
import { OfflineSurfaceGate } from "@/components/register/offline-surface-gate";
// AUTH-1 2026-12-15: server-derived BP_AUTH_BYPASS flag via context (remove on restore).
import { useAuthBypass } from "@/components/auth/auth-bypass-context";

/**
 * "Tap your name" register sign-in: pick a store, then tap your name to
 * clock in. Cashiers clock in instantly (no PIN). Owner/manager names are
 * PIN-gated — tapping one opens a keypad and the PIN is posted alongside
 * {locationId, employeeId, deviceId} so a cashier can't assume manager
 * privileges just by tapping a manager's name. The deviceId comes from
 * localStorage (device-bind for the register session); the server also
 * synthesizes one if it's somehow empty.
 */

interface Employee {
  id: string;
  name: string;
  role: string;
}
interface Store {
  id: string;
  name: string;
  employees: Employee[];
}

const ROLE_LABEL: Record<string, string> = {
  owner: "Owner",
  manager: "Manager",
  cashier: "Cashier",
  inventory_clerk: "Inventory",
};

// Elevated roles must enter their PIN; cashiers tap straight through.
function requiresPin(role: string): boolean {
  return role === "owner" || role === "manager";
}

/** The store this device last signed in at, so the next cashier can't pick the wrong one by habit. */
const LAST_STORE_KEY = "pos_last_store";

function readLastStore(stores: Store[]): string | null {
  try {
    const last = localStorage.getItem(LAST_STORE_KEY);
    return stores.some((s) => s.id === last) ? last : null;
  } catch {
    return null;
  }
}

function getDeviceId(): string {
  if (typeof window === "undefined") return "";
  const stored = localStorage.getItem("pos_device_id");
  if (stored) return stored;
  const generated = crypto.randomUUID();
  localStorage.setItem("pos_device_id", generated);
  return generated;
}

export function StoreClockIn({ stores, storeToken }: { stores: Store[]; storeToken: string }) {
  const [deviceId, setDeviceId] = useState("");
  // Auto-select when there's only one store (skip the picker).
  const [selectedId, setSelectedId] = useState<string | null>(
    stores.length === 1 ? stores[0].id : null,
  );
  const [submitting, setSubmitting] = useState(false);
  // When a manager/owner is tapped, collect their PIN before submitting.
  const [pinFor, setPinFor] = useState<Employee | null>(null);
  const [pin, setPin] = useState("");
  // AUTH-1 2026-12-15: temporary BP_AUTH_BYPASS relaxes the client-side manager PIN pad —
  // elevated names tap straight through exactly like cashiers; the server still re-validates
  // row/permission/org and only skips the secret compare.
  const authBypass = useAuthBypass();

  useEffect(() => {
    setDeviceId(getDeviceId());
    setSelectedId((current) => current ?? readLastStore(stores));
    // Once, when the page opens. Afterwards the cashier's own choice counts.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const rememberStore = () => {
    setSubmitting(true);
    try {
      if (selectedId) localStorage.setItem(LAST_STORE_KEY, selectedId);
    } catch {
      // Without storage the store is asked for again next time.
    }
  };

  // SEC-AUDIT7-CRIT1: the terminal must be opened via its signed per-store
  // link (`/register?store=<token>`). Without a valid token the page passes
  // an empty string and we show a setup notice instead of any roster — this
  // is what prevents the shared /register URL from listing every tenant.
  if (!storeToken) {
    return (
      <div className="grid gap-2">
        <h2 className="text-2xl font-semibold">This terminal isn&apos;t set up yet</h2>
        <p className="text-sm text-zinc-600">
          Open this register from your store&apos;s setup link (your manager can
          copy it from Admin → Settings → Register terminal link), or sign in
          from the admin area.
        </p>
        <BackToRealRegister />
      </div>
    );
  }

  if (stores.length === 0) {
    return (
      <p className="text-sm text-zinc-600">
        No one at this store can open a register yet. Add a location and
        register-capable employees in the admin area first.
      </p>
    );
  }

  const store = selectedId ? stores.find((s) => s.id === selectedId) ?? null : null;

  // ── Step 1: pick a store ──
  if (!store) {
    return (
      <div className="grid gap-4">
        <div className="rounded-2xl border border-emerald-100 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
          <span className="font-semibold">Step 1 of 2 already done:</span> this terminal is connected. Pick the store and you&apos;ll be ready to sell.
        </div>
        <div>
          <h2 className="text-2xl font-semibold">Choose your store</h2>
          <p className="mt-1 text-sm text-zinc-500">Pick where you&apos;re working today. Most registers only need this once.</p>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          {stores.map((s) => (
            <button
              key={s.id}
              type="button"
              data-testid="store-card"
              onClick={() => setSelectedId(s.id)}
              className="touch-button rounded-2xl border border-zinc-200 bg-white px-5 py-6 text-left shadow-sm transition hover:border-[var(--surface-accent)] hover:shadow-md"
            >
              <span className="block text-lg font-semibold">{s.name}</span>
              <span className="mt-1 block text-sm text-zinc-500">
                {s.employees.length} {s.employees.length === 1 ? "person" : "people"}
              </span>
            </button>
          ))}
        </div>
      </div>
    );
  }

  // ── Step 2b: manager / owner PIN entry ──
  if (pinFor) {
    const press = (d: string) => setPin((p) => (p.length >= 12 ? p : p + d));
    const backspace = () => setPin((p) => p.slice(0, -1));
    const clearPin = () => setPin("");
    const keyClass =
      "touch-button rounded-xl border border-zinc-200 bg-white py-5 text-2xl font-semibold text-zinc-800 shadow-sm transition hover:border-[var(--surface-accent)] hover:shadow active:scale-[0.98] disabled:opacity-50";
    return (
      // OFF-5: session open is a server row (no local ledger of record) —
      // offline the unlock renders the matrix blocking reason, never a
      // dead submit button.
      <OfflineSurfaceGate surface="session_open">
      <div className="grid gap-5">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h2 className="text-2xl font-semibold">{pinFor.name}</h2>
            <p className="mt-1 text-sm text-zinc-500">
              {ROLE_LABEL[pinFor.role] ?? pinFor.role} — enter your PIN to clock in.
            </p>
          </div>
          <button
            type="button"
            data-testid="pin-back"
            onClick={() => {
              setPinFor(null);
              setPin("");
              setSubmitting(false);
            }}
            className="flex-shrink-0 text-sm font-medium text-[var(--surface-accent)] hover:underline"
          >
            ← Back
          </button>
        </div>

        {/* Masked PIN display */}
        <div className="flex min-h-[1.5rem] items-center justify-center gap-2.5" aria-hidden="true">
          {pin.length === 0 ? (
            <span className="text-sm text-zinc-400">Enter PIN</span>
          ) : (
            Array.from({ length: pin.length }).map((_, i) => (
              <span key={i} className="h-3.5 w-3.5 rounded-full bg-[var(--surface-accent)]" />
            ))
          )}
        </div>

        <form data-testid="pin-keypad" action={clockInAction} onSubmit={rememberStore} className="grid gap-4">
          <input type="hidden" name="locationId" value={store.id} />
          <input type="hidden" name="employeeId" value={pinFor.id} />
          <input type="hidden" name="deviceId" value={deviceId} />
          <input type="hidden" name="storeToken" value={storeToken} />
          <input type="hidden" name="pin" value={pin} />

          <div className="grid grid-cols-3 gap-3">
            {["1", "2", "3", "4", "5", "6", "7", "8", "9"].map((d) => (
              <button key={d} type="button" data-testid="pin-key" disabled={submitting} onClick={() => press(d)} className={keyClass}>
                {d}
              </button>
            ))}
            <button type="button" disabled={submitting || pin.length === 0} onClick={backspace} className={keyClass} aria-label="Backspace">
              ⌫
            </button>
            <button key="0" type="button" data-testid="pin-key" disabled={submitting} onClick={() => press("0")} className={keyClass}>
              0
            </button>
            <button type="button" disabled={submitting || pin.length === 0} onClick={clearPin} className={`${keyClass} text-base`}>
              Clear
            </button>
          </div>

          <button
            type="submit"
            data-testid="pin-submit"
            disabled={submitting || pin.length === 0}
            className="touch-button w-full rounded-xl bg-[var(--surface-accent)] py-4 text-base font-semibold text-white shadow-sm transition hover:brightness-110 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {submitting ? (
              <span className="inline-flex items-center gap-2">
                <span className="inline-block h-4 w-4 animate-spin rounded-full border-2 border-white/60 border-t-transparent" />
                Clocking you in…
              </span>
            ) : (
              "Clock in"
            )}
          </button>
        </form>
      </div>
      </OfflineSurfaceGate>
    );
  }

  // ── Step 2: tap your name ──
  return (
    // OFF-5: same session_open contract for the cashier lane — every
    // clock-in form here is a server action; offline shows the block, not
    // a dead form.
    <OfflineSurfaceGate surface="session_open">
    <div className="grid gap-4">
      <div className="rounded-2xl border border-emerald-100 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
        <span className="font-semibold">Step 2 of 2:</span> choose your name and this register is ready to sell.
      </div>
      <div className="flex items-center justify-between gap-3">
        <div>
          <h2 className="text-2xl font-semibold">Who&apos;s working?</h2>
          <p className="mt-1 text-base text-zinc-600">
            <strong className="text-zinc-900" data-testid="clock-in-store">{store.name}</strong>: tap your name to clock in.
          </p>
        </div>
        {stores.length > 1 ? (
          <button
            type="button"
            data-testid="change-store"
            onClick={() => {
              setSelectedId(null);
              setSubmitting(false);
            }}
            className="flex-shrink-0 text-sm font-medium text-[var(--surface-accent)] hover:underline"
          >
            ← Change store
          </button>
        ) : null}
      </div>

      {store.employees.length === 0 ? (
        <p className="text-sm text-zinc-600">No one is assigned to this store yet.</p>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2">
          {store.employees.map((e) =>
            requiresPin(e.role) && !authBypass ? (
              // Manager/owner — open the PIN keypad instead of submitting.
              <button
                key={e.id}
                type="button"
                data-testid="clock-in-name"
                data-role={e.role}
                disabled={submitting}
                onClick={() => {
                  setPin("");
                  setPinFor(e);
                }}
                className="touch-button w-full rounded-2xl border border-zinc-200 bg-white px-5 py-5 text-left shadow-sm transition hover:border-[var(--surface-accent)] hover:shadow-md disabled:opacity-50"
              >
                <span className="flex items-center justify-between gap-2">
                  <span className="block text-lg font-semibold">{e.name}</span>
                  <span className="flex-shrink-0 rounded-full bg-zinc-100 px-2 py-0.5 text-[0.7rem] font-medium uppercase tracking-wide text-zinc-500">
                    PIN
                  </span>
                </span>
                <span className="mt-0.5 block text-sm text-zinc-500">{ROLE_LABEL[e.role] ?? e.role}</span>
              </button>
            ) : (
              // Cashier — tap to clock in, no PIN.
              <form key={e.id} action={clockInAction} onSubmit={rememberStore}>
                <input type="hidden" name="locationId" value={store.id} />
                <input type="hidden" name="employeeId" value={e.id} />
                <input type="hidden" name="deviceId" value={deviceId} />
                <input type="hidden" name="storeToken" value={storeToken} />
                <button
                  type="submit"
                  data-testid="clock-in-name"
                  data-role={e.role}
                  // Until the device id is read, a tap would post an empty one,
                  // and the register would not find its own open drawer.
                  disabled={submitting || !deviceId}
                  className="touch-button w-full rounded-2xl border border-zinc-200 bg-white px-5 py-5 text-left shadow-sm transition hover:border-[var(--surface-accent)] hover:shadow-md disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  <span className="block text-lg font-semibold">{e.name}</span>
                  <span className="mt-0.5 block text-sm text-zinc-500">{ROLE_LABEL[e.role] ?? e.role}</span>
                  <span className="mt-2 inline-flex rounded-full bg-emerald-50 px-2 py-0.5 text-[0.7rem] font-medium uppercase tracking-wide text-emerald-700">
                    No PIN needed
                  </span>
                </button>
              </form>
            ),
          )}
        </div>
      )}

      {submitting ? (
        <p className="flex items-center gap-2 rounded-2xl bg-zinc-100 px-4 py-3 text-sm text-zinc-600">
          <span className="inline-block h-3.5 w-3.5 animate-spin rounded-full border-2 border-zinc-400 border-t-transparent" />
          Clocking you in…
        </p>
      ) : null}
    </div>
    </OfflineSurfaceGate>
  );
}
