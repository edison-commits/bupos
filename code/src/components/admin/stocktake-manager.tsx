"use client";

import { useState, useTransition } from "react";
import { acceptStocktakeAction, cancelStocktakeAction, createStocktakeAction, recordCountAction } from "@/app/admin/stocktake-actions";
import { StocktakeLines } from "@/components/admin/stocktake-lines";
import { authFetch } from "@/lib/api/client";
import type { Category, Employee, Location, Stocktake } from "@/lib/domain/types";
import type { StocktakeSummary, SummaryList } from "@/lib/inventory/back-office-lists";
import { saveFile } from "@/lib/utils/save-file";
// R50/R51: step-up <PasswordGate> on stocktake Accept. Backend
// (stocktake-actions.ts `acceptStocktakeAction`) gates on
// requireStepUp with bucketKey 'stocktake-accept-stepup' — a
// compromised manager cookie could doctor counted_qty on every
// high-value SKU before Accept applies adjustments in ABSOLUTE mode.
import { usePasswordGate } from "@/components/shared/password-gate";
import { useStoreTime } from "@/components/system/store-time-zone";

const STATUS_COLORS: Record<string, string> = {
  in_progress: "bg-blue-100 text-blue-800",
  pending_review: "bg-amber-100 text-amber-800",
  accepted: "bg-emerald-100 text-emerald-800",
  cancelled: "bg-red-100 text-red-800",
};

export function StocktakeManager({
  stocktakes: { rows: stocktakes, countByStatus }, locations, categories, employees,
}: {
  stocktakes: SummaryList<StocktakeSummary, Stocktake["status"]>;
  locations: Location[];
  categories: Category[];
  employees: Employee[];
}) {
  const time = useStoreTime();
  const [showCreate, setShowCreate] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const [promptPassword, passwordGate] = usePasswordGate();

  const locMap = new Map(locations.map((l) => [l.id, l]));
  const empMap = new Map(employees.map((e) => [e.id, e]));
  const total = Object.values(countByStatus).reduce((sum, n) => sum + n, 0);
  const highVarianceCount = stocktakes.reduce((sum, st) => sum + st.highVarianceCount, 0);

  const exportStocktakeCsv = async (stocktakeId: string) => {
    const res = await authFetch(`/api/stocktakes/lines?stocktakeId=${stocktakeId}&format=csv`).catch(() => null);
    if (res?.ok) saveFile(`cycle-count-${stocktakeId.slice(0, 8)}.csv`, await res.blob());
    else window.alert("The count could not be exported. Try again.");
  };

  const saveCount = (fd: FormData) => new Promise<boolean>((resolve) => {
    startTransition(async () => {
      // R75-F: say why a count was not saved instead of dropping the error.
      try {
        await recordCountAction(fd);
      } catch (err) {
        window.alert(`Could not save count: ${err instanceof Error ? err.message : String(err)}`);
        resolve(false);
        return;
      }
      resolve(true);
    });
  });

  return (
    <div className="space-y-4">
      <div className="rounded-2xl border border-emerald-200 bg-emerald-50 px-4 py-3">
        <p className="text-xs font-semibold uppercase tracking-[0.14em] text-emerald-800">Cycle Count Review</p>
        <p className="mt-1 text-sm text-emerald-900">Count stock, explain variance, then manager-accept adjustments into inventory.</p>
      </div>

      {/* Summary */}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
        <div className="rounded-2xl border border-zinc-200 bg-zinc-50 px-4 py-3">
          <p className="text-xs text-zinc-500">Total stocktakes</p>
          <p className="mt-1 text-2xl font-semibold">{total}</p>
        </div>
        <div className="rounded-2xl border border-zinc-200 bg-zinc-50 px-4 py-3">
          <p className="text-xs text-zinc-500">In progress</p>
          <p className="mt-1 text-2xl font-semibold">{countByStatus.in_progress ?? 0}</p>
        </div>
        <div className="rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3">
          <p className="text-xs text-amber-700">Ready for review</p>
          <p className="mt-1 text-2xl font-semibold text-amber-900">{countByStatus.pending_review ?? 0}</p>
        </div>
        <div className="rounded-2xl border border-red-200 bg-red-50 px-4 py-3">
          <p className="text-xs text-red-700">High variance</p>
          <p className="mt-1 text-2xl font-semibold text-red-900">{highVarianceCount}</p>
        </div>
        <div className="rounded-2xl border border-zinc-200 bg-zinc-50 px-4 py-3">
          <p className="text-xs text-zinc-500">Accepted</p>
          <p className="mt-1 text-2xl font-semibold">{countByStatus.accepted ?? 0}</p>
        </div>
      </div>

      {/* Create button */}
      <button
        onClick={() => setShowCreate(!showCreate)}
        className="rounded-2xl bg-zinc-900 px-4 py-2 text-sm font-semibold text-white"
      >
        {showCreate ? "Cancel" : "Start new stocktake"}
      </button>

      {showCreate && (
        <form
          action={(fd) => {
            // R75-F: surface Server Action errors. Prior shape
            // called setShowCreate(false) unconditionally AFTER
            // the await — a thrown error (RBAC reject, open-
            // stocktake conflict, invalid inventory) cleared the
            // form as if success and the user had no way to see
            // what went wrong. Only close the form on success.
            startTransition(async () => {
              try {
                await createStocktakeAction(fd);
                setShowCreate(false);
              } catch (err) {
                window.alert(
                  `Could not start stocktake: ${err instanceof Error ? err.message : String(err)}`,
                );
              }
            });
          }}
          className="rounded-xl border border-zinc-200 bg-white p-4 space-y-3"
        >
          <div className="grid gap-3 md:grid-cols-3">
            <label className="grid gap-1 text-sm font-medium">
              <span>Location</span>
              <select name="locationId" required className="rounded-xl border border-zinc-300 px-3 py-2 text-sm">
                {locations.map((l) => (
                  <option key={l.id} value={l.id}>{l.name}</option>
                ))}
              </select>
            </label>
            <label className="grid gap-1 text-sm font-medium">
              <span>Count type</span>
              <select name="countType" className="rounded-xl border border-zinc-300 px-3 py-2 text-sm">
                <option value="full">Full count</option>
                <option value="cycle">Cycle count (by category)</option>
              </select>
            </label>
            <label className="grid gap-1 text-sm font-medium">
              <span>Category filter (cycle only)</span>
              <select name="categoryFilter" className="rounded-xl border border-zinc-300 px-3 py-2 text-sm">
                <option value="">All categories</option>
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
              </select>
            </label>
          </div>
          <label className="grid gap-1 text-sm font-medium">
            <span>Notes (optional)</span>
            <input name="notes" className="rounded-xl border border-zinc-300 px-3 py-2 text-sm" />
          </label>
          <button type="submit" disabled={isPending} className="rounded-xl bg-emerald-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">
            {isPending ? "Creating..." : "Create stocktake"}
          </button>
        </form>
      )}

      {/* Stocktake list */}
      {stocktakes.length === 0 ? (
        <p className="py-6 text-center text-sm text-zinc-500">No stocktakes yet.</p>
      ) : (
        <div className="space-y-2">
          {stocktakes.map((st) => {
            const loc = locMap.get(st.locationId);
            const emp = empMap.get(st.initiatedBy);
            const isExpanded = selectedId === st.id;

            return (
              <div key={st.id} className="rounded-xl border border-zinc-200 bg-white">
                <button
                  onClick={() => setSelectedId(isExpanded ? null : st.id)}
                  className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left"
                >
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-semibold">{st.countType === "full" ? "Full" : "Cycle"} count — {loc?.name ?? "?"}</span>
                      <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${STATUS_COLORS[st.status]}`}>{st.status.replace(/_/g, " ")}</span>
                    </div>
                    <p className="text-xs text-zinc-500">
                      {emp?.displayName ?? "?"} · {time.date(st.createdAt)} · {st.countedCount}/{st.lineCount} counted · {st.unitVariance} unit variance
                    </p>
                  </div>
                </button>

                {isExpanded && (
                  <div className="border-t border-zinc-100 px-4 py-3 space-y-3">
                    <StocktakeLines stocktakeId={st.id} editable={st.status === "in_progress"} disabled={isPending} onSave={saveCount} />

                    {/* Actions */}
                    {(st.status === "in_progress" || st.status === "pending_review") && (
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          onClick={() => exportStocktakeCsv(st.id)}
                          className="rounded-lg border border-zinc-300 px-3 py-1 text-xs font-medium text-zinc-700 hover:bg-zinc-50"
                        >
                          Export count CSV
                        </button>
                        <button
                          onClick={async () => {
                            // R51: prompt for step-up password before
                            // committing the counted_qty → absolute-
                            // mode adjustments. Cancellation returns
                            // null → bail without calling the action.
                            const pwd = await promptPassword({
                              title: `Accept stocktake and apply adjustments?`,
                              description:
                                "This writes every counted qty to inventory in absolute mode. Can't be undone. Confirm with your password.",
                              confirmLabel: "Accept & apply",
                              confirmVariant: "default",
                            });
                            if (!pwd) return;
                            startTransition(async () => {
                              try {
                                await acceptStocktakeAction(st.id, pwd);
                              } catch (err) {
                                window.alert(err instanceof Error ? err.message : "Failed to accept stocktake");
                              }
                            });
                          }}
                          disabled={isPending || st.countedCount === 0}
                          className="rounded-lg bg-emerald-600 px-3 py-1 text-xs font-semibold text-white disabled:opacity-50"
                        >
                          {st.status === "pending_review" ? "Accept reviewed count" : "Ready for review / accept"}
                        </button>
                        <button
                          onClick={() => {
                            // R74-F: surface server failures. Prior shape fired
                            // the Server Action inside startTransition with no
                            // error path — "cannot cancel accepted stocktake",
                            // RBAC reverts, or revalidation hiccups landed in
                            // the console silently. Wrap in async try/catch +
                            // alert so ops see the reason, parity with the
                            // transfer-manager cancel fix.
                            startTransition(async () => {
                              try {
                                await cancelStocktakeAction(st.id);
                              } catch (e) {
                                window.alert(`Cancel failed: ${e instanceof Error ? e.message : String(e)}`);
                              }
                            });
                          }}
                          disabled={isPending}
                          className="rounded-lg border border-red-300 px-3 py-1 text-xs font-medium text-red-700 hover:bg-red-50 disabled:opacity-50"
                        >
                          Cancel
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
      {/* R51: <PasswordGate> renders nothing when inactive; safe at root. */}
      {passwordGate}
    </div>
  );
}
