#!/usr/bin/env node
/**
 * Runs `npm audit signatures`, and tries again when npm could not look up the
 * signing keys. That lookup fails now and then on npm's side, and each time it
 * stopped a deploy although no package was wrong.
 *
 * Only a failed lookup is tried again. A bad or missing signature stops the
 * build the first time, and so does any failure this script doesn't recognise.
 * If the lookup keeps failing, the build stops too: nothing passes unverified.
 */
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const ATTEMPTS = 4;
const WAIT_SECONDS = 15;

// npm found no key to check with (EMISSINGSIGNATUREKEY), or couldn't reach the
// registry at all.
const LOOKUP_FAILED = /npm error code (EMISSINGSIGNATUREKEY|ENOTFOUND|EAI_AGAIN|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ERR_SOCKET_TIMEOUT|E5\d\d)\b/;
// What npm prints about the packages themselves. These win over a failed lookup.
const BAD_SIGNATURE = /EINTEGRITYSIGNATURE|EATTESTATIONVERIFY|EATTESTATIONSUBJECT|EEXPIREDSIGNATUREKEY|\binvalid\b|\btampered\b|\bmissing\S* registry signature/i;

export function isFailedLookup(output) {
  // npm colours single words, which would split the phrases above.
  const text = output.replace(/\u001b\[[0-9;]*m/g, "");
  return LOOKUP_FAILED.test(text) && !BAD_SIGNATURE.test(text);
}

/** Runs `audit` until it passes, fails for good, or runs out of attempts. */
export async function auditWithRetry({ audit, wait, log, attempts = ATTEMPTS }) {
  for (let attempt = 1; ; attempt++) {
    const { status, output } = audit();
    log(output);
    if (status === 0) return 0;
    if (!isFailedLookup(output)) return status || 1;
    if (attempt === attempts) {
      log(`✗ npm could not look up the signing keys in ${attempts} attempts, so the packages are not verified.`);
      return status || 1;
    }
    log(`→ npm could not look up the signing keys (attempt ${attempt} of ${attempts}). Trying again.`);
    await wait();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await auditWithRetry({
    audit: () => {
      const run = spawnSync("npm", ["audit", "signatures"], { encoding: "utf8" });
      if (run.error) return { status: 1, output: String(run.error) };
      return { status: run.status, output: `${run.stdout}${run.stderr}`.trim() };
    },
    wait: () => new Promise((resolve) => setTimeout(resolve, WAIT_SECONDS * 1000)),
    log: (text) => console.log(text),
  });
}
