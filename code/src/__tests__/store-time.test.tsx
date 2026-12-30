import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MultiLocationDashboard } from "@/components/admin/multi-location-dashboard";
import { SalesReports } from "@/components/admin/sales-reports";
import { ShiftHistory } from "@/components/admin/admin-dashboard-widgets";
import { ZReport } from "@/components/admin/z-report";
import { StoreTimeZoneProvider } from "@/components/system/store-time-zone";
import type { StoreOverview } from "@/lib/persistence/types";
import { calendarDate, dayKey, formatDay, storeTime, sundayOf } from "@/lib/utils/store-time";

const LA = "America/Los_Angeles";
const plain = (text: string) => text.replace(/\u202f/g, " ");

describe("storeTime", () => {
  const time = storeTime(LA);

  it("stays on the store's day after UTC has moved on", () => {
    const evening = "2026-12-31T01:30:00Z";
    expect(time.day(evening)).toBe("2026-12-30");
    expect(time.hour(evening)).toBe(17);
    expect(time.stamp(evening)).toBe("2026-12-30 17:30:00");
    expect(plain(time.dateTime(evening))).toBe("Dec 30, 2026, 5:30 PM");
    expect(time.date(evening)).toBe("Dec 30, 2026");
    expect(plain(time.time(evening))).toBe("5:30 PM");
  });

  it("follows summer time and midnight", () => {
    expect(time.stamp("2026-07-01T06:59:59Z")).toBe("2026-06-30 23:59:59");
    expect(time.hour("2026-07-01T07:00:00Z")).toBe(0);
  });

  it("does not fail on a missing or broken time", () => {
    expect(time.day(null)).toBe("");
    expect(time.day(undefined)).toBe("");
    expect(time.day("soon")).toBe("");
    expect(time.hour("soon")).toBeNaN();
  });
});

it("keeps a date without a time on its own day", () => {
  expect(formatDay("2026-12-30")).toBe("Dec 30, 2026");
  expect(formatDay("2026-12-30T00:00:00.000Z")).toBe("Dec 30, 2026");
  expect(dayKey(calendarDate("2026-12-30T00:00:00.000Z"))).toBe("2026-12-30");
  expect(sundayOf("2026-12-30")).toBe("2026-12-27");
  expect(sundayOf("2026-12-27")).toBe("2026-12-27");
});

describe("back office screens at 5:30 PM in California", () => {
  beforeEach(() => { vi.useFakeTimers({ now: new Date("2026-12-31T01:30:00Z") }); });
  afterEach(() => { vi.useRealTimers(); });

  const sale = (id: string, createdAt: string, total: string) => ({
    id, transactionId: id, eventKind: "transaction_placeholder", actorEmployeeId: "ana", createdAt,
    payload: { grand_total: total, subtotal: total, tax_total: "0" },
  });
  const shift = {
    id: "s1", locationId: "loc", employeeId: "ana", status: "closed", openingFloat: 100,
    openedAt: "2026-12-30T17:05:00Z", closedAt: "2026-12-31T01:20:00Z", closingVariance: 0,
  };
  const store = {
    organization: { name: "Store", timezone: LA },
    locations: [{ id: "loc", name: "Main" }],
    employees: [{ id: "ana", displayName: "Ana", locationIds: ["loc"] }],
    transactionEventPlaceholders: [
      sale("last-night", "2026-12-30T04:00:00Z", "7.00"), // Dec 29, 8 PM
      sale("noon", "2026-12-30T20:00:00Z", "40.00"),
      sale("evening", "2026-12-31T01:00:00Z", "2.50"),
    ],
    transactionTenderPlaceholders: [], transactionExceptionPlaceholders: [],
    shifts: [shift], stock: [], payInOuts: [],
  } as unknown as StoreOverview;
  const render = (screen: React.ReactNode) =>
    plain(renderToStaticMarkup(<StoreTimeZoneProvider timeZone={LA}>{screen}</StoreTimeZoneProvider>));

  it("counts the whole store day as today", () => {
    expect(render(<SalesReports store={store} />)).toContain("$42.50");
    expect(render(<ZReport store={store} locationId="loc" />)).toContain("$42.50");
    expect(render(<MultiLocationDashboard store={store} />)).toContain("$42.50");
  });

  it("shows shift times in the store's zone when drawn on the server", () => {
    const html = render(<ShiftHistory store={store} />);
    expect(html).toContain("Dec 30, 2026, 9:05 AM");
    expect(html).toContain("Dec 30, 2026, 5:20 PM");
  });
});

it("no screen shows a time in the device's zone or takes UTC's date as today", () => {
  // Each prints the viewer's zone, or UTC's day. Use useStoreTime() instead,
  // and formatDay() for a date that has no time.
  const wrong = [
    /new Date\([^()]*\)\s*\.toLocale(Date|Time)?String\((?![^)]*timeZone)/,
    /\.toLocaleTimeString\((?![^)]*timeZone)/,
    /toISOString\(\)\s*\.(slice\(0, 10\)|split\(["']T["']\))/,
    /Intl\.DateTimeFormat\(undefined/,
  ];
  // Not on any page.
  const unused = ["purchase-order-manager.tsx", "recount-scheduler.tsx", "time-clock-widget.tsx"];
  const root = path.resolve(__dirname, "..");
  const found = ["app", "components"].flatMap((dir) =>
    readdirSync(path.join(root, dir), { recursive: true, encoding: "utf8" })
      .filter((file) => file.endsWith(".tsx") && !unused.includes(path.basename(file)))
      .filter((file) => {
        const code = readFileSync(path.join(root, dir, file), "utf8");
        return wrong.some((pattern) => pattern.test(code));
      }),
  );
  expect(found).toEqual([]);
});

it("only browser components call the hook, since a server component can't", () => {
  const root = path.resolve(__dirname, "..");
  const found = ["app", "components"].flatMap((dir) =>
    readdirSync(path.join(root, dir), { recursive: true, encoding: "utf8" })
      .filter((file) => file.endsWith(".tsx"))
      .filter((file) => {
        const code = readFileSync(path.join(root, dir, file), "utf8");
        return code.includes("useStoreTime(") && !/^["']use client["']/m.test(code);
      }),
  );
  expect(found).toEqual([]);
});
