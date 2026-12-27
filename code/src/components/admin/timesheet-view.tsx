"use client";

import { useMemo } from "react";
import type { WorkedShift } from "@/lib/admin/worked-time";
import type { WorkedTime } from "@/lib/admin/worked-time-ledger";
import { formatDate } from "@/lib/format";

const STATE: Record<WorkedShift["state"], { label: string; color: string }> = {
  working: { label: "Working", color: "bg-emerald-100 text-emerald-700" },
  on_break: { label: "On break", color: "bg-amber-100 text-amber-700" },
  finished: { label: "Clocked out", color: "bg-zinc-100 text-zinc-600" },
  missing_clock_out: { label: "No clock-out", color: "bg-red-100 text-red-700" },
};

function duration(ms: number) {
  const minutes = Math.floor(ms / 60_000);
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

export function TimesheetView({ workedTime: { shifts, today, timeZone } }: { workedTime: WorkedTime }) {
  const people = useMemo(() => {
    const byEmployee = new Map<string, WorkedShift[]>();
    for (const shift of shifts) {
      // An evening shift that began yesterday still belongs here while it runs.
      if (shift.date !== today && shift.state !== "working" && shift.state !== "on_break") continue;
      byEmployee.set(shift.employeeId, [...(byEmployee.get(shift.employeeId) ?? []), shift]);
    }
    return [...byEmployee.values()].sort((a, b) => a[0].employeeName.localeCompare(b[0].employeeName));
  }, [shifts, today]);

  const time = (iso: string) =>
    new Date(iso).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone });

  if (people.length === 0) {
    return <div className="py-8 text-center text-sm text-zinc-500">Nobody has clocked in today.</div>;
  }

  return (
    <div className="space-y-3">
      <p className="text-sm text-zinc-500">{formatDate(`${today}T12:00:00Z`, { dateStyle: "full", timeZone: "UTC" })}</p>
      <div className="overflow-x-auto">
        <table className="w-full text-sm" aria-label="Timesheet">
          <thead>
            <tr className="border-b border-zinc-200 text-left text-xs font-medium uppercase tracking-wider text-zinc-500">
              <th className="px-3 py-2">Employee</th>
              <th className="px-3 py-2">Store</th>
              <th className="px-3 py-2">Now</th>
              <th className="px-3 py-2">In and out</th>
              <th className="px-3 py-2">Breaks</th>
              <th className="px-3 py-2">Worked</th>
            </tr>
          </thead>
          <tbody>
            {people.map((own) => {
              const last = own[own.length - 1];
              const sum = (pick: (s: WorkedShift) => number) => own.reduce((total, s) => total + pick(s), 0);
              const breaks = sum((s) => s.breaks);
              return (
                <tr key={last.employeeId} className="border-b border-zinc-100 align-top">
                  <td className="px-3 py-2">
                    <span className="font-semibold">{last.employeeName}</span>
                    <span className="block text-xs capitalize text-zinc-500">{last.roleKey.replace("_", " ")}</span>
                  </td>
                  <td className="px-3 py-2">{[...new Set(own.map((s) => s.storeName))].join(", ")}</td>
                  <td className="px-3 py-2">
                    <span className={`whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-semibold ${STATE[last.state].color}`}>
                      {STATE[last.state].label}
                    </span>
                  </td>
                  <td className="px-3 py-2">
                    {own.map((s) => (
                      <span key={s.clockIn} className="block whitespace-nowrap">
                        {time(s.clockIn)} to {s.clockOut ? time(s.clockOut) : s.state === "missing_clock_out" ? "?" : "now"}
                      </span>
                    ))}
                  </td>
                  <td className="px-3 py-2">{breaks > 0 ? `${breaks}, ${duration(sum((s) => s.breakMs))}` : "None"}</td>
                  <td className="px-3 py-2 font-semibold">{duration(sum((s) => s.workedMs))}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
