/**
 * AUTH-1 (card t_8f264894, 2026-12-15): BP_AUTH_BYPASS unit tests.
 *
 * Flag ON: secret checks relax. Flag OFF: behavior is today's, byte for byte
 * (the full existing suite runs green untouched — this file covers the deltas).
 * Structural invariants asserted here per surface: row/active/role/permission
 * and org scoping survive, only the secret compare / client required-attr relax.
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CODE = path.resolve(HERE, "..", "..");
const read = (rel: string) => fs.readFileSync(path.join(CODE, rel), "utf8");

import { isAuthBypass } from "@/lib/auth/bypass";

describe("AUTH-1 BP_AUTH_BYPASS flag", () => {
  it("isAuthBypass: absent/blank env = false (flag-off is today's behavior)", () => {
    const prev = process.env.BP_AUTH_BYPASS;
    try {
      delete process.env.BP_AUTH_BYPASS;
      expect(isAuthBypass()).toBe(false);
      process.env.BP_AUTH_BYPASS = "";
      expect(isAuthBypass()).toBe(false);
      process.env.BP_AUTH_BYPASS = "   ";
      expect(isAuthBypass()).toBe(false);
    } finally {
      if (prev === undefined) delete process.env.BP_AUTH_BYPASS;
      else process.env.BP_AUTH_BYPASS = prev;
    }
  });

  it("isAuthBypass: any non-empty value = true", () => {
    const prev = process.env.BP_AUTH_BYPASS;
    try {
      for (const v of ["1", "0", "false", "no", "***", " yes "]) {
        process.env.BP_AUTH_BYPASS = v;
        expect(isAuthBypass()).toBe(true);
      }
    } finally {
      if (prev === undefined) delete process.env.BP_AUTH_BYPASS;
      else process.env.BP_AUTH_BYPASS = prev;
    }
  });
});

describe("AUTH-1 surface wiring (source oracles — renames must re-anchor, not loosen)", () => {
  const session = read("src/lib/auth/session.ts");

  it("S1 manager tap-in: PIN gate wrapped in bypass, structural checks intact", () => {
    expect(session).toMatch(/if \(!\(await skipsStaffSecrets\(\)\)\) \{\s*\n\s*const cleanPin = \(pin \?\? ""\)\.trim\(\);/);
    // org bind + permission checks are OUTSIDE the bypass wrap (unchanged, before it)
    const gate = session.indexOf("SEC-AUDIT7-CRIT1: bind to the provisioned terminal's org");
    const bypassWrap = session.indexOf("if (!(await skipsStaffSecrets())) {\n        const cleanPin");
    const orgBind = session.indexOf("e.organization_id = $3::uuid");
    const perm = session.indexOf('hasPermission(roleKey, "register.pin_login")');
    expect(gate).toBeGreaterThan(-1);
    expect(bypassWrap).toBeGreaterThan(gate);
    expect(perm).toBeGreaterThan(-1);
    expect(perm).toBeLessThan(bypassWrap);
    expect(orgBind).toBeGreaterThan(-1);
    expect(orgBind).toBeLessThan(bypassWrap);
  });

  it("S2 approval: bypass resolves SESSION user as approver; audit + threshold intact", () => {
    const action = read("src/app/register/approval-action.ts");
    expect(action).toMatch(/const skipPin = await skipsStaffSecrets\(\);\s*\n\s*if \(skipPin\) \{\s*\n\s*approverEmployee = \{/);
    expect(action).toMatch(/id: authCtx\.employee\.id/);
    // permission check still runs after the bypass branch
    const bypass = action.indexOf("if (skipPin) {");
    const perm = action.indexOf("const requiredPermission = approvalPermissionMap[request.actionType];");
    expect(perm).toBeGreaterThan(bypass);
    // manager_override audit emission untouched
    expect(action).toMatch(/'manager_override'/);
  });

  it("S3 legacy pin-roster: empty-pin bypass branch; candidate/permission logic unchanged", () => {
    expect(session).toMatch(/if \(!cleanPin && isAuthBypass\(\)\) \{\s*\n\s*match = candidates\.find/);
    expect(session).toMatch(/if \(isAuthBypass\(\) && !cleanPin\) \{\s*\n\s*credential = entry;/);
  });

  it("S4 admin login: all three paths gate the hash compare on !isAuthBypass", () => {
    expect(session).toMatch(/if \(!isAuthBypass\(\) && !await verifySecret\(password, lookup\.password_hash/);
    // All three paths (RPC lookup / column fallback / JSON store) share the
    // `if (!isAuthBypass() && !await verifySecret(...))` shape.
    const count = (session.match(/if \(!isAuthBypass\(\) && !await verifySecret/g) ?? []).length;
    expect(count).toBe(3);
  });

  it("S5 step-up: requireStepUp short-circuits ok under bypass; non-bypass path intact", () => {
    const stepUp = read("src/lib/auth/step-up.ts");
    expect(stepUp).toMatch(/if \(await skipsStaffSecrets\(\)\) \{\s*\n\s*return \{ ok: true \};/);
    expect(stepUp).toMatch(/Your password is required to perform this action\./);
  });

  it("S5b server routes: empty password/pin accepted only under bypass", () => {
    const login = read("src/app/api/auth/login/route.ts");
    expect(login).toMatch(/!password && !isAuthBypass\(\)/);
    const regLogin = read("src/app/api/auth/register-login/route.ts");
    expect(regLogin).toMatch(/!pin && !isAuthBypass\(\)/);
    const action = read("src/app/actions/auth.ts");
    expect(action).toMatch(/!password && !isAuthBypass\(\)/);
  });

  it("S5c client forms: required attrs server-derived via context, never process.env", () => {
    for (const f of [
      "src/components/auth/login-form.tsx",
      "src/components/register/store-clock-in.tsx",
      "src/components/register/approval-modal.tsx",
      "src/components/shared/password-gate.tsx",
    ]) {
      const src = read(f);
      expect(src).toMatch(/useAuthBypass/);
      expect(src).not.toMatch(/process\.env\./);
    }
    const provider = read("src/components/auth/auth-bypass-context.tsx");
    expect(provider).toMatch(/AuthBypassProvider/);
    expect(provider).not.toMatch(/process\.env\./);
    // providers are fed from server components
    expect(read("src/app/login/page.tsx")).toMatch(/bypass=\{isAuthBypass\(\)\}/);
    expect(read("src/app/register/layout.tsx")).toMatch(/bypass=\{await skipsStaffSecrets\(\)\}/);
    expect(read("src/app/admin/layout.tsx")).toMatch(/bypass=\{await skipsStaffSecrets\(\)\}/);
  });

  it("dated restore comments present on server touchpoints", () => {
    const files = [
      "src/lib/auth/session.ts",
      "src/app/register/approval-action.ts",
      "src/lib/auth/step-up.ts",
      "src/app/api/auth/login/route.ts",
      "src/app/api/auth/register-login/route.ts",
      "src/lib/persistence/postgres-store.ts",
    ];
    for (const f of files) {
      expect(read(f)).toMatch(/AUTH-1 2026-12-15: temporary BP_AUTH_BYPASS relaxes this check \(London directive\); remove on restore/);
    }
  });

  // Sign-in checks were turned back on 2026-12-26. The deployed Worker takes its
  // vars from wrangler.jsonc, so a flag here would turn every PIN and password
  // check off in production without any other code change.
  it("production config does not switch the bypass on", () => {
    expect(read("wrangler.jsonc")).not.toMatch(/"BP_AUTH_BYPASS"/);
  });
});
