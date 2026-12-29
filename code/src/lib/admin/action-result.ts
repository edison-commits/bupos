import { unstable_rethrow } from "next/navigation";
import { safeErr } from "@/lib/logging/safe-err";
import { RegisterPaymentError } from "@/lib/register/register-payments";

/**
 * What a back office action answers. A thrown message never reaches the screen
 * on the live site, because Next.js replaces it, so the reason has to be returned.
 */
export type ActionResult = { ok: true } | { ok: false; error: string };

/** Why an action was refused, in words the person at the screen can act on. */
export class ActionError extends Error {}

/** Runs an action and turns a refusal into an answer. Anything unexpected is logged and stays private. */
export async function answer(name: string, work: () => Promise<void>): Promise<ActionResult> {
  try {
    await work();
    return { ok: true };
  } catch (error: unknown) {
    unstable_rethrow(error); // redirects, such as a sign-in that ran out
    if (error instanceof ActionError || error instanceof RegisterPaymentError) {
      return { ok: false, error: error.message };
    }
    console.error(`[${name}] failed:`, safeErr(error));
    return { ok: false, error: "Something went wrong, and nothing was saved. Try again." };
  }
}
