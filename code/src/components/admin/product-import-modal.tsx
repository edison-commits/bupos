"use client";

import { useState } from "react";
import { formatCurrency } from "@/lib/format";
import { useEscapeClose } from "@/lib/hooks/use-escape-close";
import {
  describeOutcome, MAX_CATALOG_ITEMS, parseProductCsv,
  type ImportOutcome, type ImportProblem, type ParsedProductCsv, type ProductImportRow,
} from "@/lib/catalog/product-csv";

const TONE = {
  success: "bg-emerald-50 border-emerald-200 text-emerald-900",
  warning: "bg-amber-50 border-amber-200 text-amber-900",
  error: "bg-red-50 border-red-200 text-red-800",
} as const;

function ProblemList({ title, problems }: { title: string; problems: ImportProblem[] }) {
  if (problems.length === 0) return null;
  return (
    <div className="rounded-xl border border-amber-200 bg-amber-50 p-4">
      <p className="text-sm font-semibold text-amber-900">{title}</p>
      <ul className="mt-2 max-h-48 space-y-1 overflow-y-auto text-xs text-amber-900">
        {problems.map((p, i) => (
          <li key={`${p.row}-${i}`}>Row {p.row}, {p.name}: {p.message}</li>
        ))}
      </ul>
    </div>
  );
}

export function ProductImportModal({
  onImport,
  onClose,
  saving,
}: {
  /** Resolves to null when the person cancels the password prompt. */
  onImport: (rows: ProductImportRow[]) => Promise<ImportOutcome | null>;
  onClose: (imported: boolean) => void;
  saving: boolean;
}) {
  const [dragOver, setDragOver] = useState(false);
  const [fileName, setFileName] = useState<string | null>(null);
  const [parsed, setParsed] = useState<ParsedProductCsv | null>(null);
  const [inStockOnly, setInStockOnly] = useState(false);
  const [outcome, setOutcome] = useState<ImportOutcome | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Covers the password prompt as well as the request, so Escape on the
  // prompt doesn't close this dialog underneath it.
  const [busy, setBusy] = useState(false);

  const locked = busy || saving;
  const close = () => { if (!locked) onClose((outcome?.created ?? 0) > 0); };
  useEscapeClose(close, !locked);

  const handleFile = async (file: File) => {
    if (locked) return;
    setError(null);
    setParsed(null);
    setInStockOnly(false);
    setOutcome(null);
    setFileName(file.name);
    if (!/\.csv$/i.test(file.name)) {
      setError("This is not a CSV file. In Excel, choose File, Save As, then CSV UTF-8, and pick that file here.");
      return;
    }
    try {
      const result = parseProductCsv(await file.text());
      setParsed(result);
      setError(result.error);
    } catch {
      setError("The file could not be read.");
    }
  };

  const submit = async (rows: ProductImportRow[]) => {
    setBusy(true);
    setError(null);
    try {
      const next = await onImport(rows);
      if (!next) return;
      // Continuing after a failure adds to what was already imported.
      setOutcome((prev) => ({
        ...next,
        created: (prev?.created ?? 0) + next.created,
        stockUnits: (prev?.stockUnits ?? 0) + next.stockUnits,
        locationName: next.locationName || prev?.locationName || "",
        skipped: [...(prev?.skipped ?? []), ...next.skipped],
      }));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Import failed");
    } finally {
      setBusy(false);
    }
  };

  const summary = outcome && parsed ? describeOutcome(outcome, parsed.problems.length) : null;
  const readable = parsed && !parsed.error ? parsed.rows : [];
  const inStock = readable.filter((r) => (r.stock ?? 0) > 0);
  const chosen = inStockOnly ? inStock : readable;
  const pending = outcome ? outcome.remaining : chosen;
  const tooMany = !outcome && chosen.length > MAX_CATALOG_ITEMS;

  return (
    <div role="dialog" aria-modal="true" aria-labelledby="csv-import-modal-title" className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div className="w-full max-w-3xl rounded-2xl bg-white shadow-2xl">
        <div className="flex items-center justify-between rounded-t-2xl border-b border-gray-200 px-6 py-4">
          <div>
            <h2 id="csv-import-modal-title" className="text-xl font-bold text-gray-900">Import Products from CSV</h2>
            <p className="mt-1 text-sm text-gray-500">Adds new items with their prices and stock counts.</p>
          </div>
          <button onClick={close} disabled={locked} aria-label="Close dialog" className="ml-4 text-gray-400 hover:text-gray-600">✕</button>
        </div>

        <div className="max-h-[70vh] space-y-6 overflow-y-auto p-6">
          {!outcome && (
            <>
              <label
                onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
                onDragLeave={() => setDragOver(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragOver(false);
                  const file = e.dataTransfer.files[0];
                  if (file) void handleFile(file);
                }}
                className={`flex cursor-pointer flex-col items-center justify-center rounded-2xl border-2 border-dashed p-8 transition-colors focus-within:border-emerald-500 ${
                  dragOver ? "border-emerald-500 bg-emerald-50" : "border-gray-300 hover:border-emerald-400 hover:bg-gray-50"
                }`}
              >
                <span className="text-base font-semibold text-gray-700">
                  {fileName ? `Selected: ${fileName}` : "Drop your CSV file here, or click to browse"}
                </span>
                <input
                  type="file"
                  accept=".csv,text/csv"
                  className="sr-only"
                  aria-label="CSV file"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    // Cleared so the same file can be picked again after a fix.
                    e.target.value = "";
                    if (file) void handleFile(file);
                  }}
                />
              </label>
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-xs text-slate-600">
                <p><span className="font-semibold text-slate-700">Required columns:</span> name, sku, price</p>
                <p className="mt-1"><span className="font-semibold text-slate-700">Optional:</span> stock, category, size, color, cost, barcode, reorder point, description, image url, active</p>
                <p className="mt-1">QuickBooks POS names such as Item Name, Item Number, Regular Price and Qty 1 also work.</p>
              </div>
            </>
          )}

          {error && <div role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</div>}

          {parsed && !parsed.error && !outcome && (
            <>
              <p className="text-sm font-semibold text-gray-700">
                {chosen.length.toLocaleString("en-US")} {chosen.length === 1 ? "item" : "items"} ready to import, {parsed.stockUnits.toLocaleString("en-US")} in stock
              </p>
              {parsed.columns.stock && inStock.length < readable.length && (
                <label className="flex items-center gap-2 text-sm text-gray-700">
                  <input type="checkbox" checked={inStockOnly} disabled={locked} onChange={(e) => setInStockOnly(e.target.checked)} />
                  Only items in stock ({inStock.length.toLocaleString("en-US")} of {readable.length.toLocaleString("en-US")})
                </label>
              )}
              {tooMany && (
                <p role="alert" className={`rounded-xl border px-4 py-3 text-sm ${TONE.error}`}>
                  The register can handle {MAX_CATALOG_ITEMS.toLocaleString("en-US")} items. Leave out items you no longer sell, then try again.
                </p>
              )}
              {parsed.warnings.map((w) => (
                <p key={w} className={`rounded-xl border px-4 py-3 text-sm ${TONE.warning}`}>{w}</p>
              ))}
              <ProblemList title={parsed.problems.length === 1 ? "1 row will be skipped" : `${parsed.problems.length} rows will be skipped`} problems={parsed.problems} />
              <div className="text-xs text-slate-600">
                <p>
                  <span className="font-semibold">Columns matched:</span>{" "}
                  {Object.entries(parsed.columns).map(([field, header]) => `${header} → ${field.replace("_", " ")}`).join(", ")}
                </p>
                {parsed.ignoredColumns.length > 0 && (
                  <p className="mt-1"><span className="font-semibold">Columns not used:</span> {parsed.ignoredColumns.join(", ")}</p>
                )}
              </div>
              {chosen.length > 0 && (
                <div className="overflow-x-auto rounded-xl border border-gray-200">
                  <table className="w-full text-xs">
                    <caption className="px-3 py-2 text-left font-semibold text-gray-700">First {Math.min(5, chosen.length)} items</caption>
                    <thead>
                      <tr className="bg-gray-50 text-left text-gray-600">
                        {["Name", "SKU", "Category", "Size", "Color", "Barcode"].map((h) => <th key={h} className="px-3 py-2">{h}</th>)}
                        <th className="px-3 py-2 text-right">Price</th>
                        <th className="px-3 py-2 text-right">Stock</th>
                      </tr>
                    </thead>
                    <tbody>
                      {chosen.slice(0, 5).map((r) => (
                        <tr key={r.row_number} className="border-t border-gray-100 text-gray-700">
                          {[r.name, r.sku, r.category, r.size, r.color, r.barcode].map((v, i) => <td key={i} className="px-3 py-2">{v ?? ""}</td>)}
                          <td className="px-3 py-2 text-right">{formatCurrency(r.price)}</td>
                          <td className="px-3 py-2 text-right">{r.stock ?? 0}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </>
          )}

          {summary && outcome && parsed && (
            <>
              <div role="status" className={`rounded-xl border px-4 py-3 text-sm font-semibold ${TONE[summary.tone]}`}>
                {summary.text}
                {outcome.error && <p className="mt-1 font-normal">{outcome.error}</p>}
              </div>
              <ProblemList title="Rows not imported" problems={[...parsed.problems, ...outcome.skipped]} />
            </>
          )}
        </div>

        <div className="flex items-center justify-end gap-3 rounded-b-2xl border-t border-gray-200 px-6 py-4">
          <button onClick={close} disabled={locked} className="rounded-xl border border-gray-300 px-5 py-2.5 text-sm font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-50">
            {outcome ? "Done" : "Cancel"}
          </button>
          {(!outcome || outcome.remaining.length > 0) && (
            <button
              onClick={() => void submit(pending)}
              disabled={locked || tooMany || pending.length === 0}
              className="rounded-xl bg-emerald-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
            >
              {saving ? "Importing..." : outcome ? `Continue with ${pending.length} left` : "Import Products"}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
