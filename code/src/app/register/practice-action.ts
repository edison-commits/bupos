"use server";

import { cookies } from "next/headers";
import { verifyRegisterStoreToken } from "@/lib/auth/device-cookie";
import { getRegisterSession, shouldUseSecureCookie, signOutRegister } from "@/lib/auth/session";
import { isPracticeOrganization } from "@/lib/practice/practice-company";
import { REGISTER_STORE_COOKIE } from "@/lib/register/store-cookie";

/** The company a store link belongs to, if the link is genuine. */
async function companyOf(token: string | undefined): Promise<string | null> {
  return token ? verifyRegisterStoreToken(token) : null;
}

/**
 * End the practice session on this register. Does nothing to a real session:
 * an old practice tab must not be able to sign a cashier out of the store.
 *
 * Clocking in to practice made this browser remember the practice clock-in
 * screen. Put the real store back, or the next cashier would land in practice.
 */
export async function leavePracticeAction(realStoreToken?: string): Promise<void> {
  const session = await getRegisterSession();
  if (session && (await isPracticeOrganization(session.employee.organizationId))) {
    await signOutRegister();
  }

  const jar = await cookies();
  const remembered = await companyOf(jar.get(REGISTER_STORE_COOKIE)?.value);
  if (!remembered || !(await isPracticeOrganization(remembered))) return;
  const real = typeof realStoreToken === "string" ? await companyOf(realStoreToken) : null;
  const restore = real !== null && !(await isPracticeOrganization(real));
  jar.set(REGISTER_STORE_COOKIE, restore ? realStoreToken! : "", {
    httpOnly: true,
    sameSite: "lax",
    secure: shouldUseSecureCookie(),
    path: "/register",
    maxAge: restore ? 60 * 60 * 24 * 365 : 0,
  });
}
