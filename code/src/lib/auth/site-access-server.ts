import { cookies } from "next/headers";
import { isAuthBypass } from "@/lib/auth/bypass";
import { SITE_ACCESS_COOKIE, siteAccessCode, verifySiteAccess } from "@/lib/auth/site-access";

/** True only when the shared code is on AND this request's device has entered it. */
export async function hasSiteAccess(): Promise<boolean> {
  const code = siteAccessCode();
  if (!code) return false;
  try {
    return await verifySiteAccess((await cookies()).get(SITE_ACCESS_COOKIE)?.value, code);
  } catch {
    return false; // No request to read a cookie from.
  }
}

/** Whether staff passwords and PINs are skipped for this request. */
export async function skipsStaffSecrets(): Promise<boolean> {
  return isAuthBypass() || (await hasSiteAccess());
}
