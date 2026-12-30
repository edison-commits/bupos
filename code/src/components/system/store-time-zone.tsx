"use client";

import { createContext, useContext, useMemo, type ReactNode } from "react";
import { getDefaultTimeZone, setDefaultTimeZone } from "@/lib/format";
import { storeTime, type StoreTime } from "@/lib/utils/store-time";

const StoreTimeZoneContext = createContext<string | null>(null);

/**
 * Gives every component below it the store's time zone. A context reaches the
 * server's render too, unlike the default in lib/format, so the page comes out
 * the same on the server and in the browser.
 */
export function StoreTimeZoneProvider({ timeZone, children }: { timeZone: string; children: ReactNode }) {
  // During render, for the formatters that still use the default.
  setDefaultTimeZone(timeZone);
  return <StoreTimeZoneContext.Provider value={timeZone}>{children}</StoreTimeZoneContext.Provider>;
}

/** Shows times, and works out days and hours, on the store's clock. */
export function useStoreTime(): StoreTime {
  const timeZone = useContext(StoreTimeZoneContext) ?? getDefaultTimeZone();
  return useMemo(() => storeTime(timeZone), [timeZone]);
}

/** One date and time, for components drawn on the server, which can't call the hook. */
export function StoreDateTime({ at }: { at: string }) {
  return <>{useStoreTime().dateTime(at)}</>;
}
