/** The package signature step retries a failed key lookup, and nothing else. */
import { expect, it } from "vitest";
import { auditWithRetry } from "../../../scripts/audit-signatures.mjs";

const PASSED = { status: 0, output: "935 packages have verified registry signatures" };
const NO_KEY = {
  status: 1,
  output: "npm error code EMISSINGSIGNATUREKEY\nnpm error semver@5.7.3 has attestations but no corresponding public key(s) can be found",
};

async function run(results: Array<{ status: number | null; output: string }>) {
  let calls = 0;
  const status = await auditWithRetry({
    audit: () => results[Math.min(calls++, results.length - 1)],
    wait: async () => {},
    log: () => {},
  });
  return { status, calls };
}

it("passes the first time without a retry", async () => {
  expect(await run([PASSED])).toEqual({ status: 0, calls: 1 });
});

it("tries again when the keys could not be looked up or npm could not be reached", async () => {
  expect(await run([NO_KEY, { status: 1, output: "npm error code ETIMEDOUT" }, PASSED])).toEqual({ status: 0, calls: 3 });
});

it("still fails when the lookup never works", async () => {
  expect(await run([NO_KEY])).toEqual({ status: 1, calls: 4 });
});

it.each([
  ["an invalid signature", "1 package has an \u001b[31minvalid\u001b[39m registry signature:\n\nsemver@5.7.3"],
  ["a missing signature", "1 package has a \u001b[31mmissing\u001b[39m registry signature but the registry is providing signing keys:"],
  ["an invalid attestation", "2 packages have invalid attestations:\n\nSomeone might have tampered with these packages"],
  ["a failed attestation check", "npm error code EATTESTATIONVERIFY"],
  ["an expired key", "npm error code EEXPIREDSIGNATUREKEY"],
  ["a bad signature next to a failed lookup", `${NO_KEY.output}\n1 package has an invalid registry signature:`],
  ["an unknown failure", "npm error something else"],
])("stops at once on %s", async (_, output) => {
  expect(await run([{ status: 1, output }, PASSED])).toEqual({ status: 1, calls: 1 });
});

it("fails when npm was killed", async () => {
  expect(await run([{ status: null, output: "" }, PASSED])).toEqual({ status: 1, calls: 1 });
});
