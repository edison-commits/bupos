import type { TimeClockEventType } from "@/lib/domain/types";

/** Clocking in, breaks and clocking out: what may follow what. */
export type ClockState = "clocked_out" | "clocked_in" | "on_break";

export interface ClockEvent {
  eventType: TimeClockEventType;
  createdAt: string;
}

/**
 * The state comes from the latest event in this many hours, not from today's
 * events: an evening shift can pass midnight.
 */
export const LOOKBACK_HOURS = 24;

/** After this long, a clock-in without a clock-out was forgotten, and a new shift can start. */
export const FORGOTTEN_AFTER_HOURS = 16;

/**
 * Set by the check that runs after each release. It signs in under a real name,
 * so this keeps it from adding hours or closing that person's open drawer.
 */
export const SKIP_TIME_CLOCK_COOKIE = "bupos_skip_time_clock";

const NEXT: Record<ClockState, TimeClockEventType[]> = {
  clocked_out: ["clock_in"],
  clocked_in: ["break_start", "clock_out"],
  on_break: ["break_end"],
};

export function stateAfter(last: ClockEvent | null, now = Date.now()): ClockState {
  switch (last?.eventType) {
    case "clock_in":
      return now - new Date(last.createdAt).getTime() > FORGOTTEN_AFTER_HOURS * 3600_000 ? "clocked_out" : "clocked_in";
    case "break_end":
      return "clocked_in";
    case "break_start":
      return "on_break";
    default:
      return "clocked_out";
  }
}

export const mayFollow = (state: ClockState, event: TimeClockEventType) => NEXT[state].includes(event);
