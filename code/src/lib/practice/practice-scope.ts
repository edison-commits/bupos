"use client";

/**
 * Browser-side "is this register page in practice mode?" flag.
 *
 * A module flag instead of React context because the code that needs it most
 * (the IndexedDB wrapper, the replay engines, the customer display broadcast)
 * runs outside React. `<PracticeScope>` sets it from the server's answer.
 */
import { PRACTICE_HEADER } from "./constants";

let practice = false;

export function setPracticeScope(next: boolean): void {
  // Never on the server: the module is shared by concurrent requests there.
  if (typeof window === "undefined") return;
  practice = next;
}

export function isPracticeScope(): boolean {
  return practice;
}

/** `fetch` for the register's own API calls. Marks them while practicing. */
export function registerFetch(input: string, init?: RequestInit): Promise<Response> {
  if (!practice) return fetch(input, init);
  const headers = new Headers(init?.headers);
  headers.set(PRACTICE_HEADER, "1");
  return fetch(input, { ...init, headers });
}

// The way back to the real clock-in screen. Remembered in the browser rather
// than handed out by the server, so a practice link on its own never reveals
// the real store's register link.
const RETURN_PATH_KEY = "bupos_practice_return";
const STORE_PATH = /^\/register\?store=rs1\.[A-Za-z0-9._-]+$/;

export function rememberRealRegisterPath(storeToken: string): void {
  try {
    localStorage.setItem(RETURN_PATH_KEY, `/register?store=${storeToken}`);
  } catch {
    // Storage blocked: leaving practice falls back to /register.
  }
}

export function realRegisterPath(): string | null {
  try {
    const saved = localStorage.getItem(RETURN_PATH_KEY);
    return saved && STORE_PATH.test(saved) ? saved : null;
  } catch {
    return null;
  }
}
