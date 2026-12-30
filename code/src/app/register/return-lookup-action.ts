"use server";

/**
 * WEB-7 (t_77b2cd65): return-desk sale lookup.
 *
 * Resolves a COMPLETED sale for the return/exchange desk from either the
 * receipt sale number (the 8-hex code the receipt stub prints, #XXXXXXXX) or
 * a full transaction id — the scan path is the same field (a USB scanner
 * types the code and presses Enter; the desk input's onEnter handles it).
 *
 * READ-ONLY: no money moves here. The response carries the sale's lines with
 * the ALREADY-RETURNED tally computed server-side from the same two sources
 * the commit path checks (register return transactions by
 * `cart_snapshot.originalTransactionId` + the admin `returns`/`return_lines`
 * tables) so the desk can never display more remaining qty than the commit
 * will later honor. The commit re-verifies everything again under the
 * advisory lock — this display is convenience, the DB is truth.
 */

import { settledTenderType } from "@/lib/register/deposit-tender";
import { paidPerLine, RETURNS_ONLY_SQL, type SoldLine } from "@/lib/returns/refund-math";
import { requireRegisterPermission } from "@/lib/authz";
import { orgQuery } from "@/lib/supabase-rest";
import { RETURN_SALE_NUMBER_ERROR, RETURN_UUID_RE, saleNumberOf } from "./return-shared";

const isPg = () => !!process.env.USE_POSTGRES;

const UUID_RE = RETURN_UUID_RE;

export interface ReturnDeskLine {
  productVariantId: string;
  productName: string;
  variantName: string;
  sku: string;
  unitPrice: number;
  overridePrice?: number;
  quantity: number;
  modifierTotal: number;
  bundleId?: string;
  bundleComponents?: { productVariantId: string; quantity: number }[];
  promoCodeId?: string;
  /** What the customer paid for one unit, after discounts and before tax. */
  paidUnit: number;
  /** Units of this line already returned (all paths, pending + completed). */
  alreadyReturned: number;
  /** quantity − alreadyReturned, floored at 0. */
  remaining: number;
}

export interface ReturnSaleTender {
  type: string;
  amount: number;
  hasGiftCardRef: boolean;
}

export type ReturnLookupResult =
  | {
      ok: true;
      transactionId: string;
      saleNumber: string;
      createdAt: string;
      subtotal: number;
      discountTotal: number;
      taxTotal: number;
      /** The tax rate the customer paid, as the commit refunds it. */
      taxRate: number;
      grandTotal: number;
      locationId: string;
      /** True when the caller may return across locations (manager/owner). */
      callerIsManager: boolean;
      lines: ReturnDeskLine[];
      /** The sale's positive (payment) tenders — the refund follows these. */
      tenders: ReturnSaleTender[];
    }
  | { ok: false; error: string };

export async function lookupSaleForReturn(rawQuery: string): Promise<ReturnLookupResult> {
  const context = await requireRegisterPermission("register.open");
  const organizationId = context.employee.organizationId;

  if (!isPg()) {
    return { ok: false, error: "The return desk requires the SQL store (USE_POSTGRES)." };
  }

  const query = String(rawQuery ?? "").trim().replace(/^#/, "");
  if (!query) return { ok: false, error: RETURN_SALE_NUMBER_ERROR };

  // Accept: full uuid (dashes optional) — or the exact 8-char receipt number.
  const dashed = query.replace(/-/g, "").toLowerCase();
  let uuidParam: string | null = null;
  let numberParam: string | null = null;
  if (UUID_RE.test(query)) {
    uuidParam = query.toLowerCase();
  } else if (/^[0-9a-f]{32}$/i.test(dashed)) {
    uuidParam = `${dashed.slice(0, 8)}-${dashed.slice(8, 12)}-${dashed.slice(12, 16)}-${dashed.slice(16, 20)}-${dashed.slice(20)}`;
  } else if (/^[0-9a-f]{8}$/i.test(dashed)) {
    numberParam = dashed.toUpperCase();
  } else {
    return { ok: false, error: RETURN_SALE_NUMBER_ERROR };
  }

  const { rows: txRows } = await orgQuery(
    organizationId,
    `SELECT id, created_at, subtotal, discount_total, tax_total, grand_total,
            location_id, cart_snapshot
       FROM transactions
      WHERE organization_id = $1
        AND status = 'completed'
        AND ($2::uuid IS NOT NULL AND id = $2::uuid
             OR left(upper(regexp_replace(id::text, '-', '', 'g')), 8) = $3)
      LIMIT 1`,
    [organizationId, uuidParam, numberParam],
  );
  if (txRows.length === 0) {
    return { ok: false, error: "No completed sale matches that number." };
  }
  const tx = txRows[0] as {
    id: string;
    created_at: string;
    subtotal: string | number;
    discount_total: string | number;
    tax_total: string | number;
    grand_total: string | number;
    location_id: string;
    cart_snapshot: unknown;
  };

  // The once-guard tally — the SAME two sources the commit path re-checks:
  // (a) register/admin refund transactions referencing this sale, and
  // (b) the admin returns/return_lines tables (pending + completed).
  const [priorTxRes, priorTableRes, tenderRes] = await Promise.all([
    orgQuery(
      organizationId,
      `SELECT cart_snapshot FROM transactions
        WHERE organization_id = $1 AND status = 'completed'
          AND cart_snapshot->>'originalTransactionId' = $2
          AND ${RETURNS_ONLY_SQL}`,
      [organizationId, tx.id],
    ),
    orgQuery(
      organizationId,
      `SELECT rl.product_variant_id, rl.quantity
         FROM return_lines rl
         JOIN returns r ON r.id = rl.return_id
        WHERE r.organization_id = $1 AND r.transaction_id = $2
          AND r.status IN ('pending', 'completed')`,
      [organizationId, tx.id],
    ),
    orgQuery(
      organizationId,
      // check-pool-org-filter: scoped-by-org-filtered-transaction-id — tx.id came
      // from the org-scoped transactions SELECT above; the tenders table keys on
      // transaction_id alone (no organization_id column).
      `SELECT tender_type, amount, metadata
         FROM transaction_tenders
        WHERE transaction_id = $1
        ORDER BY created_at ASC, id ASC`,
      [tx.id],
    ),
  ]);

  // Partition prior returns by line kind — mirrors return-action.ts exactly,
  // including its documented quirk: admin `returns`-table rows lack the
  // bundle/promo signal, so each is counted in ALL THREE maps (a real id
  // collision is impossible across uuid namespaces). Display parity with the
  // commit-time check matters more than a prettier local model.
  const returnedByVariant: Record<string, number> = {};
  const returnedByBundle: Record<string, number> = {};
  const returnedByPromo: Record<string, number> = {};
  for (const r of priorTxRes.rows as { cart_snapshot: unknown }[]) {
    const snap = typeof r.cart_snapshot === "string" ? JSON.parse(r.cart_snapshot) : r.cart_snapshot;
    const items = ((snap as { items?: unknown })?.items ?? []) as Array<{
      productVariantId: string;
      quantity: number;
      bundleId?: string;
      promoCodeId?: string;
    }>;
    for (const it of items) {
      const qty = Number(it.quantity) || 0;
      if (it.bundleId) {
        returnedByBundle[it.bundleId] = (returnedByBundle[it.bundleId] ?? 0) + qty;
      } else if (it.promoCodeId) {
        returnedByPromo[it.promoCodeId] = (returnedByPromo[it.promoCodeId] ?? 0) + qty;
      } else {
        returnedByVariant[it.productVariantId] = (returnedByVariant[it.productVariantId] ?? 0) + qty;
      }
    }
  }
  for (const r of priorTableRes.rows as { product_variant_id: string; quantity: number }[]) {
    const qty = Number(r.quantity) || 0;
    returnedByVariant[r.product_variant_id] = (returnedByVariant[r.product_variant_id] ?? 0) + qty;
    returnedByBundle[r.product_variant_id] = (returnedByBundle[r.product_variant_id] ?? 0) + qty;
    returnedByPromo[r.product_variant_id] = (returnedByPromo[r.product_variant_id] ?? 0) + qty;
  }

  const snap = typeof tx.cart_snapshot === "string" ? JSON.parse(tx.cart_snapshot) : tx.cart_snapshot;
  const items = ((snap as { items?: unknown })?.items ?? []) as Array<{
    productVariantId: string;
    productName?: string;
    variantName?: string;
    sku?: string;
    unitPrice: number;
    overridePrice?: number;
    quantity: number;
    modifierTotal?: number;
    lineDiscount?: SoldLine["lineDiscount"];
    bundleId?: string;
    bundleComponents?: { productVariantId: string; quantity: number }[];
    promoCodeId?: string;
  }>;
  const { paid, taxRate } = paidPerLine(items, {
    subtotal: tx.subtotal, discountTotal: tx.discount_total, taxTotal: tx.tax_total,
  });

  const lines: ReturnDeskLine[] = items.map((it, i) => {
    const already = it.bundleId
      ? returnedByBundle[it.bundleId] ?? 0
      : it.promoCodeId
        ? returnedByPromo[it.promoCodeId] ?? 0
        : returnedByVariant[it.productVariantId] ?? 0;
    return {
      productVariantId: it.productVariantId,
      productName: it.productName ?? it.sku ?? it.productVariantId,
      variantName: it.variantName ?? "",
      sku: it.sku ?? "",
      unitPrice: Number(it.unitPrice) || 0,
      ...(it.overridePrice !== undefined ? { overridePrice: Number(it.overridePrice) } : {}),
      quantity: Number(it.quantity) || 0,
      modifierTotal: Number(it.modifierTotal ?? 0) || 0,
      ...(it.bundleId ? { bundleId: it.bundleId } : {}),
      ...(it.bundleComponents ? { bundleComponents: it.bundleComponents } : {}),
      ...(it.promoCodeId ? { promoCodeId: it.promoCodeId } : {}),
      paidUnit: Number(it.quantity) > 0 ? paid[i] / Number(it.quantity) : 0,
      alreadyReturned: already,
      remaining: Math.max(0, (Number(it.quantity) || 0) - already),
    };
  });

  const tenders: ReturnSaleTender[] = (
    tenderRes.rows as { tender_type: string; amount: string | number; metadata: Record<string, string> | null }[]
  )
    .filter((r) => Number(r.amount) > 0)
    .map((r) => ({
      type: settledTenderType(r.tender_type, r.metadata),
      amount: Number(r.amount),
      hasGiftCardRef: !!(r.metadata && r.metadata.gift_card_id),
    }));

  return {
    ok: true,
    transactionId: tx.id,
    saleNumber: saleNumberOf(tx.id),
    createdAt: new Date(tx.created_at).toISOString(),
    subtotal: Number(tx.subtotal) || 0,
    discountTotal: Number(tx.discount_total) || 0,
    taxTotal: Number(tx.tax_total) || 0,
    taxRate,
    grandTotal: Number(tx.grand_total) || 0,
    locationId: tx.location_id,
    callerIsManager: context.employee.roleKey === "manager" || context.employee.roleKey === "owner",
    lines,
    tenders,
  };
}
