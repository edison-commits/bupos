/**
 * Visual-baseline global setup (RS-1, t_6f17007e): reseed the sandbox DB to
 * the fixed fixture state so every baseline run starts identical.
 *
 * The seed script is the lane-standard sandbox-seed.mjs (WEB-1): truncate +
 * fixed-UUID inserts, idempotent by construction. Prod-host guard mirrors
 * e2e/global-setup.ts.
 */
import { execFileSync } from "node:child_process";
import path from "node:path";

function assertSafeTargetDb(): void {
  const url = new URL(
    process.env.DATABASE_URL ?? "postgresql://postgres:postgres@localhost:54329/bupos_test",
  );
  const host = (url.hostname || "").toLowerCase();
  const LOCAL = new Set(["localhost", "127.0.0.1", "::1", "0.0.0.0"]);
  const db = (url.pathname || "").replace(/^\//, "");
  if (LOCAL.has(host) || db.endsWith("_test")) return;
  throw new Error(
    `[visual-global-setup] refusing non-local DB '${host}/${db}' — set DATABASE_URL to the sandbox first.`,
  );
}

export default function globalSetup(): void {
  assertSafeTargetDb();
  // playwright always runs with cwd = the config dir (code/)
  const root = process.cwd();
  const env = { ...process.env, DATABASE_URL: process.env.DATABASE_URL ?? "postgresql://postgres:postgres@localhost:54329/bupos_test" };
  const out = execFileSync("node", ["supabase/seed/sandbox-seed.mjs"], { cwd: root, env, encoding: "utf8" });
  console.log(`[visual-global-setup] seed: ${out.trim().split("\n").pop()}`);
}
