/**
 * Waist, inseam and fit for one size of a product.
 *
 * `sizeLabel` is always the full size as people read it: "32x30", "L Tall".
 * `waist`, `inseam` and `fit` are its parts. Every writer goes through
 * `resolveSizeFields` so the label and the parts cannot disagree.
 */

export interface SizeFields {
  sizeLabel?: string | null;
  waist?: string | null;
  inseam?: string | null;
  fit?: string | null;
}

const clean = (s: string | null | undefined) => s?.trim().replace(/\s+/g, " ") || undefined;

const NUM = "(\\d{1,2}(?:\\.5)?)";
const BY_X = new RegExp(`^W?${NUM}\\s*W?\\s*[x×]\\s*L?\\s*${NUM}\\s*L?$`, "i");
// "/" , "-" or a space only count next to W and L. Bare "34/36" is more often a
// size that covers both 34 and 36.
const W_FIRST = new RegExp(`^W\\s*${NUM}\\s*[/ -]*\\s*L\\s*${NUM}$`, "i");
const W_LAST = new RegExp(`^${NUM}\\s*W\\s*[/ -]*\\s*${NUM}\\s*L$`, "i");

/** "32x30", "W32 L30" or "32W/30L" → its waist and inseam. Anything unclear → null. */
export function parseWaistInseam(label: string | null | undefined): { waist: string; inseam: string } | null {
  const text = clean(label);
  const m = text && (BY_X.exec(text) ?? W_FIRST.exec(text) ?? W_LAST.exec(text));
  if (!m) return null;
  const [waist, inseam] = [Number(m[1]), Number(m[2])];
  // Outside these it is not a pair of pants (a 16x34 dress shirt, a 6x8 flag).
  if (waist < 20 || waist > 80 || inseam < 5 || inseam > 40) return null;
  return { waist: String(waist), inseam: String(inseam) };
}

/** The size without its fit: "L Tall" with fit "Tall" → "L". */
export function baseSizeLabel({ sizeLabel, fit }: SizeFields): string | undefined {
  const label = clean(sizeLabel);
  const f = clean(fit);
  if (!label || !f || !label.toLowerCase().endsWith(` ${f.toLowerCase()}`)) return label;
  return clean(label.slice(0, -f.length));
}

/**
 * What to store for a size. A given waist and inseam decide the label;
 * otherwise they are read from the label when it plainly holds them.
 */
export function resolveSizeFields(input: SizeFields): { sizeLabel?: string; waist?: string; inseam?: string; fit?: string } {
  const fit = clean(input.fit);
  let waist = clean(input.waist);
  let inseam = clean(input.inseam);
  let base = baseSizeLabel(input);
  if (waist && inseam) {
    base = `${waist}x${inseam}`;
  } else if (!waist && !inseam) {
    const parsed = parseWaistInseam(base);
    waist = parsed?.waist;
    inseam = parsed?.inseam;
  } else {
    base ??= waist;
  }
  return { sizeLabel: [base, fit].filter(Boolean).join(" ") || undefined, waist, inseam, fit };
}
