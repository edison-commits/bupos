import { afterEach, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import fs from "node:fs";
import { emailSender } from "@/lib/email/sender";

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

afterEach(() => vi.unstubAllEnvs());

describe("email sender", () => {
  it("defaults to the domain that is verified in Resend", () => {
    vi.stubEnv("EMAIL_FROM", "");
    expect(emailSender()).toBe("BasicUniformPOS <noreply@basicuniform.com>");
  });

  it("can be overridden", () => {
    vi.stubEnv("EMAIL_FROM", " Store <hi@store.test> ");
    expect(emailSender()).toBe("Store <hi@store.test>");
  });

  it("is used by everything that sends, so no email has its own address", () => {
    const senders = execFileSync("grep", ["-rl", "--include=*.ts", "--exclude-dir=__tests__", "api.resend.com/emails", SRC], { encoding: "utf8" })
      .trim()
      .split("\n")
      // The sales report has its own EOD_REPORT_FROM, already on the verified domain.
      .filter((file) => !file.endsWith("lib/reports/eod.ts"));
    expect(senders.length).toBeGreaterThanOrEqual(4);
    for (const file of senders) {
      const source = fs.readFileSync(file, "utf8");
      expect(source, file).toContain("emailSender()");
      expect(source, file).not.toMatch(/RESEND_FROM|@basicuniformpos\.com/);
    }
  });
});
