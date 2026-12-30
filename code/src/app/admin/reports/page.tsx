"use client";


import { useState, useEffect } from "react";
import { authFetch } from '@/lib/api/client';
import { formatCurrency } from "@/lib/format";
// R98-MED: use the shared csvCell sanitizer so category/employee/
// product names (user-editable) can't smuggle =HYPERLINK() /
// =cmd formulas into the CSV export. Prior hand-built
// `"${val}"` quoting didn't defend against formula injection.
import { csvCell } from "@/lib/format/csv-sanitize";
import { InventoryForecast } from "@/components/admin/inventory-forecast";

type DateRange = "today" | "week" | "month" | "custom";
type ReportType = "summary" | "category" | "employee" | "hourly" | "tender" | "products" | "shifts" | "salesByStore" | "inventoryForecast";
type SalesGroupBy = "day" | "month" | "year";

interface SalesPeriod {
  revenue: number;
  transactionCount: number;
  avgTicket: number;
  itemCount: number;
  taxTotal: number;
  discountTotal: number;
  refundCount: number;
  returnTotal: number;
}

interface SalesSummaryData {
  current: SalesPeriod;
  previous: Pick<SalesPeriod, "revenue" | "avgTicket">;
}

interface CategoryItem {
  name: string;
  revenue: number;
  itemCount: number;
  transactionCount: number;
}

interface CategoryReportData {
  categories: CategoryItem[];
  totalRevenue: number;
}

interface EmployeeItem {
  name: string;
  transactionCount: number;
  totalSales: number;
  avgTicket: number;
  refundCount: number;
}

interface EmployeeReportData {
  employees: EmployeeItem[];
}

interface HourlyItem {
  hour: number;
  revenue: number;
  transactionCount: number;
}

interface HourlyReportData {
  hours: HourlyItem[];
}

interface TenderItem {
  type: string;
  amount: number;
  count: number;
}

interface TenderReportData {
  tenders: TenderItem[];
}

interface ProductReportItem {
  name: string;
  revenue: number;
  quantity: number;
}

interface ProductsReportData {
  byRevenue: ProductReportItem[];
  byQuantity: ProductReportItem[];
}

interface ShiftItem {
  employee: string;
  date: string;
  status: string;
  openingFloat: number;
  sales: number;
  closingExpectedCash: number | null;
  closingDeclaredCash: number | null;
  variance: number | null;
}

interface ShiftsReportData {
  shifts: ShiftItem[];
}

interface LocationOption {
  id: string;
  name: string;
  code?: string;
}

interface SalesByStoreRow {
  locationId: string;
  locationName: string;
  period: string;
  revenue: number;
  transactionCount: number;
  unitsSold: number;
  avgTicket: number;
  refundCount: number;
  returnTotal: number;
}

interface SalesByStoreData {
  groupBy: SalesGroupBy;
  from: string;
  to: string;
  rows: SalesByStoreRow[];
}

type AnyReportData = SalesSummaryData | CategoryReportData | EmployeeReportData | HourlyReportData | TenderReportData | ProductsReportData | ShiftsReportData | SalesByStoreData;

interface ReportData {
  type: ReportType;
  data: AnyReportData | null;
  loading: boolean;
  error: string | null;
}

export default function ReportsPage() {
  const [dateRange, setDateRange] = useState<DateRange>("today");
  const [customFrom, setCustomFrom] = useState("");
  const [customTo, setCustomTo] = useState("");
  const [activeReport, setActiveReport] = useState<ReportType>("summary");
  const [salesGroupBy, setSalesGroupBy] = useState<SalesGroupBy>("month");
  const [selectedLocation, setSelectedLocation] = useState("all");
  const [locations, setLocations] = useState<LocationOption[]>([]);
  const [reports, setReports] = useState<Record<ReportType, ReportData>>({
    summary: { type: "summary", data: null, loading: false, error: null },
    category: { type: "category", data: null, loading: false, error: null },
    employee: { type: "employee", data: null, loading: false, error: null },
    hourly: { type: "hourly", data: null, loading: false, error: null },
    tender: { type: "tender", data: null, loading: false, error: null },
    products: { type: "products", data: null, loading: false, error: null },
    shifts: { type: "shifts", data: null, loading: false, error: null },
    salesByStore: { type: "salesByStore", data: null, loading: false, error: null },
    inventoryForecast: { type: "inventoryForecast", data: null, loading: false, error: null },
  });

  const getDateRange = () => {
    const now = new Date();
    let from: Date, to: Date = now;

    if (dateRange === "today") {
      from = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    } else if (dateRange === "week") {
      const dayOfWeek = now.getDay();
      from = new Date(now);
      from.setDate(now.getDate() - dayOfWeek);
    } else if (dateRange === "month") {
      from = new Date(now.getFullYear(), now.getMonth(), 1);
    } else {
      from = customFrom ? new Date(customFrom) : now;
      to = customTo ? new Date(customTo) : now;
    }

    return {
      from: from.toISOString().split("T")[0],
      to: to.toISOString().split("T")[0],
    };
  };

  const fetchReport = async (type: ReportType) => {
    if (type === "inventoryForecast") {
      setReports((prev) => ({
        ...prev,
        inventoryForecast: { ...prev.inventoryForecast, loading: false, error: null },
      }));
      return;
    }

    const { from, to } = getDateRange();
    setReports((prev) => ({
      ...prev,
      [type]: { ...prev[type], loading: true, error: null },
    }));

    try {
      const url = type === "salesByStore"
        ? `/api/reports/sales-by-store?from=${from}&to=${to}&groupBy=${salesGroupBy}&location=${selectedLocation}`
        : `/api/reports?type=${type}&from=${from}&to=${to}`;
      const response = await authFetch(url);
      if (!response.ok) throw new Error(`Failed to fetch ${type} report`);

      const data = await response.json();
      setReports((prev) => ({
        ...prev,
        [type]: { ...prev[type], data, loading: false },
      }));
    } catch (error) {
      setReports((prev) => ({
        ...prev,
        [type]: {
          ...prev[type],
          loading: false,
          error: error instanceof Error ? error.message : "Unknown error",
        },
      }));
    }
  };

  useEffect(() => {
    let cancelled = false;
    authFetch('/api/locations', { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : { locations: [] }))
      .then((data: { locations?: LocationOption[] }) => {
        if (!cancelled) setLocations(data.locations ?? []);
      })
      .catch(() => {
        if (!cancelled) setLocations([]);
      });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    fetchReport(activeReport);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeReport, dateRange, customFrom, customTo, salesGroupBy, selectedLocation]);

  const currentReport = reports[activeReport];
  const { from, to } = getDateRange();

  const handleExportCSV = () => {
    if (!currentReport.data) return;

    const csv = reportToCSV(activeReport, currentReport.data!);
    const blob = new Blob([csv], { type: "text/csv" });
    const url = window.URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${activeReport}-report-${from}-to-${to}.csv`;
    a.click();
    // FE-AUDIT4-LOW2: revoke the blob URL after the download fires.
    // See products/page.tsx export comment for rationale + the
    // rAF-then-revoke timing choice.
    requestAnimationFrame(() => window.URL.revokeObjectURL(url));
  };

  return (
    <div className="grid gap-6 p-6">
      <div className="max-w-7xl mx-auto p-6"><h1 className="text-3xl font-bold text-gray-900 mb-2">Reports & Analytics</h1><p className="text-gray-500 mb-6">Comprehensive sales, inventory, and operational insights.</p>
        {/* WEB-10: the WPF-parity ledger (DAY/HOUR/ITEM/TENDER/ADJUSTMENTS/DRAWER + reconciliation Z). */}
        <p className="mb-6 text-sm">
          <a href="/admin/reports/ledger" className="text-teal-700 underline hover:text-teal-900" data-testid="reports-ledger-link">
            Ledger reports — WPF-parity ranges &amp; drawer reconciliation →
          </a>
        </p>
        <div className="space-y-6">
          {/* Date Range Picker */}
          <div className="rounded-2xl bg-zinc-50 p-4">
            <p className="text-sm font-medium text-zinc-700 mb-3">Date Range</p>
            <div className="flex flex-wrap gap-2 mb-4">
              {(["today", "week", "month", "custom"] as DateRange[]).map((range) => (
                <button
                  key={range}
                  onClick={() => setDateRange(range)}
                  className={`px-4 py-2 rounded-lg text-sm font-medium transition ${
                    dateRange === range
                      ? "bg-teal-600 text-white"
                      : "bg-white border border-zinc-300 text-zinc-700 hover:bg-zinc-100"
                  }`}
                >
                  {range === "today"
                    ? "Today"
                    : range === "week"
                      ? "This Week"
                      : range === "month"
                        ? "This Month"
                        : "Custom"}
                </button>
              ))}
            </div>

            {dateRange === "custom" && (
              <div className="flex gap-3">
                <input
                  type="date"
                  value={customFrom}
                  onChange={(e) => setCustomFrom(e.target.value)}
                  className="flex-1 px-3 py-2 border border-zinc-300 rounded-lg text-sm"
                />
                <input
                  type="date"
                  value={customTo}
                  onChange={(e) => setCustomTo(e.target.value)}
                  className="flex-1 px-3 py-2 border border-zinc-300 rounded-lg text-sm"
                />
              </div>
            )}
          </div>

          <div className="rounded-2xl border border-emerald-200 bg-emerald-50 p-4">
            <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
              <div>
                <p className="text-sm font-semibold text-emerald-950">Accounting Export</p>
                <p className="mt-1 text-sm text-emerald-700">QuickBooks-ready daily sales journal with tender debits, sales income, tax liability, discounts, gift card liability, and store credit liability.</p>
              </div>
              <a
                href={`/api/export?type=accounting-journal&from=${from}&to=${to}`}
                className="inline-flex items-center justify-center rounded-xl bg-emerald-700 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-800"
              >
                Download Accounting CSV
              </a>
            </div>
          </div>

          {/* Report Type Tabs */}
          <div className="border-b border-zinc-200">
            <div className="flex gap-1 overflow-x-auto">
              {(["summary", "salesByStore", "inventoryForecast", "category", "employee", "hourly", "tender", "products", "shifts"] as ReportType[]).map(
                (type) => (
                  <button
                    key={type}
                    onClick={() => setActiveReport(type)}
                    className={`px-4 py-3 text-sm font-medium whitespace-nowrap transition border-b-2 ${
                      activeReport === type
                        ? "border-teal-600 text-teal-600"
                        : "border-transparent text-zinc-600 hover:text-zinc-900"
                    }`}
                  >
                    {type === "summary"
                      ? "Sales Summary"
                      : type === "salesByStore"
                        ? "Sales by Store"
                        : type === "inventoryForecast"
                          ? "Inventory Forecast"
                          : type === "category"
                          ? "By Category"
                          : type === "employee"
                            ? "By Employee"
                            : type === "hourly"
                              ? "By Hour"
                              : type === "tender"
                                ? "Tender Analysis"
                                : type === "products"
                                  ? "Top Products"
                                  : "Shifts"}
                  </button>
                )
              )}
            </div>
          </div>



          {activeReport === "salesByStore" && (
            <div className="rounded-2xl bg-zinc-50 p-4">
              <p className="text-sm font-medium text-zinc-700 mb-3">Sales by Store Controls</p>
              <div className="flex flex-wrap gap-3">
                <label className="grid gap-1 text-sm">
                  <span className="text-xs font-medium text-zinc-500">Group by</span>
                  <select
                    value={salesGroupBy}
                    onChange={(e) => setSalesGroupBy(e.target.value as SalesGroupBy)}
                    className="rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm"
                  >
                    <option value="day">Day</option>
                    <option value="month">Month</option>
                    <option value="year">Year</option>
                  </select>
                </label>
                <label className="grid gap-1 text-sm">
                  <span className="text-xs font-medium text-zinc-500">Store</span>
                  <select
                    value={selectedLocation}
                    onChange={(e) => setSelectedLocation(e.target.value)}
                    className="rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm"
                  >
                    <option value="all">All stores</option>
                    {locations.map((loc) => (
                      <option key={loc.id} value={loc.id}>{loc.name || loc.code || loc.id}</option>
                    ))}
                  </select>
                </label>
              </div>
            </div>
          )}

          {/* Report Content */}
          <div className="min-h-96">
            {currentReport.loading ? (
              <div className="flex items-center justify-center h-96">
                <div className="text-center">
                  <div className="inline-block w-8 h-8 border-4 border-teal-200 border-t-teal-600 rounded-full animate-spin"></div>
                  <p className="mt-3 text-zinc-600">Loading report...</p>
                </div>
              </div>
            ) : currentReport.error ? (
              <div className="rounded-2xl bg-red-50 p-4 text-sm text-red-700">{currentReport.error}</div>
            ) : (
              <>
                {activeReport === "summary" && <SalesSummaryReport data={currentReport.data as SalesSummaryData | null} />}
                {activeReport === "salesByStore" && <SalesByStoreReport data={currentReport.data as SalesByStoreData | null} />}
                {activeReport === "inventoryForecast" && <InventoryForecast />}
                {activeReport === "category" && <CategoryReport data={currentReport.data as CategoryReportData | null} />}
                {activeReport === "employee" && <EmployeeReport data={currentReport.data as EmployeeReportData | null} />}
                {activeReport === "hourly" && <HourlyReport data={currentReport.data as HourlyReportData | null} />}
                {activeReport === "tender" && <TenderReport data={currentReport.data as TenderReportData | null} />}
                {activeReport === "products" && <ProductsReport data={currentReport.data as ProductsReportData | null} />}
                {activeReport === "shifts" && <ShiftsReport data={currentReport.data as ShiftsReportData | null} />}
              </>
            )}
          </div>

          {/* Export Button */}
          {!currentReport.loading && currentReport.data && (
            <button
              onClick={handleExportCSV}
              className="inline-flex items-center gap-2 px-4 py-2 bg-emerald-600 text-white rounded-lg font-medium hover:bg-emerald-700 transition"
            >
              Export as CSV
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

function SalesByStoreReport({ data }: { data: SalesByStoreData | null }) {
  if (!data?.rows) return null;

  const totals = data.rows.reduce((acc, row) => ({
    revenue: acc.revenue + row.revenue,
    transactionCount: acc.transactionCount + row.transactionCount,
    unitsSold: acc.unitsSold + row.unitsSold,
    refundCount: acc.refundCount + row.refundCount,
    returnTotal: acc.returnTotal + row.returnTotal,
  }), { revenue: 0, transactionCount: 0, unitsSold: 0, refundCount: 0, returnTotal: 0 });
  const avgTicket = totals.transactionCount > 0 ? totals.revenue / totals.transactionCount : 0;

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 md:grid-cols-5 gap-4">
        <MetricCard label="Revenue" value={formatCurrency(totals.revenue)} />
        <MetricCard label="Transactions" value={String(totals.transactionCount)} />
        <MetricCard label="Units Sold" value={String(totals.unitsSold)} />
        <MetricCard label="Avg Ticket" value={formatCurrency(avgTicket)} />
        <MetricCard label="Returns" value={formatCurrency(totals.returnTotal)} />
      </div>
      <div className="overflow-x-auto rounded-xl border border-zinc-200">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-zinc-200 bg-zinc-50">
              <th className="px-4 py-3 text-left font-semibold text-zinc-900">Store</th>
              <th className="px-4 py-3 text-left font-semibold text-zinc-900">Period</th>
              <th className="px-4 py-3 text-right font-semibold text-zinc-900">Revenue</th>
              <th className="px-4 py-3 text-right font-semibold text-zinc-900">Transactions</th>
              <th className="px-4 py-3 text-right font-semibold text-zinc-900">Units</th>
              <th className="px-4 py-3 text-right font-semibold text-zinc-900">Avg Ticket</th>
              <th className="px-4 py-3 text-right font-semibold text-zinc-900">Refunds</th>
              <th className="px-4 py-3 text-right font-semibold text-zinc-900">Return Total</th>
            </tr>
          </thead>
          <tbody>
            {data.rows.length === 0 ? (
              <tr>
                <td colSpan={8} className="px-4 py-8 text-center text-zinc-500">No sales found for this range.</td>
              </tr>
            ) : data.rows.map((row) => (
              <tr key={`${row.locationId}-${row.period}`} className="border-b border-zinc-100 hover:bg-zinc-50">
                <td className="px-4 py-3 font-medium text-zinc-900">{row.locationName}</td>
                <td className="px-4 py-3 text-zinc-600">{row.period}</td>
                <td className="px-4 py-3 text-right font-semibold text-teal-600">{formatCurrency(row.revenue)}</td>
                <td className="px-4 py-3 text-right text-zinc-600">{row.transactionCount}</td>
                <td className="px-4 py-3 text-right text-zinc-600">{row.unitsSold}</td>
                <td className="px-4 py-3 text-right text-zinc-600">{formatCurrency(row.avgTicket)}</td>
                <td className="px-4 py-3 text-right text-red-600">{row.refundCount}</td>
                <td className="px-4 py-3 text-right text-red-600">{formatCurrency(row.returnTotal)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function SalesSummaryReport({ data }: { data: SalesSummaryData | null }) {
  if (!data) return null;

  const { current, previous } = data;
  const revenueDelta = previous.revenue ? ((current.revenue - previous.revenue) / previous.revenue) * 100 : 0;
  const ticketDelta = previous.avgTicket ? ((current.avgTicket - previous.avgTicket) / previous.avgTicket) * 100 : 0;

  return (
    <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
      <MetricCard label="Revenue" value={formatCurrency(current.revenue)} delta={revenueDelta} />
      <MetricCard label="Transactions" value={String(current.transactionCount)} />
      <MetricCard label="Avg Ticket" value={formatCurrency(current.avgTicket)} delta={ticketDelta} />
      <MetricCard label="Items Sold" value={String(current.itemCount)} />
      <MetricCard label="Tax Collected" value={formatCurrency(current.taxTotal)} />
      <MetricCard label="Discounts" value={formatCurrency(current.discountTotal)} />
      <MetricCard label="Refunds" value={String(current.refundCount)} />
      <MetricCard label="Returns Total" value={formatCurrency(current.returnTotal)} />
    </div>
  );
}

function CategoryReport({ data }: { data: CategoryReportData | null }) {
  if (!data?.categories) return null;

  const maxRevenue = Math.max(...data.categories.map((c) => c.revenue));

  return (
    <div className="space-y-6">
      <div className="grid gap-4">
        {data.categories.map((cat, idx) => (
          <div key={idx} className="rounded-lg border border-zinc-200 p-4">
            <div className="flex items-center justify-between mb-2">
              <h3 className="font-semibold text-zinc-900">{cat.name}</h3>
              <span className="text-sm font-medium text-teal-600">{((cat.revenue / data.totalRevenue) * 100).toFixed(1)}%</span>
            </div>
            <div className="h-2 bg-zinc-100 rounded-full overflow-hidden mb-3">
              <div className="h-full bg-teal-500 rounded-full" style={{ width: `${(cat.revenue / maxRevenue) * 100}%` }}></div>
            </div>
            <div className="grid grid-cols-3 gap-2 text-sm">
              <div>
                <p className="text-zinc-500">Revenue</p>
                <p className="font-semibold">{formatCurrency(cat.revenue)}</p>
              </div>
              <div>
                <p className="text-zinc-500">Items</p>
                <p className="font-semibold">{cat.itemCount}</p>
              </div>
              <div>
                <p className="text-zinc-500">Transactions</p>
                <p className="font-semibold">{cat.transactionCount}</p>
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function EmployeeReport({ data }: { data: EmployeeReportData | null }) {
  if (!data?.employees) return null;

  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-zinc-200 bg-zinc-50">
            <th className="px-4 py-3 text-left font-semibold text-zinc-900">Employee</th>
            <th className="px-4 py-3 text-right font-semibold text-zinc-900">Transactions</th>
            <th className="px-4 py-3 text-right font-semibold text-zinc-900">Sales</th>
            <th className="px-4 py-3 text-right font-semibold text-zinc-900">Avg Ticket</th>
            <th className="px-4 py-3 text-right font-semibold text-zinc-900">Refunds</th>
          </tr>
        </thead>
        <tbody>
          {data.employees.map((emp, idx) => (
            <tr key={idx} className="border-b border-zinc-100 hover:bg-zinc-50">
              <td className="px-4 py-3 font-medium text-zinc-900">{emp.name}</td>
              <td className="px-4 py-3 text-right text-zinc-600">{emp.transactionCount}</td>
              <td className="px-4 py-3 text-right font-semibold text-teal-600">{formatCurrency(emp.totalSales)}</td>
              <td className="px-4 py-3 text-right text-zinc-600">{formatCurrency(emp.avgTicket)}</td>
              <td className="px-4 py-3 text-right text-red-600">{emp.refundCount}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function HourlyReport({ data }: { data: HourlyReportData | null }) {
  if (!data?.hours) return null;

  const maxRevenue = Math.max(...data.hours.map((h) => h.revenue));

  return (
    <div className="space-y-3">
      {data.hours.map((hour, idx) => (
        <div key={idx} className="flex items-center gap-3">
          <div className="w-16 text-sm font-medium text-zinc-700">{hour.hour}:00</div>
          <div className="flex-1">
            <div className="h-6 bg-zinc-100 rounded flex items-center overflow-hidden">
              <div className="h-full bg-emerald-500 rounded" style={{ width: `${(hour.revenue / maxRevenue) * 100}%` }}></div>
            </div>
          </div>
          <div className="text-right">
            <p className="text-sm font-semibold text-zinc-900">{formatCurrency(hour.revenue)}</p>
            <p className="text-xs text-zinc-500">{hour.transactionCount} txns</p>
          </div>
        </div>
      ))}
    </div>
  );
}

function TenderReport({ data }: { data: TenderReportData | null }) {
  if (!data?.tenders) return null;

  const total = data.tenders.reduce((sum, t) => sum + t.amount, 0);

  return (
    <div className="space-y-4">
      {data.tenders.map((tender, idx) => (
        <div key={idx} className="rounded-lg border border-zinc-200 p-4">
          <div className="flex items-center justify-between mb-2">
            <h3 className="font-semibold text-zinc-900">{tender.type}</h3>
            <span className="text-sm font-medium text-teal-600">{((tender.amount / total) * 100).toFixed(1)}%</span>
          </div>
          <div className="h-3 bg-zinc-100 rounded-full overflow-hidden mb-3">
            <div className="h-full rounded-full" style={{ width: `${(tender.amount / total) * 100}%`, backgroundColor: getTenderColor(tender.type) }}></div>
          </div>
          <div className="grid grid-cols-2 gap-2 text-sm">
            <div>
              <p className="text-zinc-500">Amount</p>
              <p className="font-semibold">{formatCurrency(tender.amount)}</p>
            </div>
            <div>
              <p className="text-zinc-500">Count</p>
              <p className="font-semibold">{tender.count}</p>
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}

function ProductsReport({ data }: { data: ProductsReportData | null }) {
  if (!data?.byRevenue) return null;

  return (
    <div className="space-y-6">
      <div>
        <h3 className="text-sm font-semibold text-zinc-700 mb-3">Top Products by Revenue</h3>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-zinc-200 bg-zinc-50">
                <th className="px-4 py-3 text-left font-semibold text-zinc-900">Product</th>
                <th className="px-4 py-3 text-right font-semibold text-zinc-900">Revenue</th>
                <th className="px-4 py-3 text-right font-semibold text-zinc-900">Qty</th>
              </tr>
            </thead>
            <tbody>
              {data.byRevenue.map((prod, idx) => (
                <tr key={idx} className="border-b border-zinc-100 hover:bg-zinc-50">
                  <td className="px-4 py-3 font-medium text-zinc-900">{prod.name}</td>
                  <td className="px-4 py-3 text-right font-semibold text-teal-600">{formatCurrency(prod.revenue)}</td>
                  <td className="px-4 py-3 text-right text-zinc-600">{prod.quantity}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div>
        <h3 className="text-sm font-semibold text-zinc-700 mb-3">Top Products by Quantity</h3>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-zinc-200 bg-zinc-50">
                <th className="px-4 py-3 text-left font-semibold text-zinc-900">Product</th>
                <th className="px-4 py-3 text-right font-semibold text-zinc-900">Qty Sold</th>
                <th className="px-4 py-3 text-right font-semibold text-zinc-900">Revenue</th>
              </tr>
            </thead>
            <tbody>
              {data.byQuantity.map((prod, idx) => (
                <tr key={idx} className="border-b border-zinc-100 hover:bg-zinc-50">
                  <td className="px-4 py-3 font-medium text-zinc-900">{prod.name}</td>
                  <td className="px-4 py-3 text-right font-semibold text-emerald-600">{prod.quantity}</td>
                  <td className="px-4 py-3 text-right text-zinc-600">{formatCurrency(prod.revenue)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

function ShiftsReport({ data }: { data: ShiftsReportData | null }) {
  if (!data?.shifts) return null;

  return (
    <div className="space-y-3">
      {data.shifts.map((shift, idx) => (
        <div key={idx} className="rounded-lg border border-zinc-200 p-4">
          <div className="flex items-start justify-between mb-3">
            <div>
              <h3 className="font-semibold text-zinc-900">{shift.employee}</h3>
              <p className="text-sm text-zinc-500">{shift.date}</p>
            </div>
            <span className={`px-3 py-1 rounded-full text-xs font-medium ${shift.status === "closed" ? "bg-emerald-100 text-emerald-800" : "bg-blue-100 text-blue-800"}`}>
              {shift.status}
            </span>
          </div>
          <div className="grid grid-cols-2 md:grid-cols-5 gap-3 text-sm">
            <div>
              <p className="text-zinc-500">Opening Float</p>
              <p className="font-semibold">{formatCurrency(shift.openingFloat)}</p>
            </div>
            <div>
              <p className="text-zinc-500">Sales</p>
              <p className="font-semibold">{formatCurrency(shift.sales)}</p>
            </div>
            <div>
              <p className="text-zinc-500">Expected Cash</p>
              <p className="font-semibold">{shift.closingExpectedCash === null ? "—" : formatCurrency(shift.closingExpectedCash)}</p>
            </div>
            <div>
              <p className="text-zinc-500">Declared</p>
              <p className="font-semibold">{shift.closingDeclaredCash !== null ? formatCurrency(shift.closingDeclaredCash) : shift.status === "closed" ? "Not counted" : "—"}</p>
            </div>
            <div>
              <p className="text-zinc-500">Variance</p>
              <p className={`font-semibold ${shift.variance === null ? "text-zinc-500" : shift.variance >= 0 ? "text-emerald-600" : "text-red-600"}`}>
                {shift.variance === null ? "—" : `${shift.variance >= 0 ? "+" : ""} ${formatCurrency(shift.variance)}`}
              </p>
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}

function MetricCard({ label, value, delta }: { label: string; value: string; delta?: number }) {
  return (
    <div className="rounded-lg border border-zinc-200 p-4">
      <p className="text-xs text-zinc-500 font-medium uppercase">{label}</p>
      <p className="text-2xl font-bold text-zinc-900 mt-1">{value}</p>
      {delta !== undefined && (
        <p className={`text-xs mt-1 font-medium ${delta >= 0 ? "text-emerald-600" : "text-red-600"}`}>
          {delta >= 0 ? "+" : ""} {delta.toFixed(1)}%
        </p>
      )}
    </div>
  );
}

function getTenderColor(type: string): string {
  const colors: Record<string, string> = {
    cash: "#10b981",
    card: "#3b82f6",
    check: "#f59e0b",
    gift_card: "#8b5cf6",
    store_credit: "#ec4899",
  };
  return colors[type] || "#6b7280";
}

function reportToCSV(type: ReportType, data: AnyReportData): string {
  let csv = "";

  if (type === "summary") {
    const d = data as SalesSummaryData;
    csv = "Metric,Value\n";
    csv += `Revenue,$${d.current.revenue.toFixed(2)}\n`;
    csv += `Transactions,${d.current.transactionCount}\n`;
    csv += `Avg Ticket,$${d.current.avgTicket.toFixed(2)}\n`;
    csv += `Items Sold,${d.current.itemCount}\n`;
    csv += `Tax,$${d.current.taxTotal.toFixed(2)}\n`;
    csv += `Discounts,$${d.current.discountTotal.toFixed(2)}\n`;
    csv += `Refunds,${d.current.refundCount}\n`;
    csv += `Returns Total,$${d.current.returnTotal.toFixed(2)}\n`;
  } else if (type === "salesByStore") {
    const d = data as SalesByStoreData;
    csv = "Store,Period,Revenue,Transactions,Units Sold,Avg Ticket,Refunds,Return Total\n";
    d.rows.forEach((row) => {
      csv += [csvCell(row.locationName), csvCell(row.period), csvCell(row.revenue.toFixed(2)), csvCell(row.transactionCount), csvCell(row.unitsSold), csvCell(row.avgTicket.toFixed(2)), csvCell(row.refundCount), csvCell(row.returnTotal.toFixed(2))].join(",") + "\n";
    });
  } else if (type === "category") {
    const d = data as CategoryReportData;
    csv = "Category,Revenue,Items,Transactions,% of Total\n";
    d.categories.forEach((cat) => {
      csv += [csvCell(cat.name), csvCell(cat.revenue.toFixed(2)), csvCell(cat.itemCount), csvCell(cat.transactionCount), csvCell(((cat.revenue / d.totalRevenue) * 100).toFixed(1) + '%')].join(",") + "\n";
    });
  } else if (type === "employee") {
    const d = data as EmployeeReportData;
    csv = "Employee,Transactions,Sales,Avg Ticket,Refunds\n";
    d.employees.forEach((emp) => {
      csv += [csvCell(emp.name), csvCell(emp.transactionCount), csvCell(emp.totalSales.toFixed(2)), csvCell(emp.avgTicket.toFixed(2)), csvCell(emp.refundCount)].join(",") + "\n";
    });
  } else if (type === "hourly") {
    const d = data as HourlyReportData;
    csv = "Hour,Revenue,Transactions\n";
    d.hours.forEach((hour) => {
      csv += [csvCell(hour.hour + ':00'), csvCell(hour.revenue.toFixed(2)), csvCell(hour.transactionCount)].join(",") + "\n";
    });
  } else if (type === "tender") {
    const d = data as TenderReportData;
    csv = "Tender Type,Amount,Count,% of Total\n";
    const total = d.tenders.reduce((sum, t) => sum + t.amount, 0);
    d.tenders.forEach((tender) => {
      csv += [csvCell(tender.type), csvCell(tender.amount.toFixed(2)), csvCell(tender.count), csvCell(((tender.amount / total) * 100).toFixed(1) + '%')].join(",") + "\n";
    });
  } else if (type === "products") {
    const d = data as ProductsReportData;
    csv = "Product,Revenue,Quantity\n";
    d.byRevenue.forEach((prod) => {
      csv += [csvCell(prod.name), csvCell(prod.revenue.toFixed(2)), csvCell(prod.quantity)].join(",") + "\n";
    });
  } else if (type === "shifts") {
    const d = data as ShiftsReportData;
    csv = "Employee,Date,Status,Opening Float,Sales,Expected Cash,Declared Cash,Variance\n";
    d.shifts.forEach((shift) => {
      csv += [csvCell(shift.employee), csvCell(shift.date), csvCell(shift.status), csvCell(shift.openingFloat.toFixed(2)), csvCell(shift.sales.toFixed(2)), csvCell(shift.closingExpectedCash?.toFixed(2) ?? ""), csvCell(shift.closingDeclaredCash?.toFixed(2) ?? ""), csvCell(shift.variance?.toFixed(2) ?? "")].join(",") + "\n";
    });
  }

  return csv;
}
