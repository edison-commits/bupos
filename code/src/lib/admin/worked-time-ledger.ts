import "server-only";

import type { TimeClockEventType } from "@/lib/domain/types";
import { addDays, localDate, shiftsFrom, weekStart, type ClockRow, type WorkedShift } from "./worked-time";

const HISTORY_DAYS = 120;

export interface WorkedTime {
  shifts: WorkedShift[];
  /** The first day with whole weeks of history. Earlier days can't be shown. */
  since: string;
  /** Today at the store. */
  today: string;
  timeZone: string;
}

/** Hours worked, read fresh: the store overview is cached and does not hold them. */
export async function readWorkedTime(orgId: string, timeZone: string, now = Date.now()): Promise<WorkedTime> {
  const today = localDate(now, timeZone);
  const since = weekStart(addDays(today, -HISTORY_DAYS));
  // A day more than needed, whatever the time zone. The extra shifts are dropped below.
  const rows = await clockRows(orgId, `${addDays(since, -1)}T00:00:00Z`);
  const shifts = shiftsFrom(rows, now, timeZone).filter((s) => s.date >= since);
  return { shifts, since, today, timeZone };
}

async function clockRows(orgId: string, from: string): Promise<ClockRow[]> {
  if (!process.env.USE_POSTGRES) {
    const { readStore } = await import("@/lib/persistence/store");
    const store = await readStore();
    return store.timeClockEntries.filter((e) => e.createdAt >= from).map((e) => {
      const employee = store.employees.find((p) => p.id === e.employeeId);
      const location = store.locations.find((l) => l.id === e.locationId);
      return {
        employeeId: e.employeeId, employeeName: employee?.displayName ?? null, roleKey: employee?.roleKey ?? null,
        locationId: e.locationId, storeName: location?.name ?? null, region: location?.region ?? null,
        eventType: e.eventType, createdAt: e.createdAt,
      };
    });
  }
  const { orgQuery } = await import("@/lib/supabase-rest");
  const { rows } = await orgQuery(
    orgId,
    `SELECT t.employee_id, t.location_id, t.event_type, t.created_at,
            e.display_name, e.role_key, l.name AS store_name, l.region
       FROM time_clock_entries t
       LEFT JOIN employees e ON e.id = t.employee_id AND e.organization_id = $1
       LEFT JOIN locations l ON l.id = t.location_id AND l.organization_id = $1
      WHERE t.organization_id = $1 AND t.employee_id IS NOT NULL AND t.created_at >= $2::timestamptz
      ORDER BY t.created_at`,
    [orgId, from],
  );
  return (rows as Record<string, unknown>[]).map((r) => ({
    employeeId: r.employee_id as string,
    employeeName: (r.display_name as string) ?? null,
    roleKey: (r.role_key as string) ?? null,
    locationId: r.location_id as string,
    storeName: (r.store_name as string) ?? null,
    region: (r.region as string) ?? null,
    eventType: r.event_type as TimeClockEventType,
    createdAt: new Date(r.created_at as string).toISOString(),
  }));
}
