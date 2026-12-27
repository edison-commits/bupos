import { describe, expect, it } from "vitest";
import {
  batchRows, describeOutcome, MAX_IMPORT_ROWS, parseCsv, parseNumber, parseProductCsv, runImport,
  type ImportOutcome, type ImportResponse, type ProductImportRow,
} from "@/lib/catalog/product-csv";
import { productImportSchema } from "@/lib/validation/schemas";

const row = (n: number): ProductImportRow => ({ row_number: n + 2, name: `Item ${n}`, sku: `S${n}`, price: 1 });
const ok = (rows: ProductImportRow[]): ImportResponse => ({
  created: rows.length, skipped: 0, stock_units: rows.length, location_name: "Main",
  results: rows.map((r) => ({ row: r.row_number, status: "created", name: r.name })),
});

describe("parseCsv", () => {
  it("handles BOM, CRLF, quoted commas, doubled quotes and line breaks inside a cell", () => {
    const recs = parseCsv('\uFEFFa,b\r\n"Pant, 32""","two\r\nlines"\r\n\r\nx,y\r\n');
    expect(recs.map((r) => r.cells)).toEqual([["a", "b"], ['Pant, 32"', "two\nlines"], ["x", "y"]]);
    expect(recs.map((r) => r.line)).toEqual([1, 2, 4]);
  });
  it("refuses a file with an unclosed quote instead of swallowing the rest", () => {
    expect(parseProductCsv('name,sku,price\n"Shirt,A,5\nPant,B,6').error).toMatch(/quotation mark/);
  });
});

describe("parseNumber", () => {
  it.each([["$1,234.50", 1234.5], ["12", 12], ["5.00", 5], ["(3)", -3], ["-2", -2], [".5", 0.5]])("%s", (raw, n) => {
    expect(parseNumber(raw)).toBe(n);
  });
  it.each(["", "abc", "12abc", "1,2", "1e5", "--1", "-"])("rejects %j", (raw) => {
    expect(parseNumber(raw)).toBeNull();
  });
});

describe("parseProductCsv", () => {
  // Made-up rows. Item Number, the quantities, the cost and the reorder point
  // are still guessed header names; the rest match the store's own export.
  const QB = [
    "Item Number,Item Name,Department Name,Attribute,Size,Average Unit Cost,Regular Price,UPC,Qty 1,Qty 2,Reorder Point 1,Vendor Name",
    '1001,Pique Polo,Boys Tops,8q,M,"6.25","$1,014.99",012345678905,24,3,6,Acme',
    "1002,Pique Polo,Boys Tops,8q,L,6.25,14.99,,-2,0,,Acme",
  ].join("\r\n");

  it("maps the assumed QuickBooks POS columns, including stock", () => {
    const p = parseProductCsv(QB);
    expect(p.error).toBeNull();
    expect(p.problems).toEqual([]);
    expect(p.rows[0]).toEqual({
      row_number: 2, name: "Pique Polo", sku: "1001", price: 1014.99, category: "Boys Tops", barcode: "012345678905",
      size: "M", cost: 6.25, stock: 24, reorder_point: 6,
    });
    expect(p.stockUnits).toBe(24);
    expect(p.ignoredColumns).toEqual(["Attribute", "Qty 2", "Vendor Name"]);
  });
  it("asks for Item Number when a QuickBooks POS export was made without it", () => {
    const p = parseProductCsv("Item Name,Item Description,Attribute,Size,Regular Price,Tax Code,UPC,Department Name,Vendor Name\nWork Pant,X1,8q,30 32,9.99,Tax,0012345678905,Pants,Acme");
    expect(p.error).toMatch(/no column for: sku\. In QuickBooks POS, add Item Number/);
  });
  it.each([
    ["48 32", "48x32"], ["34/30", "34x30"], ["32x30", "32x30"],
    ["34/36", "34/36"], ["8 32", "8 32"], ["16-20", "16-20"], ["2X RG", "2X RG"],
  ])("reads the size %j as %j", (raw, size) => {
    expect(parseProductCsv(`name,sku,price,size\nPant,1,5,${raw}`).rows[0].size).toBe(size);
  });
  it("imports negative stock as 0 and says so", () => {
    const p = parseProductCsv(QB);
    expect(p.rows[1].stock).toBe(0);
    expect(p.warnings.join()).toMatch(/1 row has stock below zero/);
  });
  it("warns when there is no stock column", () => {
    expect(parseProductCsv("name,sku,price\nA,1,5").warnings.join()).toMatch(/No stock column/);
  });
  it("names the missing required columns", () => {
    expect(parseProductCsv("name,stock\nA,1").error).toMatch(/sku, price/);
  });
  it("reads back the app's own product export", () => {
    const p = parseProductCsv("Product,Category,SKU,Size,Color,Price,Cost,Stock,Active\nTee,Tops,T1,M,Red,9.00,3.00,7,No");
    expect(p.rows[0]).toMatchObject({ name: "Tee", stock: 7, is_active: "false" });
  });
  it.each([
    ["A,1,free,1,", /Price/], ["A,1,0,1,", /Price/], ["A,1,5,2.5,", /Stock/], ["A,1,5,lots,", /Stock/],
    [",1,5,1,", /name/], ["A,,5,1,", /SKU/], ["A,1,5,1,8.1E+11", /shortened by Excel/],
  ])("rejects %j with a reason and row number", (line, message) => {
    const p = parseProductCsv(`name,sku,price,stock,barcode\n${line}`);
    expect(p.rows).toEqual([]);
    expect(p.problems[0].row).toBe(2);
    expect(p.problems[0].message).toMatch(message);
  });
  it("produces rows the API schema accepts without losing the stock", () => {
    const parsed = productImportSchema.parse({ action: "import", rows: parseProductCsv(QB).rows });
    expect(parsed.rows[0]).toMatchObject({ stock: 24, reorder_point: 6, row_number: 2 });
  });
});

describe("runImport and describeOutcome", () => {
  it("splits by row count and by size", () => {
    expect(batchRows(Array.from({ length: MAX_IMPORT_ROWS + 1 }, (_, i) => row(i))).map((b) => b.length)).toEqual([MAX_IMPORT_ROWS, 1]);
    const big = Array.from({ length: 1000 }, (_, i) => ({ ...row(i), description: "x".repeat(2000) }));
    const batches = batchRows(big);
    expect(batches.length).toBe(2);
    expect(batches.flat().length).toBe(1000);
    for (const b of batches) expect(JSON.stringify(b).length).toBeLessThan(2 * 1024 * 1024);
  });
  it("stops at a failed batch and keeps the rows that were not sent", async () => {
    const rows = Array.from({ length: MAX_IMPORT_ROWS * 2 + 5 }, (_, i) => row(i));
    let calls = 0;
    const o = await runImport(rows, async (b) => { if (++calls === 2) throw new Error("Too many attempts"); return ok(b); });
    expect(calls).toBe(2);
    expect(o.created).toBe(MAX_IMPORT_ROWS);
    expect(o.remaining).toHaveLength(MAX_IMPORT_ROWS + 5);
    expect(describeOutcome(o, 0)).toMatchObject({ tone: "error", text: expect.stringMatching(/stopped part way/) });
  });
  const base: ImportOutcome = { created: 0, stockUnits: 0, locationName: "Main", skipped: [], remaining: [], error: null };
  it("never reports success unless every row was created", () => {
    const skipped = [{ row: 2, name: "A", message: "exists" }];
    expect(describeOutcome({ ...base, skipped }, 0)).toMatchObject({ tone: "error", text: expect.stringMatching(/^Nothing was imported/) });
    expect(describeOutcome(base, 0).tone).toBe("error");
    expect(describeOutcome({ ...base, created: 3, skipped }, 0).tone).toBe("warning");
    expect(describeOutcome({ ...base, created: 3 }, 1).tone).toBe("warning");
    expect(describeOutcome({ ...base, error: "x" }, 0).tone).toBe("error");
    expect(describeOutcome({ ...base, created: 3, stockUnits: 1500 }, 0)).toEqual({ tone: "success", text: "3 items imported with 1,500 in stock at Main." });
  });
});
