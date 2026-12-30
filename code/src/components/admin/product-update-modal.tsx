"use client";

import { locationLabel } from "@/lib/locations/location-label";
import { useEffect, useState } from "react";
import { authFetch } from "@/lib/api/client";
import { useEscapeClose } from "@/lib/hooks/use-escape-close";
import { MAX_CATALOG_ITEMS } from "@/lib/catalog/product-csv";
import {
  describeUpdate, parseUpdateCsv, type ParsedUpdateCsv, type ProductUpdateRow, type UpdateOutcome,
} from "@/lib/catalog/product-update-csv";
import { CsvFilePicker, isCsvFile, NOT_A_CSV, ProblemList, TONE } from "./csv-dialog-parts";

const LABELS: Record<string, string> = {
  current_sku: "SKU in BUPOS", sku: "item number", reorder_point: "reorder point", price: "price (only compared)",
};

export interface UpdateLocation { id: string; label: string }

export function ProductUpdateModal({ onUpdate, onClose, saving }: {
  /** Resolves to null when the person cancels the password prompt. */
  onUpdate: (rows: ProductUpdateRow[], location: UpdateLocation | null, replaceMoved: boolean, before: UpdateOutcome | null) => Promise<UpdateOutcome | null>;
  onClose: (updated: boolean) => void;
  saving: boolean;
}) {
  const [fileName, setFileName] = useState<string | null>(null);
  const [parsed, setParsed] = useState<ParsedUpdateCsv | null>(null);
  const [replaceMoved, setReplaceMoved] = useState(false);
  const [outcome, setOutcome] = useState<UpdateOutcome | null>(null);
  const [error, setError] = useState<string | null>(null);
  // null while loading.
  const [locations, setLocations] = useState<UpdateLocation[] | null>(null);
  const [locationsFailed, setLocationsFailed] = useState(false);
  const [locationId, setLocationId] = useState("");
  // Covers the password prompt too, so Escape there doesn't close this dialog.
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let gone = false;
    void (async () => {
      try {
        const res = await authFetch("/api/locations");
        if (!res.ok) throw new Error();
        const { locations: found } = (await res.json()) as { locations: { id: string; name: string; code: string; city: string | null }[] };
        if (gone) return;
        setLocations(found.map((l) => ({ id: l.id, label: locationLabel(l) })));
        // With several, the person has to say which: a guess would put every count in the wrong store.
        if (found.length === 1) setLocationId(found[0].id);
      } catch {
        if (!gone) setLocationsFailed(true);
      }
    })();
    return () => { gone = true; };
  }, []);

  const locked = busy || saving;
  const close = () => { if (!locked) onClose((outcome?.updated ?? 0) > 0); };
  useEscapeClose(close, !locked);

  const handleFile = async (file: File) => {
    if (locked) return;
    setError(null);
    setParsed(null);
    setReplaceMoved(false);
    setFileName(file.name);
    if (!isCsvFile(file)) { setError(NOT_A_CSV); return; }
    try {
      const result = parseUpdateCsv(await file.text());
      setParsed(result);
      setError(result.error);
    } catch {
      setError("The file could not be read.");
    }
  };

  const rows = parsed && !parsed.error ? parsed.rows : [];
  const pending = outcome ? outcome.remaining : rows;
  const tooMany = rows.length > MAX_CATALOG_ITEMS;
  const withValue = (field: keyof ProductUpdateRow) => rows.filter((r) => r[field] !== undefined).length;
  const location = locations?.find((l) => l.id === locationId) ?? null;
  const needsLocation = Boolean(parsed?.columns.stock || parsed?.columns.reorder_point);
  const summary = outcome && describeUpdate(outcome);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const next = await onUpdate(pending, needsLocation ? location : null, replaceMoved, outcome);
      if (next) setOutcome(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Update failed");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div role="dialog" aria-modal="true" aria-labelledby="csv-update-modal-title" className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div className="w-full max-w-3xl rounded-2xl bg-white shadow-2xl">
        <div className="flex items-center justify-between rounded-t-2xl border-b border-gray-200 px-6 py-4">
          <div>
            <h2 id="csv-update-modal-title" className="text-xl font-bold text-gray-900">Update Items from CSV</h2>
            <p className="mt-1 text-sm text-gray-500">Sets stock, costs, reorder points and item numbers on items already in BUPOS. Names and prices stay as they are.</p>
          </div>
          <button onClick={close} disabled={locked} aria-label="Close dialog" className="ml-4 text-gray-400 hover:text-gray-600">✕</button>
        </div>

        <div className="max-h-[70vh] space-y-6 overflow-y-auto p-6">
          {!outcome && (
            <>
              <CsvFilePicker fileName={fileName} onFile={(file) => void handleFile(file)} />
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-xs text-slate-600">
                <p><span className="font-semibold text-slate-700">To find each item:</span> UPC, item number, or a &quot;BUPOS SKU&quot; column</p>
                <p className="mt-1"><span className="font-semibold text-slate-700">What it can set:</span> stock, cost, reorder point, item number</p>
                <p className="mt-1">QuickBooks POS names such as Item Number, Average Unit Cost and Qty 1 also work. An empty cell changes nothing.</p>
              </div>
            </>
          )}

          {error && <div role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</div>}

          {parsed && !parsed.error && !outcome && (
            <>
              <div className="text-sm text-gray-700">
                <p className="font-semibold">{rows.length.toLocaleString("en-US")} {rows.length === 1 ? "row" : "rows"} ready</p>
                <p className="mt-1">
                  {withValue("stock").toLocaleString("en-US")} with stock, {withValue("cost").toLocaleString("en-US")} with a cost,{" "}
                  {withValue("reorder_point").toLocaleString("en-US")} with a reorder point, {withValue("sku").toLocaleString("en-US")} with an item number
                </p>
              </div>
              {tooMany && (
                <p role="alert" className={`rounded-xl border px-4 py-3 text-sm ${TONE.error}`}>
                  This file has more than {MAX_CATALOG_ITEMS.toLocaleString("en-US")} rows. Split it into smaller files.
                </p>
              )}
              {needsLocation && (
                <div className="text-sm text-gray-700">
                  <label htmlFor="csv-update-location" className="font-semibold">Store this stock belongs to</label>
                  <select
                    id="csv-update-location"
                    value={locationId}
                    disabled={locked || !locations}
                    onChange={(e) => setLocationId(e.target.value)}
                    className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2"
                  >
                    <option value="">{locations || locationsFailed ? "Choose a store" : "Loading stores..."}</option>
                    {locations?.map((l) => <option key={l.id} value={l.id}>{l.label}</option>)}
                  </select>
                  <p className="mt-1 text-xs text-slate-600">Stock and reorder points change at this store only. Costs and item numbers are the same at every store.</p>
                  {locationsFailed && <p role="alert" className="mt-1 text-red-700">The stores could not be loaded. Close this window and try again.</p>}
                </div>
              )}
              {parsed.columns.stock && (
                <div className={`rounded-xl border px-4 py-3 text-sm ${TONE.warning}`}>
                  <label className="flex items-start gap-2">
                    <input type="checkbox" className="mt-1" checked={replaceMoved} disabled={locked} onChange={(e) => setReplaceMoved(e.target.checked)} />
                    <span>Also replace counts that changed in BUPOS after they were loaded, for example by a sale. Leave this off if BUPOS is already in use.</span>
                  </label>
                </div>
              )}
              {parsed.warnings.map((w) => (
                <p key={w} className={`rounded-xl border px-4 py-3 text-sm ${TONE.warning}`}>{w}</p>
              ))}
              <ProblemList title={parsed.problems.length === 1 ? "1 row will be skipped" : `${parsed.problems.length.toLocaleString("en-US")} rows will be skipped`} problems={parsed.problems} />
              <div className="text-xs text-slate-600">
                <p>
                  <span className="font-semibold">Columns matched:</span>{" "}
                  {Object.entries(parsed.columns).map(([field, header]) => `${header} → ${LABELS[field] ?? field}`).join(", ")}
                </p>
                {parsed.ignoredColumns.length > 0 && (
                  <p className="mt-1"><span className="font-semibold">Columns not used:</span> {parsed.ignoredColumns.join(", ")}</p>
                )}
              </div>
            </>
          )}

          {summary && outcome && parsed && (
            <>
              <div role="status" className={`rounded-xl border px-4 py-3 text-sm font-semibold ${TONE[summary.tone]}`}>
                {summary.text}
                {outcome.error && <p className="mt-1 font-normal">{outcome.error}</p>}
              </div>
              {outcome.price_differs > 0 && (
                <p className={`rounded-xl border px-4 py-3 text-sm ${TONE.warning}`}>
                  {outcome.price_differs.toLocaleString("en-US")} {outcome.price_differs === 1 ? "item has" : "items have"} a different price in the file. Prices in BUPOS were not changed.
                </p>
              )}
              <ProblemList title="Rows to look at" problems={[...parsed.problems, ...outcome.notes]} />
            </>
          )}
        </div>

        <div className="flex items-center justify-end gap-3 rounded-b-2xl border-t border-gray-200 px-6 py-4">
          <button onClick={close} disabled={locked} className="rounded-xl border border-gray-300 px-5 py-2.5 text-sm font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-50">
            {outcome ? "Done" : "Cancel"}
          </button>
          {(!outcome || outcome.remaining.length > 0) && (
            <button
              onClick={() => void submit()}
              disabled={locked || tooMany || pending.length === 0 || (needsLocation && !location)}
              className="rounded-xl bg-emerald-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
            >
              {saving ? "Updating..." : outcome ? `Continue with ${pending.length.toLocaleString("en-US")} left` : "Update Items"}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
