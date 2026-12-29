"use client";

import { useEffect } from "react";
import { isPracticeScope, setPracticeScope } from "@/lib/practice/practice-scope";

const SIGNED_IN_MODE_KEY = "bupos_register_mode";

/**
 * Tells the browser-side register code whether this page is in practice mode.
 *
 * Runs DURING render (like TimezoneBootstrap), because the offline queue and
 * the catalog cache open their database from the first effects of the screens
 * below, which run before this component's own effect would.
 *
 * Signed-in pages also watch each other: every tab shares one register session
 * cookie, so if another tab moves this browser between practice and the real
 * store, this tab must not keep showing the old mode. It reloads and shows
 * whatever the session now is.
 */
export function PracticeScope({ practice, signedIn }: { practice: boolean; signedIn: boolean }) {
  if (isPracticeScope() !== practice) setPracticeScope(practice);

  useEffect(() => {
    setPracticeScope(practice);
    return () => setPracticeScope(false);
  }, [practice]);

  useEffect(() => {
    if (!signedIn) return;
    const mode = practice ? "practice" : "real";
    const onStorage = (e: StorageEvent) => {
      if (e.key === SIGNED_IN_MODE_KEY && e.newValue && e.newValue !== mode) window.location.reload();
    };
    window.addEventListener("storage", onStorage);
    try {
      localStorage.setItem(SIGNED_IN_MODE_KEY, mode);
    } catch {
      // Storage blocked: the server still refuses cross-company sales.
    }
    return () => window.removeEventListener("storage", onStorage);
  }, [practice, signedIn]);

  return null;
}
