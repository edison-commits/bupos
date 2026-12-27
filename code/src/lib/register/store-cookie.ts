/**
 * Holds the signed terminal link token (`/register?store=<token>`) that this
 * browser last clocked in with. HttpOnly, scoped to /register, and verified on
 * every read exactly like the token in the link.
 */
export const REGISTER_STORE_COOKIE = "bupos_register_store";
