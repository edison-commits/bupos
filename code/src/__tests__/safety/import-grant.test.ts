import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const { checkImportGrant, mintImportGrant } = await import("@/lib/auth/import-grant");
const { mintDisplayToken } = await import("@/lib/auth/display-token");

const holder = { orgId: "org", employeeId: "owner", sessionId: "session", locationId: "store", action: "import" } as const;
const later = Date.now() + 60_000;

describe("import grant", () => {
  it("covers the rows still to come and keeps its end time", async () => {
    const grant = await mintImportGrant(holder, 100, later);
    expect(await checkImportGrant(grant, holder, 100)).toBe(later);
    expect(await checkImportGrant(grant, holder, 101)).toBeNull();
  });

  it("is refused for any other company, person, session, location or action", async () => {
    const grant = await mintImportGrant(holder, 100, later);
    for (const field of ["orgId", "employeeId", "sessionId", "locationId"] as const) {
      expect(await checkImportGrant(grant, { ...holder, [field]: "other" }, 1)).toBeNull();
    }
    expect(await checkImportGrant(grant, { ...holder, action: "update" }, 1)).toBeNull();
  });

  it("is refused once it has ended, or when changed or made for something else", async () => {
    expect(await checkImportGrant(await mintImportGrant(holder, 100, Date.now() - 1), holder, 1)).toBeNull();
    const [, signature] = (await mintImportGrant(holder, 100, later)).split(".");
    const bigger = Buffer.from(`org|owner|session|store|import|999999|${later}`).toString("base64url");
    expect(await checkImportGrant(`${bigger}.${signature}`, holder, 1)).toBeNull();
    for (const text of ["", ".", "a.b", "%.%", await mintDisplayToken(crypto.randomUUID())]) {
      expect(await checkImportGrant(text, holder, 1)).toBeNull();
    }
  });
});
