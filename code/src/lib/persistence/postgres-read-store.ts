import 'server-only';
import { MONEY_TENDER_SQL } from "@/lib/register/deposit-tender";
import { defaultApprovalThresholds } from '@/lib/config/thresholds';
import { roleDefinitions } from '@/lib/domain/permissions';
import { STOCK_ALERT_LIMIT, type CustomerDisplayBrandingData, type LocationStock, type StockAlert, type StoreOverview } from '@/lib/persistence/types';
import type { Organization, Location, ModifierGroup, Modifier, TenderType, Employee, Category, Customer, CustomerPreference, PromoCode, PromoCodeStatus, TransactionTenderPlaceholder, TransactionEventPlaceholder, AuditEventKind, ProductBundle, BundleItem, RegisterConfiguration } from '@/lib/domain/types';

// In-memory cache with stale-while-revalidate to prevent cache stampedes.
// On expiry, one request refreshes while others continue serving stale data.
const STORE_CACHE_TTL_MS = 30_000;
const _storeCache = new Map<string, { data: StoreOverview; expiresAt: number }>();
const _inflight = new Map<string, Promise<StoreOverview>>(); // prevents stampede

function _getCachedStore(orgId: string): StoreOverview | null {
  const cached = _storeCache.get(orgId);
  if (!cached) return null;
  // Return stale data even if expired — the caller will trigger a background refresh
  return cached.data;
}

function _isCacheExpired(orgId: string): boolean {
  const cached = _storeCache.get(orgId);
  return !cached || Date.now() > cached.expiresAt;
}

// R32-D2: `orgId` is now REQUIRED. The prior optional+no-arg path
// cleared every tenant's cache on every call — a login in org A then
// re-read the whole overview for every OTHER active tenant
// on their next request (cache-stampede amplifier). Also let a
// compromised actor within org A evict caches for org B. Callers
// that truly need to nuke everything (e.g., a catalog-schema
// migration) should clear `_storeCache` directly via a new
// `_forceInvalidateAll` helper rather than abuse the public API.
export function invalidateStoreCache(orgId: string): void {
  _storeCache.delete(orgId);
  _inflight.delete(orgId);
}

/**
 * R32-D2: reserved for schema-migration scripts that must nuke every
 * tenant's cache after a DB structural change. DO NOT call from any
 * request handler — use `invalidateStoreCache(orgId)` instead.
 */
export function _forceInvalidateAllStoreCache(): void {
  _storeCache.clear();
  _inflight.clear();
}

// ── Row mappers ──────────────────────────────────────────────────────────────

export function toOrg(r: Record<string, unknown>): Organization {
  return { id: r.id as string, name: r.name as string, slug: r.slug as string, legalName: (r.legal_name as string) ?? undefined, timezone: r.timezone as string, currencyCode: r.currency_code as string, phone: (r.phone as string) ?? '', email: (r.email as string) ?? '', website: (r.website as string) ?? '', receiptHeader: (r.receipt_header as string) ?? '', receiptFooter: (r.receipt_footer as string) ?? 'Thank you for shopping with us!', customerDisplayDisplayName: (r.customer_display_display_name as string) ?? '', customerDisplayWelcomeText: (r.customer_display_welcome_text as string) ?? 'Welcome', customerDisplayIdleMessage: (r.customer_display_idle_message as string) ?? 'Ready to checkout', customerDisplayAccentColor: (r.customer_display_accent_color as string) ?? '#14b8a6', isPractice: r.is_practice === true, createdAt: String(r.created_at), updatedAt: String(r.updated_at) };
}
function toLocation(r: Record<string, unknown>): Location {
  return { id: r.id as string, organizationId: r.organization_id as string, name: r.name as string, code: r.code as string, address1: (r.address1 as string) ?? '', city: (r.city as string) ?? '', region: (r.region as string) ?? '', postalCode: (r.postal_code as string) ?? '', phone: (r.phone as string) ?? '', taxRate: Number(r.tax_rate ?? 0.1025), isActive: r.is_active as boolean, createdAt: String(r.created_at), updatedAt: String(r.updated_at) };
}

export async function readCustomerDisplayBrandingFromPg(orgId: string): Promise<CustomerDisplayBrandingData> {
  const { orgQuery } = await import("@/lib/supabase-rest");
  // check-pool-org-filter: scoped-by-organization-primary-key-and-location-org-filter
  const res = await orgQuery(
    orgId,
    `SELECT
       o.name,
       o.customer_display_display_name,
       o.customer_display_welcome_text,
       o.customer_display_idle_message,
       o.customer_display_accent_color,
       COALESCE(l.name, '') AS location_name
     FROM organizations o
     LEFT JOIN LATERAL (
       SELECT name
         FROM locations
        WHERE organization_id = o.id
          AND is_active = true
        ORDER BY created_at ASC, id ASC
        LIMIT 1
     ) l ON true
     WHERE o.id = $1
     LIMIT 1`,
    [orgId],
  );

  const row = res.rows[0] as Record<string, unknown> | undefined;
  if (!row) throw new Error(`Organization ${orgId} not found`);
  const storeName = String(row.name ?? "Basic Uniform");
  return {
    storeName,
    locationName: String(row.location_name ?? ""),
    displayName: String(row.customer_display_display_name || storeName),
    welcomeText: String(row.customer_display_welcome_text || "Welcome"),
    idleMessage: String(row.customer_display_idle_message || "Ready to checkout"),
    accentColor: String(row.customer_display_accent_color || "#14b8a6"),
  };
}
function toModifierGroup(r: Record<string, unknown>): ModifierGroup {
  return { id: r.id as string, organizationId: r.organization_id as string, name: r.name as string, selectionMode: r.selection_mode as ModifierGroup['selectionMode'], minSelections: Number(r.min_selections), maxSelections: Number(r.max_selections), createdAt: String(r.created_at), updatedAt: String(r.updated_at) };
}
function toModifier(r: Record<string, unknown>): Modifier {
  return { id: r.id as string, organizationId: r.organization_id as string, modifierGroupId: r.modifier_group_id as string, name: r.name as string, priceDelta: Number(r.price_delta), sortOrder: Number(r.sort_order), createdAt: String(r.created_at), updatedAt: String(r.updated_at) };
}
function toEmployee(r: Record<string, unknown>): Employee {
  return { id: r.id as string, organizationId: r.organization_id as string, firstName: r.first_name as string, lastName: r.last_name as string, displayName: r.display_name as string, email: (r.email as string) ?? '', roleKey: r.role_key as Employee['roleKey'], isActive: r.is_active as boolean, locationIds: (r.location_ids as string[]) ?? [], pinHint: (r.pin_hint as string) ?? '', createdAt: String(r.created_at), updatedAt: String(r.updated_at) };
}
export function toCategory(r: Record<string, unknown>): Category {
  return { id: r.id as string, organizationId: r.organization_id as string, name: r.name as string, slug: r.slug as string, parentCategoryId: (r.parent_category_id as string) ?? undefined, sortOrder: Number(r.sort_order), imageUrl: (r.image_url as string) ?? undefined, createdAt: String(r.created_at), updatedAt: String(r.updated_at) };
}
function toLocationStock(r: Record<string, unknown>): LocationStock {
  return { locationId: r.location_id as string, lowStock: Number(r.low_stock), outOfStock: Number(r.out_of_stock), atOrBelowReorder: Number(r.at_or_below_reorder), lowAfterReserved: Number(r.low_after_reserved), retailValue: Number(r.retail_value), costValue: Number(r.cost_value) };
}
function toStockAlert(r: Record<string, unknown>): StockAlert {
  const onHand = Number(r.on_hand);
  return { inventoryLevelId: r.id as string, productName: r.product_name as string, variantName: r.variant_name as string, alertType: onHand <= 0 ? 'out_of_stock' : 'below_reorder', onHand, reorderPoint: Number(r.reorder_point) };
}
export function toCustomer(r: Record<string, unknown>): Customer {
  return { id: r.id as string, organizationId: r.organization_id as string, firstName: r.first_name as string, lastName: r.last_name as string, email: (r.email as string) ?? undefined, phone: (r.phone as string) ?? undefined, loyaltyPoints: Number(r.loyalty_points ?? 0), totalSpend: Number(r.total_spend ?? 0), visitCount: Number(r.visit_count ?? 0), storeCreditBalance: Number(r.store_credit_balance ?? 0), taxExempt: r.tax_exempt === true, isActive: r.is_active as boolean, createdAt: String(r.created_at), updatedAt: String(r.updated_at) };
}
export function toCustomerPreference(r: Record<string, unknown>): CustomerPreference {
  return { id: r.id as string, organizationId: r.organization_id as string, customerId: r.customer_id as string, category: r.category as string, sizeLabel: (r.size_label as string) ?? undefined, fitPreference: (r.fit_preference as string) ?? undefined, preferredColors: (r.preferred_colors as string[]) ?? [], preferredBrands: (r.preferred_brands as string[]) ?? [], styleNotes: (r.style_notes as string) ?? undefined, createdAt: String(r.created_at), updatedAt: String(r.updated_at) };
}

export function parseArray<T>(val: unknown): T[] {
  if (typeof val === 'string') return JSON.parse(val) as T[];
  if (Array.isArray(val)) return val as T[];
  return [];
}

export function toPromoCode(r: Record<string, unknown>): PromoCode {
  return {
    id: r.id as string, organizationId: r.organization_id as string,
    code: r.code as string, description: (r.description as string) ?? '',
    type: r.type as PromoCode['type'], value: Number(r.value),
    minimumPurchase: Number(r.minimum_purchase ?? 0), maxRedemptions: Number(r.max_redemptions ?? 0),
    maxRedemptionsPerCustomer: r.max_redemptions_per_customer ? Number(r.max_redemptions_per_customer) : undefined,
    currentRedemptions: Number(r.current_redemptions ?? 0), status: r.status as PromoCodeStatus,
    startsAt: String(r.starts_at), expiresAt: r.expires_at ? String(r.expires_at) : undefined,
    // Present iff type === 'free_item'; enforced by DB CHECK. The store
    // cache ships the full row so register-side promo lookups can display
    // the free variant without an extra round-trip.
    freeVariantId: (r.free_variant_id as string) ?? undefined,
    createdAt: String(r.created_at), updatedAt: String(r.updated_at),
  };
}
export function attachPreferences(customers: Customer[], customerPreferences: CustomerPreference[]): void {
  const preferencesByCustomer = new Map<string, CustomerPreference[]>();
  for (const preference of customerPreferences) {
    const existing = preferencesByCustomer.get(preference.customerId) ?? [];
    existing.push(preference);
    preferencesByCustomer.set(preference.customerId, existing);
  }
  for (const customer of customers) {
    customer.preferences = preferencesByCustomer.get(customer.id) ?? [];
  }
}
export function toBundles(bundleRows: Record<string, unknown>[], itemRows: Record<string, unknown>[]): ProductBundle[] {
  // Shape bundles + their items. Grouping items once up-front is O(items)
  // instead of O(bundles × items) from repeated .filter() per bundle.
  const itemsByBundle = new Map<string, BundleItem[]>();
  for (const r of itemRows) {
    const bundleId = r.bundle_id as string;
    const arr = itemsByBundle.get(bundleId) ?? [];
    arr.push({
      id: r.id as string,
      bundleId,
      productVariantId: r.product_variant_id as string,
      quantity: Number(r.quantity),
    });
    itemsByBundle.set(bundleId, arr);
  }
  return bundleRows.map((r) => ({
    id: r.id as string,
    organizationId: r.organization_id as string,
    name: r.name as string,
    slug: r.slug as string,
    description: (r.description as string) ?? undefined,
    imageUrl: (r.image_url as string) ?? undefined,
    bundlePrice: Number(r.bundle_price),
    compareAtPrice: r.compare_at_price != null ? Number(r.compare_at_price) : undefined,
    isActive: r.is_active as boolean,
    items: itemsByBundle.get(r.id as string) ?? [],
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  }));
}
export function registerConfigurationFor(locationId: string): RegisterConfiguration {
  return {
    locationId, noReceiptEnabled: true,
    receiptMode: 'browser-print' as const,
    supportedTenders: ['cash', 'card', 'store_credit', 'loyalty', 'gift_card', 'split'] as TenderType[],
    approvalThresholds: defaultApprovalThresholds,
    loyalty: { earnRatePerDollar: 1, redemptionValuePerPoint: 0.01, minimumRedemption: 100 },
  };
}

/**
 * Everything the back office pages share, without the items themselves.
 *
 * Loading every product, size and stock count here made the back office home
 * page impossible to open for a store with tens of thousands of items, so the
 * database adds up the stock and only the totals are read.
 */
export async function readStoreFromPg(orgId?: string): Promise<StoreOverview> {
  if (!orgId) throw new Error("readStoreFromPg requires explicit orgId");

  // Stale-while-revalidate: serve stale data while one request refreshes
  const cached = _getCachedStore(orgId);
  if (cached && !_isCacheExpired(orgId)) return cached;

  // R32-D11: bound how stale "stale-while-revalidate" is allowed to
  // go. If a refresh has been in-flight for longer than
  // MAX_STALE_WAIT_MS, stop returning the stale copy and await the
  // refresh instead. Prior shape had NO upper bound: a single slow
  // refresh (hung DB, stuck connection) served minutes-old data to
  // every concurrent caller indefinitely.
  const MAX_STALE_WAIT_MS = 30_000;
  const existing = _inflight.get(orgId);
  if (existing) {
    const entry = _storeCache.get(orgId);
    // If we have a cached copy and it's within the stale-window,
    // serve it. Otherwise, wait for the in-flight refresh.
    if (cached && entry && Date.now() - entry.expiresAt < MAX_STALE_WAIT_MS) {
      return cached;
    }
    return existing;
  }

  // This request becomes the refresher
  const refreshPromise = _doFetchStore(orgId);
  _inflight.set(orgId, refreshPromise);
  try {
    const result = await refreshPromise;
    return result;
  } finally {
    _inflight.delete(orgId);
  }
}

async function _doFetchStore(orgId: string): Promise<StoreOverview> {
  // One client for all the reads: each separate orgQuery opens its own Neon
  // connection, and on a cold start that costs 50 to 150 ms apiece.
  const { orgTx } = await import("@/lib/supabase-rest");
  const client = await orgTx(orgId);
  let rows: Array<{ result?: Record<string, unknown> | null }>;
  let stockRes: { rows: Record<string, unknown>[] };
  let stockAlertRes: { rows: Record<string, unknown>[] };
  let bundleRowsRes: { rows: Record<string, unknown>[] };
  let bundleItemRowsRes: { rows: Record<string, unknown>[] };
  let customerPreferenceRowsRes: { rows: Record<string, unknown>[] };
  try {
    const storeRes = await client.query<{ result: Record<string, unknown> | null }>(
      `SELECT json_build_object(
         'org', (SELECT row_to_json(o) FROM organizations o WHERE o.id = $1),
         'locations', (SELECT json_agg(l.*) FROM locations l WHERE l.organization_id = $1 AND l.is_active = true),
         'employees', (SELECT json_agg(e.*) FROM employees e WHERE e.organization_id = $1),
         'categories', (SELECT json_agg(c.*) FROM categories c WHERE c.organization_id = $1),
         'customers', (SELECT json_agg(cu.*) FROM customers cu WHERE cu.organization_id = $1),
         'promo_codes', (SELECT json_agg(pc.*) FROM promo_codes pc WHERE pc.organization_id = $1),
         'modifier_groups', (SELECT json_agg(mg.*) FROM modifier_groups mg WHERE mg.organization_id = $1),
         'modifiers', (SELECT json_agg(m.*) FROM modifiers m WHERE m.organization_id = $1),
         -- Only these columns: the password and PIN hashes stay in the database.
         'auth_credentials', (SELECT json_agg(json_build_object(
                                'employee_id', ac.employee_id, 'email', ac.email,
                                'password_last_rotated_at', ac.password_last_rotated_at,
                                'pin_last_rotated_at', ac.pin_last_rotated_at))
                                FROM auth_credentials ac JOIN employees e ON e.id = ac.employee_id
                               WHERE e.organization_id = $1),
         'sessions', (SELECT json_agg(s.*) FROM (
                        SELECT * FROM sessions WHERE organization_id = $1 ORDER BY created_at DESC LIMIT 20) s),
         'shifts', (SELECT json_agg(sf.*) FROM (
                      SELECT sh.* FROM shifts sh JOIN locations l ON l.id = sh.location_id
                       WHERE l.organization_id = $1 ORDER BY sh.opened_at DESC LIMIT 20) sf),
         'register_sessions', (SELECT json_agg(rs.*) FROM (
                                 SELECT * FROM register_sessions WHERE organization_id = $1 ORDER BY started_at DESC LIMIT 20) rs),
         'pay_in_outs', (SELECT json_agg(pio.*) FROM (
                           SELECT * FROM pay_in_outs WHERE organization_id = $1 ORDER BY created_at DESC LIMIT 50) pio),
         'transaction_tenders', (SELECT json_agg(tt.*) FROM transaction_tenders tt JOIN transactions t ON t.id = tt.transaction_id
                                  WHERE t.organization_id = $1 AND t.status <> 'voided' AND ${MONEY_TENDER_SQL} AND tt.created_at >= now() - interval '7 days'),
         'transaction_events', (SELECT json_agg(te.*) FROM transaction_events te JOIN transactions t ON t.id = te.transaction_id
                                 -- A voided sale keeps its other events, but no longer counts as a sale.
                                 WHERE t.organization_id = $1 AND NOT (t.status = 'voided' AND te.event_kind = 'transaction_placeholder') AND te.created_at >= now() - interval '7 days')
       ) AS result`,
      [orgId],
    );
    rows = storeRes.rows;
    stockRes = await client.query<Record<string, unknown>>(
      `SELECT il.location_id,
              count(*) FILTER (WHERE il.on_hand > 0 AND il.on_hand <= il.reorder_point) AS low_stock,
              count(*) FILTER (WHERE il.on_hand <= 0) AS out_of_stock,
              count(*) FILTER (WHERE il.on_hand <= il.reorder_point) AS at_or_below_reorder,
              count(*) FILTER (WHERE il.on_hand - il.reserved <= il.reorder_point) AS low_after_reserved,
              coalesce(sum((il.on_hand - il.reserved) * v.price), 0) AS retail_value,
              coalesce(sum((il.on_hand - il.reserved) * v.cost), 0) AS cost_value
         FROM inventory_levels il
         JOIN product_variants v ON v.id = il.product_variant_id AND v.organization_id = $1
        WHERE il.organization_id = $1
        GROUP BY il.location_id`,
      [orgId],
    );
    // Items with a reorder point come first: someone chose to watch those.
    stockAlertRes = await client.query<Record<string, unknown>>(
      `SELECT il.id, p.name AS product_name, v.name AS variant_name, il.on_hand, il.reorder_point
         FROM inventory_levels il
         JOIN product_variants v ON v.id = il.product_variant_id AND v.organization_id = $1
         JOIN products p ON p.id = v.product_id AND p.organization_id = $1
        WHERE il.organization_id = $1 AND (il.on_hand <= 0 OR il.on_hand < il.reorder_point)
        ORDER BY (il.reorder_point > 0) DESC, il.on_hand, p.name, il.id
        LIMIT ${STOCK_ALERT_LIMIT}`,
      [orgId],
    );
    // R26-F2: explicit organization_id filters. Prior shape relied on
    // RLS policies to scope rows, but prod's `postgres` role has
    // `rolbypassrls = true` — FORCE RLS does NOT override role-level
    // BYPASSRLS. Verified against prod: a SELECT under `postgres` with
    // a bogus `app.current_org_id` returns all rows across all orgs.
    // Every raw query on an org-scoped table MUST include an explicit
    // `WHERE organization_id = $N` filter; RLS is a dev-only safety net.
    bundleRowsRes = await client.query<Record<string, unknown>>(
      `SELECT id, organization_id, name, slug, description, image_url,
              bundle_price, compare_at_price, is_active, created_at, updated_at
       FROM product_bundles
       WHERE organization_id = $1
       ORDER BY created_at DESC`,
      [orgId],
    );
    bundleItemRowsRes = await client.query<Record<string, unknown>>(
      `SELECT bi.id, bi.bundle_id, bi.product_variant_id, bi.quantity, bi.created_at
         FROM bundle_items bi
         JOIN product_bundles pb ON pb.id = bi.bundle_id
        WHERE pb.organization_id = $1
        ORDER BY bi.created_at ASC`,
      [orgId],
    );
    customerPreferenceRowsRes = await client.query<Record<string, unknown>>(
      `SELECT id, organization_id, customer_id, category, size_label, fit_preference,
              preferred_colors, preferred_brands, style_notes, created_at, updated_at
         FROM customer_preferences
        WHERE organization_id = $1
        ORDER BY category ASC`,
      [orgId],
    );
    await client.query("COMMIT");
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    client.release();
  }

  const row = (rows[0]?.result ?? null) as Record<string, unknown> | null;
  if (!row || !row.org) throw new Error(`Organization ${orgId} not found`);

  const org = toOrg(row.org as Record<string, unknown>);
  const locations = parseArray<Record<string, unknown>>(row.locations).map(toLocation);
  const employees = parseArray<Record<string, unknown>>(row.employees).map(toEmployee);
  const categories = parseArray<Record<string, unknown>>(row.categories).map(toCategory);
  const customers = parseArray<Record<string, unknown>>(row.customers).map(toCustomer);
  const customerPreferences = customerPreferenceRowsRes.rows.map(toCustomerPreference);
  attachPreferences(customers, customerPreferences);
  const promoCodes = parseArray<Record<string, unknown>>(row.promo_codes).map(toPromoCode);
  const modifierGroups = parseArray<Record<string, unknown>>(row.modifier_groups).map(toModifierGroup);
  const modifiers = parseArray<Record<string, unknown>>(row.modifiers).map(toModifier);
  // Strip sensitive credential hashes from the cached store — auth lookups
  // should use dedicated RPCs, not the full store cache.
  const authCredentials = parseArray<Record<string, unknown>>(row.auth_credentials).map((r) => ({
    employeeId: r.employee_id as string, email: (r.email as string) ?? undefined,
    passwordLastRotatedAt: r.password_last_rotated_at ? String(r.password_last_rotated_at) : undefined,
    pinLastRotatedAt: r.pin_last_rotated_at ? String(r.pin_last_rotated_at) : undefined,
  }));
  const sessions = parseArray<Record<string, unknown>>(row.sessions).map((r) => ({
    id: r.id as string, employeeId: r.employee_id as string,
    organizationId: r.organization_id as string, scope: r.scope as 'admin' | 'register',
    locationId: (r.location_id as string) ?? undefined, createdAt: String(r.created_at),
    lastSeenAt: String(r.last_seen_at), expiresAt: String(r.expires_at),
  }));
  const shifts = parseArray<Record<string, unknown>>(row.shifts).map((r) => ({
    id: r.id as string, locationId: r.location_id as string, employeeId: r.employee_id as string,
    registerSessionId: r.register_session_id as string, status: r.status as 'open' | 'closed',
    openedAt: String(r.opened_at), openingFloat: Number(r.opening_float),
    openedNote: (r.opened_note as string) ?? undefined,
    closedAt: r.closed_at ? String(r.closed_at) : undefined,
    closingExpectedCash: r.closing_expected_cash != null ? Number(r.closing_expected_cash) : undefined,
    closingDeclaredCash: r.closing_declared_cash != null ? Number(r.closing_declared_cash) : undefined,
    closingVariance: r.closing_variance != null ? Number(r.closing_variance) : undefined,
    closedNote: (r.closed_note as string) ?? undefined, blindClose: (r.blind_close as boolean) ?? undefined,
  }));
  const registerSessions = parseArray<Record<string, unknown>>(row.register_sessions).map((r) => ({
    id: r.id as string, authSessionId: r.auth_session_id as string,
    employeeId: r.employee_id as string, locationId: r.location_id as string,
    status: r.status as 'active' | 'ended', startedAt: String(r.started_at),
    endedAt: r.ended_at ? String(r.ended_at) : undefined,
    activeShiftId: (r.active_shift_id as string) ?? undefined,
    lastCartId: (r.last_cart_id as string) ?? undefined,
    lastTransactionId: (r.last_transaction_id as string) ?? undefined,
    pendingExceptionIds: (r.pending_exception_ids as string[]) ?? [],
  }));
  const payInOuts = parseArray<Record<string, unknown>>(row.pay_in_outs).map((r) => ({
    id: r.id as string, shiftId: r.shift_id as string, locationId: r.location_id as string,
    employeeId: r.employee_id as string, direction: r.direction as 'pay_in' | 'pay_out' | 'drop',
    amount: Number(r.amount), reason: (r.reason as string) ?? '',
    note: (r.note as string) ?? undefined, createdAt: String(r.created_at),
  }));

  // transaction_tenders + transaction_events are needed by register-console to
  // compute expected cash, sales total, and tender breakdown for the active
  // shift. Without these the UI always shows $0 / 0 transactions.
  const transactionTenderPlaceholders: TransactionTenderPlaceholder[] = parseArray<Record<string, unknown>>(row.transaction_tenders).map((r) => ({
    id: r.id as string,
    transactionId: r.transaction_id as string,
    tenderType: r.tender_type as TenderType,
    amount: Number(r.amount),
    metadata: (r.metadata as Record<string, string>) ?? {},
  }));
  const transactionEventPlaceholders: TransactionEventPlaceholder[] = parseArray<Record<string, unknown>>(row.transaction_events).map((r) => ({
    id: r.id as string,
    transactionId: r.transaction_id as string,
    eventKind: r.event_kind as AuditEventKind,
    actorEmployeeId: (r.actor_employee_id as string) ?? undefined,
    notes: (r.notes as string) ?? '',
    payload: (r.payload as Record<string, string>) ?? {},
    createdAt: String(r.created_at),
  }));

  const bundles = toBundles(bundleRowsRes.rows, bundleItemRowsRes.rows);

  const result: StoreOverview = {
    organization: org, locations, employees, roles: roleDefinitions,
    categories, modifierGroups, modifiers, customers,
    stock: stockRes.rows.map(toLocationStock), stockAlerts: stockAlertRes.rows.map(toStockAlert),
    inventoryAdjustments: [],
    registerConfiguration: registerConfigurationFor(locations[0]?.id ?? ''),
    shifts, payInOuts, registerSessions,
    transactionTenderPlaceholders, transactionEventPlaceholders, transactionExceptionPlaceholders: [],
    authCredentials, sessions, promoCodes,
    giftCards: [], giftCardTransactions: [], storeCreditLedger: [], behaviorFlags: [],
    layaways: [], layawayPayments: [], timeClockEntries: [],
    promoRedemptions: [], bundles, suppliers: [],
    purchaseOrders: [], registers: [], recountSchedules: [],
  };

  _storeCache.set(orgId, { data: result, expiresAt: Date.now() + STORE_CACHE_TTL_MS });
  return result;
}
