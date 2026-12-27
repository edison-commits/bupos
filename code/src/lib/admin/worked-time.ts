import type { EntityId, TimeClockEventType } from "@/lib/domain/types";
import { FORGOTTEN_AFTER_HOURS } from "@/lib/register/time-clock";

/** Turning clock-ins, breaks and clock-outs into hours, and hours into pay. */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** Breaks up to this long are paid; longer ones are taken off. */
export const PAID_BREAK_MINUTES = 20;

export interface ClockRow {
  employeeId: EntityId;
  employeeName: string | null;
  roleKey: string | null;
  locationId: EntityId;
  storeName: string | null;
  region: string | null;
  eventType: TimeClockEventType;
  createdAt: string;
}

/** One stretch from a clock-in to a clock-out. */
export interface WorkedShift {
  employeeId: EntityId;
  employeeName: string;
  roleKey: string;
  storeName: string;
  region: string;
  /** The store's date at the clock-in. Every hour counts on that day, also past midnight. */
  date: string;
  clockIn: string;
  clockOut: string | null;
  breaks: number;
  /** All break time, and the part of it that is taken off. */
  breakMs: number;
  unpaidBreakMs: number;
  /** Up to now while working, and 0 when the clock-out is missing. */
  workedMs: number;
  state: "working" | "on_break" | "finished" | "missing_clock_out";
}

export function localDate(at: string | number, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(at));
}

export function addDays(date: string, days: number): string {
  const at = new Date(`${date}T00:00:00Z`);
  at.setUTCDate(at.getUTCDate() + days);
  return at.toISOString().slice(0, 10);
}

/** The Monday that starts the date's week. */
export function weekStart(date: string): string {
  return addDays(date, -((new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7));
}

export function shiftsFrom(rows: ClockRow[], now: number, timeZone: string): WorkedShift[] {
  const shifts: WorkedShift[] = [];
  const open = new Map<EntityId, { shift: WorkedShift; breakStart: number | null }>();

  const addBreak = (entry: { shift: WorkedShift; breakStart: number | null }, end: number) => {
    if (entry.breakStart === null) return;
    const length = end - entry.breakStart;
    entry.shift.breaks += 1;
    entry.shift.breakMs += length;
    if (length > PAID_BREAK_MINUTES * MINUTE) entry.shift.unpaidBreakMs += length;
    entry.breakStart = null;
  };
  const worked = (shift: WorkedShift, end: number) => Math.max(0, end - Date.parse(shift.clockIn) - shift.unpaidBreakMs);

  for (const row of [...rows].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))) {
    const at = Date.parse(row.createdAt);
    const entry = open.get(row.employeeId);
    if (row.eventType === "clock_in") {
      // A shift still open here was never clocked out: it stays "missing_clock_out".
      const shift: WorkedShift = {
        employeeId: row.employeeId,
        employeeName: row.employeeName ?? "Removed employee",
        roleKey: row.roleKey ?? "",
        storeName: row.storeName ?? "",
        region: row.region ?? "",
        date: localDate(at, timeZone),
        clockIn: new Date(at).toISOString(),
        clockOut: null,
        breaks: 0, breakMs: 0, unpaidBreakMs: 0, workedMs: 0,
        state: "missing_clock_out",
      };
      shifts.push(shift);
      open.set(row.employeeId, { shift, breakStart: null });
    } else if (entry && row.eventType === "break_start") {
      entry.breakStart ??= at;
    } else if (entry && row.eventType === "break_end") {
      addBreak(entry, at);
    } else if (entry && row.eventType === "clock_out") {
      addBreak(entry, at);
      entry.shift.clockOut = new Date(at).toISOString();
      entry.shift.workedMs = worked(entry.shift, at);
      entry.shift.state = "finished";
      open.delete(row.employeeId);
    }
  }

  for (const entry of open.values()) {
    if (now - Date.parse(entry.shift.clockIn) > FORGOTTEN_AFTER_HOURS * HOUR) continue;
    entry.shift.state = entry.breakStart === null ? "working" : "on_break";
    addBreak(entry, now);
    entry.shift.workedMs = worked(entry.shift, now);
  }
  return shifts;
}

export interface PayDay {
  date: string;
  clockIn: string;
  clockOut: string | null;
  storeName: string;
  unpaidBreakMs: number;
  regularMs: number;
  overtimeMs: number;
  doubleMs: number;
  notes: string[];
}

export interface EmployeePay {
  employeeId: EntityId;
  employeeName: string;
  roleKey: string;
  storeNames: string[];
  days: PayDay[];
  regularMs: number;
  overtimeMs: number;
  doubleMs: number;
}

const inCalifornia = (region: string) => ["CA", "CALIFORNIA"].includes(region.trim().toUpperCase());

/**
 * Regular, overtime (1.5x) and double time (2x) hours for the days from `from`
 * to `to`. Everywhere, hours over 40 in a Monday to Sunday week are overtime.
 * In California so are hours over 8 in a day and the first 8 on the seventh day
 * worked in a week, and hours over 12 in a day, or over 8 on that seventh day,
 * are double (https://www.dir.ca.gov/dlse/faq_overtime.htm).
 *
 * Weeks are worked out whole, so a period that starts midweek still knows about
 * the days before it. Only finished shifts count.
 */
export function payFor(shifts: WorkedShift[], from: string, to: string): EmployeePay[] {
  const people = new Map<EntityId, WorkedShift[]>();
  for (const shift of shifts) people.set(shift.employeeId, [...(people.get(shift.employeeId) ?? []), shift]);

  const result: EmployeePay[] = [];
  for (const [employeeId, own] of people) {
    const days = new Map<string, WorkedShift[]>();
    for (const shift of [...own].sort((a, b) => a.clockIn.localeCompare(b.clockIn))) {
      days.set(shift.date, [...(days.get(shift.date) ?? []), shift]);
    }
    const paid: PayDay[] = [];
    let week = "";
    let weekRegular = 0;
    let daysWorked = 0;
    for (const [date, list] of days) {
      if (weekStart(date) !== week) {
        week = weekStart(date);
        weekRegular = 0;
        daysWorked = 0;
      }
      daysWorked += 1;
      const finished = list.filter((s) => s.state === "finished");
      const total = finished.reduce((sum, s) => sum + s.workedMs, 0);
      let regular = total;
      let overtime = 0;
      let double = 0;
      if (inCalifornia(list[0].region)) {
        const eight = 8 * HOUR;
        double = Math.max(0, total - (daysWorked === 7 ? eight : 12 * HOUR));
        regular = daysWorked === 7 ? 0 : Math.min(total, eight);
        overtime = total - double - regular;
      }
      const overForty = Math.max(0, weekRegular + regular - 40 * HOUR);
      regular -= overForty;
      overtime += overForty;
      weekRegular += regular;
      if (date < from || date > to) continue;

      const notes: string[] = [];
      if (list.some((s) => s.state === "missing_clock_out")) notes.push("No clock-out, so those hours are not counted");
      if (list.some((s) => s.state === "working" || s.state === "on_break")) notes.push("Still clocked in. The time since the last clock-in is not counted yet");
      if (total > 12 * HOUR) notes.push("More than 12 hours");
      if (finished.length === 1 && total > 6 * HOUR && finished[0].breaks === 0) notes.push("No break recorded");
      paid.push({
        date,
        clockIn: list[0].clockIn,
        clockOut: list[list.length - 1].clockOut,
        storeName: list[0].storeName,
        unpaidBreakMs: finished.reduce((sum, s) => sum + s.unpaidBreakMs, 0),
        regularMs: regular, overtimeMs: overtime, doubleMs: double, notes,
      });
    }
    if (!paid.length) continue;
    const sum = (pick: (d: PayDay) => number) => paid.reduce((total, d) => total + pick(d), 0);
    result.push({
      employeeId,
      employeeName: own[0].employeeName,
      roleKey: own[0].roleKey,
      storeNames: [...new Set(paid.map((d) => d.storeName).filter(Boolean))],
      days: paid,
      regularMs: sum((d) => d.regularMs), overtimeMs: sum((d) => d.overtimeMs), doubleMs: sum((d) => d.doubleMs),
    });
  }
  return result.sort((a, b) => a.employeeName.localeCompare(b.employeeName));
}

export const hours = (ms: number) => ms / HOUR;

/** A day's pay in dollars, to the cent, so that the days add up to the total. */
export function grossPay(day: Pick<PayDay, "regularMs" | "overtimeMs" | "doubleMs">, rate: number): number {
  return Math.round((hours(day.regularMs) + hours(day.overtimeMs) * 1.5 + hours(day.doubleMs) * 2) * rate * 100) / 100;
}
