import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import {
  SITE_ACCESS_COOKIE,
  SITE_ACCESS_MAX_AGE_SECONDS,
  codeMatches,
  mintSiteAccess,
  safeNextPath,
  verifySiteAccess,
} from "@/lib/auth/site-access";
import { middleware } from "../../middleware";

const { jar } = vi.hoisted(() => ({ jar: new Map<string, string>() }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => (jar.has(name) ? { value: jar.get(name) } : undefined) }),
}));

const CODE = "a long enough code";
const visit = (path: string, init: { method?: string; cookie?: string } = {}) =>
  middleware(
    new NextRequest(`https://store.test${path}`, {
      method: init.method ?? "GET",
      headers: init.cookie ? { cookie: `${SITE_ACCESS_COOKIE}=${init.cookie}` } : {},
    }),
  );
const passed = (res: Response) => res.headers.get("x-middleware-next") === "1";

beforeEach(() => {
  jar.clear();
  vi.stubEnv("SITE_ACCESS_CODE", CODE);
  vi.stubEnv("BP_AUTH_BYPASS", "");
});
afterEach(() => vi.unstubAllEnvs());

describe("access cookie", () => {
  it("is accepted until it expires, and only for the code that made it", async () => {
    const now = 1_800_000_000_000;
    const token = await mintSiteAccess(CODE, now);
    expect(await verifySiteAccess(token, CODE, now + 1000)).toBe(true);
    expect(await verifySiteAccess(token, "a different code", now + 1000)).toBe(false);
    expect(await verifySiteAccess(token, CODE, now + SITE_ACCESS_MAX_AGE_SECONDS * 1000)).toBe(false);
  });

  it("cannot be extended or made up", async () => {
    const [expires, mac] = (await mintSiteAccess(CODE)).split(".");
    expect(await verifySiteAccess(`${Number(expires) + 1}.${mac}`, CODE)).toBe(false);
    for (const bad of [undefined, "", "1", `${expires}.`, `${expires}.${"0".repeat(64)}`]) {
      expect(await verifySiteAccess(bad, CODE)).toBe(false);
    }
  });

  it("matches the code exactly, apart from spaces around it", async () => {
    expect(await codeMatches(` ${CODE} `, CODE)).toBe(true);
    for (const bad of ["", " ", CODE.toUpperCase(), CODE.slice(0, -1)]) expect(await codeMatches(bad, CODE)).toBe(false);
  });
});

describe("middleware with the code on", () => {
  it("sends pages to the code page, keeping where the person was going", async () => {
    const res = await visit("/register?store=abc");
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe("https://store.test/unlock?next=%2Fregister%3Fstore%3Dabc");
  });

  it("refuses API calls and form posts", async () => {
    for (const [path, method] of [["/api/customers", "GET"], ["/api/auth/login", "POST"], ["/register", "POST"], ["/api/internalx", "GET"]]) {
      expect((await visit(path, { method })).status, path).toBe(401);
    }
  });

  it("lets a device with the cookie through, but not a forged one", async () => {
    expect(passed(await visit("/admin", { cookie: await mintSiteAccess(CODE) }))).toBe(true);
    expect(passed(await visit("/admin", { cookie: await mintSiteAccess("guess") }))).toBe(false);
  });

  it("leaves open only the paths that check for themselves", async () => {
    for (const path of ["/unlock", "/api/health", "/api/internal/run-cleanup", "/api/channels/shopify/webhook"]) {
      expect(passed(await visit(path)), path).toBe(true);
    }
  });
});

describe("staff passwords and PINs", () => {
  it("are skipped only for a device that entered the code", async () => {
    const { skipsStaffSecrets } = await import("@/lib/auth/site-access-server");
    expect(await skipsStaffSecrets()).toBe(false);
    jar.set(SITE_ACCESS_COOKIE, await mintSiteAccess(CODE));
    expect(await skipsStaffSecrets()).toBe(true);
  });

  it("are all back, and the site is open to visitors, once the code is removed", async () => {
    const { skipsStaffSecrets } = await import("@/lib/auth/site-access-server");
    jar.set(SITE_ACCESS_COOKIE, await mintSiteAccess(CODE));
    vi.stubEnv("SITE_ACCESS_CODE", " ");
    expect(await skipsStaffSecrets()).toBe(false);
    expect(passed(await visit("/login"))).toBe(true);
  });
});

describe("safeNextPath", () => {
  it("keeps paths on this site and drops everything else", () => {
    expect(safeNextPath("/register?store=abc")).toBe("/register?store=abc");
    for (const bad of [null, "", "https://evil.test", "//evil.test", "/\\evil.test", "/\t/evil.test", "/unlock", "/api/export", "/login", "/"]) {
      expect(safeNextPath(bad), String(bad)).toBe("/admin");
    }
  });
});
