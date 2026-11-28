/**
 * WEB-6 bundle measure (continues the WEB-4/WEB-5 method exactly):
 * route client bundle = chunks referenced by
 *   .next/server/app/register/page_client-reference-manifest.js
 *   ∩ .next/static/chunks
 * gzip-summed, per-chunk raw+gz recorded. Run the same script on both trees.
 *
 *   node e2e-web6/bundle-measure.mjs wt/code e2e-web6/bundle-web6.json
 */
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import path from "node:path";

const codeDir = process.argv[2] ?? "wt/code";
const outPath = process.argv[3] ?? "e2e-web6/bundle.json";

const chunkDir = path.join(codeDir, ".next/static/chunks");
const manifestPath = path.join(codeDir, ".next/server/app/register/page_client-reference-manifest.js");
const manifest = readFileSync(manifestPath, "utf8");
const refs = new Set([...manifest.matchAll(/static\/chunks\/([^"\\]+\.js)/g)].map((m) => m[1]));
const emitted = new Set(readdirSync(chunkDir).filter((f) => f.endsWith(".js")));
const files = [...refs].filter((f) => emitted.has(f)).sort();

let rawBytes = 0;
let gzBytes = 0;
const perChunk = [];
for (const file of files) {
  const buf = readFileSync(path.join(chunkDir, file));
  const gz = gzipSync(buf);
  rawBytes += buf.length;
  gzBytes += gz.length;
  perChunk.push({ chunk: file, raw: buf.length, gz: gz.length });
}

const result = {
  code: codeDir,
  files: files.length,
  rawBytes,
  gzBytes,
  gzKiB: Number((gzBytes / 1024).toFixed(1)),
  perChunk,
};
writeFileSync(outPath, JSON.stringify(result, null, 1));
console.log(JSON.stringify({ outPath, files: result.files, rawBytes, gzBytes, gzKiB: result.gzKiB }));
