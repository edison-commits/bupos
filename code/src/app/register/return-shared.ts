/**
 * WEB-7 (t_77b2cd65) shared pure helpers for the return desk.
 *
 * Deliberately NOT a "use server" module: Next requires every export of a
 * server-action module to be an async function, and the sale-number codec is
 * a pure sync helper shared by the server actions AND the UI. The receipt
 * stub prints `#` + this exact transform (WEB-6), so the desk lookup and the
 * printed stub agree by construction.
 */

/** The desk's refusal hint for a malformed sale reference. */
export const RETURN_SALE_NUMBER_ERROR =
  "Enter the sale number from the receipt (8 characters) or a full transaction id.";

/** receipt-stub parity: `#` + first 8 hex of the uuid, dashes stripped. */
export function saleNumberOf(transactionId: string): string {
  return transactionId.replace(/-/g, "").slice(0, 8).toUpperCase();
}

/** Strict uuid (the id path of the lookup; the 8-hex path is handled in SQL). */
export const RETURN_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
