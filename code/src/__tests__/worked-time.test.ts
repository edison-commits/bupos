import { describe, expect, it } from "vitest";
import { grossPay, hours, payFor, shiftsFrom, weekStart, type ClockRow } from "@/lib/admin/worked-time";
import { mayFollow, stateAfter } from "@/lib/register/time-clock";

const LA = "America/Los_Angeles";
const NOW = Date.parse("2026-12-23T20:00:00Z");
const TYPES = { in: "clock_in", out: "clock_out", break: "break_start", back: "break_end" } as const;

/** Rows like "2026-12-21 09:00 in", in Pacific standard time. */
const rows = (list: string[], over: Partial<ClockRow> = {}): ClockRow[] => list.map((line) => {
  const [date, time, type] = line.split(" ");
  return {
    employeeId: "casey", employeeName: "Casey", roleKey: "cashier", locationId: "l1", storeName: "Bellflower", region: "CA",
    eventType: TYPES[type as keyof typeof TYPES], createdAt: new Date(`${date}T${time}:00-08:00`).toISOString(), ...over,
  };
});
const days = (list: [string, string, string][]) => list.flatMap(([d, from, to]) => [`${d} ${from} in`, `${d} ${to} out`]);
const pay = (list: string[], from = "2026-12-14", to = "2026-12-20", over: Partial<ClockRow> = {}) => {
  const [person] = payFor(shiftsFrom(rows(list, over), NOW, LA), from, to);
  return person && [person.regularMs, person.overtimeMs, person.doubleMs].map(hours);
};
const week = (length: number, from = "08:00", to = "16:00") =>
  Array.from({ length }, (_, i): [string, string, string] => [`2026-12-${14 + i}`, from, to]);

describe("shifts from the time clock", () => {
  it("counts an evening shift on the store's day, and keeps a short break paid", () => {
    const [shift] = shiftsFrom(rows(["2026-12-21 15:00 in", "2026-12-21 17:00 break", "2026-12-21 17:15 back", "2026-12-21 21:00 out"]), NOW, LA);
    expect(shift).toMatchObject({ date: "2026-12-21", state: "finished", breaks: 1, breakMs: 15 * 60_000, unpaidBreakMs: 0 });
    expect(hours(shift.workedMs)).toBe(6);
  });

  it("takes a longer break off, also one that was not ended before clocking out", () => {
    const lunch = shiftsFrom(rows(["2026-12-21 09:00 in", "2026-12-21 12:00 break", "2026-12-21 12:30 back", "2026-12-21 17:00 out"]), NOW, LA);
    expect(hours(lunch[0].workedMs)).toBe(7.5);
    const left = shiftsFrom(rows(["2026-12-21 09:00 in", "2026-12-21 12:00 break", "2026-12-21 13:00 out"]), NOW, LA);
    expect(hours(left[0].workedMs)).toBe(3);
  });

  it("keeps a forgotten clock-out apart from the next shift", () => {
    const shifts = shiftsFrom(rows(["2026-12-22 09:00 in", "2026-12-23 09:00 in"]), NOW, LA);
    expect(shifts.map((s) => [s.state, hours(s.workedMs)])).toEqual([["missing_clock_out", 0], ["working", 3]]);
    expect(shiftsFrom(rows(["2026-12-22 09:00 in"]), NOW, LA)[0].state).toBe("missing_clock_out");
    expect(shiftsFrom(rows(["2026-12-21 09:00 out"]), NOW, LA)).toEqual([]);
  });

  it("does not mix up two people", () => {
    const both = [...rows(["2026-12-21 09:00 in", "2026-12-21 12:00 out"]), ...rows(["2026-12-21 10:00 in", "2026-12-21 11:00 out"], { employeeId: "mo" })];
    expect(shiftsFrom(both, NOW, LA).map((s) => hours(s.workedMs))).toEqual([3, 1]);
  });
});

describe("hours for pay", () => {
  it("starts weeks on Monday", () => {
    expect(["2026-12-20", "2026-12-21", "2026-12-27"].map(weekStart)).toEqual(["2026-12-14", "2026-12-21", "2026-12-21"]);
  });

  it("uses California's daily limits", () => {
    expect(pay(days([["2026-12-14", "08:00", "18:00"]]))).toEqual([8, 2, 0]);
    expect(pay(days([["2026-12-14", "08:00", "22:00"]]))).toEqual([8, 4, 2]);
    expect(pay(days([["2026-12-14", "08:00", "13:00"], ["2026-12-14", "14:00", "19:00"]]))).toEqual([8, 2, 0]);
    expect(pay(days([["2026-12-14", "08:00", "18:00"]]), undefined, undefined, { region: "NV" })).toEqual([10, 0, 0]);
  });

  it("counts over 40 in the week once, not again for daily overtime", () => {
    expect(pay(days(week(6)))).toEqual([40, 8, 0]);
    expect(pay(days(week(5, "08:00", "18:00")))).toEqual([40, 10, 0]);
    expect(pay(days(week(5, "08:00", "18:00")), undefined, undefined, { region: "NV" })).toEqual([40, 10, 0]);
  });

  it("pays the seventh day in a row as overtime, then double", () => {
    expect(pay(days([...week(6, "08:00", "12:00"), ["2026-12-20", "08:00", "18:00"]]))).toEqual([24, 8, 2]);
  });

  it("knows the days before a period that starts midweek", () => {
    expect(pay(days(week(6)), "2026-12-19", "2026-12-19")).toEqual([0, 8, 0]);
  });

  it("starts over in the next week", () => {
    expect(pay(days([...week(5), ["2026-12-21", "08:00", "16:00"]]), "2026-12-14", "2026-12-27")).toEqual([48, 0, 0]);
  });

  it("shows a day without a clock-out, without hours", () => {
    const [person] = payFor(shiftsFrom(rows(["2026-12-15 09:00 in"]), NOW, LA), "2026-12-14", "2026-12-20");
    expect(person).toMatchObject({ regularMs: 0, days: [{ date: "2026-12-15", notes: [expect.stringMatching(/No clock-out/)] }] });
  });

  it("pays 1.5 and 2 times the rate, to the cent", () => {
    const h = 3600_000;
    expect(grossPay({ regularMs: 8 * h, overtimeMs: 4 * h, doubleMs: 2 * h }, 20)).toBe(360);
    expect(grossPay({ regularMs: h / 3, overtimeMs: 0, doubleMs: 0 }, 17.55)).toBe(5.85);
  });
});

describe("clocking in and out", () => {
  const at = (eventType: ClockRow["eventType"], hoursAgo: number) => ({ eventType, createdAt: new Date(NOW - hoursAgo * 3600_000).toISOString() });
  it("follows the latest event, and lets a forgotten clock-in go", () => {
    expect(stateAfter(null, NOW)).toBe("clocked_out");
    expect(stateAfter(at("clock_in", 5), NOW)).toBe("clocked_in");
    expect(stateAfter(at("clock_in", 17), NOW)).toBe("clocked_out");
    expect(stateAfter(at("break_start", 1), NOW)).toBe("on_break");
    expect(mayFollow("clocked_in", "clock_in")).toBe(false);
    expect(mayFollow("clocked_in", "clock_out")).toBe(true);
    expect(mayFollow("clocked_out", "clock_out")).toBe(false);
  });
});
