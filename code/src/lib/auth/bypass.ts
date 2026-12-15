/**
 * AUTH-1 (card t_8f264894, 2026-12-15): temporary global auth-bypass flag.
 *
 * London directive 12-15: "temporarily remove all pin and passwords til I
 * say add it back". `BP_AUTH_BYPASS` set to ANY non-empty value relaxes the
 * SECRET checks (PIN / password verifies) across the auth surfaces while
 * every structural check stays intact: row existence, is_active, org/tenant
 * scoping, RBAC permission checks, session issuance, device-bind, and audit
 * event emission are UNCHANGED. Absent flag == today's behavior, byte for
 * byte. Restore = unset the env (+ redeploy); no code action. Full matrix +
 * runbook: docs/evidence/auth1-bypass.md.
 *
 * SERVER-ONLY: read process.env here (server components / actions / routes).
 * Client surfaces must receive the boolean via <AuthBypassProvider> rendered
 * by a server component — never read process.env in client bundles.
 */
export function isAuthBypass(): boolean {
  const raw = process.env.BP_AUTH_BYPASS;
  return typeof raw === "string" && raw.trim().length > 0;
}
