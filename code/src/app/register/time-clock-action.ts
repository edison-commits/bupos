"use server";

import { randomUUID } from "@/lib/uuid";
import { revalidatePath } from "next/cache";
import { mutateStore } from "@/lib/persistence/store";
import { requireRegisterPermission } from "@/lib/authz";
import type { TimeClockEventType, TimesheetSummary } from "@/lib/domain/types";
import { safeErr } from "@/lib/logging/safe-err";
import { LOOKBACK_HOURS, mayFollow, stateAfter, type ClockEvent, type ClockState } from "@/lib/register/time-clock";

const isPg = () => !!process.env.USE_POSTGRES;

export type ClockResult = { ok: true } | { ok: false; error: string };

/** Whether the cashier on this register is clocked in right now. */
export async function clockStateAction(): Promise<ClockState> {
  const { employee } = await requireRegisterPermission("register.open");
  return stateAfter(await latestEvent(employee.organizationId, employee.id));
}

async function latestEvent(organizationId: string, employeeId: string): Promise<ClockEvent | null> {
  const since = new Date(Date.now() - LOOKBACK_HOURS * 3600_000).toISOString();
  if (isPg()) {
    const { pgReadEmployeeTimeClockEntriesSince } = await import("@/lib/persistence/postgres-phase3");
    return (await pgReadEmployeeTimeClockEntriesSince(organizationId, employeeId, since)).at(-1) ?? null;
  }
  const { readStore } = await import("@/lib/persistence/store");
  return (await readStore()).timeClockEntries
    .filter((e) => e.employeeId === employeeId && e.createdAt >= since)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt)).at(-1) ?? null;
}

const REFUSED: Record<TimeClockEventType, string> = {
  clock_in: "You're already clocked in.",
  clock_out: "You're not clocked in.",
  break_start: "Clock in before starting a break.",
  break_end: "You're not on a break.",
};

export async function clockAction(eventType: TimeClockEventType, note?: string): Promise<ClockResult> {
  const { employee, location } = await requireRegisterPermission("register.open");
  const who = { organizationId: employee.organizationId, employeeId: employee.id, locationId: location.id };
  try {
    if (!(await record(who, eventType, note))) return { ok: false, error: REFUSED[eventType] };
  } catch (error: unknown) {
    console.error("[clockAction] failed:", safeErr(error));
    return { ok: false, error: "That was not saved. Try again." };
  }
  revalidatePath("/register");
  return { ok: true };
}

async function record(
  who: { organizationId: string; employeeId: string; locationId: string }, eventType: TimeClockEventType, note?: string,
): Promise<boolean> {
  if (isPg()) {
    const { pgInsertTimeClockEntry } = await import("@/lib/persistence/postgres-phase3");
    return (await pgInsertTimeClockEntry({ ...who, eventType, note })) !== null;
  }
  if (!mayFollow(stateAfter(await latestEvent(who.organizationId, who.employeeId)), eventType)) return false;
  const now = new Date().toISOString();
  await mutateStore((store) => {
    store.timeClockEntries.unshift({ id: randomUUID(), ...who, eventType, note, createdAt: now, updatedAt: now });
  });
  return true;
}

/** Build timesheet summaries for a given date (default: today). */
export async function getTimesheetSummaries(
  locationId: string,
  date?: string,
): Promise<TimesheetSummary[]> {
  // Require register session and verify caller can access this location's timesheets
  const ctx = await requireRegisterPermission("register.open");
  if (ctx.location.id !== locationId) {
    throw new Error("Cannot access timesheets for another location");
  }
  if (isPg()) {
    const { pgGetTimesheetSummaries } = await import("@/lib/persistence/postgres-phase3");
    return pgGetTimesheetSummaries(ctx.employee.organizationId, locationId, date);
  }

  const { readStore } = await import("@/lib/persistence/store");
  const store = await readStore();
  const targetDate = date ?? new Date().toISOString().slice(0, 10);

  // Get all clock entries for the date + location
  const dayEntries = store.timeClockEntries.filter(
    (e) => e.locationId === locationId && e.createdAt.startsWith(targetDate),
  );

  // Group by employee
  const byEmployee = new Map<string, typeof dayEntries>();
  for (const entry of dayEntries) {
    const existing = byEmployee.get(entry.employeeId) ?? [];
    existing.push(entry);
    byEmployee.set(entry.employeeId, existing);
  }

  const summaries: TimesheetSummary[] = [];

  for (const [empId, entries] of byEmployee) {
    const sorted = [...entries].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    const emp = store.employees.find((e) => e.id === empId);
    const empName = emp?.displayName ?? empId.slice(0, 8);

    const clockIn = sorted.find((e) => e.eventType === "clock_in");
    const clockOut = sorted.findLast((e) => e.eventType === "clock_out");

    // Build break pairs
    const breaks: { start: string; end?: string }[] = [];
    let currentBreak: { start: string; end?: string } | null = null;
    for (const entry of sorted) {
      if (entry.eventType === "break_start") {
        currentBreak = { start: entry.createdAt };
      } else if (entry.eventType === "break_end" && currentBreak) {
        currentBreak.end = entry.createdAt;
        breaks.push(currentBreak);
        currentBreak = null;
      }
    }
    if (currentBreak) breaks.push(currentBreak); // unclosed break

    // Compute total break time
    const totalBreakMs = breaks.reduce((sum, b) => {
      if (!b.end) return sum;
      return sum + (new Date(b.end).getTime() - new Date(b.start).getTime());
    }, 0);

    // Compute total worked time
    const clockInTime = clockIn ? new Date(clockIn.createdAt).getTime() : 0;
    const clockOutTime = clockOut ? new Date(clockOut.createdAt).getTime() : Date.now();
    const totalWorkedMs = clockInTime > 0 ? Math.max(0, clockOutTime - clockInTime - totalBreakMs) : 0;

    // Determine current status
    const lastEvent = sorted[sorted.length - 1];
    let status: "clocked_in" | "on_break" | "clocked_out" = "clocked_out";
    if (lastEvent) {
      if (lastEvent.eventType === "clock_in" || lastEvent.eventType === "break_end") status = "clocked_in";
      else if (lastEvent.eventType === "break_start") status = "on_break";
      else if (lastEvent.eventType === "clock_out") status = "clocked_out";
    }

    summaries.push({
      employeeId: empId,
      employeeName: empName,
      date: targetDate,
      clockIn: clockIn?.createdAt,
      clockOut: clockOut?.createdAt,
      breaks,
      totalWorkedMs,
      totalBreakMs,
      status,
    });
  }

  return summaries;
}
