/** Shared by the server and the browser: keep this file free of imports. */

/**
 * Sent by the register's own `/api/*` calls while practice mode is on. The
 * server then uses the register session only, and only if it belongs to a
 * practice company (see `withDualAuth`). Without it, a computer that is also
 * signed in to the back office would resolve those calls to the REAL company,
 * because admin sessions win over register sessions there.
 */
export const PRACTICE_HEADER = "x-bupos-practice";

/** Printed on every practice receipt. */
export const PRACTICE_RECEIPT_MARK = "PRACTICE - NOT A REAL SALE";

/**
 * The practice manager's PIN. It is shown on the practice clock-in screen on
 * purpose: it only opens a practice company, so there is nothing to protect.
 */
export const PRACTICE_MANAGER_PIN = "1234";
