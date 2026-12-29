/**
 * One form for a barcode, so a scan and the saved code can be compared.
 *
 * A 12-digit UPC and the same code with a leading 0 (13 digits) are the same
 * barcode. QuickBooks POS saves the 13-digit form, and scanners send either
 * one depending on how they are set up.
 */
export function barcodeKey(code: string | null | undefined): string {
  const text = (code ?? "").trim().toLowerCase();
  return /^0\d{12}$/.test(text) ? text.slice(1) : text;
}

/** Every way the same barcode may be saved, for a database lookup. */
export function barcodeForms(code: string): string[] {
  const text = code.trim();
  const key = barcodeKey(text);
  return /^\d{12}$/.test(key) ? [key, `0${key}`] : [text];
}
