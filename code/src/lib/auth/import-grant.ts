import "server-only";
import { base64urlDecode, base64urlEncode, constantTimeEq, getTokenSecret, hmacSha256 } from "@/lib/auth/display-token";

/**
 * Lets one password check cover a product file that takes several requests.
 *
 * The grant names the company, person, session, location and action it was
 * given to, how many rows of the file are still to come, and when it ends. It
 * is only accepted beside that live session, and only for that many rows or
 * fewer.
 * Each answer carries a smaller one with the same end time.
 */
export const IMPORT_GRANT_MS = 10 * 60_000;
const SCOPE = "import-grant-v1\0";

export interface ImportGrantHolder {
  orgId: string;
  employeeId: string;
  sessionId: string;
  locationId: string;
  /** What the password was given for, so one job's grant can't start another. */
  action: "import" | "update";
}

const sign = (payload: string) => hmacSha256(getTokenSecret(), SCOPE + payload);
const holderKey = (h: ImportGrantHolder) => [h.orgId, h.employeeId, h.sessionId, h.locationId, h.action].join("|");

export async function mintImportGrant(holder: ImportGrantHolder, rowsLeft: number, expiresAt: number): Promise<string> {
  const payload = `${holderKey(holder)}|${rowsLeft}|${expiresAt}`;
  return `${base64urlEncode(new TextEncoder().encode(payload))}.${base64urlEncode(await sign(payload))}`;
}

/** When the grant ends, or null if it doesn't cover this request. */
export async function checkImportGrant(grant: string, holder: ImportGrantHolder, rows: number): Promise<number | null> {
  try {
    const [payloadPart, signature, extra] = grant.split(".");
    if (!payloadPart || !signature || extra !== undefined) return null;
    const payload = new TextDecoder().decode(base64urlDecode(payloadPart));
    if (!constantTimeEq(await sign(payload), base64urlDecode(signature))) return null;
    const parts = payload.split("|");
    const [rowsLeft, expiresAt] = parts.slice(-2).map(Number);
    if (parts.slice(0, -2).join("|") !== holderKey(holder)) return null;
    return rows <= rowsLeft && expiresAt > Date.now() ? expiresAt : null;
  } catch {
    return null; // not a grant: the password is checked instead
  }
}
