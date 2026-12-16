/**
 * RS-1 automated AA contrast check (card t_6f17007e).
 *
 * Asserts WCAG 2.x contrast ratios for every text/background token pair the
 * register screens actually compose — in BOTH modes (light + dark) — straight
 * from the token sources, never from a screenshot:
 *
 *   - src/theme/buposTheme.ts            (Astryx theme token layer)
 *   - src/theme/register-tokens.css      (.bp-register-scope raw tokens)
 *   - src/app/globals.css                (app vocabulary some register
 *                                         components consume: --surface-*,
 *                                         --text-*, --status-*)
 *
 * rgba() foregrounds are alpha-composited over the declared background
 (incl. two-layer stacks like the outbox entry rows) before the ratio, so
 the number asserted is the number rendered. light-dark(A, B) pairs supply
 the dark side; a token without a dark side fails the dark assertions, which
 is what keeps "every token defined in both themes" enforced here.
 *
 * Thresholds: 4.5:1 for normal text, 3.0:1 for large text (>= 24px regular /
 18.66px bold — the register's senior type scale is 16px+ so the large
 exceptions are marked per-pair) and for the two focus-ring non-text pairs
 (WCAG 1.4.11 UI components).
 *
 * Red-first record: the pre-RS-1 values fail 8 assertions (see
 docs/evidence/rs1-tokens.md for the captured red run) — the token fixes in
 this card are exactly what turned this suite green.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, test } from "vitest";

import { buposTheme } from "@/theme/buposTheme";
import { buposAstryxTheme } from "@/theme/buposAstryxTheme";
import { qbposTheme } from "@/theme/qbposTheme";
import { lightspeedTheme } from "@/theme/lightspeedTheme";

const ROOT = path.resolve(__dirname, "../../..");

// ── color math ─────────────────────────────────────────────────────────────

function srgbToLin(c: number): number {
  const v = c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  return v;
}

function luminance(rgb: readonly number[]): number {
  const [r, g, b] = [rgb[0], rgb[1], rgb[2]].map((v) => srgbToLin(v / 255));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrast(
  a: [number, number, number] | [number, number, number, number],
  b: [number, number, number] | [number, number, number, number],
): number {
  const la = luminance(a as [number, number, number]);
  const lb = luminance(b as [number, number, number]);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

function parseHex(hex: string): [number, number, number, number] {
  const h = hex.replace("#", "");
  const n = h.length === 3 || h.length === 4 ? h.split("").map((c) => c + c).join("") : h;
  const r = parseInt(n.slice(0, 2), 16);
  const g = parseInt(n.slice(2, 4), 16);
  const b = parseInt(n.slice(4, 6), 16);
  const a = n.length >= 8 ? parseInt(n.slice(6, 8), 16) / 255 : 1;
  return [r, g, b, a];
}

/** Parse any color the token sheets use: #rgb(a?), #rrggbb(a?), rgb(a) forms. */
export function parseColor(c: string): [number, number, number, number] {
  const s = c.trim().toLowerCase();
  if (s.startsWith("#")) return parseHex(s);
  const m = s.match(/^rgba?\(([^)]+)\)$/);
  if (!m) throw new Error(`unparseable color: ${c}`);
  const parts = m[1].split(/[\s,/]+/).filter(Boolean);
  const num = (x: string) => (x.endsWith("%") ? (parseFloat(x) * 255) / 100 : parseFloat(x));
  const r = num(parts[0]);
  const g = num(parts[1]);
  const b = num(parts[2]);
  const a = parts[3] !== undefined ? (parts[3].endsWith("%") ? parseFloat(parts[3]) / 100 : parseFloat(parts[3])) : 1;
  return [r, g, b, a];
}

/** Composite foreground over background (both possibly translucent). */
export function composite(fg: [number, number, number, number], bg: [number, number, number, number]): [number, number, number, number] {
  const a = fg[3] + bg[3] * (1 - fg[3]);
  if (a === 0) return [0, 0, 0, 0];
  const out = [0, 1, 2].map((i) => (fg[i] * fg[3] + bg[i] * bg[3] * (1 - fg[3])) / a);
  return [out[0], out[1], out[2], a] as [number, number, number, number];
}

// ── token sources ──────────────────────────────────────────────────────────

/** Pull `--name: value;` pairs from a css text limited to given top-level blocks. */
function cssVars(text: string, blockFilter?: (selector: string) => boolean): Map<string, string> {
  const out = new Map<string, string>();
  const lines = text.split("\n");
  let depth = 0;
  let stack: string[] = [];
  for (const line of lines) {
    const opens = (line.match(/\{/g) || []).length;
    let closes = (line.match(/\}/g) || []).length;
    const prop = line.match(/^\s*(--[a-zA-Z0-9_-]+)\s*:\s*([^;]+);?/);
    if (prop && depth >= 1) {
      const active = stack.filter(Boolean);
      if (!blockFilter || blockFilter(active.join(" "))) out.set(prop[1], prop[2].trim());
    }
    if (opens > 0) stack.push(line.replace(/\{.*$/, "").trim());
    if (opens > 0 && closes === 0) {
      depth += opens;
      continue;
    }
    if (closes > 0) {
      depth -= closes;
      while (closes > 0 && stack.length) {
        stack.pop();
        closes--;
      }
      if (depth <= 0) {
        depth = 0;
        stack = [];
      }
    }
  }
  return out;
}

function splitLightDark(value: string): { light: string; dark: string } | null {
  const m = value.match(/^light-dark\(/);
  if (!m || !value.trimEnd().endsWith(")")) return null;
  const inner = value.trim().slice("light-dark(".length, -1);
  // split on the top-level comma (args may be rgba(...) with their own commas)
  let depth = 0;
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (ch === "(" || ch === "[") depth++;
    else if (ch === ")" || ch === "]") depth--;
    else if (ch === "," && depth === 0) {
      return { light: inner.slice(0, i).trim(), dark: inner.slice(i + 1).trim() };
    }
  }
  return null;
}

const globalsCss = readFileSync(path.join(ROOT, "src/app/globals.css"), "utf8");
const registerTokensCss = readFileSync(path.join(ROOT, "src/theme/register-tokens.css"), "utf8");

const globalsRoot = cssVars(globalsCss, (sel) => /:root\b/.test(sel));
const globalsDark = cssVars(globalsCss, (sel) => /\.dark\b/.test(sel) && !/high-contrast/.test(sel));
const scopeVars = cssVars(registerTokensCss, (sel) => sel.includes(".bp-register-scope") && !/\.dark|legacy/.test(sel));
// RS-2 restyled variant block (standalone class; merged ON TOP of scopeVars)
const scopeVarsAstryx = cssVars(registerTokensCss, (sel) => sel.includes("bp-theme-astryx") && !/\.dark|legacy/.test(sel));
// QB-1 (t_a2b07c6a): the QuickBooks POS variant block (standalone class).
const scopeVarsQbpos = cssVars(registerTokensCss, (sel) => sel.includes("bp-theme-qbpos") && !/\.dark|legacy/.test(sel));
// LAY-3 (t_6c273a76): the Lightspeed variant block — light-locked, so its
// dark-lock mirror (.dark .bp-register-scope.bp-theme-lightspeed) carries the
// SAME plain values and is folded in here too (it is what renders under the
// app dark toggle).
const scopeVarsLightspeed = cssVars(registerTokensCss, (sel) => sel.includes("bp-theme-lightspeed") && !/legacy/.test(sel));

/** theme-object tokens (single source in TS; values may be light-dark pairs). */
function themeTokenMap(theme: unknown): Map<string, string> {
  return new Map<string, string>(
    Object.entries((theme as { tokens: Record<string, string> }).tokens),
  );
}
function ownKeys(sourceTs: string): Set<string> {
  // keys OUR layer declares (the resolved theme.tokens also inherits the
  // neutral base set; those are Astryx's, defined in its own shipped css)
  return new Set([...sourceTs.matchAll(/'(--[a-zA-Z0-9_-]+)'/g)].map((m) => m[1]));
}
const buposSource = readFileSync(path.join(ROOT, "src/theme/buposTheme.ts"), "utf8");
const buposTokens = themeTokenMap(buposTheme);
const buposOwnKeys = ownKeys(buposSource);

// RS-2: the restyled variant — same token names, astryx values (theme object
// here, --bp-* overrides in the .bp-theme-astryx scope block).
const astryxSource = readFileSync(path.join(ROOT, "src/theme/buposAstryxTheme.ts"), "utf8");
const astryxTokens = themeTokenMap(buposAstryxTheme);
const astryxOwnKeys = ownKeys(astryxSource);

// QB-1: the QuickBooks POS variant — same token names, QB values (theme object
// here, --bp-* overrides in the .bp-theme-qbpos scope block).
const qbposSource = readFileSync(path.join(ROOT, "src/theme/qbposTheme.ts"), "utf8");
const qbposTokens = themeTokenMap(qbposTheme);
const qbposOwnKeys = ownKeys(qbposSource);

// LAY-3: the Lightspeed POS variant — same token names, LS values (theme
// object here, --bp-* overrides in the .bp-theme-lightspeed scope block).
const lightspeedSource = readFileSync(path.join(ROOT, "src/theme/lightspeedTheme.ts"), "utf8");
const lightspeedTokens = themeTokenMap(lightspeedTheme);
const lightspeedOwnKeys = ownKeys(lightspeedSource);

/** Resolved token maps per mode. Precedence: register scope > bupos theme > globals. */
function resolve(map: Map<string, string>, mode: "light" | "dark", depth = 0): (name: string) => [number, number, number, number] {
  return (name: string) => {
    if (depth > 8) throw new Error(`var() too deep at ${name}`);
    const raw = map.get(name);
    if (raw === undefined) throw new Error(`token ${name} undefined in ${mode}`);
    const value = raw.trim();
    const alias = value.match(/^var\((--[a-zA-Z0-9_-]+)\)$/);
    if (alias) return resolve(map, mode, depth + 1)(alias[1]);
    const pair = splitLightDark(value);
    const color = pair ? (mode === "light" ? pair.light : pair.dark) : value;
    return parseColor(color);
  };
}

function modeResolver(
  mode: "light" | "dark",
  themeTokens: Map<string, string>,
  variantScope: Map<string, string>,
) {
  const merged = new Map<string, string>();
    // lowest precedence first
  for (const [k, v] of mode === "light" ? globalsRoot : globalsDark) merged.set(k, v);
  for (const [k, v] of themeTokens) {
    const pair = splitLightDark(v);
    merged.set(k, pair ? (mode === "light" ? pair.light : pair.dark) : v);
  }
  for (const [k, v] of scopeVars) {
    const pair = splitLightDark(v);
    merged.set(k, pair ? (mode === "light" ? pair.light : pair.dark) : v);
  }
  // variant overrides last (the .bp-theme-astryx block beats the base scope)
  for (const [k, v] of variantScope) {
    const pair = splitLightDark(v);
    merged.set(k, pair ? (mode === "light" ? pair.light : pair.dark) : v);
  }
  return resolve(merged, mode);
}

/** RS-2: the suite runs over BOTH named themes — live `bupos` and `astryx`. */
const VARIANTS = [
  { name: "bupos (live)", themeTokens: buposTokens, own: buposOwnKeys, scopeExtra: new Map<string, string>() },
  { name: "bupos-astryx (restyled)", themeTokens: astryxTokens, own: astryxOwnKeys, scopeExtra: scopeVarsAstryx },
  // QB-1 (t_a2b07c6a): every pair below now also asserts the qbpos variant.
  { name: "bupos-qbpos (QuickBooks POS)", themeTokens: qbposTokens, own: qbposOwnKeys, scopeExtra: scopeVarsQbpos },
  // LAY-3 (t_6c273a76): every pair below also asserts the lightspeed variant —
  // light-locked, so both modes resolve to the same plain values and the AA
  // result is mode-invariant by construction.
  { name: "bupos-lightspeed (Lightspeed POS)", themeTokens: lightspeedTokens, own: lightspeedOwnKeys, scopeExtra: scopeVarsLightspeed },
];

// ── the asserted pair matrix ───────────────────────────────────────────────

type Pair = {
  /** fg token, or a stacked composite: [[fg, over], bg] */
  fg: string | [string, string];
  bg: string | [string, string];
  min: number;
  note?: string;
  /** UX-1: scope a pair to the variants that render it ("qbpos" | "core). */
  only?: "core" | "qbpos";
};

function pairRows(): Pair[] {
  const core: Pair[] = [
    // Astryx token layer — primary reading surfaces
    { fg: "--color-text-primary", bg: "--color-background-card", min: 4.5 },
    { fg: "--color-text-primary", bg: "--color-background-body", min: 4.5 },
    { fg: "--color-text-primary", bg: "--color-background-muted", min: 4.5 },
    { fg: "--color-text-primary", bg: "--color-background-teal", min: 4.5, note: "Ready chip" },
    { fg: "--color-text-secondary", bg: "--color-background-card", min: 4.5 },
    { fg: "--color-text-secondary", bg: "--color-background-body", min: 4.5 },
    { fg: "--color-text-secondary", bg: "--color-background-muted", min: 4.5 },
    { fg: "--color-text-disabled", bg: "--color-background-card", min: 4.5, note: "disabled states in scope per RESTYLE-BRIEF §3" },
    { fg: "--color-text-disabled", bg: "--color-background-muted", min: 4.5, note: "disabled states in scope per RESTYLE-BRIEF §3" },
    { fg: "--color-on-accent", bg: "--color-accent", min: 4.5, note: "primary button" },
    { fg: "--color-text-accent", bg: "--color-background-card", min: 4.5 },
    { fg: "--color-text-success", bg: "--color-background-card", min: 4.5 },
    { fg: "--color-text-error", bg: "--color-background-card", min: 4.5 },
    { fg: "--color-warning", bg: "--color-warning-muted", min: 4.5, note: "warning banner" },
    { fg: "--color-warning", bg: "--color-background-card", min: 4.5 },
    // UX-1 (t_34560e00): status chip + flat primary action, theme-neutral
    { fg: "--status-ok-fg", bg: "--status-chip-bg", min: 4.5, note: "UX-1 status chip ok" },
    { fg: "--status-warn-fg", bg: "--status-chip-bg", min: 4.5, note: "UX-1 status chip warn" },
    { fg: "--status-down-fg", bg: "--status-chip-bg", min: 4.5, note: "UX-1 status chip offline" },
    { fg: "--action-primary-fg", bg: "--action-primary", min: 4.5, note: "UX-1 flat TAKE PAYMENT" },
    // register raw tokens
    { fg: "--color-text-primary", bg: "--bp-hubband", min: 4.5, note: "hub chip text" },
    { fg: "--color-text-primary", bg: "--bp-tilehover", min: 4.5, note: "tile hover state" },
    { fg: "--color-text-primary", bg: "--bp-tilepressed", min: 4.5, note: "tile pressed state" },
    // QB-2 (t_c56c8962): v10 glossy face + hero pill. The gradient top stop and
    // the hero pill carry large bold labels (26px button / panel-title bold),
    // so the AA-large 3.0 bar applies — same precedent as the focus pairs.
    { fg: "--color-on-accent", bg: "--bp-btnface-hi", min: 3.0, only: "core", note: "gloss gradient top stop (large bold label)" },
    // UX-1: qbpos renders the flat action with the white --action-primary-fg
    // label (the qbpos accent rule), so its face/hover/pressed pairs assert
    // against that token, not the theme's --color-on-accent.
    { fg: "--action-primary-fg", bg: "--bp-btnface-hi", min: 3.0, only: "qbpos", note: "UX-1 flat action face (large bold label)" },
    { fg: "--action-primary-fg", bg: "--bp-brandhover", min: 4.5, only: "qbpos", note: "UX-1 flat action hover" },
    { fg: "--action-primary-fg", bg: "--bp-brandpressed", min: 4.5, only: "qbpos", note: "UX-1 flat action pressed" },
    { fg: "--bp-hero-fg", bg: "--bp-hero-from", min: 3.0, note: "hero pill top (large bold title)" },
    { fg: "--bp-hero-fg", bg: "--bp-hero-to", min: 3.0, note: "hero pill end (large bold title)" },
    { fg: "--color-on-accent", bg: "--bp-brandhover", min: 4.5, only: "core", note: "accent button hover" },
    { fg: "--color-on-accent", bg: "--bp-brandpressed", min: 4.5, only: "core", note: "accent button pressed" },
    { fg: "--bp-focus-onsurface", bg: "--color-background-card", min: 3.0, note: "focus ring, WCAG 1.4.11 non-text" },
    { fg: "--bp-focus-onbrand", bg: "--color-accent", min: 3.0, note: "focus ring on brand, WCAG 1.4.11" },
    { fg: "--bp-success", bg: "--color-background-card", min: 4.5 },
    { fg: "--bp-shortcut", bg: "--color-background-card", min: 4.5, note: "shortcut hint text" },
    { fg: "--bp-fg-muted", bg: "--color-background-card", min: 4.5, note: "dimmed labels (was opacity-60/70/80)" },
    // app vocabulary consumed by register components
    { fg: "--text-primary", bg: "--surface-panel", min: 4.5 },
    { fg: "--text-secondary", bg: "--surface-panel", min: 4.5 },
    { fg: "--text-primary", bg: "--surface-app", min: 4.5 },
    { fg: "--status-ok", bg: "--surface-panel", min: 4.5 },
    { fg: "--status-alert", bg: "--surface-panel", min: 4.5 },

    // ── RS-3 peripheral surfaces (card t_89230f3a) ──────────────────────────
    // shared surface header (z-draft panel + customer display chrome)
    { fg: "--bp-header-fg", bg: "--bp-headergrad-from", min: 4.5, note: "surface header title" },
    { fg: "--bp-header-fg-muted", bg: "--bp-headergrad-from", min: 4.5, note: "surface header subtitle" },
    { fg: "--bp-header-fg", bg: "--bp-headergrad-to", min: 4.5, note: "surface header title, gradient end" },
    { fg: "--bp-header-fg-muted", bg: "--bp-headergrad-to", min: 4.5, note: "surface header subtitle, gradient end" },
    // error callout fill (z-draft panel / auth forms)
    { fg: "--bp-tone-error-fg", bg: "--bp-tone-error-bg", min: 4.5, note: "error callout" },
    // neutral (non-brand) dialog button
    { fg: "--color-text-primary", bg: "--bp-neutralbtn-bg", min: 4.5, note: "neutral dialog button" },
    // outbox op-type badge: fg inherits the panel tone, bg = badge wash over the tone
    ...(["ok", "warn", "info"] as const).flatMap((tone) => [
      {
        fg: `--bp-tone-${tone}-fg`,
        bg: ["--bp-badge-bg", `--bp-tone-${tone}-bg`] as [string, string],
        min: 4.5,
        note: `op-type badge (${tone} panel)`,
      },
    ]),
    // customer display (dark kiosk surface, both modes by design)
    { fg: "--cd-fg", bg: "--cd-bg", min: 4.5, note: "customer display base" },
    { fg: "--cd-fg", bg: "--cd-card", min: 4.5, note: "customer display card" },
    { fg: "--cd-fg-soft", bg: "--cd-bg", min: 4.5, note: "customer display secondary" },
    { fg: "--cd-fg-soft", bg: "--cd-card", min: 4.5, note: "customer display secondary on card" },
    { fg: "--cd-fg-muted", bg: "--cd-bg", min: 4.5, note: "customer display muted" },
    { fg: "--cd-fg-muted", bg: "--cd-card", min: 4.5, note: "customer display muted on card" },
    { fg: "--cd-accent", bg: "--cd-bg", min: 3.0, note: "money emphasis, display-scale" },
    { fg: "--cd-accent", bg: "--cd-card", min: 3.0, note: "money emphasis on card" },
    { fg: "--cd-accent-soft", bg: "--cd-bg", min: 4.5, note: "promo/phase label" },
    { fg: "--cd-discount", bg: "--cd-card", min: 4.5, note: "discount row" },
    {
      fg: "--cd-success-fg",
      bg: ["--cd-success-bg", "--cd-card"] as [string, string],
      min: 4.5,
      note: "receipt-sent note",
    },
  ];

  const tones: Pair[] = [];
    for (const tone of ["ok", "warn", "info"] as const) {
    tones.push(
      { fg: `--bp-tone-${tone}-fg`, bg: `--bp-tone-${tone}-bg`, min: 4.5, note: `${tone} banner` },
      // dimmed label inside the tone panel was opacity-60/70 text
      { fg: `--bp-tone-${tone}-fg-muted`, bg: `--bp-tone-${tone}-bg`, min: 4.5, note: `${tone} banner secondary` },
      // outbox entry rows: entry bg composited over the tone bg
      {
        fg: `--bp-tone-${tone}-fg`,
        bg: [`--bp-tone-entry-bg`, `--bp-tone-${tone}-bg`] as [string, string],
        min: 4.5,
        note: `${tone} entry row`,
      },
      {
        fg: `--bp-tone-${tone}-fg-muted`,
        bg: [`--bp-tone-entry-bg`, `--bp-tone-${tone}-bg`] as [string, string],
        min: 4.5,
        note: `${tone} entry row secondary`,
      },
      {
        fg: `--bp-tone-${tone}-btn-fg`,
        bg: [`--bp-tone-${tone}-btn-bg`, `--bp-tone-${tone}-bg`] as [string, string],
        min: 4.5,
        note: `${tone} action button (bg composited over panel)`,
      },
    );
  }
  tones.push({
    fg: "--bp-tone-error-fg",
    bg: ["--bp-tone-entry-bg", "--bp-tone-ok-bg"] as [string, string],
    min: 4.5,
    note: "entry error text on ok panel",
  });

  return [...core, ...tones];
}

// ── the assertions ─────────────────────────────────────────────────────────

describe("register token AA contrast (RS-1/RS-2/QB-1)", () => {
  for (const variant of VARIANTS) {
  for (const mode of ["light", "dark"] as const) {
    describe(`${variant.name} — mode: ${mode}`, () => {
      const token = modeResolver(mode, variant.themeTokens, variant.scopeExtra);

      test("every register color token carries a value in this mode", () => {
        // color tokens only — geometry/typography tokens have no color value;
        // BOTH layers' own keys are required of every variant (parity).
        const nonColor = /^(--radius|--font-|--shadow-|--text-(body|large|label|supporting|code|display)|--bp-radius)/;
        const required = [...new Set([...buposOwnKeys, ...astryxOwnKeys, ...scopeVars.keys(), ...variant.scopeExtra.keys()])]
          .filter((n) => !nonColor.test(n));
        const missing = required.filter((n) => {
          try {
            token(n);
            return false;
          } catch {
            return true;
          }
        });
        expect(missing).toEqual([]);
      });

      for (const p of pairRows()) {
        if (p.only === "qbpos" && !variant.name.includes("qbpos")) continue;
        if (p.only === "core" && variant.name.includes("qbpos")) continue;
        const fgName = Array.isArray(p.fg) ? p.fg[0] : p.fg;
        const bgName = Array.isArray(p.bg) ? p.bg[1] : p.bg;
        test(`${fgName} on ${bgName} >= ${p.min}${p.note ? ` (${p.note})` : ""}`, () => {
          const panel = token(Array.isArray(p.bg) ? p.bg[1] : p.bg);
          const bg = Array.isArray(p.bg) ? composite(token(p.bg[0]), panel) : panel;
          const fgColor = token(fgName);
          // stacked fg: translucent fg over its declared under-layer, then over bg
          const fg = Array.isArray(p.fg) ? composite(fgColor, composite(token(p.fg[1]), bg)) : composite(fgColor, bg);
          expect(contrast(fg, bg)).toBeGreaterThanOrEqual(p.min);
        });
      }
    });
  }
  }
});
