/** Gift card limits and codes, shared by the register screen and the server. */

export const GIFT_CARD_MAX = 5_000;

/** Without the pairs that get misread on a slip: 0/O, 1/I/L. */
const CODE_LETTERS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

/** A 16-character code that can't be guessed, for a store without printed cards. */
export function newGiftCardCode(): string {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(64));
  // Skip the top of the range so every letter is equally likely.
  const limit = 256 - (256 % CODE_LETTERS.length);
  const letters = [...bytes].filter((b) => b < limit).slice(0, 16).map((b) => CODE_LETTERS[b % CODE_LETTERS.length]);
  return letters.join("").replace(/(.{4})(?=.)/g, "$1-");
}
