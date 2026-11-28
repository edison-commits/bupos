/**
 * WEB-10 ledger presentation layer — the WPF `ReportRangeCsv` conventions as
 * pure functions, shared by the client renderer and the byte-round-trip parity
 * test. No React, no server-only: table cells and CSV cells are THE SAME
 * strings (G5: the export byte-matches the screen by construction).
 */
import { csvCell } from "@/lib/format/csv-sanitize";
import type {
  LedgerDayRow,
  LedgerDrawerRow,
  LedgerHourRow,
  LedgerItemRow,
  LedgerReport,
  LedgerReconRow,
  LedgerTenderRow,
} from "@/lib/reports/ledger";

export type ViewKey = "day" | "hour" | "items" | "tender" | "adjustments" | "drawer";

export interface Matrix {
  columns: string[];
  rows: string[][];
}

function money(n: number): string {
  return n.toFixed(2);
}

/** WPF `SalesCsv.Quantity`: units, up to three decimals, no trailing zeros. */
function qty(n: number): string {
  const fixed = n.toFixed(3);
  return fixed.endsWith(".000") ? fixed.slice(0, -4) : fixed.replace(/0+$/, "").replace(/\.$/, "");
}

function hourText(hour: number): string {
  return String(hour).padStart(2, "0") + ":00";
}

/** WPF `LedgerText`: a leg the books never recorded is said, not zeroed. */
function ledgerText(value: number | null): string {
  return value === null ? "not recorded" : money(value);
}

/** WPF `VarianceText`: a quarter high is +0.25. */
function varianceText(value: number | null): string {
  if (value === null) return "not recorded";
  if (value === 0) return money(0);
  return (value < 0 ? "-" : "+") + money(Math.abs(value));
}

function dayMatrix(rows: LedgerDayRow[]): Matrix {
  return {
    columns: ["day", "sales", "net", "tax", "gross", "returns", "refunded"],
    rows: rows.map((r) => [r.day, String(r.sales), money(r.net), money(r.tax), money(r.gross), String(r.returns), money(r.refunded)]),
  };
}

function hourMatrix(rows: LedgerHourRow[]): Matrix {
  return {
    columns: ["hour", "sales", "net", "tax", "gross", "returns", "refunded"],
    rows: rows.map((r) => [hourText(r.hour), String(r.sales), money(r.net), money(r.tax), money(r.gross), String(r.returns), money(r.refunded)]),
  };
}

function itemMatrix(rows: LedgerItemRow[]): Matrix {
  return {
    columns: ["rank", "sku", "description", "quantity", "gross"],
    rows: rows.map((r) => [String(r.rank), r.sku, r.description, qty(r.quantity), money(r.gross)]),
  };
}

function tenderMatrix(rows: LedgerTenderRow[]): Matrix {
  return {
    columns: ["tender", "transactions", "amount"],
    rows: rows.map((r) => [r.tender, String(r.transactions), money(r.amount)]),
  };
}

function adjustmentMatrix(rows: LedgerReport["adjustments"]): Matrix {
  return {
    columns: ["adjustment", "count", "amount"],
    rows: rows.map((r) => [r.adjustment, String(r.count), money(r.amount)]),
  };
}

function drawerMatrix(rows: LedgerDrawerRow[]): Matrix {
  return {
    columns: ["closed_at_local", "expected", "counted", "variance", "note"],
    rows: rows.map((r) => [r.closedAtLocal, money(r.expected), ledgerText(r.counted), varianceText(r.variance), r.note ?? ""]),
  };
}

function reconMatrix(rows: LedgerReconRow[]): Matrix {
  return {
    columns: ["tender", "transactions", "slip_refs", "unslipped", "duplicated"],
    rows: rows.map((r) => [
      r.ok ? r.tender : `${r.tender} (mismatch)`,
      String(r.tenderRows),
      String(r.slipRefs),
      String(r.unslippedRows),
      String(r.duplicatedRefs),
    ]),
  };
}

export function matrixFor(view: ViewKey, report: LedgerReport): Matrix {
  switch (view) {
    case "day":
      return dayMatrix(report.byDay);
    case "hour":
      return hourMatrix(report.byHour);
    case "items":
      return itemMatrix(report.items);
    case "tender":
      return tenderMatrix(report.tenders);
    case "adjustments":
      return adjustmentMatrix(report.adjustments);
    case "drawer":
      return drawerMatrix(report.drawer);
  }
}

/** WPF `ReportRangeCsv.Write` document: UTF-8 BOM, CRLF rows, final CRLF. */
export function csvBody(matrix: Matrix): string {
  const lines = [matrix.columns, ...matrix.rows].map((row) => row.map(csvCell).join(","));
  return "\uFEFF" + lines.join("\r\n") + "\r\n";
}

/** The runbook §6 tie-out table (screen-only; not part of the WPF export). */
export function reconMatrixOf(rows: LedgerReconRow[]): Matrix {
  return reconMatrix(rows);
}
