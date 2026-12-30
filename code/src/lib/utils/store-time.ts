/**
 * Times and days on the store's own clock.
 *
 * Neither the browser's zone nor UTC is right here: the server runs in UTC,
 * where "today" becomes tomorrow at 4 or 5 PM in California, and a back office
 * computer can be anywhere. Components get these through useStoreTime().
 *
 * A day is a "YYYY-MM-DD" string, which compares and sorts as text.
 */
type Instant = string | number | Date | null | undefined;

function partsFormatter(timeZone: string): Intl.DateTimeFormat {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  });
}

function parts(at: Instant, formatter: Intl.DateTimeFormat): Record<string, string> | null {
  if (at === null || at === undefined) return null;
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return null;
  return Object.fromEntries(formatter.formatToParts(date).map((p) => [p.type, p.value]));
}

/** The store's day at that moment, or "" when there is no valid time. */
export function storeDay(at: Instant, timeZone: string, formatter = partsFormatter(timeZone)): string {
  const p = parts(at, formatter);
  return p ? `${p.year}-${p.month}-${p.day}` : "";
}

export function addDays(day: string, days: number): string {
  const at = new Date(`${day}T00:00:00Z`);
  at.setUTCDate(at.getUTCDate() + days);
  return at.toISOString().slice(0, 10);
}

/** The Sunday that starts the day's week. */
export function sundayOf(day: string): string {
  return addDays(day, -new Date(`${day}T00:00:00Z`).getUTCDay());
}

/**
 * Shows a date that has no time, such as an expense date or an expected
 * delivery. The database sends some of these as midnight UTC, and reading that
 * as a moment shows the day before in California.
 */
export function formatDay(
  value: string,
  options: Intl.DateTimeFormatOptions = { month: "short", day: "numeric", year: "numeric" },
): string {
  return new Date(`${value.slice(0, 10)}T00:00:00Z`).toLocaleDateString("en-US", { ...options, timeZone: "UTC" });
}

/** A calendar square for a day. Read it back only with dayKey or the local getters. */
export function calendarDate(day: string): Date {
  const [year, month, date] = day.slice(0, 10).split("-").map(Number);
  return new Date(year, month - 1, date);
}

export function dayKey(square: Date): string {
  const two = (n: number) => String(n).padStart(2, "0");
  return `${square.getFullYear()}-${two(square.getMonth() + 1)}-${two(square.getDate())}`;
}

export interface StoreTime {
  timeZone: string;
  /** "Dec 30, 2026" */
  date: (at: string | number, options?: Intl.DateTimeFormatOptions) => string;
  /** "4:20 PM" */
  time: (at: string | number, options?: Intl.DateTimeFormatOptions) => string;
  /** "Dec 30, 2026, 4:20 PM" */
  dateTime: (at: string | number, options?: Intl.DateTimeFormatOptions) => string;
  /** "2026-12-30 16:20:45", which spreadsheets read as a date and time. */
  stamp: (at: Instant) => string;
  /** The store's day at that moment, or "" when there is no valid time. */
  day: (at: Instant) => string;
  /** 0 to 23, or NaN when there is no valid time. */
  hour: (at: Instant) => number;
  today: () => string;
}

const DATE: Intl.DateTimeFormatOptions = { month: "short", day: "numeric", year: "numeric" };
const TIME: Intl.DateTimeFormatOptions = { hour: "numeric", minute: "2-digit" };

export function storeTime(timeZone: string): StoreTime {
  // Made once, because it is slow to make and reports read thousands of sales.
  const formatter = partsFormatter(timeZone);
  const show = (at: string | number, options: Intl.DateTimeFormatOptions) =>
    new Date(at).toLocaleString("en-US", { ...options, timeZone });
  return {
    timeZone,
    date: (at, options = DATE) => show(at, options),
    time: (at, options = TIME) => show(at, options),
    dateTime: (at, options = { ...DATE, ...TIME }) => show(at, options),
    stamp: (at) => {
      const p = parts(at, formatter);
      return p ? `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}:${p.second}` : "";
    },
    day: (at) => storeDay(at, timeZone, formatter),
    hour: (at) => Number(parts(at, formatter)?.hour ?? NaN),
    today: () => storeDay(Date.now(), timeZone, formatter),
  };
}
