/**
 * Reads a file that updates items already in BUPOS: stock, cost, reorder point
 * and item number. Names, prices, sizes and colors are never changed.
 *
 * Shared by the update dialog on /admin/products and its tests.
 */
import { barcodeKey } from "./barcode";
import {
  batchRows, cellText, HEADER_ALIASES, isShortenedBarcode, matchColumns, MAX_IMPORT_STOCK, MAX_MONEY, MAX_TEXT,
  parseCsv, parseNumber, type ImportProblem,
} from "./product-csv";

export interface ProductUpdateRow {
  /** Line in the file as a spreadsheet shows it (the header is row 1). */
  row_number: number;
  /** Only used in messages. */
  name?: string;
  /** The SKU the item has in BUPOS now, for items with no barcode. */
  current_sku?: string;
  barcode?: string;
  /** The item number it should have. */
  sku?: string;
  /** Compared with BUPOS and reported when different. Never saved. */
  price?: number;
  cost?: number;
  stock?: number;
  reorder_point?: number;
}

type Field = Exclude<keyof ProductUpdateRow, "row_number">;

const ALIASES: Record<Field, string[]> = {
  name: HEADER_ALIASES.name,
  current_sku: ["bupossku", "currentsku"],
  barcode: HEADER_ALIASES.barcode,
  sku: HEADER_ALIASES.sku,
  price: HEADER_ALIASES.price,
  cost: HEADER_ALIASES.cost,
  stock: HEADER_ALIASES.stock,
  reorder_point: HEADER_ALIASES.reorder_point,
};

/**
 * Items imported before their item number was known got a stand-in SKU: QB-
 * and the row number in that file. Only a stand-in is replaced by an item
 * number, so a SKU someone chose is kept.
 */
export const isStandInSku = (sku: string) => /^QB-\d{5}$/i.test(sku);

export interface ParsedUpdateCsv {
  /** Stops the update outright. */
  error: string | null;
  rows: ProductUpdateRow[];
  problems: ImportProblem[];
  warnings: string[];
  columns: Partial<Record<Field, string>>;
  ignoredColumns: string[];
}

export function parseUpdateCsv(text: string): ParsedUpdateCsv {
  const out: ParsedUpdateCsv = { error: null, rows: [], problems: [], warnings: [], columns: {}, ignoredColumns: [] };
  const stop = (error: string) => ({ ...out, error });
  let records: ReturnType<typeof parseCsv>;
  try {
    records = parseCsv(text);
  } catch (err) {
    return stop(err instanceof Error ? err.message : "The file could not be read.");
  }
  if (records.length < 2) return stop("The file needs a header row and at least one item row.");

  const { index, columns, ignoredColumns } = matchColumns(records[0].cells, ALIASES);
  Object.assign(out, { columns, ignoredColumns });
  if (index.barcode === undefined && index.sku === undefined && index.current_sku === undefined) {
    return stop("The file needs a UPC or Item Number column, to find each item in BUPOS.");
  }
  // An item number alone changes something only when another column finds the item.
  const findsByOther = index.barcode !== undefined || index.current_sku !== undefined;
  const changes = index.stock !== undefined || index.cost !== undefined || index.reorder_point !== undefined
    || (index.sku !== undefined && findsByOther);
  if (!changes) return stop("The file has nothing to update. It needs a column for stock, cost, reorder point or item number.");

  let belowZero = 0;
  const seen = new Map<string, number>();
  for (const { line, cells } of records.slice(1)) {
    const get = (f: Field) => (index[f] === undefined ? "" : cellText(cells[index[f]!]).trim());
    const row: ProductUpdateRow = { row_number: line };
    const reject = (message: string) => out.problems.push({ row: line, name: get("name") || "(no name)", message });

    for (const f of ["name", "current_sku", "barcode", "sku"] as const) if (get(f)) row[f] = get(f);
    if (!row.current_sku && !row.barcode && !row.sku) { reject("No UPC or item number to find it by"); continue; }
    if ([row.name, row.current_sku, row.barcode, row.sku].some((v) => v && v.length > MAX_TEXT)) {
      reject(`A value is longer than ${MAX_TEXT} characters`); continue;
    }
    if (row.barcode && isShortenedBarcode(row.barcode)) {
      reject(`Barcode "${row.barcode}" was shortened by Excel. Format that column as a number with no decimals and save again`);
      continue;
    }

    // Checked here because a large file is sent in several requests.
    const key = row.current_sku?.toLowerCase() ?? (row.barcode ? barcodeKey(row.barcode) : row.sku!.toLowerCase());
    if (seen.has(key)) { reject(`The same item is also on row ${seen.get(key)}. Only that row is used`); continue; }
    seen.set(key, line);

    // An empty cell leaves that value as it is in BUPOS.
    let bad: string | null = null;
    const number = (f: "stock" | "reorder_point" | "cost", label: string, ok: (n: number) => boolean) => {
      const raw = get(f);
      if (raw === "" || bad) return undefined;
      const n = parseNumber(raw);
      if (n === null || !ok(n)) { bad = `${label} "${raw}" is not a valid ${f === "cost" ? "amount" : "whole number"}`; return undefined; }
      return n;
    };
    const count = (n: number) => Number.isInteger(n) && Math.abs(n) <= MAX_IMPORT_STOCK;
    row.stock = number("stock", "Stock", count);
    row.reorder_point = number("reorder_point", "Reorder point", (n) => count(n) && n >= 0);
    row.cost = number("cost", "Cost", (n) => n >= 0 && n <= MAX_MONEY);
    if (bad) { reject(bad); continue; }
    if (row.stock !== undefined && row.stock < 0) { row.stock = 0; belowZero++; }
    const price = parseNumber(get("price"));
    if (price !== null && price >= 0 && price <= MAX_MONEY) row.price = price;
    out.rows.push(row);
  }
  if (belowZero > 0) out.warnings.push(`${belowZero.toLocaleString("en-US")} ${belowZero === 1 ? "row has" : "rows have"} stock below zero and will be set to 0.`);
  return out;
}

/** What /api/products/bulk-update answers for one request. */
export interface UpdateResponse {
  /** Items where at least one value changed. */
  updated: number;
  /** Items found whose values were already right. */
  unchanged: number;
  stock_changed: number;
  cost_changed: number;
  sku_changed: number;
  reorder_changed: number;
  /** Items whose price in the file is not the price in BUPOS. */
  price_differs: number;
  location_name: string;
  update_grant?: string;
  /** Rows that were not found, not used, or only partly used. */
  notes: ImportProblem[];
}

const COUNTS = ["updated", "unchanged", "stock_changed", "cost_changed", "sku_changed", "reorder_changed", "price_differs"] as const;

export interface UpdateOutcome extends Omit<UpdateResponse, "update_grant"> {
  /** Rows never confirmed by the server, kept so the update can be continued. */
  remaining: ProductUpdateRow[];
  error: string | null;
}

/** Sends every batch in turn and stops at the first failure, keeping what is left. */
/** A location can be saved with a blank name, and a blank code too, so fall back to its city. */
export const locationLabel = ({ name, city, code }: { name: string | null; city: string | null; code: string | null }) =>
  name?.trim() || `Unnamed store (${city?.trim() || code?.trim() || "no address"})`;

export async function runUpdate(
  rows: ProductUpdateRow[],
  send: (batch: ProductUpdateRow[], rowsAfter: number) => Promise<UpdateResponse>,
  /** What an earlier, interrupted run already did. */
  before?: UpdateOutcome | null,
): Promise<UpdateOutcome> {
  const outcome: UpdateOutcome = {
    updated: 0, unchanged: 0, stock_changed: 0, cost_changed: 0, sku_changed: 0, reorder_changed: 0, price_differs: 0,
    location_name: "", ...before, notes: [...(before?.notes ?? [])], remaining: [], error: null,
  };
  const batches = batchRows(rows);
  let left = rows.length;
  for (const batch of batches) {
    try {
      const res = await send(batch, left - batch.length);
      for (const key of COUNTS) outcome[key] += res[key];
      outcome.location_name = res.location_name;
      outcome.notes.push(...res.notes);
      left -= batch.length;
    } catch (err) {
      outcome.error = err instanceof Error ? err.message : "Update failed";
      outcome.remaining = rows.slice(rows.length - left);
      break;
    }
  }
  return outcome;
}

const n = (count: number, one: string, many: string) => `${count.toLocaleString("en-US")} ${count === 1 ? one : many}`;

export function describeUpdate(o: UpdateOutcome): { tone: "success" | "warning" | "error"; text: string } {
  const at = o.location_name ? ` at ${o.location_name}` : "";
  const parts = [
    o.stock_changed && `${n(o.stock_changed, "stock count", "stock counts")}${at}`,
    o.cost_changed && n(o.cost_changed, "cost", "costs"),
    o.sku_changed && n(o.sku_changed, "item number", "item numbers"),
    o.reorder_changed && n(o.reorder_changed, "reorder point", "reorder points"),
  ].filter(Boolean);
  const done = o.updated > 0 ? `${n(o.updated, "item", "items")} updated: ${parts.join(", ")}.` : "Nothing was changed.";
  if (o.error) return { tone: "error", text: `The update stopped part way. ${done} ${n(o.remaining.length, "row", "rows")} not done yet.` };
  const same = o.unchanged > 0 ? ` ${n(o.unchanged, "item was", "items were")} already up to date.` : "";
  const notes = o.notes.length > 0 ? ` ${n(o.notes.length, "row needs", "rows need")} a look.` : "";
  return { tone: o.notes.length > 0 || o.updated + o.unchanged === 0 ? "warning" : "success", text: done + same + notes };
}
