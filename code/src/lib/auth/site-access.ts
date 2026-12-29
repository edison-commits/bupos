/**
 * One shared code for the whole site, used while the POS is being finished.
 *
 * With `SITE_ACCESS_CODE` set, middleware sends every visitor to /unlock until
 * they enter the code. The device then holds a signed cookie, and staff
 * passwords and PINs are not asked for on it. With the code unset, none of this
 * is active and normal sign-in applies, so turning logins back on is a matter of
 * removing the secret and deploying.
 *
 * The two halves cannot come apart: a password or PIN check is skipped only for
 * a request that itself carries a valid cookie (see site-access-server.ts), not
 * merely because the code is configured.
 *
 * Uses Web Crypto only, so middleware can import it.
 */
export const SITE_ACCESS_COOKIE = "bupos_site";
export const SITE_ACCESS_MAX_AGE_SECONDS = 180 * 24 * 60 * 60;

/**
 * Reachable without the code. Each has its own check: health returns only a
 * status, internal jobs need their secret, and the webhook verifies a signature.
 */
const OPEN_PATHS = ["/unlock", "/api/health", "/api/channels/shopify/webhook"];
const OPEN_PREFIXES = ["/api/internal/"];

export function isOpenPath(pathname: string): boolean {
  return OPEN_PATHS.includes(pathname) || OPEN_PREFIXES.some((p) => pathname.startsWith(p));
}

/** The configured code, or null when the shared-code mode is off. */
export function siteAccessCode(): string | null {
  return process.env.SITE_ACCESS_CODE?.trim() || null;
}

const encoder = new TextEncoder();

async function sign(message: string, code: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", encoder.encode(code), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(message)));
  return Array.from(mac, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Both inputs are fixed-length hex digests, so length reveals nothing. */
function sameDigest(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function codeMatches(candidate: string, code: string): Promise<boolean> {
  return sameDigest(await sign("site-code", candidate.trim() || " "), await sign("site-code", code));
}

/** Signed with the code itself, so changing the code locks every device again. */
export async function mintSiteAccess(code: string, now = Date.now()): Promise<string> {
  const expires = String(now + SITE_ACCESS_MAX_AGE_SECONDS * 1000);
  return `${expires}.${await sign(`site-access:${expires}`, code)}`;
}

export async function verifySiteAccess(token: string | undefined, code: string, now = Date.now()): Promise<boolean> {
  const match = /^(\d{13})\.([0-9a-f]{64})$/.exec(token ?? "");
  if (!match || Number(match[1]) <= now) return false;
  return sameDigest(match[2], await sign(`site-access:${match[1]}`, code));
}

/** Where to go after unlocking. Only a path on this site, never another host. */
export function safeNextPath(raw: string | null | undefined): string {
  if (!raw || !raw.startsWith("/") || /[\\\s]/.test(raw)) return "/admin";
  const base = "https://site.invalid";
  try {
    const url = new URL(raw, base);
    if (url.origin !== base || isOpenPath(url.pathname) || url.pathname.startsWith("/api/")) return "/admin";
    if (url.pathname === "/" || url.pathname === "/login") return "/admin";
    return url.pathname + url.search;
  } catch {
    return "/admin";
  }
}
