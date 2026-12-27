"use client";

import { useEffect, useState } from "react";
import { PaginationBar } from "@/components/ui/pagination-bar";
import { SectionCard } from "@/components/ui/section-card";
import { authFetch } from "@/lib/api/client";
import type { Category } from "@/lib/domain/types";
import { formatCurrency } from "@/lib/format";
import type { MarginReport } from "@/lib/reports/margins";

type SortField = "productName" | "variant" | "sku" | "price" | "cost" | "marginDollar" | "marginPercent" | "onHand" | "potentialRevenue";

const marginOf = (retailValue: number, costValue: number) => (costValue > 0 ? ((retailValue - costValue) / costValue) * 100 : 0);

/** Margins for the whole catalog. The database adds them up and sends the items a page at a time. */
export function ProfitMarginDashboard({ categories }: { categories: Category[] }) {
  const [selectedCategory, setSelectedCategory] = useState("all");
  const [sortField, setSortField] = useState<SortField>("marginPercent");
  const [sortOrder, setSortOrder] = useState<"asc" | "desc">("desc");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  const [report, setReport] = useState<MarginReport | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const abort = new AbortController();
    const params = new URLSearchParams({ sort: sortField, dir: sortOrder, page: String(page), pageSize: String(pageSize) });
    if (selectedCategory !== "all") params.set("category", selectedCategory);
    authFetch(`/api/reports/margins?${params}`, { signal: abort.signal })
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        setReport((await res.json()) as MarginReport);
        setFailed(false);
      })
      .catch(() => { if (!abort.signal.aborted) setFailed(true); });
    return () => abort.abort();
  }, [selectedCategory, sortField, sortOrder, page, pageSize]);

  const toggleSort = (field: SortField) => {
    setPage(1);
    if (sortField === field) {
      setSortOrder(sortOrder === "asc" ? "desc" : "asc");
    } else {
      setSortField(field);
      setSortOrder("desc");
    }
  };

  const getMarginColor = (marginPercent: number) => {
    if (marginPercent >= 50) return "bg-green-50 text-green-700";
    if (marginPercent >= 25) return "bg-amber-50 text-amber-700";
    return "bg-red-50 text-red-700";
  };

  if (failed && !report) return <p className="text-sm text-red-700">Margins could not be loaded. Refresh the page to try again.</p>;
  if (!report) return <p className="text-sm text-zinc-500">Loading margins…</p>;

  const { totals, highest, lowest } = report;
  const categoryName = new Map(categories.map((c) => [c.id, c.name]));
  const categoryMarginSummary = report.categories
    .map((c) => ({ ...c, categoryName: categoryName.get(c.categoryId) ?? "Unknown", margin: marginOf(c.retailValue, c.costValue) }))
    .sort((a, b) => b.margin - a.margin);

  return (
    <div className="space-y-6">
      {/* Summary KPIs */}
      <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
        <div className="rounded-2xl border border-zinc-200 bg-zinc-50 px-4 py-4">
          <p className="text-sm text-zinc-500">Total retail value</p>
          <p className="mt-2 text-2xl font-semibold">{formatCurrency(totals.retailValue)}</p>
        </div>
        <div className="rounded-2xl border border-zinc-200 bg-zinc-50 px-4 py-4">
          <p className="text-sm text-zinc-500">Total cost value</p>
          <p className="mt-2 text-2xl font-semibold">{formatCurrency(totals.costValue)}</p>
        </div>
        <div className="rounded-2xl border border-zinc-200 bg-zinc-50 px-4 py-4">
          <p className="text-sm text-zinc-500">Overall margin %</p>
          <p className="mt-2 text-2xl font-semibold">{marginOf(totals.retailValue, totals.costValue).toFixed(1)}%</p>
        </div>
        <div className="rounded-2xl border border-zinc-200 bg-zinc-50 px-4 py-4">
          <p className="text-sm text-zinc-500">Weighted avg margin</p>
          <p className="mt-2 text-2xl font-semibold">{totals.weightedMargin.toFixed(1)}%</p>
        </div>

        {highest && (
          <div className="rounded-2xl border border-teal-200 bg-teal-50 px-4 py-4">
            <p className="text-sm text-teal-700">Highest margin item</p>
            <p className="mt-1 text-sm font-semibold truncate">{highest.productName}</p>
            <p className="text-lg font-semibold text-teal-900">{highest.marginPercent.toFixed(1)}%</p>
          </div>
        )}

        {lowest && (
          <div className="rounded-2xl border border-orange-200 bg-orange-50 px-4 py-4">
            <p className="text-sm text-orange-700">Lowest margin item</p>
            <p className="mt-1 text-sm font-semibold truncate">{lowest.productName}</p>
            <p className="text-lg font-semibold text-orange-900">{lowest.marginPercent.toFixed(1)}%</p>
          </div>
        )}
      </div>

      {/* Category-level margin summary */}
      {categoryMarginSummary.length > 0 && (
        <SectionCard title="Category margin summary" description="Average margin by category">
          <div className="space-y-2">
            {categoryMarginSummary.map((cat) => (
              <div key={cat.categoryId} className="flex items-center justify-between rounded-lg border border-zinc-200 bg-zinc-50 px-4 py-3">
                <div>
                  <p className="text-sm font-semibold">{cat.categoryName}</p>
                  <p className="text-xs text-zinc-500">{cat.itemCount} variants</p>
                </div>
                <div className="text-right">
                  <p className={`text-lg font-semibold ${cat.margin >= 50 ? "text-green-700" : cat.margin >= 25 ? "text-amber-700" : "text-red-700"}`}>
                    {cat.margin.toFixed(1)}%
                  </p>
                </div>
              </div>
            ))}
          </div>
        </SectionCard>
      )}

      {/* Variant table */}
      <SectionCard title="Variant details" description="Click column headers to sort">
        <div className="space-y-3">
          {/* Category filter */}
          <div className="flex items-center gap-3">
            <label className="text-sm font-medium text-zinc-700">Filter by category:</label>
            <select
              value={selectedCategory}
              onChange={(e) => { setSelectedCategory(e.target.value); setPage(1); }}
              className="rounded-lg border border-zinc-200 bg-white px-3 py-2 text-sm"
            >
              <option value="all">All categories</option>
              {categories.map((cat) => (
                <option key={cat.id} value={cat.id}>
                  {cat.name}
                </option>
              ))}
            </select>
          </div>

          {/* Table */}
          <div className="overflow-x-auto rounded-lg border border-zinc-200">
            <table className="w-full text-sm">
              <thead className="border-b border-zinc-200 bg-zinc-50">
                <tr>
                  <th className="cursor-pointer px-4 py-3 text-left font-semibold text-zinc-700 hover:bg-zinc-100" onClick={() => toggleSort("productName")}>
                    <div className="flex items-center gap-2">
                      Product {sortField === "productName" && <span className="text-xs">{sortOrder === "asc" ? "↑" : "↓"}</span>}
                    </div>
                  </th>
                  <th className="cursor-pointer px-4 py-3 text-left font-semibold text-zinc-700 hover:bg-zinc-100" onClick={() => toggleSort("variant")}>
                    <div className="flex items-center gap-2">
                      Variant {sortField === "variant" && <span className="text-xs">{sortOrder === "asc" ? "↑" : "↓"}</span>}
                    </div>
                  </th>
                  <th className="cursor-pointer px-4 py-3 text-left font-semibold text-zinc-700 hover:bg-zinc-100" onClick={() => toggleSort("sku")}>
                    <div className="flex items-center gap-2">
                      SKU {sortField === "sku" && <span className="text-xs">{sortOrder === "asc" ? "↑" : "↓"}</span>}
                    </div>
                  </th>
                  <th className="cursor-pointer px-4 py-3 text-right font-semibold text-zinc-700 hover:bg-zinc-100" onClick={() => toggleSort("price")}>
                    <div className="flex items-center justify-end gap-2">
                      Price {sortField === "price" && <span className="text-xs">{sortOrder === "asc" ? "↑" : "↓"}</span>}
                    </div>
                  </th>
                  <th className="cursor-pointer px-4 py-3 text-right font-semibold text-zinc-700 hover:bg-zinc-100" onClick={() => toggleSort("cost")}>
                    <div className="flex items-center justify-end gap-2">
                      Cost {sortField === "cost" && <span className="text-xs">{sortOrder === "asc" ? "↑" : "↓"}</span>}
                    </div>
                  </th>
                  <th className="cursor-pointer px-4 py-3 text-right font-semibold text-zinc-700 hover:bg-zinc-100" onClick={() => toggleSort("marginDollar")}>
                    <div className="flex items-center justify-end gap-2">
                      Margin $ {sortField === "marginDollar" && <span className="text-xs">{sortOrder === "asc" ? "↑" : "↓"}</span>}
                    </div>
                  </th>
                  <th className="cursor-pointer px-4 py-3 text-right font-semibold text-zinc-700 hover:bg-zinc-100" onClick={() => toggleSort("marginPercent")}>
                    <div className="flex items-center justify-end gap-2">
                      Margin % {sortField === "marginPercent" && <span className="text-xs">{sortOrder === "asc" ? "↑" : "↓"}</span>}
                    </div>
                  </th>
                  <th className="cursor-pointer px-4 py-3 text-right font-semibold text-zinc-700 hover:bg-zinc-100" onClick={() => toggleSort("onHand")}>
                    <div className="flex items-center justify-end gap-2">
                      Stock {sortField === "onHand" && <span className="text-xs">{sortOrder === "asc" ? "↑" : "↓"}</span>}
                    </div>
                  </th>
                  <th className="cursor-pointer px-4 py-3 text-right font-semibold text-zinc-700 hover:bg-zinc-100" onClick={() => toggleSort("potentialRevenue")}>
                    <div className="flex items-center justify-end gap-2">
                      Potential $ {sortField === "potentialRevenue" && <span className="text-xs">{sortOrder === "asc" ? "↑" : "↓"}</span>}
                    </div>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-200">
                {report.rows.length === 0 ? (
                  <tr>
                    <td colSpan={9} className="px-4 py-6 text-center text-sm text-zinc-500">
                      No variants found for selected category.
                    </td>
                  </tr>
                ) : (
                  report.rows.map((row) => (
                    <tr key={row.id} className="hover:bg-zinc-50">
                      <td className="px-4 py-3 text-sm font-medium text-zinc-900">{row.productName}</td>
                      <td className="px-4 py-3 text-sm text-zinc-700">{row.variantName}</td>
                      <td className="px-4 py-3 text-sm font-mono text-zinc-600">{row.sku}</td>
                      <td className="px-4 py-3 text-right text-sm font-medium">{formatCurrency(row.price)}</td>
                      <td className="px-4 py-3 text-right text-sm">
                        {row.cost != null ? (
                          formatCurrency(row.cost)
                        ) : (
                          <span className="text-xs text-zinc-400">no cost data</span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right text-sm font-medium">
                        {row.marginDollar != null ? formatCurrency(row.marginDollar) : <span className="text-xs text-zinc-400">—</span>}
                      </td>
                      <td className="px-4 py-3 text-right">
                        {row.marginPercent != null ? (
                          <span className={`inline-block rounded-lg px-3 py-1 font-semibold ${getMarginColor(row.marginPercent)}`}>
                            {row.marginPercent.toFixed(1)}%
                          </span>
                        ) : (
                          <span className="text-xs text-zinc-400">—</span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right text-sm font-medium text-zinc-900">{row.onHand}</td>
                      <td className="px-4 py-3 text-right text-sm font-medium">{formatCurrency(row.onHand * row.price)}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          {failed && <p className="text-sm text-red-700">That page could not be loaded. Try again.</p>}
          <PaginationBar
            pagination={{ page, pageSize, total: totals.itemCount, totalPages: Math.max(1, Math.ceil(totals.itemCount / pageSize)) }}
            onPageChange={setPage}
            onPageSizeChange={(size) => { setPageSize(size); setPage(1); }}
          />
        </div>
      </SectionCard>
    </div>
  );
}
