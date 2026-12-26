"use server";

import { getRegisterSession, signOutRegister } from "@/lib/auth/session";
import { isPracticeOrganization } from "@/lib/practice/practice-company";

/**
 * End the practice session on this register. Does nothing to a real session:
 * an old practice tab must not be able to sign a cashier out of the store.
 */
export async function leavePracticeAction(): Promise<void> {
  const session = await getRegisterSession();
  if (session && (await isPracticeOrganization(session.employee.organizationId))) {
    await signOutRegister();
  }
}
