/**
 * Arranges one product's sizes for the register's size picker.
 *
 * - Pants with a waist and an inseam: waist across, inseam down.
 * - Sizes that come in several fits: size across, fit down.
 * - Everything else: one run of sizes.
 *
 * Every variant passed in comes back exactly once, in a cell or in `others`,
 * so an oddly labelled item can still be sold.
 */
import type { ProductVariant } from "@/lib/domain/types";
import { baseSizeLabel, resolveSizeFields } from "./variant-size";

export interface SizeGridRow {
  label: string;
  cells: (ProductVariant | null)[];
}

export interface SizeGridModel {
  kind: "waist-inseam" | "size-fit" | "sizes";
  columns: string[];
  rows: SizeGridRow[];
  /** Variants with no place of their own in the grid. */
  others: ProductVariant[];
}

export interface SizeChoices {
  /** Empty when the product comes in at most one color. */
  colors: string[];
  /** Fits to choose from first. Only pants need this: their rows are inseams. */
  fits: string[];
}

export const NO_COLOR = "No color";
export const NO_FIT = "Standard";

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const colorOf = (v: ProductVariant) => v.colorLabel?.trim() || NO_COLOR;
const fitOf = (v: ProductVariant) => v.fit?.trim() || NO_FIT;
const pantsSize = (v: ProductVariant) => {
  const { waist, inseam } = resolveSizeFields(v);
  return waist && inseam ? { waist, inseam } : null;
};

const FIT_ORDER = ["standard", "regular", "medium", "petite", "short", "tall", "long", "narrow", "wide"];

/** XS < S < M < L < XL < 2XL, then 8 < 9.5 < 10, then anything else by name. */
export function compareSizes(a: string, b: string): number {
  const rank = (s: string): [number, number] => {
    const t = s.trim().toUpperCase().replace(/^(X*)-?SMALL$/, "$1S").replace(/^MEDIUM$/, "M").replace(/^(\d*X*)-?LARGE$/, "$1L");
    const letters = /^(?:(\d+)X|(X*))(S|L)(?=$|[^A-Z]|T$)/.exec(t);
    if (letters) {
      const extra = letters[1] ? Number(letters[1]) : letters[2].length;
      return [0, letters[3] === "S" ? -extra : 2 + extra];
    }
    if (/^M(?=$|[^A-Z]|T$)/.test(t)) return [0, 1];
    const number = /^\d+(\.\d+)?/.exec(t);
    return number ? [1, Number(number[0])] : [2, 0];
  };
  const [ga, na] = rank(a);
  const [gb, nb] = rank(b);
  return ga - gb || na - nb || a.localeCompare(b, "en", { numeric: true });
}

function compareFits(a: string, b: string): number {
  const at = (s: string) => {
    const i = FIT_ORDER.indexOf(s.toLowerCase());
    return i === -1 ? FIT_ORDER.length : i;
  };
  return at(a) - at(b) || a.localeCompare(b);
}

/** Distinct values ignoring case, keeping the first spelling seen. */
function distinct(values: string[], compare: (a: string, b: string) => number): string[] {
  const seen = new Map<string, string>();
  for (const v of values) if (!seen.has(v.toLowerCase())) seen.set(v.toLowerCase(), v);
  return [...seen.values()].sort(compare);
}

export function sizeChoices(variants: ProductVariant[]): SizeChoices {
  const colors = distinct(variants.map(colorOf), (a, b) => a.localeCompare(b));
  const pants = variants.filter(pantsSize);
  const fits = distinct(pants.map(fitOf), compareFits);
  return { colors: colors.length > 1 ? colors : [], fits: fits.length > 1 ? fits : [] };
}

/** `color` and `fit` are ignored when `sizeChoices` offers no such choice. */
export function buildSizeGrid(variants: ProductVariant[], color?: string, fit?: string): SizeGridModel {
  const choices = sizeChoices(variants);
  const pants = variants.some(pantsSize);
  const shown = variants.filter(
    (v) =>
      (choices.colors.length === 0 || same(colorOf(v), color ?? choices.colors[0])) &&
      // A size with no waist and inseam has no fit button, so it always shows.
      (choices.fits.length === 0 || !pantsSize(v) || same(fitOf(v), fit ?? choices.fits[0])),
  );

  const place = (v: ProductVariant): { column: string; row: string } | null => {
    if (pants) {
      const size = pantsSize(v);
      return size && { column: size.waist, row: size.inseam };
    }
    return { column: baseSizeLabel(v) ?? v.name, row: fitOf(v) };
  };

  // Columns and rows come from every color, so the grid holds still when the
  // cashier switches color.
  const places = variants.map(place).filter((p) => p !== null);
  const columns = distinct(places.map((p) => p.column), compareSizes);
  const rowLabels = distinct(places.map((p) => p.row), pants ? compareSizes : compareFits);
  const rows: SizeGridRow[] = rowLabels.map((label) => ({ label, cells: columns.map(() => null) }));

  const others: ProductVariant[] = [];
  for (const v of shown) {
    const p = place(v);
    const row = p && rows.find((r) => same(r.label, p.row));
    const c = p ? columns.findIndex((col) => same(col, p.column)) : -1;
    if (row && c !== -1 && !row.cells[c]) row.cells[c] = v;
    else others.push(v);
  }

  return { kind: pants ? "waist-inseam" : rows.length > 1 ? "size-fit" : "sizes", columns, rows, others };
}
