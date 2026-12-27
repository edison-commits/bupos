/**
 * Product CSV import: turns a spreadsheet file into rows /api/products accepts.
 *
 * Shared by the import dialog on /admin/products and its tests. Everything
 * here is pure so the "what will be imported" preview and the request body
 * can never disagree.
 *
 * QuickBooks POS columns: "QB POS" marks a header seen in the store's own
 * export (2026-12-27). "QB POS guess" marks one that export did not include,
 * taken from public write-ups. Check those against the next export.
 *
 * Its Attribute column is not read. In that export it mostly holds the
 * store's own codes, which would have been saved as colors.
 */

export interface ProductImportRow {
  /** Line in the file as a spreadsheet shows it (the header is row 1). */
  row_number: number;
  name: string;
  sku: string;
  price: number;
  category?: string;
  barcode?: string;
  size?: string;
  color?: string;
  cost?: number;
  stock?: number;
  reorder_point?: number;
  description?: string;
  image_url?: string;
  is_active?: string;
}

export type Field = Exclude<keyof ProductImportRow, "row_number">;

/** Accepted headers per field, best match first. Compared without case, spaces or punctuation. */
export const HEADER_ALIASES: Record<Field, string[]> = {
  name: ["name", "productname", "product", "itemname" /* QB POS */],
  sku: ["sku", "variantsku", "itemnumber" /* QB POS guess */],
  price: ["price", "regularprice" /* QB POS */],
  category: ["category", "categoryname", "departmentname" /* QB POS */, "department"],
  barcode: ["barcode", "upc" /* QB POS */],
  size: ["size" /* also QB POS */, "sizelabel"],
  color: ["color", "colorlabel"],
  cost: ["cost", "averageunitcost" /* QB POS guess */],
  stock: [
    "stock", "stockcount", "openingstock", "onhand", "quantityonhand", "qtyonhand",
    "onhandqty" /* QB POS guess */, "qty1" /* QB POS guess, first store */, "quantity", "qty",
  ],
  reorder_point: ["reorderpoint", "reorderpoint1" /* QB POS guess, first store */, "companyreorderpoint" /* QB POS guess */],
  description: ["description", "itemdescription" /* QB POS */],
  image_url: ["imageurl"],
  is_active: ["isactive", "active"],
};

const REQUIRED: Field[] = ["name", "sku", "price"];
export const MAX_TEXT = 200;
const MAX_DESCRIPTION = 2000;
export const MAX_MONEY = 1_000_000;
export const MAX_IMPORT_STOCK = 100_000;
/**
 * Most items a store may have on sale, as a safety stop. The import, the
 * register, practice mode and the back office were measured locally with this
 * many. A Cloudflare Worker was not measured. Measure again before raising it.
 */
export const MAX_CATALOG_ITEMS = 40_000;

export interface ImportProblem {
  row: number;
  name: string;
  message: string;
}

export interface ParsedProductCsv {
  /** Stops the import outright (unreadable file, required column missing). */
  error: string | null;
  rows: ProductImportRow[];
  /** Rows that will NOT be imported, with the reason. */
  problems: ImportProblem[];
  /** Rows that will be imported with a changed value, and file-wide notes. */
  warnings: string[];
  /** Header in the file for each field that was recognised. */
  columns: Partial<Record<Field, string>>;
  ignoredColumns: string[];
  stockUnits: number;
}

/** RFC 4180 parser: quoted commas, quoted line breaks, doubled quotes, CRLF, BOM. */
export function parseCsv(text: string): { line: number; cells: string[] }[] {
  const src = text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const records: { line: number; cells: string[] }[] = [];
  let cells: string[] = [];
  let cell = "";
  let quoted = false;
  // Counts records, not physical lines, because that is the row number a
  // spreadsheet shows when a cell contains a line break.
  let line = 1;
  const endRecord = () => {
    cells.push(cell.trim());
    if (cells.some((c) => c !== "")) records.push({ line, cells });
    cells = [];
    cell = "";
    line++;
  };
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch !== '"') cell += ch;
      else if (src[i + 1] === '"') { cell += '"'; i++; }
      else quoted = false;
    } else if (ch === '"' && cell.trim() === "") { quoted = true; cell = ""; }
    else if (ch === ",") { cells.push(cell.trim()); cell = ""; }
    else if (ch === "\n") endRecord();
    else cell += ch;
  }
  if (quoted) throw new Error("The file has a quotation mark that is never closed.");
  if (cell !== "" || cells.length > 0) endRecord();
  return records;
}

/** "$1,234.50" → 1234.5, "(3)" → -3. Returns null for anything that is not a plain number. */
export function parseNumber(raw: string): number | null {
  let s = raw.replace(/[$\s]/g, "");
  let sign = 1;
  if (/^\(.*\)$/.test(s)) { sign = -1; s = s.slice(1, -1); }
  if (!/^-?(\d+|\d{1,3}(,\d{3})+)?(\.\d+)?$/.test(s) || !/\d/.test(s)) return null;
  const n = Number(s.replace(/,/g, "")) * sign;
  return Number.isFinite(n) ? n : null;
}

/**
 * QuickBooks POS writes pants sizes as "48 32" or "34/30", waist then inseam.
 * Only common inseams count, so a size covering two ("34/36") stays as it is.
 */
const pantsSize = (raw: string) => raw.replace(/^([2-8]\d)[ /](28|30|32|34)$/, "$1x$2");

const normalizeHeader = (h: string) => h.toLowerCase().replace(/[^a-z0-9]/g, "");

/** Finds each field's column. `columns` holds the file's own header text. */
export function matchColumns<F extends string>(headers: string[], aliases: Record<F, string[]>) {
  const normalized = headers.map(normalizeHeader);
  const index: Partial<Record<F, number>> = {};
  const columns: Partial<Record<F, string>> = {};
  for (const field of Object.keys(aliases) as F[]) {
    for (const alias of aliases[field]) {
      const i = normalized.indexOf(alias);
      if (i !== -1) { index[field] = i; columns[field] = headers[i]; break; }
    }
  }
  const used = new Set<unknown>(Object.values(index));
  return { index, columns, ignoredColumns: headers.filter((h, i) => h !== "" && !used.has(i)) };
}

/** The app's own CSV export prefixes formula-looking cells with ' (see csv-sanitize). */
export const cellText = (raw: string | undefined) => (raw ?? "").replace(/^'(?=[=+\-@])/, "");

/** Excel rewrites long barcodes as 8.1E+11, which loses digits for good. */
export const isShortenedBarcode = (code: string) => /^\d(\.\d+)?E\+?\d+$/i.test(code);

export function parseProductCsv(text: string): ParsedProductCsv {
  const out: ParsedProductCsv = {
    error: null, rows: [], problems: [], warnings: [], columns: {}, ignoredColumns: [], stockUnits: 0,
  };
  let records: { line: number; cells: string[] }[];
  try {
    records = parseCsv(text);
  } catch (err) {
    out.error = err instanceof Error ? err.message : "The file could not be read.";
    return out;
  }
  if (records.length < 2) {
    out.error = "The file needs a header row and at least one product row.";
    return out;
  }

  const headers = records[0].cells;
  const { index, columns, ignoredColumns } = matchColumns(headers, HEADER_ALIASES);
  out.columns = columns;
  out.ignoredColumns = ignoredColumns;

  const missing = REQUIRED.filter((f) => index[f] === undefined);
  if (missing.length > 0) {
    const hint = missing.includes("sku") ? " In QuickBooks POS, add Item Number to the export." : "";
    out.error = `The file has no column for: ${missing.join(", ")}.${hint} Found: ${headers.filter(Boolean).join(", ")}.`;
    return out;
  }
  if (index.stock === undefined) {
    out.warnings.push("No stock column was found, so every product will be imported with 0 in stock.");
  }

  let negativeStock = 0;
  let blankStock = 0;
  for (const { line, cells } of records.slice(1)) {
    const get = (f: Field) => (index[f] === undefined ? "" : cellText(cells[index[f]!]));
    const name = get("name");
    const reject = (message: string) => out.problems.push({ row: line, name: name || "(no name)", message });

    const sku = get("sku");
    if (!name) { reject("Missing product name"); continue; }
    if (!sku) { reject("Missing SKU"); continue; }

    const text: Partial<Record<Field, string>> = {
      name, sku, category: get("category"), barcode: get("barcode"), size: pantsSize(get("size")), color: get("color"),
      description: get("description"),
    };
    const limit = (f: Field) => (f === "description" ? MAX_DESCRIPTION : MAX_TEXT);
    const tooLong = (Object.keys(text) as Field[]).find((f) => text[f]!.length > limit(f));
    if (tooLong) { reject(`The ${tooLong} is longer than ${limit(tooLong)} characters`); continue; }

    const price = parseNumber(get("price"));
    if (price === null || price <= 0 || price > MAX_MONEY) {
      reject(`Price "${get("price")}" is not an amount above zero`); continue;
    }

    const rawCost = get("cost");
    const cost = rawCost === "" ? undefined : parseNumber(rawCost);
    if (cost === null || (cost !== undefined && (cost < 0 || cost > MAX_MONEY))) {
      reject(`Cost "${rawCost}" is not a valid amount`); continue;
    }

    if (isShortenedBarcode(text.barcode!)) {
      reject(`Barcode "${text.barcode}" was shortened by Excel. Format that column as a number with no decimals and save again`);
      continue;
    }

    const rawStock = get("stock");
    let stock = rawStock === "" ? undefined : parseNumber(rawStock);
    if (stock === null || (stock !== undefined && (!Number.isInteger(stock) || stock > MAX_IMPORT_STOCK))) {
      reject(`Stock "${rawStock}" is not a whole number`); continue;
    }
    if (stock !== undefined && stock < 0) { negativeStock++; stock = 0; }
    if (index.stock !== undefined && rawStock === "") blankStock++;

    const rawReorder = get("reorder_point");
    const reorder = rawReorder === "" ? undefined : parseNumber(rawReorder);
    if (reorder === null || (reorder !== undefined && (!Number.isInteger(reorder) || reorder < 0 || reorder > MAX_IMPORT_STOCK))) {
      reject(`Reorder point "${rawReorder}" is not a whole number`); continue;
    }

    const imageUrl = get("image_url");
    if (imageUrl && !/^(https:\/\/|\/(?!\/))/i.test(imageUrl)) { reject("The image address must start with https://"); continue; }

    const active = get("is_active").toLowerCase();
    const row: ProductImportRow = { row_number: line, name, sku, price };
    for (const f of ["category", "barcode", "size", "color", "description"] as const) if (text[f]) row[f] = text[f];
    if (cost !== undefined) row.cost = cost;
    if (stock !== undefined) row.stock = stock;
    if (reorder !== undefined) row.reorder_point = reorder;
    if (imageUrl) row.image_url = imageUrl;
    if (["no", "false", "0", "n", "inactive"].includes(active)) row.is_active = "false";
    out.rows.push(row);
    out.stockUnits += stock ?? 0;
  }

  const rowsText = (n: number) => `${n} ${n === 1 ? "row has" : "rows have"}`;
  if (negativeStock > 0) out.warnings.push(`${rowsText(negativeStock)} stock below zero and will be imported as 0.`);
  if (blankStock > 0) out.warnings.push(`${rowsText(blankStock)} no stock count and will be imported as 0.`);
  return out;
}

/**
 * Split rows into requests. The API takes at most MAX_IMPORT_ROWS per request
 * and 2 MB per body; the byte limit here leaves room for the envelope.
 */
export const MAX_IMPORT_ROWS = 5000;
const MAX_BATCH_BYTES = 1_500_000;
export function batchRows<Row>(rows: Row[]): Row[][] {
  const encoder = new TextEncoder();
  const batches: Row[][] = [];
  let bytes = 0;
  for (const row of rows) {
    const size = encoder.encode(JSON.stringify(row)).length + 1;
    const current = batches[batches.length - 1];
    if (!current || current.length >= MAX_IMPORT_ROWS || bytes + size > MAX_BATCH_BYTES) {
      batches.push([row]);
      bytes = size;
    } else {
      current.push(row);
      bytes += size;
    }
  }
  return batches;
}

/** What /api/products answers for one `import_csv` request. */
export interface ImportResponse {
  created: number;
  skipped: number;
  stock_units: number;
  location_name: string;
  /** Send this with the next request, so one password covers the whole file. */
  import_grant?: string;
  results: { row: number; status: "created" | "skipped"; name: string; message?: string }[];
}

export interface ImportOutcome {
  created: number;
  stockUnits: number;
  locationName: string;
  skipped: ImportProblem[];
  /** Rows never confirmed by the server, kept so the import can be continued. */
  remaining: ProductImportRow[];
  error: string | null;
}

/** Sends every batch in turn and stops at the first failure, keeping what is left. */
export async function runImport(
  rows: ProductImportRow[],
  /** rowsAfter: how many rows are still to be sent after this batch. */
  send: (batch: ProductImportRow[], rowsAfter: number) => Promise<ImportResponse>,
): Promise<ImportOutcome> {
  const outcome: ImportOutcome = { created: 0, stockUnits: 0, locationName: "", skipped: [], remaining: [], error: null };
  const batches = batchRows(rows);
  for (let i = 0; i < batches.length; i++) {
    try {
      const res = await send(batches[i], batches.slice(i + 1).flat().length);
      outcome.created += res.created;
      outcome.stockUnits += res.stock_units;
      outcome.locationName = res.location_name;
      for (const r of res.results) {
        if (r.status === "skipped") outcome.skipped.push({ row: r.row, name: r.name, message: r.message ?? "Skipped" });
      }
    } catch (err) {
      outcome.error = err instanceof Error ? err.message : "Import failed";
      outcome.remaining = batches.slice(i).flat();
      break;
    }
  }
  return outcome;
}

/** The headline after an import. Only "success" when every row in the file was created. */
export function describeOutcome(o: ImportOutcome, rejectedInFile: number): { tone: "success" | "warning" | "error"; text: string } {
  const items = (n: number) => `${n.toLocaleString("en-US")} ${n === 1 ? "item" : "items"}`;
  const units = `${o.stockUnits.toLocaleString("en-US")} in stock`;
  const at = o.locationName ? ` at ${o.locationName}` : "";
  if (o.error) {
    return {
      tone: "error",
      text: o.created > 0
        ? `The import stopped part way. ${items(o.created)} imported with ${units}${at}; ${items(o.remaining.length)} not imported yet.`
        : "The import did not finish. No items are confirmed as imported.",
    };
  }
  const notImported = o.skipped.length + rejectedInFile;
  if (o.created === 0) return { tone: "error", text: `Nothing was imported. ${items(notImported)} skipped.` };
  if (notImported > 0) return { tone: "warning", text: `${items(o.created)} imported with ${units}${at}. ${items(notImported)} skipped.` };
  return { tone: "success", text: `${items(o.created)} imported with ${units}${at}.` };
}
