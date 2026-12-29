"use client";

import { useMemo, useState } from "react";
import { addDays, grossPay, hours, PAID_BREAK_MINUTES, payFor, weekStart, type EmployeePay } from "@/lib/admin/worked-time";
import type { WorkedTime } from "@/lib/admin/worked-time-ledger";
import { formatCurrency, formatDate } from "@/lib/format";
import { csvCell } from "@/lib/format/csv-sanitize";

type Period = "this_week" | "last_week" | "last_two_weeks" | "custom";
const PERIODS: Record<Period, string> = {
  this_week: "This week", last_week: "Last week", last_two_weeks: "Last two weeks", custom: "Choose dates",
};

const shown = (ms: number) => hours(ms).toFixed(2);
const day = (date: string) => formatDate(`${date}T12:00:00Z`, { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });

export function PayrollSummary({ workedTime: { shifts, since, today, timeZone } }: { workedTime: WorkedTime }) {
  const [period, setPeriod] = useState<Period>("this_week");
  const [custom, setCustom] = useState({ from: today, to: today });
  // Typed here each time: the app does not store what anyone earns.
  const [hourlyRates, setHourlyRates] = useState<Record<string, number>>({});

  const monday = weekStart(today);
  const { from, to } = {
    this_week: { from: monday, to: addDays(monday, 6) },
    last_week: { from: addDays(monday, -7), to: addDays(monday, -1) },
    last_two_weeks: { from: addDays(monday, -14), to: addDays(monday, -1) },
    custom,
  }[period];

  const people = useMemo(() => payFor(shifts, from, to), [shifts, from, to]);
  const payOf = (person: EmployeePay): number | null => {
    const rate = hourlyRates[person.employeeId];
    return rate ? person.days.reduce((total, d) => total + grossPay(d, rate), 0) : null;
  };
  const total = (pick: (p: EmployeePay) => number) => people.reduce((sum, p) => sum + pick(p), 0);
  const withoutRate = people.filter((p) => !hourlyRates[p.employeeId]).length;
  const anyDouble = people.some((p) => p.doubleMs > 0);

  const time = (iso: string | null) =>
    iso ? new Date(iso).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone }) : "";

  const exportCSV = () => {
    const header = ["Employee", "Role", "Store", "Date", "Clock In", "Clock Out", "Unpaid Break (hrs)", "Regular (hrs)",
      "Overtime 1.5x (hrs)", "Double 2x (hrs)", "Rate", "Gross Pay", "Notes"];
    const rows = people.flatMap((p) => p.days.map((d) => {
      const rate = hourlyRates[p.employeeId];
      return [p.employeeName, p.roleKey, d.storeName, d.date, time(d.clockIn), time(d.clockOut), shown(d.unpaidBreakMs),
        shown(d.regularMs), shown(d.overtimeMs), shown(d.doubleMs), rate ? rate.toFixed(2) : "",
        rate ? grossPay(d, rate).toFixed(2) : "", d.notes.join("; ")];
    }));
    const csv = [header, ...rows].map((r) => r.map((c) => csvCell(c)).join(",")).join("\n");
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `payroll_${from}_${to}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2" role="group" aria-label="Pay period">
        {(Object.keys(PERIODS) as Period[]).map((key) => (
          <button
            key={key}
            type="button"
            aria-pressed={period === key}
            onClick={() => setPeriod(key)}
            className={`rounded-lg px-4 py-2 text-sm font-medium ${period === key ? "bg-teal-700 text-white" : "bg-zinc-100 text-zinc-700 hover:bg-zinc-200"}`}
          >
            {PERIODS[key]}
          </button>
        ))}
      </div>

      {period === "custom" && (
        <div className="flex flex-wrap gap-4">
          {(["from", "to"] as const).map((end) => (
            <label key={end} className="grid gap-1 text-sm font-medium text-zinc-700">
              {end === "from" ? "First day" : "Last day"}
              <input
                type="date"
                min={end === "from" ? since : custom.from}
                max={end === "from" ? custom.to : today}
                value={custom[end]}
                onChange={(e) => e.target.value && setCustom({ ...custom, [end]: e.target.value })}
                className="rounded-lg border border-zinc-300 px-3 py-2"
              />
            </label>
          ))}
          <p className="self-end pb-2 text-sm text-zinc-500">Hours are kept here back to {day(since)}.</p>
        </div>
      )}

      <p className="text-sm text-zinc-600">
        <strong>{day(from)} to {day(to)}.</strong> Hours over 40 in a Monday to Sunday week are overtime. Stores in California
        also use the state&apos;s daily overtime and double time. Breaks over {PAID_BREAK_MINUTES} minutes are taken off.
      </p>

      {people.length === 0 && <p className="py-6 text-center text-sm text-zinc-500">Nobody clocked in during this period.</p>}

      {people.map((person) => {
        const rate = hourlyRates[person.employeeId];
        const gross = payOf(person);
        return (
          <section key={person.employeeId} aria-label={person.employeeName} className="rounded-2xl border border-zinc-200 bg-white p-4">
            <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
              <div>
                <h3 className="text-lg font-bold text-zinc-900">{person.employeeName}</h3>
                <p className="text-sm text-zinc-500">
                  <span className="capitalize">{person.roleKey.replace("_", " ")}</span>{person.storeNames.length > 0 && `, ${person.storeNames.join(" and ")}`}
                </p>
              </div>
              <label className="flex items-center gap-2 text-sm text-zinc-700">
                Hourly rate ($)
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  value={rate || ""}
                  onChange={(e) => {
                    const parsed = parseFloat(e.target.value);
                    setHourlyRates({ ...hourlyRates, [person.employeeId]: Number.isFinite(parsed) ? parsed : 0 });
                  }}
                  className="touch-button w-24 rounded border border-zinc-300 px-2 py-1"
                />
              </label>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm text-zinc-700">
                <thead className="bg-zinc-100 text-zinc-800">
                  <tr>
                    <th className="px-3 py-2 text-left">Day</th>
                    <th className="px-3 py-2 text-left">In and out</th>
                    <th className="px-3 py-2 text-right">Unpaid break</th>
                    <th className="px-3 py-2 text-right">Regular</th>
                    <th className="px-3 py-2 text-right">Overtime</th>
                    {anyDouble && <th className="px-3 py-2 text-right">Double</th>}
                  </tr>
                </thead>
                <tbody>
                  {person.days.map((d) => (
                    <tr key={d.date} className="border-t border-zinc-200">
                      <td className="whitespace-nowrap px-3 py-2">{day(d.date)}</td>
                      <td className="px-3 py-2">
                        {time(d.clockIn)} to {time(d.clockOut) || "?"}
                        {d.notes.map((note) => <span key={note} className="block text-xs font-medium text-amber-700">{note}</span>)}
                      </td>
                      <td className="px-3 py-2 text-right">{shown(d.unpaidBreakMs)}</td>
                      <td className="px-3 py-2 text-right">{shown(d.regularMs)}</td>
                      <td className="px-3 py-2 text-right">{shown(d.overtimeMs)}</td>
                      {anyDouble && <td className="px-3 py-2 text-right">{shown(d.doubleMs)}</td>}
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="border-t-2 border-zinc-300 font-semibold text-zinc-900">
                    <td className="px-3 py-2" colSpan={3}>
                      Gross pay: {gross === null ? <span className="font-normal text-zinc-500">enter an hourly rate</span> : formatCurrency(gross)}
                    </td>
                    <td className="px-3 py-2 text-right">{shown(person.regularMs)}</td>
                    <td className="px-3 py-2 text-right">{shown(person.overtimeMs)}</td>
                    {anyDouble && <td className="px-3 py-2 text-right">{shown(person.doubleMs)}</td>}
                  </tr>
                </tfoot>
              </table>
            </div>
          </section>
        );
      })}

      {people.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-teal-200 bg-teal-50 p-4 text-teal-900">
          <p className="text-sm">
            <strong>Everyone:</strong> {shown(total((p) => p.regularMs))} regular hours, {shown(total((p) => p.overtimeMs))} overtime
            {anyDouble && `, ${shown(total((p) => p.doubleMs))} double`}. Gross pay {formatCurrency(total((p) => payOf(p) ?? 0))}
            {withoutRate > 0 && `, not counting ${withoutRate} without a rate`}.
          </p>
          <button type="button" onClick={exportCSV} className="touch-button rounded-lg bg-zinc-800 px-4 py-2 text-sm font-semibold text-white">
            Export CSV
          </button>
        </div>
      )}
    </div>
  );
}
