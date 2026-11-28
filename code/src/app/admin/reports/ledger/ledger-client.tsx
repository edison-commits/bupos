"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { csvBody, matrixFor, reconMatrixOf, type Matrix, type ViewKey } from "./ledger-format";
import {
  loadLedgerAction,
  type LedgerActionResult,
} from "./actions";
import type {
  LedgerLocation,
  LedgerReport,
} from "@/lib/reports/ledger";

// WEB-10 (t_9606e4b5) — the ledger surface. Every view is ONE string matrix
// (ledger-format.ts): the table renders it and the CSV export emits it, so the
// download is the screen by construction (the WPF rule that the export is the
// report, never a second rendering of it). Headers, money (0.00), quantity
// (0.###, no trailing zeros), hour (HH:00), variance sign and the `not
// recorded` ledger legs are the WPF `ReportRangeCsv`/`SalesCsv` conventions
// verbatim; the export file is UTF-8 with BOM, named
// `bupos-report-<kind>-<yyyymmdd-hhmmss>.csv` exactly as `ReportRangeCsv.Write`
// names them.

const VIEWS: { key: ViewKey; label: string }[] = [
  { key: "day", label: "Day" },
  { key: "hour", label: "Hour" },
  { key: "items", label: "Item" },
  { key: "tender", label: "Tender" },
  { key: "adjustments", label: "Adjustments" },
  { key: "drawer", label: "Drawer" },
];

/** The WPF export stamp: local time, `yyyyMMdd-HHmmss`. */
function exportStamp(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function exportCsv(kind: string, matrix: Matrix): void {
  const blob = new Blob([csvBody(matrix)], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `bupos-report-${kind}-${exportStamp()}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function shiftDays(iso: string, days: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d) + days * 86_400_000);
  return t.toISOString().slice(0, 10);
}

function money(n: number): string {
  return n.toFixed(2);
}

export default function LedgerReportsClient({
  locations,
  today,
}: {
  locations: LedgerLocation[];
  today: string;
}) {
  const [locationId, setLocationId] = useState(locations[0]?.id ?? "");
  const [fromDay, setFromDay] = useState(today);
  const [toDay, setToDay] = useState(today);
  const [view, setView] = useState<ViewKey>("day");
  const [report, setReport] = useState<LedgerReport | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    async (from: string, to: string, loc: string) => {
      if (!loc) return;
      setBusy(true);
      setError(null);
      try {
        const res: LedgerActionResult = await loadLedgerAction({ locationId: loc, fromDay: from, toDay: to });
        if (res.ok && res.report) {
          setReport(res.report);
        } else {
          setError(res.error ?? "The report could not be loaded.");
        }
      } catch (e) {
        setError(e instanceof Error ? e.message : "The report could not be loaded.");
      } finally {
        setBusy(false);
      }
    },
    [],
  );

  // First paint: the org's today, the WPF Today preset.
  useEffect(() => {
    if (locationId) void load(today, today, locationId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [locationId]);

  const preset = (from: string, to: string) => {
    setFromDay(from);
    setToDay(to);
    void load(from, to, locationId);
  };

  const matrix = useMemo(() => (report ? matrixFor(view, report) : null), [report, view]);

  if (locations.length === 0) {
    return (
      <div className="min-h-screen bg-gray-50 p-8">
        <div className="max-w-6xl mx-auto bg-white border border-gray-200 rounded-lg p-6">
          <h1 className="text-2xl font-bold text-gray-900 mb-2">Ledger reports</h1>
          <p className="text-gray-500">No active location to report on.</p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gray-50" data-testid="ledger-root">
      <div className="bg-white border-b border-gray-200">
        <div className="max-w-6xl mx-auto px-6 py-4">
          <h1 className="text-2xl font-bold text-gray-900">Ledger reports</h1>
          <p className="text-sm text-gray-500 mt-1">
            WPF-parity range reports and the drawer reconciliation Z. Days are the org&rsquo;s calendar
            {report ? ` (${report.timezone})` : ""}; the window is half-open [&nbsp;from&nbsp;), its close exclusive.
          </p>
        </div>
      </div>

      <div className="max-w-6xl mx-auto px-6 py-6">
        {/* range picker */}
        <div className="bg-white border border-gray-200 rounded-lg p-4 mb-4 flex flex-wrap items-end gap-3">
          <label className="text-sm text-gray-700">
            Location
            <select
              className="block mt-1 border border-gray-300 rounded px-2 py-1.5 text-sm"
              value={locationId}
              onChange={(e) => {
                setLocationId(e.target.value);
                void load(fromDay, toDay, e.target.value);
              }}
              data-testid="ledger-location"
            >
              {locations.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name}
                </option>
              ))}
            </select>
          </label>
          <label className="text-sm text-gray-700">
            From
            <input
              type="date"
              className="block mt-1 border border-gray-300 rounded px-2 py-1.5 text-sm"
              value={fromDay}
              onChange={(e) => setFromDay(e.target.value)}
              data-testid="ledger-from"
            />
          </label>
          <label className="text-sm text-gray-700">
            To
            <input
              type="date"
              className="block mt-1 border border-gray-300 rounded px-2 py-1.5 text-sm"
              value={toDay}
              onChange={(e) => setToDay(e.target.value)}
              data-testid="ledger-to"
            />
          </label>
          <button
            className="px-4 py-2 rounded bg-gray-900 text-white text-sm font-medium hover:bg-gray-700 disabled:opacity-50"
            onClick={() => void load(fromDay, toDay, locationId)}
            disabled={busy}
            data-testid="ledger-run"
          >
            {busy ? "Loading…" : "Run report"}
          </button>
          <div className="flex gap-2 ml-auto text-sm">
            <button className="px-3 py-1.5 rounded border border-gray-300 hover:bg-gray-100" onClick={() => preset(today, today)} data-testid="ledger-preset-today">
              Today
            </button>
            <button className="px-3 py-1.5 rounded border border-gray-300 hover:bg-gray-100" onClick={() => preset(shiftDays(today, -1), shiftDays(today, -1))} data-testid="ledger-preset-yesterday">
              Yesterday
            </button>
            <button className="px-3 py-1.5 rounded border border-gray-300 hover:bg-gray-100" onClick={() => preset(shiftDays(today, -6), today)} data-testid="ledger-preset-week">
              Last 7 days
            </button>
            <button className="px-3 py-1.5 rounded border border-gray-300 hover:bg-gray-100" onClick={() => preset(`${today.slice(0, 7)}-01`, today)} data-testid="ledger-preset-month">
              This month
            </button>
          </div>
        </div>

        {error && (
          <div className="bg-red-50 border border-red-200 text-red-800 rounded-lg p-4 mb-4 text-sm" data-testid="ledger-error">
            {error}
          </div>
        )}

        {report && (
          <>
            {/* the plan's headline line, verbatim tokens */}
            <div
              className="bg-white border border-gray-200 rounded-lg p-4 mb-4 text-sm text-gray-800 font-medium"
              data-testid="ledger-totals"
            >
              SALES {report.totals.salesCount} ${money(report.totals.salesGross)} &nbsp;·&nbsp; RETURNS{" "}
              {report.totals.returnsCount} ${money(report.totals.returnsGross)} &nbsp;·&nbsp; VOIDS{" "}
              {report.totals.voidsCount} ${money(report.totals.voidsGross)} &nbsp;·&nbsp; NO SALE{" "}
              {report.adjustments.find((a) => a.adjustment === "no-sales")?.count ?? 0}
            </div>

            {/* view tabs */}
            <div className="flex flex-wrap gap-2 mb-4">
              {VIEWS.map((v) => (
                <button
                  key={v.key}
                  className={`px-4 py-2 rounded text-sm font-medium border ${
                    view === v.key ? "bg-gray-900 text-white border-gray-900" : "bg-white text-gray-700 border-gray-300 hover:bg-gray-100"
                  }`}
                  onClick={() => setView(v.key)}
                  aria-pressed={view === v.key}
                  data-testid={`ledger-tab-${v.key}`}
                >
                  {v.label}
                </button>
              ))}
              <button
                className="ml-auto px-4 py-2 rounded text-sm font-medium bg-emerald-700 text-white hover:bg-emerald-600 disabled:opacity-50"
                onClick={() => matrix && exportCsv(view, matrix)}
                disabled={!matrix}
                data-testid={`ledger-export-${view}`}
              >
                Export CSV
              </button>
            </div>

            {matrix && (
              <div className="bg-white border border-gray-200 rounded-lg overflow-x-auto">
                <table className="min-w-full text-sm" data-testid={`ledger-table-${view}`}>
                  <thead>
                    <tr className="bg-gray-100 text-left text-gray-600">
                      {matrix.columns.map((c) => (
                        <th key={c} className="px-3 py-2 font-semibold whitespace-nowrap">
                          {c}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {matrix.rows.length === 0 ? (
                      <tr>
                        <td className="px-3 py-3 text-gray-400" colSpan={matrix.columns.length}>
                          No rows in this window.
                        </td>
                      </tr>
                    ) : (
                      matrix.rows.map((row, i) => (
                        <tr key={i} className={i % 2 ? "bg-gray-50" : "bg-white"}>
                          {row.map((cell, j) => (
                            <td key={j} className="px-3 py-1.5 whitespace-nowrap text-gray-800">
                              {cell}
                            </td>
                          ))}
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            )}

            {/* the runbook §6 tie-out, surfaced on the Z (ADR-0002) */}
            {view === "drawer" && (
              <>
                <h2 className="text-sm font-semibold text-gray-700 mt-6 mb-2">
                  Reconciliation — slip refs vs tenders
                </h2>
                <div className="bg-white border border-gray-200 rounded-lg overflow-x-auto">
                  <table className="min-w-full text-sm" data-testid="ledger-table-reconciliation">
                    <thead>
                      <tr className="bg-gray-100 text-left text-gray-600">
                        {reconMatrixOf(report.recon).columns.map((c) => (
                          <th key={c} className="px-3 py-2 font-semibold">
                            {c}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {(() => {
                        const rm = reconMatrixOf(report.recon);
                        if (rm.rows.length === 0)
                          return (
                            <tr>
                              <td className="px-3 py-3 text-gray-400" colSpan={5}>
                                No tender rows in this window.
                              </td>
                            </tr>
                          );
                        return rm.rows.map((row, i) => (
                          <tr key={i} className={i % 2 ? "bg-gray-50" : "bg-white"}>
                            {row.map((cell, j) => (
                              <td key={j} className="px-3 py-1.5 text-gray-800">
                                {cell}
                              </td>
                            ))}
                          </tr>
                        ));
                      })()}
                    </tbody>
                  </table>
                </div>
                <p className="text-xs text-gray-400 mt-2">
                  A tender without a slip, or a slip ref shared by several rows, is a mismatch — the tie-out must
                  count equal in both directions.
                </p>
              </>
            )}

            {view === "drawer" && report.drawer.some((d) => d.storedExpected !== null && d.storedExpected !== d.expected) && (
              <div className="mt-3 text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded p-3" data-testid="ledger-drift">
                One or more shifts re-derive an expected cash different from the stored Z — see expected vs the
                certified value per row.
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
