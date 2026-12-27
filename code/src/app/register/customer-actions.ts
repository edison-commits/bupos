"use server";

/**
 * Customer work at the register: add a customer, mark one tax-exempt, and look
 * up what they bought before. Expected problems come back as `{ ok: false }`,
 * because Next hides thrown messages in production.
 */

import { z } from "zod";

import { requireRegisterPermission } from "@/lib/authz";
import { checkRateLimit } from "@/lib/auth/rate-limit";
import { customerCreateSchema, validateBody } from "@/lib/validation/schemas";
import { invalidateStoreCache } from "@/lib/persistence/postgres-read-store";
import { mutateStore } from "@/lib/persistence/store";
import { hasPermission } from "@/lib/domain/permissions";
import type { CartLineItem } from "@/lib/cart/types";
import type { Customer } from "@/lib/domain/types";
import { TAX_EXEMPT_PERMISSION, taxExemptExceptionCode } from "@/lib/register/tax-exempt";
import { safeErr } from "@/lib/logging/safe-err";
import { randomUUID } from "@/lib/uuid";

export type CustomerActionResult = { ok: true; customer: Customer } | { ok: false; error: string };

export interface PastPurchase {
  id: string;
  createdAt: string;
  total: number;
  status: string;
  items: { name: string; quantity: number }[];
}

export type CustomerHistoryResult =
  | { ok: true; purchases: PastPurchase[]; sizes: { category: string; size: string }[] }
  | { ok: false; error: string };

const RETRY = "That didn't save. Try again.";

/** Staff notes are left out on purpose: they never reach the register. */
const CUSTOMER_COLUMNS = `id, organization_id, first_name, last_name, email, phone,
  loyalty_points, total_spend, visit_count, store_credit_balance, tax_exempt, is_active, created_at, updated_at`;

function toCustomer(r: Record<string, unknown>): Customer {
  return {
    id: r.id as string,
    organizationId: r.organization_id as string,
    firstName: r.first_name as string,
    lastName: r.last_name as string,
    email: (r.email as string) ?? undefined,
    phone: (r.phone as string) ?? undefined,
    loyaltyPoints: Number(r.loyalty_points),
    totalSpend: Number(r.total_spend),
    visitCount: Number(r.visit_count),
    storeCreditBalance: Number(r.store_credit_balance),
    taxExempt: r.tax_exempt === true,
    isActive: r.is_active === true,
    createdAt: new Date(r.created_at as string).toISOString(),
    updatedAt: new Date(r.updated_at as string).toISOString(),
  };
}

export async function addCustomerAction(input: {
  firstName: string;
  lastName: string;
  phone?: string;
  email?: string;
}): Promise<CustomerActionResult> {
  const { employee, location } = await requireRegisterPermission("register.open");
  const orgId = employee.organizationId;
  if (!checkRateLimit(`register-customer-add:${orgId}:${employee.id}`, { maxAttempts: 30, windowMs: 60_000 }).allowed) {
    return { ok: false, error: "Too many customers added at once. Wait a minute and try again." };
  }

  const parsed = validateBody(customerCreateSchema, {
    first_name: input.firstName,
    last_name: input.lastName,
    phone: input.phone,
    email: input.email,
  });
  if (!parsed.success) return { ok: false, error: "Enter a first and last name, and check the email address." };
  const { first_name, last_name, phone, email } = parsed.data;

  if (!process.env.USE_POSTGRES) {
    const now = new Date().toISOString();
    const customer: Customer = {
      id: randomUUID(), organizationId: orgId, firstName: first_name, lastName: last_name, email, phone,
      loyaltyPoints: 0, totalSpend: 0, visitCount: 0, storeCreditBalance: 0, taxExempt: false,
      isActive: true, createdAt: now, updatedAt: now,
    };
    await mutateStore((store) => { store.customers.push(customer); });
    return { ok: true, customer };
  }

  const { orgTx } = await import("@/lib/supabase-rest");
  const client = await orgTx(orgId);
  try {
    const { rows } = await client.query(
      `INSERT INTO customers (organization_id, first_name, last_name, email, phone)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING ${CUSTOMER_COLUMNS}`,
      [orgId, first_name, last_name, email ?? null, phone ?? null],
    );
    const customer = toCustomer(rows[0]);
    await client.query(
      `INSERT INTO audit_events (id, organization_id, location_id, actor_employee_id, entity_type, entity_id, event_kind, payload, created_at)
       VALUES ($1, $2, $3, $4, 'customer', $5, 'customer_created', $6, now())`,
      [randomUUID(), orgId, location.id, employee.id, customer.id, JSON.stringify({ first_name, last_name, source: "register" })],
    );
    await client.query("COMMIT");
    invalidateStoreCache(orgId);
    return { ok: true, customer };
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    if ((e as { code?: string })?.code === "23505") {
      return { ok: false, error: "A customer with this email already exists. Search for the email instead." };
    }
    console.error("[register/customers] add failed:", safeErr(e));
    return { ok: false, error: RETRY };
  } finally {
    client.release();
  }
}

const taxExemptInput = z.object({
  customerId: z.string().uuid(),
  exempt: z.boolean(),
  reason: z.string().trim().max(200),
  approvalId: z.string().uuid().optional(),
});

/**
 * Turn sales tax off or on for a customer, on this sale and every later one.
 * Turning it off needs a manager: the signed-in one, or a PIN approval that was
 * given for this same customer.
 */
export async function setCustomerTaxExemptAction(input: {
  customerId: string;
  exempt: boolean;
  /** Certificate number, or why no tax is due. Required when turning tax off. */
  reason: string;
  approvalId?: string;
}): Promise<CustomerActionResult> {
  const { employee, location, registerSession } = await requireRegisterPermission("register.open");
  const orgId = employee.organizationId;
  const parsed = taxExemptInput.safeParse(input);
  if (!parsed.success) return { ok: false, error: RETRY };
  const { customerId, exempt, reason, approvalId } = parsed.data;
  if (exempt && !reason) return { ok: false, error: "Enter the certificate number or the reason." };

  const needsApproval = exempt && !hasPermission(employee.roleKey, TAX_EXEMPT_PERMISSION);
  if (needsApproval && !approvalId) return { ok: false, error: "A manager has to approve this." };

  if (!process.env.USE_POSTGRES) {
    if (needsApproval) return { ok: false, error: "A manager has to sign in to approve this." };
    let changed: Customer | null = null;
    await mutateStore((store) => {
      const found = store.customers.find((c) => c.id === customerId && c.organizationId === orgId);
      if (!found) return;
      found.taxExempt = exempt;
      found.updatedAt = new Date().toISOString();
      changed = { ...found };
    });
    return changed ? { ok: true, customer: changed } : { ok: false, error: "Customer not found." };
  }

  const { orgTx } = await import("@/lib/supabase-rest");
  const client = await orgTx(orgId);
  try {
    let approvedBy = employee.id;
    if (needsApproval) {
      const { rows } = await client.query(
        // check-pool-org-filter: scoped-by-register-session-id-from-verified-session
        `UPDATE register_session_exceptions
            SET status = 'consumed'
          WHERE id = $1
            AND register_session_id = $2
            AND status = 'pending'
            AND exception_code = $3
            AND expires_at > now()
          RETURNING approved_by`,
        [approvalId, registerSession.id, taxExemptExceptionCode(customerId)],
      );
      if (rows.length === 0) {
        await client.query("ROLLBACK");
        return { ok: false, error: "That approval has expired. Ask the manager again." };
      }
      approvedBy = rows[0].approved_by as string;
    }
    const { rows } = await client.query(
      `UPDATE customers SET tax_exempt = $1, updated_at = now()
        WHERE id = $2 AND organization_id = $3 AND is_active = true
        RETURNING ${CUSTOMER_COLUMNS}`,
      [exempt, customerId, orgId],
    );
    if (rows.length === 0) {
      await client.query("ROLLBACK");
      return { ok: false, error: "Customer not found." };
    }
    await client.query(
      `INSERT INTO audit_events (id, organization_id, location_id, actor_employee_id, entity_type, entity_id, event_kind, payload, created_at)
       VALUES ($1, $2, $3, $4, 'customer', $5, 'customer_tax_exempt_changed', $6, now())`,
      [
        randomUUID(), orgId, location.id, employee.id, customerId,
        JSON.stringify({ tax_exempt: exempt, reason: reason || null, approved_by: approvedBy, source: "register" }),
      ],
    );
    await client.query("COMMIT");
    invalidateStoreCache(orgId);
    return { ok: true, customer: toCustomer(rows[0]) };
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    console.error("[register/customers] tax-exempt change failed:", safeErr(e));
    return { ok: false, error: RETRY };
  } finally {
    client.release();
  }
}

/** The last ten sales, and any sizes saved for this customer. */
export async function customerHistoryAction(customerId: string): Promise<CustomerHistoryResult> {
  const { employee } = await requireRegisterPermission("register.open");
  const orgId = employee.organizationId;
  if (!z.string().uuid().safeParse(customerId).success) return { ok: false, error: "Customer not found." };
  if (!process.env.USE_POSTGRES) return { ok: true, purchases: [], sizes: [] };

  const { orgQuery } = await import("@/lib/supabase-rest");
  try {
    const [sales, sizes] = await Promise.all([
      orgQuery(
        orgId,
        `SELECT t.id, t.created_at, t.grand_total, t.status,
                COALESCE(t.cart_snapshot -> 'items', '[]'::jsonb) AS items
           FROM transactions t
          WHERE t.customer_id = $1 AND t.organization_id = $2 AND t.status <> 'pending'
          ORDER BY t.created_at DESC
          LIMIT 10`,
        [customerId, orgId],
      ),
      orgQuery(
        orgId,
        `SELECT category, size_label FROM customer_preferences
          WHERE customer_id = $1 AND organization_id = $2 AND size_label IS NOT NULL
          ORDER BY category`,
        [customerId, orgId],
      ),
    ]);
    return {
      ok: true,
      purchases: (sales.rows as Record<string, unknown>[]).map((r) => ({
        id: r.id as string,
        createdAt: new Date(r.created_at as string).toISOString(),
        total: Number(r.grand_total),
        status: r.status as string,
        // As sold: the saved cart keeps the names from that day. A sale saved in
        // some older shape still shows its date and total.
        items: (r.items as Partial<CartLineItem>[]).flatMap(({ productName, variantName = "", quantity = 1 }) =>
          productName
            ? [{ name: variantName.startsWith(productName) ? variantName : [productName, variantName].filter(Boolean).join(", "), quantity }]
            : [],
        ),
      })),
      sizes: (sizes.rows as Record<string, unknown>[]).map((r) => ({
        category: r.category as string,
        size: r.size_label as string,
      })),
    };
  } catch (e) {
    console.error("[register/customers] history failed:", safeErr(e));
    return { ok: false, error: "Past purchases didn't load." };
  }
}
