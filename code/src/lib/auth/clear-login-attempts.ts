/**
 * Clear the admin sign-in limit for one email, across all three layers that
 * /api/auth/login checks.
 *
 * Someone who forgot their password has usually just used up their attempts on
 * wrong guesses. Without this, a successful reset is followed by "Too many
 * attempts" when they sign in with the new password. Only call it after the
 * person has proved who they are (a redeemed reset link): the old attempts were
 * guesses at a password that no longer exists.
 *
 * Best effort. The in-memory layer clears only in the isolate serving this
 * request, and a failure must never undo a reset that already committed. The
 * worst case is the wait the limiter would have imposed anyway.
 */
import { clearDbRateLimit } from "@/lib/auth/db-rate-limit";
import { clearKvRateLimit } from "@/lib/auth/kv-rate-limit";
import { clearRateLimit } from "@/lib/auth/rate-limit";
import { safeErr } from "@/lib/logging/safe-err";

/** Must match the bucket key in /api/auth/login. */
export const loginBucketKey = (email: string) => `admin-login:${email.trim().toLowerCase()}`;

export async function clearLoginAttempts(email: string): Promise<void> {
  const key = loginBucketKey(email);
  clearRateLimit(key);
  const results = await Promise.allSettled([clearKvRateLimit(key), clearDbRateLimit(key)]);
  for (const r of results) {
    if (r.status === "rejected") console.warn("[clearLoginAttempts]", safeErr(r.reason));
  }
}
