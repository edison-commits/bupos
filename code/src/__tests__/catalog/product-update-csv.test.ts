import { describe, expect, it, vi } from "vitest";
import { MAX_IMPORT_ROWS } from "@/lib/catalog/product-csv";
import { describeUpdate, isStandInSku, parseUpdateCsv, runUpdate, type ProductUpdateRow, type UpdateResponse } from "@/lib/catalog/product-update-csv";
import { productBulkUpdateSchema } from "@/lib/validation/schemas";

const none = { unchanged: 0, stock_changed: 0, cost_changed: 0, sku_changed: 0, reorder_changed: 0, price_differs: 0, notes: [] };
const ok = (rows: ProductUpdateRow[]): UpdateResponse => ({ ...none, updated: rows.length, stock_changed: rows.length, location_name: "Main" });

describe("parseUpdateCsv", () => {
  // Made-up rows.
  const file = [
    "Item Number,Item Name,Size,Average Unit Cost,Regular Price,UPC,Qty 1,Reorder Point 1",
    '1001,Pique Polo,M,"$1,006.25",14.99,0012345678905,24,6',
    "1002,Pique Polo,L,,14.99,,-2,",
  ].join("\r\n");

  it("reads QuickBooks POS columns and leaves empty cells out", () => {
    const p = parseUpdateCsv(file);
    expect(p).toMatchObject({ error: null, problems: [], ignoredColumns: ["Size"] });
    expect(p.rows).toEqual([
      { row_number: 2, name: "Pique Polo", sku: "1001", barcode: "0012345678905", cost: 1006.25, price: 14.99, stock: 24, reorder_point: 6 },
      { row_number: 3, name: "Pique Polo", sku: "1002", price: 14.99, stock: 0 },
    ]);
    expect(p.warnings).toEqual(["1 row has stock below zero and will be set to 0."]);
    expect(productBulkUpdateSchema.safeParse({ rows: p.rows }).success).toBe(true);
  });

  it.each([
    ["Item Name,Qty 1\nPolo,4", /needs a UPC or Item Number/],
    ["UPC,Item Name\n1,Polo", /nothing to update/],
    ["Item Number,Item Name\n1,Polo", /nothing to update/],
    ["UPC,Qty 1", /at least one item row/],
  ])("stops on %j", (text, message) => expect(parseUpdateCsv(text).error).toMatch(message));

  it("accepts item numbers alone when another column finds the item", () => {
    expect(parseUpdateCsv("BUPOS SKU,Item Number\nQB-00002,77").rows).toEqual([{ row_number: 2, current_sku: "QB-00002", sku: "77" }]);
  });

  it("rejects rows it can't trust, and says why", () => {
    const p = parseUpdateCsv([
      "UPC,Cost,Qty 1,Reorder Point 1", ",1,1,", "8.1E+11,1,1,", "111,abc,1,", "222,1,1.5,", "333,1,1,-1", "444,1,1,", "0000000000444,1,1,", "0012345678905,1,1,", "012345678905,2,2,",
    ].join("\n"));
    expect(p.problems.map((x) => [x.row, x.message])).toEqual([
      [2, "No UPC or item number to find it by"],
      [3, expect.stringMatching(/shortened by Excel/)],
      [4, 'Cost "abc" is not a valid amount'],
      [5, 'Stock "1.5" is not a valid whole number'],
      [6, 'Reorder point "-1" is not a valid whole number'],
      [10, "The same item is also on row 9. Only that row is used"],
    ]);
    expect(p.rows.map((r) => r.row_number)).toEqual([7, 8, 9]);
  });
});

it("only treats QB- and five digits as a stand-in SKU", () => {
  expect(["QB-00002", "qb-31671"].every(isStandInSku)).toBe(true);
  expect(["QB-2", "QB-000021", "XQB-00002", "1001"].some(isStandInSku)).toBe(false);
});

describe("runUpdate", () => {
  const rows = Array.from({ length: MAX_IMPORT_ROWS + 5 }, (_, i) => ({ row_number: i + 2, sku: `S${i}`, stock: 1 }));

  it("sends every row, and says how many are left each time", async () => {
    const send = vi.fn(async (batch: ProductUpdateRow[]) => ok(batch));
    const o = await runUpdate(rows, send);
    expect(send.mock.calls.map((c) => [c[0].length, (c as unknown[])[1]])).toEqual([[MAX_IMPORT_ROWS, 5], [5, 0]]);
    expect(describeUpdate(o)).toEqual({ tone: "success", text: "5,005 items updated: 5,005 stock counts at Main." });
  });

  it("keeps what is left after a failure, and adds up when continued", async () => {
    const first = await runUpdate(rows, async (batch, left) => { if (left === 0) throw new Error("offline"); return ok(batch); });
    expect(first.error).toBe("offline");
    expect(first.remaining).toEqual(rows.slice(MAX_IMPORT_ROWS));
    expect(describeUpdate(first)).toEqual({ tone: "error", text: "The update stopped part way. 5,000 items updated: 5,000 stock counts at Main. 5 rows not done yet." });
    const rest = await runUpdate(first.remaining, async (batch) => ok(batch), first);
    expect(rest).toMatchObject({ updated: 5005, remaining: [], error: null });
  });

  it("does not call it a success when nothing was found", () => {
    const o = { ...none, updated: 0, location_name: "Main", remaining: [], error: null, notes: [{ row: 2, name: "A", message: "Not in BUPOS yet" }] };
    expect(describeUpdate(o)).toEqual({ tone: "warning", text: "Nothing was changed. 1 row needs a look." });
  });
});
