"use server";

import { requireRegisterPermission } from "@/lib/authz";
import { getRegisterConfig } from "@/lib/config/register-config";
import { orgQuery } from "@/lib/supabase-rest";

export interface CustomerBalances {
  storeCredit: number;
  points: number;
  /** Dollars one point is worth. */
  pointValue: number;
  /** Fewest points that can be used at once. */
  minimumPoints: number;
}

/**
 * What a customer can pay with right now. Read when the payment screen opens,
 * because the register's copy of the customer can be hours old. Checkout checks
 * the balances again before taking anything.
 */
export async function getCustomerBalancesAction(customerId: string): Promise<CustomerBalances | null> {
  const context = await requireRegisterPermission("register.open");
  if (!process.env.USE_POSTGRES || !/^[0-9a-f-]{36}$/i.test(customerId)) return null;
  const organizationId = context.employee.organizationId;
  const [{ rows }, config] = await Promise.all([
    orgQuery(
      organizationId,
      `SELECT store_credit_balance, loyalty_points FROM customers
        WHERE id = $1 AND organization_id = $2 AND is_active = true`,
      [customerId, organizationId],
    ),
    getRegisterConfig(organizationId),
  ]);
  if (!rows[0]) return null;
  return {
    storeCredit: Number(rows[0].store_credit_balance ?? 0),
    points: Number(rows[0].loyalty_points ?? 0),
    pointValue: config.loyalty.redemptionValuePerPoint,
    minimumPoints: config.loyalty.minimumRedemption,
  };
}
