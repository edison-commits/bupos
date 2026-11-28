import { describe, it, expect } from "vitest";
import { hasPermission } from "@/lib/domain/permissions";

describe("Permission system", () => {
  it("owner has all permissions", () => {
    expect(hasPermission("owner", "audit.view")).toBe(true);
    expect(hasPermission("owner", "employee.manage")).toBe(true);
    expect(hasPermission("owner", "register.open")).toBe(true);
    expect(hasPermission("owner", "catalog.manage")).toBe(true);
  });

  it("manager has most permissions", () => {
    expect(hasPermission("manager", "audit.view")).toBe(true);
    expect(hasPermission("manager", "employee.manage")).toBe(true);
    expect(hasPermission("manager", "register.open")).toBe(true);
  });

  it("cashier has limited permissions", () => {
    expect(hasPermission("cashier", "register.open")).toBe(true);
    expect(hasPermission("cashier", "audit.view")).toBe(false);
    expect(hasPermission("cashier", "employee.manage")).toBe(false);
  });

  it("inventory clerk can manage inventory but not employees", () => {
    expect(hasPermission("inventory_clerk", "inventory.adjust")).toBe(true);
    expect(hasPermission("inventory_clerk", "employee.manage")).toBe(false);
  });

  it("WEB-10: reports.export is owner+manager exactly — the ledger page gate", () => {
    // ADR-0001 §4 map, exercised for the /admin/reports/ledger guard
    // (requireAdminPermission("reports.export"), server-side only — R42-F).
    expect(hasPermission("owner", "reports.export")).toBe(true);
    expect(hasPermission("manager", "reports.export")).toBe(true);
    expect(hasPermission("cashier", "reports.export")).toBe(false);
    expect(hasPermission("inventory_clerk", "reports.export")).toBe(false);
    expect(hasPermission("support", "reports.export")).toBe(false);
  });
});
