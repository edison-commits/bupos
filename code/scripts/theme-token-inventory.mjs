#!/usr/bin/env node
/**
 * RS-1 token inventory (card t_6f17007e) — what the register screens CONSUME
 * vs what the theme layers DEFINE, per mode (light/dark).
 *
 * Consumers : every `var(--x` in code/src/components/register/** and
 *             code/src/app/register/** (*.{tsx,ts,css}).
 * Definers  :
 *   - globals.css            :root block (light) + .dark block (dark)
 *   - register-tokens.css    .bp-register-scope block (+ any .dark-scoped block)
 *   - buposTheme.ts          tokens map (light values; single-value = no dark)
 *   - astryx neutral         dist theme.css custom props (light-dark() = both)
 *   - astryx core            astryx.css + reset.css custom props
 *
 * Output: gap table (consumed-but-never-defined, consumed-light-only) on
 * stdout; exit 1 if any gap exists (usable as a gate), 0 when clean.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(fileURLToPath(import.meta.url), "..", "..");
const SRC = path.join(ROOT, "src");

// ── collect consumers ────────────────────────────────────────────────────
function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.(tsx|ts|css)$/.test(e.name)) out.push(p);
  }
  return out;
}
const consumerFiles = [...walk(path.join(SRC, "components/register")), ...walk(path.join(SRC, "app/register"))];
const consumed = new Map(); // name -> [file:line]
const VAR_RE = /var\((--[a-zA-Z0-9_-]+)/g;
for (const f of consumerFiles) {
  const rel = path.relative(ROOT, f);
  const lines = fs.readFileSync(f, "utf8").split("\n");
  lines.forEach((line, i) => {
    for (const m of line.matchAll(VAR_RE)) {
      if (!consumed.has(m[1])) consumed.set(m[1], []);
      consumed.get(m[1]).push(`${rel}:${i + 1}`);
    }
  });
}

// ── collect definers ─────────────────────────────────────────────────────
const definedLight = new Map(); // name -> source
const definedDark = new Map();
const pendingAlias = new Map(); // name -> target token (resolved after scan)
const legacyOnly = new Set(); // tokens defined ONLY by the lab legacy frame

function defLight(name, src) { if (!definedLight.has(name)) definedLight.set(name, src); }
defLight.fill = null;
function defDark(name, src) { if (!definedDark.has(name)) definedDark.set(name, src); }

// css custom-prop scan with block scope awareness (enough for these files:
// top-level blocks keyed by their selector line)
const modeInvariant = new Set(); // geometry/typography/motion tokens: no dark variant needed
const COLOR_RE = /^(#|rgb|rgba|hsl|light-dark|color-mix)/;

function scanCss(file, label) {
  const text = fs.readFileSync(file, "utf8");
  const lines = text.split("\n");
  let depth = 0;
  let blockHeader = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const opens = (line.match(/\{/g) || []).length;
    const closes = (line.match(/\}/g) || []).length;
    const prop = line.match(/^\s*(--[a-zA-Z0-9_-]+)\s*:\s*([^;]+);?/);
    if (prop && depth >= 1) {
      const inLegacyBlock = blockHeader.includes(".bp-tokens-legacy");
      const inDarkBlock = blockHeader.some((s) => /\.dark\b|prefers-color-scheme:\s*dark|\[data-theme=.dark.\]/.test(s));
      let value = prop[2].trim();
      // one-hop var() alias: paired-ness follows the target token
      const alias = value.match(/^var\((--[a-zA-Z0-9_-]+)\)$/);
      if (alias) {
        pendingAlias.set(prop[1], alias[1]);
      } else if (!COLOR_RE.test(value) && !value.startsWith("var(")) {
        if (!inLegacyBlock) modeInvariant.add(prop[1]); // lengths, times, easings, families
      }
      if (inLegacyBlock) { legacyOnly.add(prop[1]); }
      const isLightDark = /light-dark\s*\(/.test(value);
      defLight(prop[1], `${label}:${i + 1}`);
      if (inDarkBlock || isLightDark) defDark(prop[1], `${label}:dark`);
    }
    if (opens > 0) {
      const sel = line.replace(/\{.*$/, "").trim();
      if (sel) blockHeader = sel.split(",").map((s) => s.trim());
      else blockHeader.push("");
    }
    if (opens > 0 && closes === 0) { depth += opens; continue; }
    if (closes > 0) {
      depth -= closes;
      if (depth <= 0) { depth = 0; blockHeader = []; }
    }
  }
}

scanCss(path.join(SRC, "app/globals.css"), "globals.css");
scanCss(path.join(SRC, "theme/register-tokens.css"), "register-tokens.css");
scanCss(path.join(ROOT, "node_modules/@astryxdesign/theme-neutral/dist/theme.css"), "astryx-neutral");
scanCss(path.join(ROOT, "node_modules/@astryxdesign/core/dist/astryx.css"), "astryx-core");
const resetCss = path.join(ROOT, "node_modules/@astryxdesign/core/dist/reset.css");
if (fs.existsSync(resetCss)) scanCss(resetCss, "astryx-reset");

// resolve var()-aliases: paired-ness (and color-ness) follow the target
function resolveAliases() {
  // fixpoint: alias targets may themselves be aliases
  for (let pass = 0; pass < 8; pass++) {
    let changed = false;
    for (const [name, target] of pendingAlias) {
      if (definedDark.has(target) && !definedDark.has(name)) { defDark(name, `alias -> ${target}`); changed = true; }
      if (modeInvariant.has(target) && !modeInvariant.has(name)) { modeInvariant.add(name); changed = true; }
    }
    if (!changed) break;
  }
}

// buposTheme.ts — tokens object + raw tokens (single values = light only)
{
  const text = fs.readFileSync(path.join(SRC, "theme/buposTheme.ts"), "utf8");
  for (const m of text.matchAll(/'(--[a-zA-Z0-9_-]+)'\s*:\s*'([^']*)'/g)) {
    defLight(m[1], "buposTheme.ts");
    if (/light-dark\s*\(/.test(m[2])) defDark(m[1], "buposTheme.ts:dark");
  }
  // raw tokens consumed via var(--bp-*) get their light values from
  // register-tokens.css (scanned above); buposRawTokens mirrors them.
}

resolveAliases();

// ── report ───────────────────────────────────────────────────────────────
const names = [...consumed.keys()].sort();
const neverDefined = [];
const lightOnly = [];
for (const n of names) {
  if (!definedLight.has(n)) neverDefined.push(n);
  else if (!definedDark.has(n) && !modeInvariant.has(n) && !legacyOnly.has(n)) lightOnly.push(n);
}

console.log(`consumed tokens : ${names.length}`);
console.log(`defined (light) : ${definedLight.size}`);
console.log(`defined (dark)  : ${definedDark.size}`);
console.log(`\n== consumed but NEVER defined (${neverDefined.length}) ==`);
for (const n of neverDefined) console.log(`${n}  e.g. ${consumed.get(n)[0]}`);
console.log(`\n== mode-invariant (geometry/type/motion — no dark side needed): ${[...modeInvariant].filter((n) => consumed.has(n)).length} consumed ==`);
console.log(`\n== consumed, color, light-only — NO dark value (${lightOnly.length}) ==`);
for (const n of lightOnly) console.log(`${n}  [${definedLight.get(n)}]  e.g. ${consumed.get(n)[0]}`);

const rc = neverDefined.length + lightOnly.length > 0 ? 1 : 0;
console.log(`\nresult: ${rc === 0 ? "CLEAN" : "GAPS"}`);
process.exit(rc);
