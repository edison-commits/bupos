"use client";

import { useEffect, useState } from "react";
import { authFetch } from "@/lib/api/client";
import { PRACTICE_MANAGER_PIN } from "@/lib/practice/constants";
import { useStoreTime } from "@/components/system/store-time-zone";

type Practice = { organizationId: string; createdAt: string } | null;

/** Settings: set up practice mode, or start it over from today's catalog. */
export function PracticeCompanyCard() {
  const time = useStoreTime();
  const [practice, setPractice] = useState<Practice | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    authFetch("/api/practice-company", { cache: "no-store" })
      .then(async (r) => {
        if (!r.ok) throw new Error();
        return (await r.json()) as { practice: Practice };
      })
      .then((d) => { if (!cancelled) setPractice(d.practice); })
      .catch(() => { if (!cancelled) setError("Could not check practice mode. Reload the page."); });
    return () => { cancelled = true; };
  }, []);

  const run = async (action: "create" | "reset") => {
    setBusy(true);
    setError(null);
    try {
      const r = await authFetch("/api/practice-company", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      const d = (await r.json().catch(() => ({}))) as { practice?: Practice; error?: string };
      if (!r.ok || !d.practice) throw new Error(d.error);
      setPractice(d.practice);
      setConfirming(false);
    } catch (e) {
      setError((e instanceof Error && e.message) || "Practice mode was not changed. Try again.");
    } finally {
      setBusy(false);
    }
  };

  const primary = "rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50";
  const secondary = "rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-semibold text-gray-800 hover:bg-gray-50 disabled:opacity-50";

  return (
    <div className="rounded-lg border border-gray-200 bg-white p-6 shadow-sm" data-testid="practice-company-card">
      <h2 className="text-lg font-bold text-gray-900">Practice mode</h2>
      <p className="mt-1 text-sm text-gray-600">
        Lets staff practice on the register with a separate copy of your items
        and prices. Practice sales never change your real stock, cash, reports
        or customers.
      </p>
      {practice === null && (
        <button type="button" className={`mt-3 ${primary}`} disabled={busy} onClick={() => run("create")} data-testid="practice-create">
          {busy ? "Setting up…" : "Set up practice mode"}
        </button>
      )}
      {practice && (
        <div className="mt-3 grid gap-3 text-sm text-gray-700">
          <p data-testid="practice-ready">
            Ready. Copied from your catalog on {time.dateTime(practice.createdAt)}. Staff
            open it with the Practice mode button on the register&apos;s clock-in
            screen. The practice manager&apos;s PIN is {PRACTICE_MANAGER_PIN}.
          </p>
          {confirming ? (
            <div className="flex flex-wrap items-center gap-2">
              <span className="w-full">
                This makes a new copy of today&apos;s items and prices, and signs out
                anyone who is practicing.
              </span>
              <button type="button" className={primary} disabled={busy} onClick={() => run("reset")} data-testid="practice-reset-confirm">
                {busy ? "Starting over…" : "Start over"}
              </button>
              <button type="button" className={secondary} disabled={busy} onClick={() => setConfirming(false)}>
                Cancel
              </button>
            </div>
          ) : (
            <button type="button" className={`justify-self-start ${secondary}`} onClick={() => setConfirming(true)} data-testid="practice-reset">
              Start over with today&apos;s catalog
            </button>
          )}
        </div>
      )}
      {error && <p className="mt-3 text-sm text-red-700" role="alert">{error}</p>}
    </div>
  );
}
