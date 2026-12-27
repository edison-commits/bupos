import type { Cart, CartLineItem } from "@/lib/cart/types";
import type { Product, ProductBundle, ProductVariant, PromoCode } from "@/lib/domain/types";
import { formatCurrency } from "@/lib/format";
import type { CartDraft } from "@/lib/offline/idb-store";

import { cartPromoFromRow, promoRefusal, promoRowFrom } from "./promo-rules";

/**
 * Sales set aside to finish later. They are kept in this register's browser,
 * so they work with the connection down, survive a reload and stay put when
 * cashiers swap. Another register can't see them.
 */

export const PARKED_SALE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export interface ParkedSale {
  key: string;
  cart: Cart;
  parkedAt: string;
}

const scopeOf = (organizationId: string, locationId: string) => `parked:${organizationId}:${locationId}:`;

export function parkedSaleKey(organizationId: string, locationId: string, cartId: string): string {
  return `${scopeOf(organizationId, locationId)}${cartId}`;
}

/** This store's parked sales, newest first, and the keys of the ones too old to keep. */
export function sortParkedSales(
  drafts: CartDraft[],
  organizationId: string,
  locationId: string,
  now: number,
): { parked: ParkedSale[]; expiredKeys: string[] } {
  const scope = scopeOf(organizationId, locationId);
  const parked: ParkedSale[] = [];
  const expiredKeys: string[] = [];
  for (const draft of drafts) {
    if (!draft.key.startsWith(scope)) continue;
    const at = Date.parse(draft.savedAt);
    const cart = draft.cart as Cart | null;
    if (!Number.isFinite(at) || now - at > PARKED_SALE_TTL_MS || !cart?.items?.length) expiredKeys.push(draft.key);
    else parked.push({ key: draft.key, cart, parkedAt: draft.savedAt });
  }
  parked.sort((a, b) => b.parkedAt.localeCompare(a.parkedAt));
  return { parked, expiredKeys };
}

export interface RefreshContext {
  variants: ProductVariant[];
  products: Product[];
  bundles: ProductBundle[];
  promoCodes: PromoCode[];
  registerSessionId: string;
  employeeId: string;
  taxRate: number;
  now: number;
}

/**
 * A parked sale can be days old. Bring its prices, items and promo code up to
 * date and hand it to the cashier retrieving it, with a line for everything
 * that changed. Checkout refuses old prices, so this has to happen first.
 */
export function refreshParkedCart(cart: Cart, ctx: RefreshContext): { cart: Cart; changes: string[] } {
  const changes: string[] = [];
  const variantById = new Map(ctx.variants.map((v) => [v.id, v]));
  const activeProducts = new Set(ctx.products.filter((p) => p.isActive).map((p) => p.id));
  const bundleById = new Map(ctx.bundles.map((b) => [b.id, b]));
  const promoById = new Map(ctx.promoCodes.map((p) => [p.id, promoRowFrom(p)]));
  // Minimums and customer limits can still be met before paying, so only a code
  // that is over for good is dropped here.
  const promoOver = (id: string) => {
    const row = promoById.get(id);
    return !row || promoRefusal(row, { itemsTotal: Infinity, at: ctx.now, hasCustomer: true }) !== null;
  };

  const items: CartLineItem[] = [];
  for (const item of cart.items) {
    if (item.promoCodeId && promoOver(item.promoCodeId)) {
      changes.push(`The code for the free ${item.productName} can't be used any more, so it was removed.`);
      continue;
    }
    if (item.bundleId) {
      const bundle = bundleById.get(item.bundleId);
      if (!bundle?.isActive) {
        changes.push(`${item.productName} is no longer sold, so it was removed.`);
        continue;
      }
      if (bundle.bundlePrice !== item.unitPrice) changes.push(priceChange(item, bundle.bundlePrice));
      items.push({
        ...item,
        unitPrice: bundle.bundlePrice,
        bundleComponents: bundle.items.map((i) => ({ productVariantId: i.productVariantId, quantity: i.quantity })),
      });
      continue;
    }
    const variant = variantById.get(item.productVariantId);
    if (!variant?.isActive || !activeProducts.has(variant.productId)) {
      changes.push(`${item.productName} is no longer sold, so it was removed.`);
      continue;
    }
    if (variant.price !== item.unitPrice && !item.promoCodeId) changes.push(priceChange(item, variant.price));
    items.push({ ...item, unitPrice: variant.price });
  }

  let promo = cart.promo;
  if (promo) {
    const row = promoById.get(promo.id);
    if (!row || promoOver(promo.id)) {
      changes.push(`The code ${promo.code} can't be used any more, so it was removed.`);
      promo = undefined;
    } else {
      promo = cartPromoFromRow(row) ?? undefined;
    }
  }

  return {
    cart: {
      ...cart,
      items,
      promo,
      registerSessionId: ctx.registerSessionId,
      employeeId: ctx.employeeId,
      // A tax-exempt customer's sale was parked with no tax and stays that way.
      taxRate: cart.customerId && cart.taxRate === 0 ? 0 : ctx.taxRate,
      status: "open",
      updatedAt: new Date(ctx.now).toISOString(),
    },
    changes,
  };
}

function priceChange(item: CartLineItem, price: number): string {
  const kept = item.overridePrice !== undefined ? `, and still sells at ${formatCurrency(item.overridePrice)} here` : "";
  return `${item.productName} went from ${formatCurrency(item.unitPrice)} to ${formatCurrency(price)}${kept}.`;
}
