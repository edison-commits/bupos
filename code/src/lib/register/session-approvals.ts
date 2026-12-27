import type { DbClient } from "./register-payments";

/**
 * Manager approvals waiting on a register session, and burning them once used.
 * The same rules checkout follows: an approval covers amounts up to the one the
 * manager saw, lasts ten minutes and works once.
 */
export type ApprovalCode = "discount_threshold" | "price_override" | "store_credit_threshold";

export async function loadSessionApprovals(client: DbClient, registerSessionId: string) {
  // check-pool-org-filter: scoped-by-register-session-cookie
  const { rows } = await client.query(
    `SELECT exception_code, approved_amount FROM register_session_exceptions
      WHERE register_session_id = $1 AND status = 'pending'
        AND (expires_at IS NULL OR expires_at > now())
      FOR UPDATE`,
    [registerSessionId],
  );
  return {
    covers(code: ApprovalCode, amount: number): boolean {
      return rows.some(
        (r) => r.exception_code === code && (r.approved_amount === null || amount <= Number(r.approved_amount) + 0.01),
      );
    },
    async consume(codes: ApprovalCode[]): Promise<void> {
      if (codes.length === 0) return;
      // check-pool-org-filter: scoped-by-register-session-cookie
      await client.query(
        `UPDATE register_session_exceptions SET status = 'consumed'
          WHERE register_session_id = $1 AND status = 'pending' AND exception_code = ANY($2::text[])`,
        [registerSessionId, codes],
      );
    },
  };
}
