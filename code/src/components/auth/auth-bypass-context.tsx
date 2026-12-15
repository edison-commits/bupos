"use client";

/**
 * AUTH-1 (card t_8f264894, 2026-12-15): client mirror of the server-side
 * BP_AUTH_BYPASS flag. The VALUE IS SERVER-DERIVED: a server component
 * (page/layout) calls isAuthBypass() and renders
 * `<AuthBypassProvider bypass={...}>` — no process.env reads in the client
 * bundle. Consumers (login form, clock-in roster, approval modal, password
 * gate) use useAuthBypass() to relax client-side REQUIRED checks on
 * pin/password fields while the bypass is active. Defaults to false so any
 * unmounted-by-a-provider subtree keeps today's exact behavior.
 */
import { createContext, useContext, type ReactNode } from "react";

const AuthBypassContext = createContext<boolean>(false);

export function AuthBypassProvider({ bypass, children }: { bypass: boolean; children: ReactNode }) {
  return <AuthBypassContext.Provider value={bypass}>{children}</AuthBypassContext.Provider>;
}

export function useAuthBypass(): boolean {
  return useContext(AuthBypassContext);
}
