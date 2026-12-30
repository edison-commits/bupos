/**
 * The address BUPOS email is sent from.
 *
 * Resend refuses mail from any domain that isn't verified in the Resend
 * account, and most callers send in the background, so a wrong domain here
 * means email silently never arrives. basicuniform.com is verified.
 * basicuniformpos.com, where the app runs, is not: verify it in Resend before
 * sending from it.
 *
 * This isn't a secret, so it lives in code. Set EMAIL_FROM to override it.
 */
const DEFAULT_SENDER = "BasicUniformPOS <noreply@basicuniform.com>";

export function emailSender(): string {
  return process.env.EMAIL_FROM?.trim() || DEFAULT_SENDER;
}
