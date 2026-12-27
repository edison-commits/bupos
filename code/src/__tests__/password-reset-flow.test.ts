/**
 * The emailed reset link used to point at /admin/password-reset: a page that did
 * not exist, under a layout that sends signed-out visitors away. These pin the
 * link to a real, public page. The full flow runs in e2e/password-reset.spec.ts.
 */
import { beforeEach, describe, it, expect, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { clearLoginAttempts, loginBucketKey } from "@/lib/auth/clear-login-attempts";
import { checkRateLimit } from "@/lib/auth/rate-limit";
import { checkNewPassword, MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH } from "@/components/auth/password-fields";

const { kvDelete, dbQuery } = vi.hoisted(() => ({ kvDelete: vi.fn(), dbQuery: vi.fn() }));
vi.mock("@opennextjs/cloudflare", () => ({
  getCloudflareContext: async () => ({ env: { RATE_LIMIT_KV: { get: vi.fn(), put: vi.fn(), delete: kvDelete } } }),
}));
vi.mock("@/lib/supabase-rest", () => ({ getPool: async () => ({ query: dbQuery }) }));

const CODE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (rel: string) => fs.readFileSync(path.join(CODE, rel), "utf8");

describe("password reset flow", () => {
  it("emails a link to a page that exists and needs no sign-in", () => {
    const link = read("src/app/api/auth/password-reset-initiate/route.ts").match(/\$\{origin\}(\/[a-z/-]+)#token=/);
    expect(link).not.toBeNull();
    const route = link![1];
    expect(route.startsWith("/admin")).toBe(false);
    expect(fs.existsSync(path.join(CODE, "src/app", route, "page.tsx"))).toBe(true);
  });

  it("is reachable from the sign-in form", () => {
    expect(read("src/components/auth/login-form.tsx")).toContain('href="/reset-password"');
  });

  it("uses the same length limits as both server routes", () => {
    for (const route of ["password-change", "password-reset-confirm"]) {
      expect(read(`src/app/api/auth/${route}/route.ts`)).toContain(`newPassword: z.string().min(${MIN_PASSWORD_LENGTH}).max(${MAX_PASSWORD_LENGTH})`);
    }
  });

  it("checks length before match, and accepts a good pair", () => {
    expect(checkNewPassword("short", "short")).toMatch(/at least 12/);
    expect(checkNewPassword("long enough one", "long enough two")).toMatch(/don't match/);
    expect(checkNewPassword("x".repeat(201), "x".repeat(201))).toMatch(/200 characters or fewer/);
    expect(checkNewPassword("long enough one", "long enough one")).toBeNull();
  });
});

describe("auth forms", () => {
  it.each(["login-form", "change-password-form", "reset-password-form"])("%s always submits by POST", (name) => {
    const forms = read(`src/components/auth/${name}.tsx`).match(/<form\b[^>]*/g) ?? [];
    expect(forms.length).toBeGreaterThan(0);
    for (const form of forms) expect(form).toContain('method="post"');
  });
});

describe("clearLoginAttempts", () => {
  beforeEach(() => {
    kvDelete.mockReset().mockResolvedValue(undefined);
    dbQuery.mockReset().mockResolvedValue({ rows: [] });
  });

  it("clears all three layers for that email only", async () => {
    const mine = loginBucketKey("Owner@Store.test ");
    const other = loginBucketKey("other@store.test");
    for (const key of [mine, other]) while (checkRateLimit(key).allowed);
    await clearLoginAttempts("Owner@Store.test ");
    expect(checkRateLimit(mine).allowed).toBe(true);
    expect(checkRateLimit(other).allowed).toBe(false);
    expect(kvDelete).toHaveBeenCalledExactlyOnceWith("rl:admin-login:owner@store.test");
    expect(dbQuery).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("DELETE FROM rate_limit_buckets"), [mine]);
  });

  it("never fails a reset that has already been saved", async () => {
    kvDelete.mockRejectedValue(new Error("kv down"));
    dbQuery.mockRejectedValue(new Error("db down"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await expect(clearLoginAttempts("owner@store.test")).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(2);
    warn.mockRestore();
  });

  it("uses the key the sign-in route counts against", () => {
    const login = read("src/app/api/auth/login/route.ts");
    for (const fn of ["checkRateLimit", "checkKvRateLimit", "checkDbRateLimit"]) {
      expect(login).toContain(`${fn}(\`admin-login:\${email}\``);
    }
    expect(loginBucketKey("a@b.test")).toBe("admin-login:a@b.test");
  });
});
