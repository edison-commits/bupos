"use client";

import { useCallback, useEffect, useState } from "react";
import type { StocktakeLineRow } from "@/app/api/stocktakes/lines/route";
import { PaginationBar, type PaginationInfo } from "@/components/ui/pagination-bar";
import { authFetch } from "@/lib/api/client";
import { useDebouncedValue } from "@/lib/hooks/use-debounced-value";

const SHOW = { all: "All items", uncounted: "Not counted yet", variance: "Different from expected" } as const;

const varianceTone = (variance: number | null) =>
  variance == null ? "" : variance === 0 ? "text-emerald-700" : Math.abs(variance) >= 10 ? "text-red-700" : "text-amber-700";
const signed = (variance: number | null) => (variance == null ? "—" : `${variance >= 0 ? "+" : ""}${variance}`);

/**
 * The lines of one stock count, a page at a time. A full count has a line for
 * every item in the store, so finding one is by search or barcode.
 */
export function StocktakeLines({
  stocktakeId, editable, disabled, onSave,
}: {
  stocktakeId: string;
  editable: boolean;
  disabled: boolean;
  /** Saves one count and says whether it worked. */
  onSave: (count: FormData) => Promise<boolean>;
}) {
  const [show, setShow] = useState<keyof typeof SHOW>("all");
  const [text, setText] = useState("");
  const q = useDebouncedValue(text.trim(), 250);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  const [data, setData] = useState<{ lines: StocktakeLineRow[]; pagination: PaginationInfo } | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async (signal?: AbortSignal) => {
    try {
      const params = new URLSearchParams({ stocktakeId, show, q, page: String(page), pageSize: String(pageSize) });
      const res = await authFetch(`/api/stocktakes/lines?${params}`, { signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const next = await res.json();
      // Counting the last line of the last page leaves that page empty.
      if (next.lines.length === 0 && page > 1) setPage(page - 1);
      else setData(next);
      setFailed(false);
    } catch {
      if (!signal?.aborted) setFailed(true);
    }
  }, [stocktakeId, show, q, page, pageSize]);

  useEffect(() => {
    const abort = new AbortController();
    void load(abort.signal);
    return () => abort.abort();
  }, [load]);

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <input
          type="search"
          aria-label="Find an item in this count"
          placeholder="Find by name, size or SKU, or scan a barcode"
          value={text}
          onChange={(e) => { setText(e.target.value); setPage(1); }}
          className="min-w-0 flex-1 rounded-xl border border-zinc-300 px-3 py-2 text-sm"
        />
        <select
          aria-label="Which lines to show"
          value={show}
          onChange={(e) => { setShow(e.target.value as keyof typeof SHOW); setPage(1); }}
          className="rounded-xl border border-zinc-300 px-3 py-2 text-sm"
        >
          {Object.entries(SHOW).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select>
      </div>

      {failed && (
        <p role="alert" className="text-sm text-red-700">
          The count could not be loaded.{" "}
          <button type="button" onClick={() => void load()} className="font-semibold underline">Try again</button>
        </p>
      )}
      {!data && !failed && <p className="text-sm text-zinc-500">Loading the count…</p>}

      {data && (
        <>
          <div className="grid grid-cols-6 gap-2 px-2 text-xs font-semibold uppercase text-zinc-500">
            <span className="col-span-2">Product</span>
            <span className="text-right">Expected</span>
            <span className="text-right">Counted</span>
            <span className="text-right">Variance</span>
            <span>Reason</span>
          </div>
          {data.lines.length === 0 && <p className="px-2 py-3 text-sm text-zinc-500">No items match.</p>}
          {data.lines.map((line) => {
            const name = (
              <span className="col-span-2 min-w-0">
                <span className="block truncate">{line.productName} — {line.variantName}</span>
                <span className="block truncate text-xs text-zinc-500">{line.sku}</span>
              </span>
            );
            if (!editable) {
              return (
                <div key={line.id} className="grid grid-cols-6 items-center gap-2 rounded-lg bg-zinc-50 px-2 py-1.5 text-sm">
                  {name}
                  <span className="text-right">{line.expectedQty}</span>
                  <span className="text-right">{line.countedQty ?? "—"}</span>
                  <span className={`text-right font-medium ${varianceTone(line.variance)}`}>{signed(line.variance)}</span>
                  <span className="truncate text-xs text-zinc-500">{line.varianceReason || (line.variance ? "Reason missing" : "—")}</span>
                </div>
              );
            }
            return (
              <form
                // A saved count starts the row afresh, so it shows what was stored.
                key={`${line.id}:${line.countedQty}:${line.varianceReason}`}
                data-testid="count-line"
                onSubmit={(e) => {
                  e.preventDefault();
                  void onSave(new FormData(e.currentTarget)).then((saved) => { if (saved) void load(); });
                }}
                className="grid grid-cols-6 items-center gap-2 rounded-lg bg-zinc-50 px-2 py-1.5 text-sm"
              >
                <input type="hidden" name="lineId" value={line.id} />
                {name}
                <span className="text-right">{line.expectedQty}</span>
                <span className="text-right">
                  <input
                    name="countedQty"
                    type="number"
                    min="0"
                    required
                    aria-label={`Counted, ${line.productName} ${line.variantName}`}
                    defaultValue={line.countedQty ?? ""}
                    className="w-16 rounded border border-zinc-300 px-1 py-0.5 text-right text-xs"
                  />
                </span>
                <span className={`text-right font-medium ${varianceTone(line.variance)}`}>{signed(line.variance)}</span>
                <span className="flex items-center gap-1">
                  <input
                    name="varianceReason"
                    placeholder="Variance reason"
                    defaultValue={line.varianceReason ?? ""}
                    className="min-w-0 flex-1 rounded border border-zinc-300 px-2 py-0.5 text-xs"
                  />
                  <button type="submit" disabled={disabled} className="text-xs font-semibold text-emerald-600">Save</button>
                </span>
              </form>
            );
          })}
          <PaginationBar
            pagination={data.pagination}
            onPageChange={setPage}
            onPageSizeChange={(size) => { setPageSize(size); setPage(1); }}
          />
        </>
      )}
    </div>
  );
}
