"use client";

import { barcodeKey } from "@/lib/catalog/barcode";
import { isPracticeScope } from "@/lib/practice/practice-scope";
import { useState, useMemo, useCallback, useRef, useEffect, useLayoutEffect } from "react";
import type { Category, Customer, Employee, GiftCard, InventoryLevel, Location, Product, ProductBundle, ProductVariant, PromoCode, RegisterConfiguration, RegisterSessionRecord, ShiftRecord, TenderType } from "@/lib/domain/types";
import type { Cart, CartLineItem, CartTotals, DiscountMode, LineDiscount, TenderLine } from "@/lib/cart/types";
import type { DisplayMessage } from "@/lib/validation/display-message";
import { playCheckoutComplete, playVoid, playApprovalNeeded, playError, speakTotal, speakChange } from "@/lib/audio";
import { createCart, addItem, addBundle, addFreeItem, removeItem, updateQuantity, setDiscount, setDiscountMode, setLineDiscount, setPriceOverride, computeTotals, voidCart, manualDiscountTotal, priceOverrideImpact } from "@/lib/cart/cart";
import { applyUndo, clearUndo, initialUndoState, liveUndo, removeLineWithUndo, type UndoState } from "@/lib/cart/undo";
import { checkoutAction } from "@/app/register/checkout-action";
import { voidCommittedSaleAction } from "@/app/register/void-commit-action";
import { hasPermission } from "@/lib/domain/permissions";
import { useOnlineStatus } from "@/lib/offline/use-online-status";
import { printableFromRegister, type ReceiptLineSource } from "@/lib/receipt/printable-receipt";
import { saveCachedReceipt, savePendingTransaction, cacheCatalog, getAllCartDrafts, getCartDraft, removeCartDraft, saveCartDraft, takeCartDraft, getCachedCatalog, type CartDraft } from "@/lib/offline/idb-store";
import type { CatalogState } from "@/lib/register/catalog-sync";
import { classifyFreshness, gatePriceSensitiveResync, sourceVersionFor, sourceVersionOfJson, RESYNC_COOLDOWN_MS } from "@/lib/offline/read-models";
import { useRouter } from "next/navigation";
import { useStorageProbeResult, outboxSubstrateOk } from "./storage-probe";
import { buildCartDraftKey, isRestorableCartDraft, shouldAutosaveCartDraft } from "./cart-autosave";
import { logTransactionEvent, type TransactionEventType } from "@/app/register/event-action";
import type { ProductGridItem } from "./product-grid";
import type { TenderEntry } from "./tender-panel";
import type { VoidTarget } from "./void-reason-modal";
// keyboard shortcuts moved to pos-terminal.tsx component
import { processReturnAction } from "@/app/register/return-action";
import type { ReturnCommitResult } from "@/app/register/return-commit-action";
import type { NoReceiptReturnResult } from "@/app/register/no-receipt-return-action";
import { startLayawayAction } from "@/app/register/layaway-action";
import type { RegisterPaymentTender } from "@/lib/register/register-payments";
import { applyScheduledDiscounts, type ScheduledDiscount } from "@/lib/register/scheduled-discounts";
import { cartPromoFromRow, isLimitedPromo, promoRefusal, promoRowFrom } from "@/lib/register/promo-rules";
import { parkedSaleKey, refreshParkedCart, sortParkedSales, type ParkedSale } from "@/lib/register/parked-sales";
import { OFFLINE_BLOCK_REASONS } from "@/lib/offline/degradation-matrix";
import type { ApprovalRequest, ApprovalResult } from "@/app/register/approval-action";
import type { TransactionEventPlaceholder, TransactionTenderPlaceholder } from "@/lib/domain/types";
import { formatCurrency } from "@/lib/format";

// Tax rate is now read from location.taxRate (set in Admin > Settings)

/**
 * Queue an offline transaction and build a receipt object. Extracted to avoid duplication.
 *
 * WEB-9 (t_02cbceea): the entry now carries the WEB-6 per-cart idempotency key
 * (minted once by checkoutKeyFor, REUSED on replay — never a new key) so the
 * reconciler's checkout-action replay deduplicates on the server's
 * (organization_id, idempotency_key) unique path. The single object-store put
 * below IS the durability boundary: the UI may claim "queued" only after this
 * put resolves (ack-only-after-durable, ADR-0002 lesson 2).
 */
async function queueOfflineAndBuildReceipt(
  cart: Cart, tenderLines: TenderLine[], approvedExceptions: string[],
  totals: CartTotals, tenders: TenderEntry[], employeeName: string,
  idempotencyKey: string, orgId: string,
) {
  const offlineId = `offline-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const cashTendered = tenders.filter((t) => t.type === "cash").reduce((s, t) => s + t.amount, 0);
  const changeDue = Math.max(0, cashTendered - totals.grandTotal);
  await savePendingTransaction({
    id: offlineId, cart: cart as unknown, tenders: tenderLines as unknown[],
    approvedExceptions, totals: totals as unknown,
    timestamp: new Date().toISOString(), employeeName, attempts: 0,
    idempotencyKey, orgId, held: false,
  });
  return {
    transactionId: offlineId, cart: { ...cart }, totals: { ...totals }, tenders,
    changeDue, timestamp: new Date().toISOString(),
    loyaltyPointsEarned: 0, loyaltyPointsRedeemed: 0,
    queued: true,
  };
}

/**
 * Safe BroadcastChannel helper.
 *
 * Previously opened/closed a channel per postMessage — during barcode bursts
 * that's dozens of allocations per second. Now we lazily init one module-level
 * channel and reuse it. The browser GCs channels when the tab closes, so
 * there's no explicit cleanup needed in an SPA-style POS session.
 */
let _customerDisplayChannel: BroadcastChannel | null = null;
// R34-D10: instead of a permanent-disable flag, back off exponentially
// on transient failures. Prior shape flipped `_customerDisplayInitFailed
// = true` on ANY exception (including one-time DataCloneError on a
// weird payload or a SecurityError during an iframe embed probe) and
// NEVER reset — the display integration was dead for the rest of
// the SPA session. Now: track the last-failure timestamp; if a failed
// try happened recently, skip the attempt; otherwise retry.
let _customerDisplayLastFailureAt = 0;
const _CUSTOMER_DISPLAY_BACKOFF_MS = 60_000;
function broadcastCustomerDisplay(data: DisplayMessage, practice = isPracticeScope()) {
  if (typeof window === "undefined") return;
  if (_customerDisplayLastFailureAt > 0 &&
      Date.now() - _customerDisplayLastFailureAt < _CUSTOMER_DISPLAY_BACKOFF_MS) {
    return;
  }
  try {
    if (!_customerDisplayChannel) {
      _customerDisplayChannel = new BroadcastChannel("basicuniformpos_customer_display");
    }
    _customerDisplayChannel.postMessage(practice ? { ...data, practice: true } : data);
    // Success — clear the backoff so the next message tries again.
    _customerDisplayLastFailureAt = 0;
  } catch {
    _customerDisplayLastFailureAt = Date.now();
    try { _customerDisplayChannel?.close(); } catch { /* ignore */ }
    _customerDisplayChannel = null;
  }
}

export interface POSTerminalProps {
  products: Product[];
  variants: ProductVariant[];
  categories: Category[];
  inventory: InventoryLevel[];
  /** Where the items above stand. Left out when the caller has them all. */
  catalogStatus?: Pick<CatalogState, "complete" | "checkedAt">;
  customers: Customer[];
  bundles: ProductBundle[];
  transactionEvents: TransactionEventPlaceholder[];
  transactionTenders: TransactionTenderPlaceholder[];
  employee: Employee;
  location: Location;
  registerSession: RegisterSessionRecord;
  activeShift: ShiftRecord | null;
  registerConfig: RegisterConfiguration;
  giftCards: GiftCard[];
  promoCodes: PromoCode[];
  /** Discounts the register puts on by itself, and the time zone their days and times are in. */
  scheduledDiscounts?: ScheduledDiscount[];
  timeZone?: string;
  storeName?: string;
  receiptHeader?: string;
  receiptFooter?: string;
  /**
   * OFF-4 (t_c2f4fd33): the customer-display surface config, projected into
   * the local snapshot with its own freshness stamp. Optional — consumers
   * that do not carry it simply leave the section unstamped (probe records
   * null; the staleness UI never invents a freshness).
   */
  customerDisplay?: { displayName?: string; welcomeText?: string; idleMessage?: string } | null;
}

export type Screen = "selling" | "tender" | "receipt";

export interface ReceiptData {
  transactionId: string;
  cart: Cart;
  totals: CartTotals;
  tenders: TenderEntry[];
  changeDue: number;
  timestamp: string;
  loyaltyPointsEarned: number;
  loyaltyPointsRedeemed: number;
  /**
   * WEB-9: true when the sale was durably queued offline (IndexedDB put
   * resolved) and awaits server commit via the reconciler — the receipt's
   * "QUEUED" state. Undefined/false = server-committed online.
   */
  queued?: boolean;
  /**
   * WEB-7 (t_77b2cd65): a return commit renders through the same stub with
   * `variant: "return"` — negative totals, REFUND-prefixed tender rows, the
   * original sale reference, and (exchanges) the paired sale leg.
   */
  variant?: "sale" | "return";
  referenceSaleNumber?: string;
  /** A return with no original sale. */
  noReceipt?: boolean;
  /** Shown after a refund to store credit. */
  storeCreditBalance?: number;
  /** The new sale in an exchange. `tenders` then holds only money given back. */
  exchange?: { saleNumber: string; items: ReceiptLineSource[]; total: number; tenders: { type: string; amount: number }[] };
}

export interface VoidState {
  target: VoidTarget;
  lineItemId?: string;
  itemName?: string;
}

export interface HeldCart {
  cart: Cart;
  heldAt: string;
  label: string;
}

/** An approval a manager gave on this register, as the server will read it. */
interface ApprovalGrant {
  code: "discount_threshold" | "price_override" | "store_credit_threshold";
  /** Covers amounts up to this one. */
  amount: number;
  at: number;
  /** Taken with the connection down: it is saved with the queued sale. */
  offline: boolean;
}

/** Shown when an item is not found while the list is still on its way. */
export const ITEMS_LOADING = "Items are still loading. Try again in a moment.";

/** The server forgets an approval after ten minutes, so ask again a little sooner. */
const APPROVAL_LIFE_MS = 9 * 60 * 1000;
const NO_DISCOUNTS: ScheduledDiscount[] = [];

export function usePOSTerminal({
  products,
  variants,
  categories,
  inventory,
  catalogStatus,
  customers,
  bundles,
  transactionEvents,
  transactionTenders,
  employee,
  location,
  registerSession,
  activeShift,
  registerConfig,
  giftCards,
  promoCodes,
  scheduledDiscounts = NO_DISCOUNTS,
  timeZone = "UTC",
  storeName,
  receiptHeader,
  receiptFooter,
  customerDisplay,
}: POSTerminalProps) {
  const catalogComplete = catalogStatus?.complete ?? true;
  const catalogCheckedAt = catalogStatus?.checkedAt;
  // Stable device ID for distributed register locking.
  // Prefer the ID stored in the register session (set at login), otherwise
  // read from localStorage or generate a fresh one and persist it.
  const [_deviceId] = useState<string>(() => {
    if (registerSession.deviceId) return registerSession.deviceId;
    if (typeof window !== "undefined") {
      const stored = localStorage.getItem("pos_device_id");
      if (stored) return stored;
      const generated = crypto.randomUUID();
      localStorage.setItem("pos_device_id", generated);
      return generated;
    }
    return "";
  });

  const [cart, setCart] = useState<Cart>(() => {
    const c = createCart(registerSession.id, employee.id, location.id);
    return { ...c, taxRate: location.taxRate ?? 0 };
  });
  const [screen, setScreen] = useState<Screen>("selling");
  const [processing, setProcessing] = useState(false);
  const [receipt, setReceipt] = useState<ReceiptData | null>(null);
  // WEB-8 (t_ab10a320) G2: committed-sale void state.
  const pendingVoidReasonRef = useRef<string | null>(null);
  const [voiding, setVoiding] = useState(false);
  const [voidedNotice, setVoidedNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [autosaveStatus, setAutosaveStatus] = useState<"idle" | "saved" | "error">("idle");
  const [lastAutosavedAt, setLastAutosavedAt] = useState<string | null>(null);
  const [restorableDraft, setRestorableDraft] = useState<CartDraft | null>(null);
  const [cartDraftRestoreCheckComplete, setCartDraftRestoreCheckComplete] = useState(false);
  const suppressAutosaveRef = useRef(false);

  // Speak change due when receipt appears
  useEffect(() => {
    if (receipt && receipt.changeDue > 0) {
      const timer = setTimeout(() => speakChange(receipt.changeDue), 2500);
      return () => clearTimeout(timer);
    }
  }, [receipt]);

  // Approval state
  const [approvalRequest, setApprovalRequest] = useState<ApprovalRequest | null>(null);
  // WEB-6 (t_406ef922): WHY the pad was raised. The old behaviour switched to
  // the tender screen on ANY approval — correct for the cart-discount gate that
  // `handleCheckout` raises, wrong for a line discount / price override raised
  // while selling (the cashier is mid-cart, not tendering). Tracked in a ref so
  // the decision does not depend on a stale closure in handleApprovalResult.
  const approvalOriginRef = useRef<"checkout" | "inline" | "void" | null>(null);
  // What to do once the manager says yes: apply the discount, open payment, or
  // finish the sale. Dropped when they say no.
  const afterApprovalRef = useRef<(() => void) | null>(null);
  const grantsRef = useRef<ApprovalGrant[]>([]);

  // Audio: play approval-needed chime when approval is requested
  useEffect(() => {
    if (approvalRequest) playApprovalNeeded();
  }, [approvalRequest]);
  const [approvedExceptions, setApprovedExceptions] = useState<string[]>([]);
  useEffect(() => {
    if (approvedExceptions.length === 0) grantsRef.current = [];
  }, [approvedExceptions]);
  const pendingTendersRef = useRef<TenderEntry[] | null>(null);

  // WEB-6 (t_406ef922): the checkout idempotency key — minted ONCE per cart and
  // reused on every retry / double-tap / network replay. The value is a pure
  // function of (org, cart.id), so it is also stable across a page reload or a
  // draft restore (sessionStorage would not be); cart.id rotates only when the
  // cart is replaced, which is exactly when a new sale may commit.
  const checkoutKeyRef = useRef<{ cartId: string; key: string } | null>(null);
  const checkoutKeyFor = useCallback((target: Cart): string => {
    if (checkoutKeyRef.current && checkoutKeyRef.current.cartId === target.id) {
      return checkoutKeyRef.current.key;
    }
    const key = `web6:${employee.organizationId}:${target.id}`;
    checkoutKeyRef.current = { cartId: target.id, key };
    return key;
  }, [employee.organizationId]);

  // Void reason state
  const [voidState, setVoidState] = useState<VoidState | null>(null);
  // UX-1 P2.1 (t_34560e00): remove-then-undo. The undo entry is captured at
  // removal and lives by the undo.ts rules (replacement / payment / 6s idle).
  // undoRef is the synchronous mirror the mutators read inside setCart
  // updaters; the React state mirrors it post-commit for the strip render.
  const [undo, setUndo] = useState<UndoState>(initialUndoState);
  const undoRef = useRef<UndoState>(initialUndoState);
  const undoCommittedRef = useRef<UndoState>(undoRef.current);
  const commitUndo = useCallback((u: UndoState) => {
    undoRef.current = u;
    undoCommittedRef.current = u;
    setUndo(u);
  }, []);

  // Price override
  const [priceOverrideLineId, setPriceOverrideLineId] = useState<string | null>(null);

  // Line discount
  const [lineDiscountLineId, setLineDiscountLineId] = useState<string | null>(null);

  // Promo code
  const [showPromoModal, setShowPromoModal] = useState(false);
  // Customers added or changed at this register since the page loaded. They
  // stand in for the loaded copy until the page brings a newer one.
  const [changedCustomers, setChangedCustomers] = useState<Record<string, Customer>>({});
  const knownCustomers = useMemo(() => {
    const byId = new Map(customers.map((c) => [c.id, c]));
    for (const c of Object.values(changedCustomers)) {
      const loaded = byId.get(c.id);
      if (!loaded || Date.parse(c.updatedAt) >= Date.parse(loaded.updatedAt)) byId.set(c.id, c);
    }
    return [...byId.values()];
  }, [customers, changedCustomers]);
  const rememberCustomer = useCallback((customer: Customer) => {
    setChangedCustomers((prev) => ({ ...prev, [customer.id]: customer }));
  }, []);
  const [showCustomerSearch, setShowCustomerSearch] = useState(false);

  // Returns
  const [showReturnModal, setShowReturnModal] = useState(false);
  const [returnResult, setReturnResult] = useState<{ id: string; total: number; method: string } | null>(null);

  // Offline mode. WEB-9: the register opts out of the legacy reconnect
  // auto-sync — the outbox reconciler (outbox-reconciler.ts) owns replay for
  // keyed entries via the checkout action; dual-driving one queue from two
  // engines is how state lies.
  const { isOnline } = useOnlineStatus({ autoSync: false });

  // ── OFF-4 (t_c2f4fd33): read-model freshness + forced-resync gate ─────────
  // The capture time of the live snapshot, as written by the cache effect
  // below (and seeded from disk on mount so a remounted hook still knows how
  // old the projection is). The price-sensitive flows (price override, promo
  // apply) consult the gate on entry: stale + online => ONE background
  // revalidation attempt per cooldown, then proceed — the gate never blocks
  // (ADR-0002 §matrix: the server re-prices at replay).
  const router = useRouter();
  const capturedAtRef = useRef<string | null>(null);
  const lastResyncAtRef = useRef<number>(0);
  useEffect(() => {
    if (capturedAtRef.current) return;
    let cancelled = false;
    getCachedCatalog()
      .then((snap) => {
        if (!cancelled && snap) {
          capturedAtRef.current = snap.catalogStamp?.capturedAt ?? snap.cachedAt ?? null;
        }
      })
      .catch(() => { /* no snapshot yet — the cache effect will stamp one */ });
    return () => {
      cancelled = true;
    };
  }, []);
  const maybeAttemptPriceResync = useCallback(() => {
    const capturedAt = capturedAtRef.current;
    const { level } = classifyFreshness(capturedAt ? { capturedAt, sourceVersion: "" } : null, Date.now());
    const decision = gatePriceSensitiveResync({ level, isOnline });
    const now = Date.now();
    if (decision.attemptResync && now - lastResyncAtRef.current >= RESYNC_COOLDOWN_MS) {
      lastResyncAtRef.current = now;
      router.refresh();
    }
  }, [isOnline, router]);
  // WEB-9 degraded-mode gate (ADR-0002 rules 1+5, "loud degraded modes"): the
  // WEB-4 storage probe decides whether an offline sale may be QUEUED. No
  // durable queue => no offline promises: with a degraded store the offline
  // commit is refused with the probe's own reasons, never silently
  // downgraded to a hope-me-nonvolatile save.
  const storageProbe = useStorageProbeResult();
  const storageDegraded = storageProbe.state === "degraded";
  // ADR-0002: the queue refuses only on a broken IDB substrate; probe
  // advisories (persist grant, quota estimate) stay banner-only.
  const queueSubstrateOk = outboxSubstrateOk(storageProbe);

  const draftScope = useMemo(() => ({
    registerSessionId: registerSession.id,
    employeeId: employee.id,
    locationId: location.id,
    deviceId: _deviceId || "unknown-device",
  }), [registerSession.id, employee.id, location.id, _deviceId]);

  const draftKey = useMemo(() => buildCartDraftKey(draftScope), [draftScope]);

  // Scheduled discounts go on and off by themselves while the sale is being
  // rung up. The total stays put once payment has started.
  const productRefs = useMemo(() => {
    const categoryOf = new Map(products.map((p) => [p.id, p.categoryId]));
    return new Map(variants.map((v) => [v.id, { productId: v.productId, categoryId: categoryOf.get(v.productId) ?? "" }]));
  }, [products, variants]);
  const [clock, setClock] = useState(() => Date.now());
  useEffect(() => {
    if (scheduledDiscounts.length === 0) return;
    const timer = setInterval(() => setClock(Date.now()), 15_000);
    return () => clearInterval(timer);
  }, [scheduledDiscounts.length]);
  if (screen === "selling" && catalogComplete) {
    const priced = applyScheduledDiscounts(cart, scheduledDiscounts, (id) => productRefs.get(id), clock, timeZone);
    if (priced !== cart) setCart(priced);
  }

  const totals = useMemo(() => computeTotals(cart), [cart]);

  // The code on this sale: a whole-sale one, or the one behind a free item.
  const appliedPromo = useMemo((): { code: string; discountAmount: number; id: string } | null => {
    if (cart.promo) return { id: cart.promo.id, code: cart.promo.code, discountAmount: totals.promoDiscount ?? 0 };
    const line = cart.items.find((i) => i.promoCodeId);
    const promo = line && promoCodes.find((p) => p.id === line.promoCodeId);
    return promo ? { id: promo.id, code: promo.code, discountAmount: line.unitPrice } : null;
  }, [cart.promo, cart.items, promoCodes, totals.promoDiscount]);

  // Exchange
  const [showExchangeModal, setShowExchangeModal] = useState(false);
  const [exchangeCredit, setExchangeCredit] = useState<{ originalTxnId: string; creditAmount: number; reason: string } | null>(null);

  useEffect(() => {
    if (typeof window === "undefined" || !("indexedDB" in window)) return;
    let cancelled = false;
    setCartDraftRestoreCheckComplete(false);
    setRestorableDraft(null);
    getCartDraft(draftKey)
      .then((draft) => {
        if (cancelled) return;
        setRestorableDraft(isRestorableCartDraft(draft, Date.now(), draftScope) ? draft : null);
      })
      .catch(() => { /* draft restore is best-effort */ })
      .finally(() => {
        if (!cancelled) setCartDraftRestoreCheckComplete(true);
      });
    return () => { cancelled = true; };
  }, [draftKey, draftScope]);

  useEffect(() => {
    if (typeof window === "undefined" || !("indexedDB" in window)) return;
    if (!shouldAutosaveCartDraft({
      restoreCheckComplete: cartDraftRestoreCheckComplete,
      hasPendingRestorableDraft: !!restorableDraft,
      screen,
      hasReceipt: !!receipt,
    })) return;
    if (suppressAutosaveRef.current) {
      suppressAutosaveRef.current = false;
      return;
    }

    const timer = window.setTimeout(() => {
      if (cart.items.length === 0) {
        removeCartDraft(draftKey)
          .then(() => {
            setAutosaveStatus("idle");
            setLastAutosavedAt(null);
          })
          .catch(() => setAutosaveStatus("error"));
        return;
      }

      const savedAt = new Date().toISOString();
      saveCartDraft({
        key: draftKey,
        cart: { ...cart },
        approvedExceptions,
        appliedPromo,
        exchangeCredit,
        screen: screen === "tender" ? "tender" : "selling",
        savedAt,
        registerSessionId: registerSession.id,
        employeeId: employee.id,
        locationId: location.id,
        deviceId: _deviceId || "unknown-device",
      })
        .then(() => {
          setAutosaveStatus("saved");
          setLastAutosavedAt(savedAt);
        })
        .catch(() => setAutosaveStatus("error"));
    }, 500);

    return () => window.clearTimeout(timer);
  }, [cart, approvedExceptions, appliedPromo, exchangeCredit, screen, receipt, restorableDraft, cartDraftRestoreCheckComplete, draftKey, registerSession.id, employee.id, location.id, _deviceId]);

  const clearCurrentDraft = useCallback(() => {
    removeCartDraft(draftKey).catch(() => { /* best-effort cleanup */ });
    setRestorableDraft(null);
    setLastAutosavedAt(null);
    setAutosaveStatus("idle");
  }, [draftKey]);

  const handleRestoreDraft = useCallback(() => {
    if (!isRestorableCartDraft(restorableDraft, Date.now(), draftScope)) {
      setRestorableDraft(null);
      return;
    }
    const draftCart = restorableDraft.cart as Cart;
    suppressAutosaveRef.current = true;
    setCart(draftCart);
    // The draft can be hours old, and an approval lasts minutes.
    setApprovedExceptions([]);
    setExchangeCredit(restorableDraft.exchangeCredit ?? null);
    setScreen("selling");
    setReceipt(null);
    setError(null);
    setRestorableDraft(null);
    setAutosaveStatus("saved");
    setLastAutosavedAt(restorableDraft.savedAt);
  }, [restorableDraft, draftScope]);

  const handleDiscardDraft = useCallback(() => {
    clearCurrentDraft();
  }, [clearCurrentDraft]);

  // Layaway
  const [showLayawayModal, setShowLayawayModal] = useState(false);
  const [layawayResult, setLayawayResult] = useState<{ id: string; deposit: number; balance: number } | null>(null);

  // Hold / recall
  const [parkedSales, setParkedSales] = useState<ParkedSale[]>([]);
  /** What changed in a parked sale while it waited, for the cashier to read. */
  const [parkedNews, setParkedNews] = useState<{ cartId: string; changes: string[] } | null>(null);
  const [showHeldCarts, setShowHeldCarts] = useState(false);

  // Keyboard shortcuts
  const [showShortcuts, setShowShortcuts] = useState(false);
  const [showMoreActions, setShowMoreActions] = useState(false);

  const itemCount = variants.length;
  // Save customers and the display text for offline use, and when prices and
  // stock were last confirmed. The items themselves are saved by catalog-sync.
  useEffect(() => {
    if (typeof window === "undefined" || !("indexedDB" in window) || !catalogComplete) return;
    const handle = setTimeout(() => {
      // OFF-4: every section is stamped at capture — capturedAt (when) +
      // sourceVersion (which server snapshot: entity count + newest
      // updatedAt; content hash for the config section). The session-open
      // probe and the staleness banner read these; nothing recomputes them.
      const capturedAt = new Date().toISOString();
      const itemsAt = catalogCheckedAt ? new Date(catalogCheckedAt).toISOString() : capturedAt;
      capturedAtRef.current = itemsAt;
      cacheCatalog({
        categories: categories as unknown[],
        customers: customers as unknown[],
        customerDisplay: customerDisplay ?? null,
        cachedAt: itemsAt,
        catalogStamp: { capturedAt: itemsAt, sourceVersion: `v1;n=${itemCount};max=${itemsAt}` },
        customerStamp: { capturedAt, sourceVersion: sourceVersionFor(customers as { updatedAt?: string }[]) },
        ...(customerDisplay
          ? { customerDisplayStamp: { capturedAt, sourceVersion: sourceVersionOfJson(customerDisplay) } }
          : {}),
      }).catch(() => { /* indexedDB not available */ });
    }, 2000);
    return () => clearTimeout(handle);
  }, [itemCount, catalogComplete, catalogCheckedAt, categories, customers, customerDisplay]);

  // Keep the customer-facing display on the same step as the register. It gets
  // the full cart and works out the totals itself instead of trusting scalars.
  useEffect(() => {
    // The checkout sends the thank-you itself, then empties the cart. Following
    // that empty cart here would wipe the thank-you off the display.
    if (screen === "receipt") return;
    if (cart.items.length > 0) {
      broadcastCustomerDisplay({
        type: screen === "tender" ? "payment_started" : "cart_update",
        cart,
        appliedPromo: appliedPromo?.code ?? null,
        exchangeCredit: exchangeCredit?.creditAmount ?? null,
      });
    } else {
      broadcastCustomerDisplay({ type: "cart_clear" });
    }
  }, [cart, appliedPromo, exchangeCredit, screen]);

  // Leaving the sell screen (a cashier switch, signing out) must not leave a
  // sale up for the next customer. No practice mark: this also runs on the way
  // out of practice, where the mark would stay behind on the real store.
  useEffect(() => () => broadcastCustomerDisplay({ type: "cart_clear" }, false), []);

  const freshCart = useCallback((): Cart => {
    const c = createCart(registerSession.id, employee.id, location.id);
    return { ...c, taxRate: location.taxRate ?? 0 };
  }, [registerSession.id, employee.id, location.id, location.taxRate]);

  // R33-H2: reset cart + approval + receipt state whenever the
  // employee prop changes. Quick-switch (PIN-swap at the register)
  // fires `revalidatePath('/register')` which re-renders the
  // server component with the NEW employee — but client-side
  // `useState` survives that re-render, so Alice's live cart +
  // approved exceptions + receipt stay on screen for Bob. Bob
  // could then confirm tender on a cart Alice built, inheriting
  // discounts she approved. Explicit reset on employee change
  // makes quick-switch feel like a fresh login.
  useEffect(() => {
    if (cart.employeeId && cart.employeeId !== employee.id) {
      setCart(freshCart());
      setApprovedExceptions([]);
      setReceipt(null);
      setError(null);
      setScreen("selling");
    }
    // Intentionally scoped to employee.id change: we don't want to
    // reset on unrelated location.taxRate or registerSession.id
    // changes. `cart.employeeId` is read to compare but we don't
    // want to trigger on every cart mutation.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [employee.id]);

  const logEvent = useCallback((eventType: TransactionEventType, referenceId: string, payload: Record<string, string>) => {
    // Cart updaters call this while React is drawing. A server call started there
    // holds up everything typed until it answers, so a scan made meanwhile lost
    // digits. It starts once the drawing is done.
    setTimeout(() => void logTransactionEvent({
      organizationId: employee.organizationId,
      locationId: location.id,
      employeeId: employee.id,
      registerSessionId: registerSession.id,
      referenceId,
      eventType,
      payload,
    }).catch(() => { /* fire-and-forget for non-critical events */ }), 0);
  }, [employee.organizationId, employee.id, location.id, registerSession.id]);

  // Build product grid items
  // Pre-build lookup maps once; then gridItems is O(P) instead of O(P * V * I).
  const variantsByProductId = useMemo(() => {
    const m = new Map<string, ProductVariant[]>();
    for (const v of variants) {
      if (!v.isActive) continue;
      const arr = m.get(v.productId);
      if (arr) arr.push(v);
      else m.set(v.productId, [v]);
    }
    return m;
  }, [variants]);

  const inventoryByVariantId = useMemo(() => {
    const m = new Map<string, InventoryLevel[]>();
    for (const inv of inventory) {
      if (inv.locationId !== location.id) continue;
      const arr = m.get(inv.productVariantId);
      if (arr) arr.push(inv);
      else m.set(inv.productVariantId, [inv]);
    }
    return m;
  }, [inventory, location.id]);

  const categoriesById = useMemo(() => {
    const m = new Map<string, Category>();
    for (const c of categories) m.set(c.id, c);
    return m;
  }, [categories]);

  const gridItems: ProductGridItem[] = useMemo(() => {
    const out: ProductGridItem[] = [];
    for (const product of products) {
      if (!product.isActive) continue;
      const productVariants = variantsByProductId.get(product.id) ?? [];
      if (productVariants.length === 0) continue;
      const productInventory: InventoryLevel[] = [];
      for (const v of productVariants) {
        const invs = inventoryByVariantId.get(v.id);
        if (invs) productInventory.push(...invs);
      }
      out.push({
        product,
        variants: productVariants,
        inventory: productInventory,
        category: categoriesById.get(product.categoryId),
      });
    }
    return out;
  }, [products, variantsByProductId, inventoryByVariantId, categoriesById]);

  // ─── Handlers ────────────────────────────────────────

  const handleAddItem = useCallback((variant: ProductVariant, product: Product) => {
    setError(null);
    setVoidedNotice(null);
    setCart((prev) => {
      const next = addItem(prev, {
        productVariantId: variant.id,
        productName: product.name,
        variantName: variant.name,
        sku: variant.sku,
        unitPrice: variant.price,
        quantity: 1,
        modifierIds: [],
        modifierTotal: 0,
      });
      logEvent("item_added", prev.id, { variant_id: variant.id, product_name: product.name, price: variant.price.toFixed(2) });
      return next;
    });
  }, [logEvent]);

  const handleAddBundle = useCallback((bundle: ProductBundle) => {
    setError(null);
    setCart((prev) => {
      const next = addBundle(prev, bundle);
      logEvent("item_added", prev.id, {
        bundle_id: bundle.id,
        bundle_name: bundle.name,
        price: bundle.bundlePrice.toFixed(2),
      });
      return next;
    });
  }, [logEvent]);

  // ── Barcode scanner listener ────────────────────────────────────────
  // USB barcode scanners type characters rapidly then press Enter.
  // We detect sequences typed faster than 80ms/char and ending with Enter.
  useEffect(() => {
    if (screen !== "selling") return;
    let buffer = "";
    let lastKeyTime = 0;
    const CHAR_THRESHOLD_MS = 80;

    const handleKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;

      const now = Date.now();
      if (now - lastKeyTime > CHAR_THRESHOLD_MS && buffer.length > 0) buffer = "";
      lastKeyTime = now;

      if (e.key === "Enter" && buffer.length >= 3) {
        e.preventDefault();
        const scanned = buffer.trim();
        buffer = "";
        const scannedLower = scanned.toLowerCase();
        const scannedKey = barcodeKey(scanned);
        const matchedVariant = variants.find(
          (v) => (v.barcode && barcodeKey(v.barcode) === scannedKey) || v.sku.toLowerCase() === scannedLower,
        );
        if (matchedVariant) {
          const matchedProduct = products.find((p) => p.id === matchedVariant.productId);
          if (matchedProduct) handleAddItem(matchedVariant, matchedProduct);
        } else {
          setError(catalogComplete ? `No product found for barcode/SKU: ${scanned}` : ITEMS_LOADING);
        }
      } else if (e.key.length === 1) {
        buffer += e.key;
      }
    };

    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [screen, variants, products, handleAddItem, catalogComplete]);

  const handleUpdateQuantity = useCallback((lineItemId: string, qty: number) => {
    setCart((prev) => {
      const next = updateQuantity(prev, lineItemId, qty);
      logEvent("quantity_changed", prev.id, { line_item_id: lineItemId, new_quantity: String(qty) });
      return next;
    });
  }, [logEvent]);

  const handleRemoveItem = useCallback((lineItemId: string) => {
    // Find item name for reason modal
    const item = cart.items.find((i) => i.id === lineItemId);
    setVoidState({ target: "item", lineItemId, itemName: item ? `${item.productName} (${item.variantName})` : undefined });
  }, [cart.items]);

  const handleRemoveItemConfirmed = useCallback((lineItemId: string, reasonCode: string, note: string) => {
    setCart((prev) => {
      const next = removeItem(prev, lineItemId);
      logEvent("item_removed", prev.id, { line_item_id: lineItemId, reason_code: reasonCode, note });
      return next;
    });
    setVoidState(null);
  }, [logEvent]);

  // ─── UX-1 P2.1: remove-then-undo (sell screen path) ────────────────────
  // Direct removal: no confirm modal, the undo strip arms instead. The
  // captured line is EXACT (id/qty/modifiers/discount) and is restored at
  // its original index by applyUndo.
  const handleRemoveItemDirect = useCallback((lineItemId: string) => {
    setCart((prev) => {
      const res = removeLineWithUndo(prev, undoRef.current, lineItemId, Date.now());
      if (!res.removed) return prev;
      logEvent("item_removed", prev.id, { line_item_id: lineItemId, reason_code: "remove", note: "undoable" });
      undoRef.current = res.undo; // synchronous mirror for chained updaters
      return res.cart;
    });
    // The undo state itself is published by the layout effect below — it is
    // NOT safe to touch React state from in here, and the updater may run
    // lazily (queued behind other setCart updates), so any "read the result
    // right after dispatch" scheme silently drops the strip. Learned via
    // e2e leg 12: strip appeared once, then never again once the updater
    // stopped running eagerly.
  }, [logEvent]);

  // Publish undoRef -> React state whenever a mutator moved it inside a
  // setCart updater. Dep-free by design (must run after EVERY commit that
  // may have moved the ref); the identity check makes it a no-op when
  // nothing changed, so no update chain is possible.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    if (undoRef.current !== undoCommittedRef.current) {
      undoCommittedRef.current = undoRef.current;
      setUndo(undoRef.current);
    }
  });

  const handleUndoLastRemove = useCallback(() => {
    const entry = liveUndo(undoRef.current, Date.now());
    if (!entry) return;
    setCart((prev) => {
      const res = applyUndo(prev, { entry }, Date.now());
      undoRef.current = res.undo;
      return res.cart;
    });
    logEvent("item_added", entry.line.productVariantId, {
      variant_id: entry.line.productVariantId,
      product_name: entry.line.productName,
      price: entry.line.unitPrice.toFixed(2),
      note: "undo-remove",
    });
    commitUndo({ entry: null });
  }, [logEvent, commitUndo]);

  const handleSetDiscount = useCallback((amount: number) => {
    setCart((prev) => {
      const next = setDiscount(prev, amount);
      logEvent("discount_applied", prev.id, { discount_amount: amount.toFixed(2), discount_mode: prev.discountMode });
      return next;
    });
  }, [logEvent]);

  const handleSetDiscountMode = useCallback((mode: DiscountMode) => {
    setCart((prev) => setDiscountMode(prev, mode));
  }, []);

  // ─── Manager approvals ──────────────────────────────

  /**
   * True when a manager already approved this much. Otherwise asks for a PIN,
   * runs `onApproved` after a yes, and returns false.
   *
   * Online and offline approvals don't stand in for each other: one is on the
   * server now, the other travels with the queued sale.
   */
  const ensureApproval = useCallback((
    code: ApprovalGrant["code"],
    amount: number,
    threshold: number,
    details: string,
    onApproved: () => void,
  ): boolean => {
    const now = Date.now();
    const covered = grantsRef.current.some(
      (g) => g.code === code && g.offline === !isOnline && amount <= g.amount + 0.005 && (g.offline || now - g.at < APPROVAL_LIFE_MS),
    );
    if (covered) return true;
    approvalOriginRef.current = "inline";
    afterApprovalRef.current = onApproved;
    setApprovalRequest({
      actionType: code,
      triggerAmount: amount,
      thresholdAmount: threshold,
      cashierEmployeeId: employee.id,
      locationId: location.id,
      organizationId: employee.organizationId,
      details,
    });
    return false;
  }, [employee.id, employee.organizationId, location.id, isOnline]);

  // `>=` matches the server's gate (R38-A-F7): a discount exactly at the limit
  // has to ask here, or checkout refuses a sale that looked fine.
  const ensureDiscountApproval = useCallback((amount: number, details: string, onApproved: () => void) => {
    const limit = registerConfig.approvalThresholds.discountOver;
    return amount < limit || ensureApproval("discount_threshold", amount, limit, details, onApproved);
  }, [registerConfig.approvalThresholds.discountOver, ensureApproval]);

  // Every changed price needs a manager, however small the change.
  const ensurePriceApproval = useCallback((amount: number, details: string, onApproved: () => void) => {
    return amount <= 0 || ensureApproval("price_override", amount, 0, details, onApproved);
  }, [ensureApproval]);

  /** Both of the above, for the sale as it stands. */
  const ensureSaleApproved = useCallback((onApproved: () => void): boolean => {
    return ensureDiscountApproval(manualDiscountTotal(cart), "Discounts on this sale", onApproved)
      && ensurePriceApproval(priceOverrideImpact(cart), "Changed prices on this sale", onApproved);
  }, [cart, ensureDiscountApproval, ensurePriceApproval]);

  // ─── Line Discount ──────────────────────────────────

  const handleLineDiscountRequest = useCallback((lineItemId: string) => {
    setLineDiscountLineId(lineItemId);
  }, []);

  const handleLineDiscountConfirm = useCallback((lineItemId: string, discount: LineDiscount) => {
    const item = cart.items.find((i) => i.id === lineItemId);
    if (!item) return;

    // A manager approves the discount on the whole sale, so the check, here and
    // at checkout, adds this line to every other discount given by hand.
    const total = manualDiscountTotal(setLineDiscount(cart, lineItemId, discount));
    const label = discount.mode === "percent" ? `${discount.value}%` : formatCurrency(discount.value);
    if (!ensureDiscountApproval(total, `Discount on ${item.productName}: ${label}`, () => handleLineDiscountConfirm(lineItemId, discount))) return;

    setCart((prev) => {
      const next = setLineDiscount(prev, lineItemId, discount);
      logEvent("discount_applied", prev.id, {
        line_item_id: lineItemId,
        discount_mode: discount.mode,
        discount_value: String(discount.value),
        discount_reason: discount.reason ?? "",
      });
      return next;
    });
    setLineDiscountLineId(null);
  }, [cart, ensureDiscountApproval, logEvent]);

  const handleLineDiscountClear = useCallback((lineItemId: string) => {
    setCart((prev) => setLineDiscount(prev, lineItemId, undefined));
    setLineDiscountLineId(null);
  }, []);

  // ─── Promo Code ────────────────────────────────────

  /** Put a code on the sale. Returns why it can't be used, or null when it is on. */
  const handlePromoApply = useCallback((promo: PromoCode): string | null => {
    // OFF-4: price-sensitive entry — stale projection + online => one
    // background revalidation attempt; NEVER a block (gate is proceed-always).
    maybeAttemptPriceResync();
    if (appliedPromo) return "Only one code can be used on a sale. Remove the other one first.";
    const row = promoRowFrom(promo);
    // How often a limited code was used is only known by the server.
    if (!isOnline && (isLimitedPromo(row.max_redemptions) || row.max_redemptions_per_customer)) {
      return OFFLINE_BLOCK_REASONS.limitedPromo;
    }
    const refusal = promoRefusal(row, {
      itemsTotal: totals.subtotal + totals.modifiersTotal,
      at: Date.now(),
      hasCustomer: !!cart.customerId,
    });
    if (refusal) return refusal;

    // A free-item code adds that item at $0. Every other code takes money off
    // the whole sale.
    if (promo.type === "free_item") {
      if (!catalogComplete) return ITEMS_LOADING;
      const variant = variants.find((v) => v.id === promo.freeVariantId);
      const product = variant ? products.find((p) => p.id === variant.productId) : undefined;
      if (!variant || !product) return "This code gives a free item that is no longer sold.";
      setCart((prev) => addFreeItem(prev, {
        id: variant.id,
        name: variant.name,
        sku: variant.sku,
        price: variant.price,
        productName: product.name,
      }, promo.id));
      logEvent("discount_applied", cart.id, {
        promo_code: promo.code,
        promo_type: promo.type,
        free_variant_id: variant.id,
        free_variant_price: variant.price.toFixed(2),
      });
    } else {
      const terms = cartPromoFromRow(row);
      if (!terms) return "This code can't be used at the register.";
      const next: Cart = { ...cart, promo: terms, updatedAt: new Date().toISOString() };
      setCart((prev) => ({ ...prev, promo: terms, updatedAt: next.updatedAt }));
      logEvent("discount_applied", cart.id, {
        promo_code: promo.code,
        promo_type: promo.type,
        discount_amount: (computeTotals(next).promoDiscount ?? 0).toFixed(2),
      });
    }
    setShowPromoModal(false);
    return null;
  }, [cart, totals, appliedPromo, isOnline, catalogComplete, logEvent, variants, products, maybeAttemptPriceResync]);

  const handlePromoClear = useCallback(() => {
    setCart((prev) => ({
      ...prev,
      promo: undefined,
      items: prev.items.filter((i) => !i.promoCodeId),
      updatedAt: new Date().toISOString(),
    }));
  }, []);

  /** Take an amount or a percentage off the whole sale. Zero removes it. */
  const handleSaleDiscount = useCallback((mode: DiscountMode, value: number, reason?: string) => {
    const next: Cart = {
      ...cart,
      discountMode: mode,
      discountAmount: Math.max(0, value),
      discountReason: value > 0 ? reason : undefined,
      updatedAt: new Date().toISOString(),
    };
    const label = mode === "percent" ? `${value}%` : formatCurrency(value);
    if (value > 0 && !ensureDiscountApproval(manualDiscountTotal(next), `${label} off the whole sale`, () => handleSaleDiscount(mode, value, reason))) return;
    setCart(next);
    logEvent("discount_applied", cart.id, {
      discount_mode: mode,
      discount_amount: value.toFixed(2),
      discount_reason: reason ?? "",
    });
  }, [cart, ensureDiscountApproval, logEvent]);

  // ─── Price Override ──────────────────────────────────

  const handlePriceOverrideRequest = useCallback((lineItemId: string) => {
    // OFF-4: price-sensitive entry — same proceed-always resync gate.
    maybeAttemptPriceResync();
    setPriceOverrideLineId(lineItemId);
  }, [maybeAttemptPriceResync]);

  const handlePriceOverrideConfirm = useCallback((lineItemId: string, newPrice: number, reason?: string) => {
    const item = cart.items.find((i) => i.id === lineItemId);
    if (!item) return;
    const next = setPriceOverride(cart, lineItemId, newPrice === item.unitPrice ? undefined : newPrice, reason);
    const why = `${item.productName} (${item.variantName}): ${formatCurrency(item.unitPrice)} to ${formatCurrency(newPrice)}${reason ? `, ${reason}` : ""}`;
    if (!ensurePriceApproval(priceOverrideImpact(next), why, () => handlePriceOverrideConfirm(lineItemId, newPrice, reason))) return;
    setCart(next);
    logEvent("item_added", cart.id, {
      line_item_id: lineItemId,
      price_override: newPrice.toFixed(2),
      original_price: item.unitPrice.toFixed(2),
      price_override_reason: reason ?? "",
    });
    setPriceOverrideLineId(null);
  }, [cart, ensurePriceApproval, logEvent]);

  const handlePriceOverrideClear = useCallback((lineItemId: string) => {
    setCart((prev) => setPriceOverride(prev, lineItemId, undefined));
    setPriceOverrideLineId(null);
  }, []);

  const handleVoidCart = useCallback(() => {
    if (cart.items.length === 0) {
      setCart(freshCart());
      return;
    }
    setVoidState({ target: "cart" });
  }, [cart.items.length, freshCart]);

  const handleVoidCartConfirmed = useCallback((reasonCode: string, note: string) => {
    commitUndo(clearUndo());
    setCart((prev) => {
      voidCart(prev);
      logEvent("cart_voided", prev.id, { reason_code: reasonCode, note, item_count: String(prev.items.length) });
      return freshCart();
    });
    setScreen("selling");
    setError(null);
    setVoidState(null);
    setApprovedExceptions([]);
    clearCurrentDraft();
    playVoid();
  }, [freshCart, logEvent, clearCurrentDraft, commitUndo]);

  // ─── Hold / Recall ──────────────────────────────────

  const reloadParkedSales = useCallback(async () => {
    try {
      const { parked, expiredKeys } = sortParkedSales(await getAllCartDrafts(), employee.organizationId, location.id, Date.now());
      setParkedSales(parked);
      for (const key of expiredKeys) void removeCartDraft(key).catch(() => undefined);
    } catch {
      // No browser storage: parking says so when it is tried.
    }
  }, [employee.organizationId, location.id]);
  useEffect(() => {
    void reloadParkedSales();
  }, [reloadParkedSales]);

  const saveParked = useCallback((target: Cart) => saveCartDraft({
    key: parkedSaleKey(employee.organizationId, location.id, target.id),
    cart: { ...target },
    approvedExceptions: [],
    screen: "selling",
    savedAt: new Date().toISOString(),
    registerSessionId: registerSession.id,
    employeeId: employee.id,
    locationId: location.id,
    deviceId: _deviceId || "unknown-device",
  }), [employee.organizationId, employee.id, location.id, registerSession.id, _deviceId]);

  /** Set this sale aside and start a new one. The sale stays open if it can't be saved. */
  const handleHoldCart = useCallback(async (): Promise<boolean> => {
    if (cart.items.length === 0) return false;
    try {
      await saveParked(cart);
    } catch {
      setError("This sale could not be parked, so it is still open. Check that the browser allows storage.");
      return false;
    }
    logEvent("cart_held", cart.id, { item_count: String(cart.items.length) });
    commitUndo(clearUndo());
    setCart(freshCart());
    setApprovedExceptions([]);
    clearCurrentDraft();
    setError(null);
    await reloadParkedSales();
    return true;
  }, [cart, saveParked, freshCart, logEvent, clearCurrentDraft, commitUndo, reloadParkedSales]);

  /** Open a parked sale. One already on the screen is parked first. */
  const handleRetrieveParked = useCallback(async (key: string): Promise<boolean> => {
    // An item that has not loaded yet would be dropped as "no longer sold".
    if (!catalogComplete) {
      setError(ITEMS_LOADING);
      return false;
    }
    if (cart.items.length > 0 && !(await handleHoldCart())) return false;
    let draft: CartDraft | null = null;
    try {
      draft = await takeCartDraft(key);
    } catch {
      draft = null;
    }
    await reloadParkedSales();
    if (!draft) {
      setError("That sale is no longer parked here. It may be open in another window.");
      return false;
    }
    const refreshed = refreshParkedCart(draft.cart as Cart, {
      variants, products, bundles, promoCodes,
      registerSessionId: registerSession.id,
      employeeId: employee.id,
      taxRate: location.taxRate ?? 0,
      now: Date.now(),
    });
    setCart(refreshed.cart);
    setApprovedExceptions([]);
    setParkedNews({ cartId: refreshed.cart.id, changes: refreshed.changes });
    setShowHeldCarts(false);
    logEvent("cart_recalled", refreshed.cart.id, { item_count: String(refreshed.cart.items.length) });
    return true;
  }, [catalogComplete, cart.items.length, handleHoldCart, reloadParkedSales, variants, products, bundles, promoCodes, registerSession.id, employee.id, location.taxRate, logEvent]);

  const handleDiscardParked = useCallback(async (key: string) => {
    try {
      await removeCartDraft(key);
      logEvent("cart_voided", key.split(":").pop() ?? key, { reason_code: "parked_sale_deleted" });
    } catch {
      setError("That parked sale could not be deleted. Try again.");
    }
    await reloadParkedSales();
  }, [reloadParkedSales, logEvent]);

  const heldCarts = useMemo<HeldCart[]>(
    () => parkedSales.map((p) => ({
      cart: p.cart,
      heldAt: p.parkedAt,
      label: p.cart.customerName ?? `${p.cart.items.length} items · ${formatCurrency(computeTotals(p.cart).grandTotal)}`,
    })),
    [parkedSales],
  );
  const handleRecallCart = useCallback((index: number) => {
    const parked = parkedSales[index];
    if (parked) void handleRetrieveParked(parked.key);
  }, [parkedSales, handleRetrieveParked]);

  // ─── Customer ──────────────────────────────────────

  const handleAttachCustomer = useCallback((customer: Customer) => {
    setError(null);
    setCart((prev) => ({
      ...prev,
      customerId: customer.id,
      customerName: `${customer.firstName} ${customer.lastName}`,
      taxRate: customer.taxExempt ? 0 : location.taxRate ?? 0,
    }));
    setShowCustomerSearch(false);
  }, [location.taxRate]);

  const handleClearCustomer = useCallback(() => {
    setCart((prev) => ({ ...prev, customerId: undefined, customerName: undefined, taxRate: location.taxRate ?? 0 }));
    setShowCustomerSearch(false);
  }, [location.taxRate]);

  // Keeps the tax on screen right when the attached customer's exemption
  // changes, or when a saved sale comes back. The server decides again at
  // checkout. A customer this register doesn't know is left alone.
  const attachedCustomer = useMemo(
    () => knownCustomers.find((c) => c.id === cart.customerId) ?? null,
    [knownCustomers, cart.customerId],
  );
  if (attachedCustomer) {
    const taxRate = attachedCustomer.taxExempt ? 0 : location.taxRate ?? 0;
    if (cart.taxRate !== taxRate) setCart({ ...cart, taxRate });
  }

  // ─── Returns ──────────────────────────────────────────

  const handleReturnConfirm = useCallback(async (
    transactionId: string,
    items: {
      productVariantId: string; productName: string; variantName: string;
      sku: string; unitPrice: number; returnQuantity: number;
      bundleId?: string;
      bundleComponents?: { productVariantId: string; quantity: number }[];
      promoCodeId?: string;
    }[],
    refundMethod: "cash" | "card" | "store_credit",
    reason: string,
    note: string,
  ) => {
    setProcessing(true);
    setError(null);
    try {
      const result = await processReturnAction({
        originalTransactionId: transactionId,
        items: items.map((i) => ({
          productVariantId: i.productVariantId,
          productName: i.productName,
          variantName: i.variantName,
          sku: i.sku,
          unitPrice: i.unitPrice,
          quantity: i.returnQuantity,
          ...(i.bundleId ? { bundleId: i.bundleId } : {}),
          ...(i.bundleComponents ? { bundleComponents: i.bundleComponents } : {}),
          ...(i.promoCodeId ? { promoCodeId: i.promoCodeId } : {}),
        })),
        refundMethod,
        reason,
        note,
      });
      setReturnResult({ id: result.returnTransactionId, total: result.refundTotal, method: result.refundMethod });
      setShowReturnModal(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Return failed");
    } finally {
      setProcessing(false);
    }
  }, []);

  // ─── Exchange ────────────────────────────────────────

  const handleExchangeConfirm = useCallback(async (
    originalTransactionId: string,
    _returnItems: {
      productVariantId: string; productName: string; variantName: string;
      sku: string; unitPrice: number; returnQuantity: number;
      bundleId?: string;
      bundleComponents?: { productVariantId: string; quantity: number }[];
      promoCodeId?: string;
    }[],
    returnTotal: number,
    reason: string,
    note: string,
  ) => {
    setProcessing(true);
    setError(null);
    try {
      // Process the return first (refund as store credit internally).
      // Pass bundle/promo fields through so the server's line-match
      // logic can identify them correctly in the original transaction.
      await processReturnAction({
        originalTransactionId,
        items: _returnItems.map((i) => ({
          productVariantId: i.productVariantId,
          productName: i.productName,
          variantName: i.variantName,
          sku: i.sku,
          unitPrice: i.unitPrice,
          quantity: i.returnQuantity,
          ...(i.bundleId ? { bundleId: i.bundleId } : {}),
          ...(i.bundleComponents ? { bundleComponents: i.bundleComponents } : {}),
          ...(i.promoCodeId ? { promoCodeId: i.promoCodeId } : {}),
        })),
        refundMethod: "store_credit",
        reason,
        note: `Exchange: ${note}`.trim(),
      });

      // Apply the return credit as a fixed cart discount on a fresh cart
      const fresh = freshCart();
      setCart({ ...fresh, discountAmount: returnTotal, discountMode: "fixed" });
      setExchangeCredit({ originalTxnId: originalTransactionId, creditAmount: returnTotal, reason });
      setShowExchangeModal(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Exchange return failed");
    } finally {
      setProcessing(false);
    }
  }, [freshCart]);

  // ─── Layaway ───────────────────────────────────────

  /** Turn this sale into a layaway and take its first payment. Returns the refusal, or null. */
  const startLayaway = useCallback(async (input: {
    deposit: number;
    tenderType: RegisterPaymentTender;
    cardReference?: string;
    dueDate?: string;
    notes?: string;
    itemsInHand?: boolean;
  }): Promise<string | null> => {
    setProcessing(true);
    setError(null);
    try {
      const result = await startLayawayAction({ cart, ...input });
      if (!result.ok) return result.error;
      setLayawayResult({ id: result.layawayId, deposit: result.paid, balance: result.balanceDue });
      setCart(freshCart());
      setApprovedExceptions([]);
      clearCurrentDraft();
      return null;
    } catch {
      return "The connection dropped. Try again: the payment is only taken once.";
    } finally {
      setProcessing(false);
    }
  }, [cart, freshCart, clearCurrentDraft]);

  const handleLayawayConfirm = useCallback(async (deposit: number, dueDate: string | undefined, notes: string | undefined) => {
    const refusal = await startLayaway({ deposit, tenderType: "cash", dueDate, notes });
    if (refusal) setError(refusal);
    else setShowLayawayModal(false);
  }, [startLayaway]);

  // ─── Checkout ───────────────────────────────────────

  const handleCheckout = useCallback(() => {
    // UX-1 P2.1: payment owns the screen — the undo strip dies here.
    commitUndo(clearUndo());
    // A code can stop fitting after it went on, such as when an item is removed.
    const promo = appliedPromo && promoCodes.find((p) => p.id === appliedPromo.id);
    const refusal = promo && promoRefusal(promoRowFrom(promo), {
      itemsTotal: totals.subtotal + totals.modifiersTotal,
      at: Date.now(),
      hasCustomer: !!cart.customerId,
    });
    if (refusal) {
      setError(refusal);
      return;
    }
    if (!ensureSaleApproved(() => handleCheckout())) return;
    logEvent("payment_started", cart.id, { grand_total: totals.grandTotal.toFixed(2) });
    setScreen("tender");
    setError(null);
  }, [cart, totals, promoCodes, ensureSaleApproved, logEvent, commitUndo, appliedPromo]);

  // WEB-8 G2: the void commit — approval pad path resumes here with the
  // exception id; the manager/owner path calls it directly. The store
  // enforces once-per-sale regardless (transaction_voids UNIQUE).
  const commitVoidSale = useCallback(async (reason: string, approvalExceptionId: string | null) => {
    if (!receipt) return;
    setVoiding(true);
    setError(null);
    try {
      const res = await voidCommittedSaleAction({
        transactionId: receipt.transactionId,
        reason,
        intentId: `void:${receipt.transactionId}`,
        approvalExceptionId,
      });
      if (res.ok) {
        playVoid();
        setVoidedNotice(
          res.cardRefundPending
            ? "Sale voided. Refund the card on the card terminal."
            : "Sale voided. Stock and balances are back as they were.",
        );
        setReceipt(null);
        setScreen("selling");
      } else {
        setError(res.error);
      }
    } catch {
      setError("Void failed — nothing changed. Retry.");
    } finally {
      setVoiding(false);
    }
  }, [receipt]);

  const startVoidSale = useCallback((reason: string) => {
    if (!receipt || voiding) return;
    // WEB-9 degraded-mode matrix: committed-sale void is ONLINE-ONLY (the
    // store validates it server-side, ADR-0001 §5). Offline, refuse loudly
    // instead of letting the action fail mid-network.
    if (!isOnline) {
      setError("Voids are online-only — the store validates them server-side. Reconnect to void this sale.");
      return;
    }
    // §5.1 matrix: below the void threshold a cashier may void without a
    // manager; at or above it the approval pad raises. The server re-derives
    // the same threshold + reads the books' grand_total — this is UX only.
    const voidThreshold = registerConfig.approvalThresholds?.transactionVoidOver ?? 50;
    const needsApproval =
      !hasPermission(employee.roleKey, "approval.void_transaction") &&
      receipt.totals.grandTotal >= voidThreshold;
    if (!needsApproval) {
      void commitVoidSale(reason, null);
      return;
    }
    pendingVoidReasonRef.current = reason;
    approvalOriginRef.current = "void";
    setApprovalRequest({
      actionType: "transaction_void",
      triggerAmount: receipt.totals.grandTotal,
      thresholdAmount: voidThreshold,
      cashierEmployeeId: employee.id,
      locationId: location.id,
      organizationId: employee.organizationId,
      details: `Void sale ${receipt.transactionId.slice(0, 8)}`,
    });
    playApprovalNeeded();
  }, [receipt, voiding, commitVoidSale, employee, location, registerConfig, isOnline]);

  const handleApprovalResult = useCallback((result: ApprovalResult) => {
    const origin = approvalOriginRef.current;
    const resume = afterApprovalRef.current;
    approvalOriginRef.current = null;
    afterApprovalRef.current = null;
    const approved = result.approved && !!result.exceptionId;
    if (approved && approvalRequest) {
      const code = approvalRequest.actionType;
      setApprovedExceptions((prev) => [...prev, code]);
      if (code === "discount_threshold" || code === "price_override" || code === "store_credit_threshold") {
        grantsRef.current = [
          ...grantsRef.current,
          { code, amount: approvalRequest.triggerAmount, at: Date.now(), offline: !isOnline },
        ];
      }
    }
    setApprovalRequest(null);
    // WEB-8: a void approval resumes the pending void.
    if (origin === "void") {
      const pendingReason = pendingVoidReasonRef.current;
      pendingVoidReasonRef.current = null;
      if (approved && pendingReason) void commitVoidSale(pendingReason, result.exceptionId!);
      return;
    }
    if (approved) resume?.();
  }, [approvalRequest, isOnline, commitVoidSale]);

  const handleApprovalDenied = useCallback(() => {
    approvalOriginRef.current = null;
    afterApprovalRef.current = null;
    pendingVoidReasonRef.current = null;
    setApprovalRequest(null);
    pendingTendersRef.current = null;
  }, []);

  // R31-H7: ref-based re-entry guard. React state updates are async, so
  // a double-click fires the callback twice BEFORE `processing` reflects
  // the first call's setState. An attacker (or a shaky tap on a POS
  // tablet) thus submits two concurrent checkout requests with no
  // idempotency key, each committing a separate transaction and
  // decrementing inventory twice. The cart.id advisory lock inside
  // checkout-action serializes but doesn't dedupe. A synchronous ref
  // short-circuits before the second call ever hits the server.
  const checkoutInFlightRef = useRef(false);
  const handleTenderConfirm = useCallback(async (tenders: TenderEntry[]) => {
    if (checkoutInFlightRef.current) return;
    // Taking payment can outlast an approval, and a large store credit payment
    // needs one of its own.
    const retry = () => void handleTenderConfirm(tenders);
    if (!ensureSaleApproved(retry)) return;
    const storeCredit = Number(tenders.filter((t) => t.type === "store_credit").reduce((s, t) => s + t.amount, 0).toFixed(2));
    const creditLimit = registerConfig.approvalThresholds.storeCreditIssuanceOver;
    if (storeCredit > 0 && storeCredit >= creditLimit
      && !ensureApproval("store_credit_threshold", storeCredit, creditLimit, `Pay ${formatCurrency(storeCredit)} with store credit`, retry)) return;
    checkoutInFlightRef.current = true;
    setProcessing(true);
    setError(null);
    try {
      const tenderLines: TenderLine[] = tenders.map((t) => ({ type: t.type, amount: t.amount, ...(t.metadata ? { metadata: t.metadata } : {}) }));

      if (isOnline) {
        // WEB-6 (t_406ef922): commit through the EXISTING checkout action with
        // the per-cart idempotency key. The key is minted once (checkoutKeyFor)
        // and reused verbatim on every retry / double-tap / replay, so the
        // server's ON CONFLICT + early-winner paths return the SAME transaction
        // instead of creating a second one.
        const result = await checkoutAction(cart, tenderLines, approvedExceptions, checkoutKeyFor(cart));
        // A replay/double-submit resolves to the winning row (duplicate:true)
        // — render its tender set and totals so the receipt matches the books.
        const serverTenders = Array.isArray(result.tenders) ? result.tenders : null;
        const receiptTenders: TenderEntry[] = serverTenders && serverTenders.length > 0
          ? serverTenders.map((t) => ({ type: t.type, amount: t.amount, ...(t.metadata ? { metadata: t.metadata } : {}) }))
          : tenders;
        const committedTotal = typeof result.grandTotal === "number" ? result.grandTotal : totals.grandTotal;
        const cashTendered = tenderLines.filter((t) => t.type === "cash").reduce((s, t) => s + t.amount, 0);
        const nonCashTendered = tenderLines.filter((t) => t.type !== "cash" && t.type !== "loyalty").reduce((s, t) => s + t.amount, 0);
        const cashPortion = Math.max(0, Number((committedTotal - nonCashTendered).toFixed(2)));
        const committedChange = typeof result.changeDue === "number"
          ? result.changeDue
          : Math.max(0, Number((cashTendered - cashPortion).toFixed(2)));
        const committedReceipt: ReceiptData = {
          transactionId: result.transactionId,
          cart: { ...cart },
          totals: { ...totals, grandTotal: committedTotal },
          tenders: receiptTenders,
          changeDue: committedChange,
          timestamp: new Date().toISOString(),
          loyaltyPointsEarned: result.loyaltyPointsEarned ?? 0,
          loyaltyPointsRedeemed: result.loyaltyPointsRedeemed ?? 0,
        };
        setReceipt(committedReceipt);
        // OFF-2 (t_c83bcb8d): cache the server-committed sale for the offline
        // return desk — the receipt the register JUST issued, verbatim (server
        // grandTotal / tender truth), keyed by the server transaction id.
        // Best-effort: a failed cache write must never fail a completed sale.
        void saveCachedReceipt({
          transactionId: result.transactionId,
          soldAt: new Date().toISOString(),
          total: committedTotal,
          employeeName: employee.displayName,
          lines: cart.items.map((i) => ({
            variantId: i.productVariantId,
            bundleId: i.bundleId,
            name: i.variantName ? `${i.productName} — ${i.variantName}` : i.productName,
            quantity: i.quantity,
            unitPrice: i.overridePrice ?? i.unitPrice,
          })),
          // The full receipt, so this register can reprint it while offline.
          printable: printableFromRegister(committedReceipt, {
            storeName, locationName: location.name, receiptHeader, receiptFooter, cashierName: employee.displayName,
          }),
        }).catch(() => undefined);
        // Post-commit: clear the cart (the receipt carries its own snapshot),
        // so returning to selling never shows a sold cart.
        setCart(freshCart());
      } else {
        // WEB-9 degraded-mode gate (ADR-0002 "loud degraded modes"): with a
        // degraded store there is NO durable queue, so the register refuses
        // the offline commit honestly instead of promising a sync it cannot
        // guarantee. The sale stays on the tender screen, cart intact.
        if (storageDegraded && !queueSubstrateOk) {
          setError(
            `Offline sale not queued — local storage is degraded (${storageProbe.reasons[0] ?? "probe failed"}). Reconnect or resolve storage; this sale has NOT been saved.`,
          );
          playError();
          return;
        }
        // Offline — queue transaction for later sync. The IDB put below is the
        // durability boundary: only after it resolves does the receipt show
        // QUEUED (ack-only-after-durable).
        const offlineReceipt = await queueOfflineAndBuildReceipt(cart, tenderLines, approvedExceptions, totals, tenders, employee.displayName, checkoutKeyFor(cart), employee.organizationId);
        setReceipt(offlineReceipt);
      }

      clearCurrentDraft();

      // Broadcast receipt to customer display with the full cart so display totals
      // are recomputed locally and the thank-you screen can show customer context.
      broadcastCustomerDisplay({
        type: "receipt",
        cart,
        appliedPromo: appliedPromo?.code ?? null,
        exchangeCredit: exchangeCredit?.creditAmount ?? null,
        receiptSent: true,
      });
      setScreen("receipt");

      // Audio feedback: chime + spoken total
      playCheckoutComplete();
      speakTotal(totals.grandTotal);
      setApprovedExceptions([]);
    } catch (e) {
      // R33-H1: only fall back to offline queue when the failure was
      // NETWORK-RELATED (fetch rejection, abort, connection error).
      // Prior shape caught EVERY error while `isOnline === true`,
      // including server-side validation failures (threshold
      // exceeded, stock-out, inactive variant, tender-sum mismatch)
      // and silently wrote an "offline receipt" — the customer left
      // with merchandise and a printed receipt while the transaction
      // never committed. Sync service then rejected it at the
      // server's retry path, dead-lettering invisibly.
      //
      // Distinguish by error kind: TypeError / AbortError / no
      // `.message` = probably network. Any Error with a useful
      // message = probably server-side validation → surface to
      // cashier, keep on selling screen, don't queue.
      // WEB-6: a refusal raised by checkout-action travels as a
      // redirect (NEXT_REDIRECT). Let the router perform it — the URL's
      // ?error= message is rendered by the sell screen — instead of
      // printing the framework digest into the cashier's error toast.
      const digest = (e as { digest?: string })?.digest;
      if (typeof digest === "string" && digest.startsWith("NEXT_REDIRECT")) {
        return;
      }
      const isLikelyNetworkError =
        e instanceof TypeError ||
        (e instanceof Error && e.name === "AbortError") ||
        !(e instanceof Error);
      if (isOnline && isLikelyNetworkError) {
        try {
          // WEB-9: the network fallback queues only when the store can keep
          // the promise. Degraded storage => say so, keep the sale on screen.
          if (storageDegraded && !queueSubstrateOk) {
            setError(
              `Checkout failed and the offline queue is unavailable (storage degraded: ${storageProbe.reasons[0] ?? "probe failed"}). This sale is NOT saved — re-tender once the link or storage recovers.`,
            );
            playError();
            return;
          }
          const tenderLines: TenderLine[] = tenders.map((t) => ({ type: t.type, amount: t.amount, ...(t.metadata ? { metadata: t.metadata } : {}) }));
          const offlineReceipt = await queueOfflineAndBuildReceipt(cart, tenderLines, approvedExceptions, totals, tenders, employee.displayName, checkoutKeyFor(cart), employee.organizationId);
          setReceipt(offlineReceipt);
          // Broadcast receipt to customer display with the full cart so display totals
          // are recomputed locally and the thank-you screen can show customer context.
          broadcastCustomerDisplay({
            type: "receipt",
            cart,
            appliedPromo: appliedPromo?.code ?? null,
            exchangeCredit: exchangeCredit?.creditAmount ?? null,
            receiptSent: true,
          });
          clearCurrentDraft();
          setScreen("receipt");
          setApprovedExceptions([]);
        } catch {
          setError("Checkout failed and offline save failed");
          setScreen("selling");
          playError();
        }
      } else {
        // Server rejected the checkout (validation, inventory,
        // approval, etc.) — show the real error to the cashier so
        // they can fix the cart BEFORE the customer walks out.
        setError(e instanceof Error ? e.message : "Checkout failed");
        setScreen("selling");
        playError();
      }
    } finally {
      // R31-H7: release the in-flight flag + loading state together.
      checkoutInFlightRef.current = false;
      setProcessing(false);
    }
  }, [cart, totals, approvedExceptions, isOnline, employee.displayName, employee.organizationId, storageDegraded, queueSubstrateOk, storageProbe, clearCurrentDraft, appliedPromo, exchangeCredit, freshCart, checkoutKeyFor, ensureSaleApproved, ensureApproval, registerConfig.approvalThresholds.storeCreditIssuanceOver, storeName, location.name, receiptHeader, receiptFooter]);

  const handleNewSale = useCallback(() => {
    // A return can happen in the middle of a sale. The sale is still there
    // afterwards; an exchange already cleared the items it used.
    if (receipt?.variant === "return") {
      setReceipt(null);
      setScreen("selling");
      return;
    }
    // Broadcast cart_clear to customer display
    broadcastCustomerDisplay({ type: "cart_clear" });
    commitUndo(clearUndo());
    setCart(freshCart());
    setReceipt(null);
    setScreen("selling");
    setError(null);
    setApprovedExceptions([]);
    setExchangeCredit(null);
    // Belt-and-braces: clear any lingering modal/void state so the next
    // interaction (Log out, etc.) can't accidentally resurface the
    // previous cart's void prompt.
    setVoidState(null);
    setPriceOverrideLineId(null);
    clearCurrentDraft();
  }, [freshCart, clearCurrentDraft, commitUndo, receipt]);

  const handlePrint = useCallback(() => {
    window.print();
  }, []);

  // ── WEB-7 (t_77b2cd65): returns / exchanges desk ──────────────────────────
  // The desk component owns lookup + per-line quantity selection and calls the
  // once-guarded commit action itself; the hook only renders the outcome: the
  // RETURN receipt (negative totals, REFUND-prefixed tenders, original-sale
  // reference) and, for exchanges, clearing the cart that became the sale leg.
  // Idempotent replays land here too — a duplicate result renders the same
  // receipt shape, so a double-confirm can never look like two returns.
  const [returnDeskOpen, setReturnDeskOpen] = useState(false);
  const openReturnDesk = useCallback(() => {
    setError(null);
    setReturnDeskOpen(true);
  }, []);
  const closeReturnDesk = useCallback(() => setReturnDeskOpen(false), []);
  const handleReturnCommitted = useCallback(
    (result: Extract<ReturnCommitResult, { ok: true }>, exchanged: boolean) => {
      setReceipt({
        transactionId: result.returnTransactionId,
        cart: { ...freshCart(), items: result.items as CartLineItem[] },
        totals: {
          subtotal: -result.refundSubtotal,
          modifiersTotal: 0,
          discountTotal: 0,
          taxTotal: -result.refundTax,
          grandTotal: -result.refundTotal,
          itemCount: 0,
        },
        tenders: result.refundTenders.map((t) => ({ type: t.type as TenderType, amount: t.amount })),
        changeDue: result.exchange?.changeDue ?? 0,
        timestamp: new Date().toISOString(),
        loyaltyPointsEarned: 0,
        loyaltyPointsRedeemed: 0,
        variant: "return",
        referenceSaleNumber: result.originalSaleNumber,
        ...(result.exchange
          ? {
              exchange: {
                saleNumber: result.exchange.saleNumber,
                items: result.exchange.items,
                total: result.exchange.saleTotal,
                tenders: result.exchange.saleTenders,
              },
            }
          : {}),
      });
      if (exchanged) {
        // The cart became the exchange's sale leg — clear it exactly like a
        // committed checkout so the sold items can't be sold twice.
        broadcastCustomerDisplay({ type: "cart_clear" });
        setCart(freshCart());
        clearCurrentDraft();
        setApprovedExceptions([]);
        setExchangeCredit(null);
      }
      setReturnDeskOpen(false);
      setScreen("receipt");
      playCheckoutComplete();
    },
    [freshCart, clearCurrentDraft],
  );

  const handleNoReceiptReturnDone = useCallback((result: Extract<NoReceiptReturnResult, { ok: true }>, returnedBy: { id: string; name: string }, items: CartLineItem[]) => {
    const customer = knownCustomers.find((c) => c.id === returnedBy.id);
    if (customer && result.storeCreditBalance !== null) {
      rememberCustomer({ ...customer, storeCreditBalance: result.storeCreditBalance });
    }
    setReceipt({
      transactionId: result.returnTransactionId,
      cart: { ...freshCart(), customerId: returnedBy.id, customerName: returnedBy.name, items },
      totals: {
        subtotal: -result.subtotal,
        modifiersTotal: 0,
        discountTotal: 0,
        taxTotal: 0 - result.tax,
        grandTotal: -result.total,
        itemCount: 0,
      },
      tenders: [{ type: result.refundAs, amount: result.total }],
      changeDue: 0,
      timestamp: new Date().toISOString(),
      loyaltyPointsEarned: 0,
      loyaltyPointsRedeemed: 0,
      variant: "return",
      noReceipt: true,
      ...(result.storeCreditBalance === null ? {} : { storeCreditBalance: result.storeCreditBalance }),
    });
    setScreen("receipt");
    playCheckoutComplete();
  }, [freshCart, knownCustomers, rememberCustomer]);

  // ─── Render ─────────────────────────────────────────


  return {
    // Props pass-through
    products,
    variants,
    categories,
    inventory,
    customers,
    transactionEvents,
    transactionTenders,
    employee,
    location,
    registerConfig,
    registerSession,
    activeShift,
    giftCards,
    promoCodes,
    storeName,
    receiptHeader,
    receiptFooter,
    // State
    cart,
    setCart,
    screen,
    setScreen,
    processing,
    receipt,
    error,
    setError,
    autosaveStatus,
    lastAutosavedAt,
    restorableDraft,
    approvalRequest,
    approvedExceptions,
    voidState,
    setVoidState,
    priceOverrideLineId,
    setPriceOverrideLineId,
    lineDiscountLineId,
    setLineDiscountLineId,
    showPromoModal,
    setShowPromoModal,
    appliedPromo,
    showCustomerSearch,
    setShowCustomerSearch,
    showReturnModal,
    setShowReturnModal,
    returnResult,
    setReturnResult,
    showExchangeModal,
    setShowExchangeModal,
    exchangeCredit,
    setExchangeCredit,
    showLayawayModal,
    setShowLayawayModal,
    layawayResult,
    setLayawayResult,
    heldCarts,
    showHeldCarts,
    setShowHeldCarts,
    showShortcuts,
    setShowShortcuts,
    showMoreActions,
    setShowMoreActions,
    // Computed
    gridItems,
    totals,
    approvalThresholds: registerConfig.approvalThresholds,
    isOnline,
    // Refs
    pendingTendersRef,
    // Data surfaces
    bundles,
    // Handlers
    handleAddItem,
    handleAddBundle,
    handleUpdateQuantity,
    handleRemoveItem,
    handleRemoveItemDirect,
    handleUndoLastRemove,
    undoEntry: undo.entry,
    handleRemoveItemConfirmed,
    handleSetDiscount,
    handleSetDiscountMode,
    handleLineDiscountRequest,
    handleLineDiscountConfirm,
    handleLineDiscountClear,
    handlePromoApply,
    handlePromoClear,
    handleSaleDiscount,
    ensureSaleApproved,
    startLayaway,
    parkedSales,
    parkedChanges: parkedNews?.cartId === cart.id ? parkedNews.changes : [],
    clearParkedChanges: () => setParkedNews(null),
    reloadParkedSales,
    handleRetrieveParked,
    handleDiscardParked,
    handlePriceOverrideRequest,
    handlePriceOverrideConfirm,
    handlePriceOverrideClear,
    handleVoidCart,
    handleVoidCartConfirmed,
    handleHoldCart,
    handleRecallCart,
    handleAttachCustomer,
    handleClearCustomer,
    knownCustomers,
    attachedCustomer,
    rememberCustomer,
    handleReturnConfirm,
    handleExchangeConfirm,
    handleLayawayConfirm,
    handleCheckout,
    handleApprovalResult,
    handleApprovalDenied,
    handleRestoreDraft,
    handleDiscardDraft,
    handleTenderConfirm,
    handleNewSale,
    handlePrint,
    // WEB-8 G2: committed-sale void
    voiding,
    voidedNotice,
    clearVoidedNotice: () => setVoidedNotice(null),
    startVoidSale,
    // WEB-7 returns / exchanges desk
    returnDeskOpen,
    openReturnDesk,
    closeReturnDesk,
    handleReturnCommitted,
    handleNoReceiptReturnDone,
  };
}
