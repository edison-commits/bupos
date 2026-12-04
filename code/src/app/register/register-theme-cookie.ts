/**
 * RS-2 (card t_f710b1cc): the register theme-variant cookie name, in a
 * server-safe plain module. It must NOT live in register-theme-shell.tsx:
 * every export of a 'use client' module becomes a client-reference stub in
 * the server bundle, so `cookies().get(<that stub>)` never matches the real
 * cookie and the layout would silently always render the default theme.
 */
export const REGISTER_THEME_COOKIE = "bp-register-theme";
