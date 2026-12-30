"use client";

/**
 * The sell screen. The work area on the left shows one thing at a time (item
 * tiles, a size to pick, a customer to find); the current sale stays on the
 * right with its customer, items and total together (sale-panel.tsx).
 *
 * All cart state lives in `usePOSTerminal`. This component only arranges it.
 * The layout is the same online and offline.
 *
 * Approval seam (ADR-0001 §5.1): the hook asks for a manager's PIN when a
 * change needs one, and carries on with that change after a yes.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { createPortal } from "react-dom";

import type { CatalogState } from "@/lib/register/catalog-sync";
import { ITEMS_LOADING, usePOSTerminal, type POSTerminalProps } from "./usePOSTerminal";
import { OutboxPanel } from "./outbox-panel";
import { ZDraftPanel } from "./z-draft-panel";
import { BpButton } from "./bp-button";
import { BpTouchInput } from "./bp-touch-input";
import { LineDiscountModal } from "./line-discount-modal";
import { VoidReasonModal } from "./void-reason-modal";
import { ApprovalModal } from "./approval-modal";
import { OfflineApprovalPad } from "./offline-approval-pad";
import { OfflineReturnModal } from "./offline-return-modal";
import { cacheApprovalMatrix } from "@/lib/offline/idb-store";
import { approvalMatrixVersionOf } from "@/lib/config/approval-matrix-version";
import { StockWarning } from "./stock-warning";
import { findStockShortages } from "@/lib/inventory/stock-shortages";
import { PaymentPad } from "./payment-pad";
import { ReceiptStub } from "./receipt-stub";
import { ReprintPanel } from "./reprint-panel";
import { NoSalePanel } from "./no-sale-panel";
import { PrinterSettingsPanel } from "./printer-settings-panel";
import { useReceiptPrinter } from "./use-receipt-printer";
import { printableFromRegister } from "@/lib/receipt/printable-receipt";
import { ReturnDesk } from "./return-desk";
import { NoReceiptReturn } from "./no-receipt-return";
import { NewSpecialOrder } from "./new-special-order";
import { SpecialOrders } from "./special-orders";
import { toFindableItems } from "./item-finder";
import { toPanelCustomer, type RenderCustomerPicker } from "./panel-customer";
import { RegisterNav } from "./register-nav";
import { CustomerFinder, CustomerPanel } from "./customer-panel";
import { CustomerStrip } from "./customer-strip";
import { SalePanel } from "./sale-panel";
import { SizeGrid } from "./size-grid";
import { FULL_WIDTH_VIEWS, type WorkView } from "./work-panel";
import { BundlesPanel, DiscountPanel, ParkedPanel, PricePanel, PromoPanel } from "./sale-panels";
import { LayawayStartPanel, LayawaysPanel } from "./layaway-panels";
import { GiftCardPanel } from "./gift-card-panel";
import { layawayBlockReason } from "@/lib/register/layaway-rules";
import { OFFLINE_BLOCK_REASONS } from "@/lib/offline/degradation-matrix";
import type { ProductGridItem } from "./product-grid";
import type { Product, ProductVariant } from "@/lib/domain/types";
import { UNDO_IDLE_MS, undoLabel, type UndoEntry } from "@/lib/cart/undo";
import { MANAGER_OPEN_EOD_EVENT, MANAGER_OPEN_ZDRAFT_EVENT } from "./manager-menu";
import { FKEYS_STORAGE_KEY, REGISTER_FKEYS_EVENT } from "./shell-chrome";
import { barcodeKey } from "@/lib/catalog/barcode";
import { formatCurrency } from "@/lib/format";
import { hasPermission } from "@/lib/domain/permissions";
import { TAX_EXEMPT_PERMISSION } from "@/lib/register/tax-exempt";

import "./sell-screen.css";
import { useStoreTime } from "@/components/system/store-time-zone";

/** Under this many, the stock count on a tile is highlighted. */
const LOW_STOCK = 5;
/** Drawing thousands of tiles freezes the register, so the rest are reached by search or category. */
const MAX_TILES = 120;
/** A scanner types faster than this between two keys. A person doesn't. */
const SCAN_KEY_GAP_MS = 80;
/** Shorter than any item number or barcode a scanner reads. */
const SCAN_MIN_LENGTH = 5;

/**
 * WEB-6 (t_406ef922): the sell screen now owns the money path — TAKE PAYMENT
 * opens the PaymentPad, which commits through the existing checkout action;
 * the receipt stub renders the committed sale. `commitNotice` is the server
 * action's refusal message (checkout redirects with ?error=…), surfaced here
 * so a refused commit is visible instead of silently bouncing the page.
 */
export type CatalogStatus = Pick<CatalogState, "complete" | "loaded" | "total" | "failed" | "checkedAt"> & { retry: () => void };

export function SellScreen(props: POSTerminalProps & { commitNotice?: string; practice?: boolean; catalogStatus?: CatalogStatus }) {
  const time = useStoreTime();
  const { catalogStatus } = props;
  const itemsLoading = catalogStatus?.complete === false;
  const pos = usePOSTerminal(props);
  const {
    cart,
    totals,
    gridItems,
    products,
    variants,
    error,
    setError,
    restorableDraft,
    approvalRequest,
    approvalThresholds,
    voidState,
    setVoidState,
    lineDiscountLineId,
    setLineDiscountLineId,
    screen,
    setScreen,
    processing,
    receipt,
    activeShift,
    employee,
    storeName,
    handleAddItem,
    handleUpdateQuantity,
    handleRemoveItemDirect,
    handleUndoLastRemove,
    undoEntry,
    handleRemoveItemConfirmed,
    handleVoidCart,
    handleVoidCartConfirmed,
    handleLineDiscountRequest,
    handleLineDiscountConfirm,
    handleLineDiscountClear,
    handleApprovalResult,
    handleApprovalDenied,
    handleRestoreDraft,
    handleDiscardDraft,
    knownCustomers,
    attachedCustomer,
    rememberCustomer,
    handleAttachCustomer,
    handleClearCustomer,
    handleCheckout,
    handleTenderConfirm,
    handleNewSale,
    registerSession,
    bundles,
    inventory,
    promoCodes,
    appliedPromo,
    handleAddBundle,
    handlePromoApply,
    handlePromoClear,
    handleSaleDiscount,
    handlePriceOverrideRequest,
    handlePriceOverrideConfirm,
    handlePriceOverrideClear,
    ensureSaleApproved,
    startLayaway,
    parkedSales,
    parkedChanges,
    clearParkedChanges,
    handleHoldCart,
    handleRetrieveParked,
    handleDiscardParked,
    returnDeskOpen,
    openReturnDesk,
    closeReturnDesk,
    handleReturnCommitted,
    handleNoReceiptReturnDone,
    // WEB-8 G2: committed-sale void
    voiding,
    voidedNotice,
    clearVoidedNotice,
    startVoidSale,
    location,
    isOnline,
  } = pos;

  // ── Receipts and cash drawer ──────────────────────────────────────────────
  const printer = useReceiptPrinter({ practice: props.practice });
  const { clearNotice: clearPrinterNotice } = printer;
  const [receiptPanel, setReceiptPanel] = useState<"reprint" | "no-sale" | "printer" | null>(null);
  const openReceiptPanel = useCallback((panel: "reprint" | "no-sale" | "printer") => {
    clearPrinterNotice();
    setReceiptPanel(panel);
  }, [clearPrinterNotice]);
  const closeReceiptPanel = useCallback(() => {
    clearPrinterNotice();
    setReceiptPanel(null);
  }, [clearPrinterNotice]);
  const receiptInfo = useMemo(() => ({
    storeName,
    locationName: location.name,
    receiptHeader: props.receiptHeader,
    receiptFooter: props.receiptFooter,
    cashierName: employee.displayName,
  }), [storeName, location.name, props.receiptHeader, props.receiptFooter, employee.displayName]);
  const printable = useMemo(() => receipt && printableFromRegister(receipt, receiptInfo), [receipt, receiptInfo]);
  const slip = { printer, practice: props.practice, info: receiptInfo };

  // ── View state (presentation only — the cart machine above owns the data) ─
  const [openLineId, setOpenLineId] = useState<string | null>(null);
  // WEB-8 G2: reason capture for a committed-sale void (live receipt stub).
  const [voidSaleOpen, setVoidSaleOpen] = useState(false);
  const [work, setWork] = useState<WorkView>({ id: "items" });
  const showItems = useCallback(() => setWork({ id: "items" }), []);
  // LAY-2 (t_24e2933a): ONE entry field -- scan (exact SKU/barcode on Enter)
  // and search (live grid filter; Enter adds the top hit) are the same box.
  const [scanText, setScanText] = useState("");
  const [scanNotFound, setScanNotFound] = useState(false);
  // LAY-2: category chip filter -- chips render ONLY because the catalog data
  // already carries categories (no new fetch, no new source); tap toggles.
  const [activeCategoryId, setActiveCategoryId] = useState<string | null>(null);
  const [headerMenuOpen, setHeaderMenuOpen] = useState(false);
  const [fkeysOn, setFkeysOn] = useState(false);
  const scanEntryRef = useRef<HTMLDivElement | null>(null);
  // OFF-2 (t_c83bcb8d): session-start cache of the approval matrix + version
  // stamp — same discipline as POSTerminal. /register mounts SellScreen, so
  // THIS is the surface whose cache the offline pad consumes against
  // (ADR-0003 §Offline approvals).
  const cachedMatrixRef = useRef(false);
  useEffect(() => {
    if (cachedMatrixRef.current || !approvalThresholds) return;
    cachedMatrixRef.current = true;
    void cacheApprovalMatrix(
      approvalThresholds as unknown as Record<string, number>,
      approvalMatrixVersionOf(approvalThresholds),
    ).catch(() => undefined);
  }, [approvalThresholds]);
  // Server-refusal notice (checkout redirects with ?error=…). Local dismiss so
  // the cashier can clear it without a navigation.
  const [commitNoticeDismissed, setCommitNoticeDismissed] = useState(false);
  // OFF-3 (t_0f3c3eee): the Z draft / reconciliation surface — reachable from
  // the status strip; the draft never server-closes, the recon gate drives
  // the production close action.
  const [showZDraft, setShowZDraft] = useState(false);
  // UX-1 P2.1: the undo strip's 6s idle expiry — a tick state exists purely
  // so the strip re-renders when the window lapses without a cart change.
  const [undoTick, setUndoTick] = useState(0);
  useEffect(() => {
    if (!undoEntry) return;
    const wait = Math.max(0, undoEntry.removedAt + UNDO_IDLE_MS - Date.now()) + 50;
    const t = setTimeout(() => setUndoTick((x) => x + 1), wait);
    return () => clearTimeout(t);
  }, [undoEntry]);
  // UX-1 P3.2: the header Manager menu (manager/owner only) opens this
  // panel over a window CustomEvent — the menu lives in the shell, the
  // panel state lives here. Both entries land on the same OFF-3 surface
  // (it IS the recon gate); the event names are the seam.
  useEffect(() => {
    const open = () => setShowZDraft(true);
    window.addEventListener(MANAGER_OPEN_ZDRAFT_EVENT, open);
    window.addEventListener(MANAGER_OPEN_EOD_EVENT, open);
    return () => {
      window.removeEventListener(MANAGER_OPEN_ZDRAFT_EVENT, open);
      window.removeEventListener(MANAGER_OPEN_EOD_EVENT, open);
    };
  }, []);

  // LAY-2: header "Show function keys" toggle — same setting the keycap
  // strip island reads; flip + broadcast, mirror local state for aria.
  const toggleFkeys = useCallback(() => {
    const next = !(window.localStorage.getItem(FKEYS_STORAGE_KEY) === "on");
    try {
      window.localStorage.setItem(FKEYS_STORAGE_KEY, next ? "on" : "off");
    } catch {
      /* private mode: session-only toggle */
    }
    setFkeysOn(next);
    window.dispatchEvent(new Event(REGISTER_FKEYS_EVENT));
  }, []);

  // Outside pointer / Esc closes the header menu.
  useEffect(() => {
    if (!headerMenuOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setHeaderMenuOpen(false);
    };
    const onPtr = (e: MouseEvent) => {
      const t = e.target;
      if (!(t instanceof Element)) return;
      if (!t.closest(".bp-headermenu")) setHeaderMenuOpen(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onPtr);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onPtr);
    };
  }, [headerMenuOpen]);

  const liveUndoEntry = useMemo<UndoEntry | null>(() => {
    void undoTick;
    if (!undoEntry) return null;
    return Date.now() - undoEntry.removedAt <= UNDO_IDLE_MS ? undoEntry : null;
  }, [undoEntry, undoTick]);
  const commitNotice = props.commitNotice && !commitNoticeDismissed ? props.commitNotice : null;

  // The line just added, or just added to, opens so its quantity is one tap away.
  const [seenItems, setSeenItems] = useState(cart.items);
  if (seenItems !== cart.items) {
    setSeenItems(cart.items);
    const before = new Map(seenItems.map((i) => [i.id, i.quantity]));
    const touched = cart.items.find((i) => i.quantity > (before.get(i.id) ?? 0));
    if (touched) setOpenLineId(touched.id);
  }

  // Esc leaves whatever is open in the work area.
  useEffect(() => {
    if (work.id === "items") return;
    const h = (e: KeyboardEvent) => {
      // A dialog on top takes the key first.
      if (e.key === "Escape" && !document.querySelector('[role="dialog"]')) showItems();
    };
    document.addEventListener("keydown", h);
    return () => document.removeEventListener("keydown", h);
  }, [work.id, showItems]);

  // UX-1 P1.3: the scan field owns focus on mount and after every add — but
  // NEVER steals it from an active interaction: a open modal/picker/desk, a
  // non-selling screen, or a populated/ocused filter box all win.
  const refocusScan = useCallback(() => {
    if (
      work.id !== "items" ||
      voidState ||
      lineDiscountLineId ||
      approvalRequest ||
      returnDeskOpen ||
      showZDraft ||
      receiptPanel ||
      screen !== "selling"
    ) {
      return;
    }
    const input = scanEntryRef.current?.querySelector<HTMLInputElement>("input");
    if (!input) return;
    if (document.activeElement !== input) input.focus();
    // A search stays in the box after its item is added. Selected, it is
    // replaced by the next scan or search instead of joining it.
    input.select();
  }, [work.id, voidState, lineDiscountLineId, approvalRequest, returnDeskOpen, showZDraft, receiptPanel, screen]);

  useEffect(() => {
    // On mount, and whenever the item tiles come back.
    if (work.id === "items") refocusScan();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [work.id]);

  const filteredItems = useMemo(() => {
    let items = gridItems;
    if (activeCategoryId) items = items.filter((i) => i.category?.id === activeCategoryId);
    const q = scanText.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (i) =>
        i.product.name.toLowerCase().includes(q) ||
        i.variants.some(
          (v) => v.name.toLowerCase().includes(q) || v.sku.toLowerCase().includes(q) || v.barcode?.toLowerCase().includes(q),
        ),
    );
  }, [gridItems, scanText, activeCategoryId]);

  // LAY-2: chips exist only for categories the catalog data already carries.
  const categoryChips = useMemo(() => {
    const seen = new Map(gridItems.flatMap((i) => (i.category ? [[i.category.id, i.category] as const] : [])));
    return [...seen.values()].sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));
  }, [gridItems]);

  // Each category keeps one color across its chip and its tiles.
  const toneStyle = useCallback(
    (categoryId: string | undefined): CSSProperties | undefined => {
      const index = categoryChips.findIndex((c) => c.id === categoryId);
      if (index < 0) return undefined;
      return { "--tone": `var(--sell-tone-${(index % 7) + 1})` } as CSSProperties;
    },
    [categoryChips],
  );

  const stockByVariantId = useMemo(() => {
    const m = new Map<string, number>();
    for (const item of gridItems) {
      for (const inv of item.inventory) {
        m.set(inv.productVariantId, (m.get(inv.productVariantId) ?? 0) + inv.onHand);
      }
    }
    return m;
  }, [gridItems]);

  const stockShortages = useMemo(() => findStockShortages(cart.items, stockByVariantId), [cart.items, stockByVariantId]);

  const inSaleByVariantId = useMemo(() => {
    const m = new Map<string, number>();
    for (const line of cart.items) m.set(line.productVariantId, (m.get(line.productVariantId) ?? 0) + line.quantity);
    return m;
  }, [cart.items]);

  // UX-1 P2.2: the stock badge reflects KNOWN state only — a tile with no
  // inventory records shows no badge (unknown ≠ zero). Out tiles still add the
  // item, and the sale then shows a stock warning.
  const tileFlags = useCallback(
    (item: ProductGridItem) => {
      const noPrice = item.variants.every((v) => !(v.price > 0));
      const known = item.inventory.length > 0;
      const totalStock = item.inventory.reduce((s, inv) => s + inv.onHand, 0);
      return {
        noPrice,
        knownStock: known,
        stockCount: totalStock,
        outOfStock: known && totalStock <= 0,
        disabled: noPrice,
      };
    },
    [],
  );

  const addFromTile = useCallback(
    (item: ProductGridItem) => {
      if (item.variants.length === 1) {
        handleAddItem(item.variants[0], item.product);
        refocusScan();
        return;
      }
      setWork({ id: "size", item });
    },
    [handleAddItem, refocusScan],
  );

  // Scan box: exact SKU / barcode match adds straight to the cart (the
  // hook's document-level listener covers unfocused hardware scanners; this
  // is the keyed entry for the same path).
  const scanEntries = useMemo(() => {
    const m = new Map<string, { variant: ProductVariant; product: Product }>();
    const productById = new Map(products.map((p) => [p.id, p]));
    for (const v of variants) {
      const product = productById.get(v.productId);
      if (!product) continue;
      if (v.sku) m.set(v.sku.toLowerCase(), { variant: v, product });
      if (v.barcode) m.set(barcodeKey(v.barcode), { variant: v, product });
    }
    return m;
  }, [variants, products]);

  // A scanner types into whatever is already in the box: an old search, or a
  // number that wasn't found. So the characters that came in one quick burst are
  // also looked up by themselves.
  const burst = useRef({ before: "", at: 0 });
  const noteScanKey = useCallback((e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key.length !== 1 || !(e.target instanceof HTMLInputElement)) return;
    const now = performance.now();
    if (now - burst.current.at > SCAN_KEY_GAP_MS) burst.current.before = e.target.value;
    burst.current.at = now;
  }, []);

  const handleScanEnter = useCallback(() => {
    const q = scanText.trim().toLowerCase();
    if (!q) return;
    const { before, at } = burst.current;
    const quick = performance.now() - at <= SCAN_KEY_GAP_MS && scanText.startsWith(before)
      ? scanText.slice(before.length).trim().toLowerCase()
      : "";
    const match = [q, quick].filter((code) => code === q || code.length >= SCAN_MIN_LENGTH)
      .map((code) => scanEntries.get(code) ?? scanEntries.get(barcodeKey(code)))
      .find(Boolean);
    if (match) {
      // Exact SKU/barcode: the scan contract (UX-1 P1.3) -- add + clear.
      handleAddItem(match.variant, match.product);
      setScanText("");
      setScanNotFound(false);
      refocusScan();
      return;
    }
    // Half a list can't tell a missing item from one that is still on its way,
    // and the top tile could be the wrong item.
    if (itemsLoading) {
      setError(ITEMS_LOADING);
      refocusScan();
      return;
    }
    // LAY-2 merged entry: no exact match => Enter adds the TOP FILTERED hit
    // through the same tap-to-add path (variant picker semantics included).
    // The query stays so the filter persists / repeat Enter re-adds.
    const top = filteredItems[0];
    if (!top) {
      // not-found is an INLINE state beside the field (recovery copy, clears
      // on the next keystroke) — no toast for a typo.
      setScanNotFound(true);
      refocusScan();
      return;
    }
    addFromTile(top);
    setScanNotFound(false);
  }, [scanText, scanEntries, handleAddItem, filteredItems, addFromTile, refocusScan, itemsLoading, setError]);

  const taxExempt = attachedCustomer?.taxExempt === true;
  const taxLabel = taxExempt ? "Tax-exempt" : `Tax ${((location.taxRate ?? 0) * 100).toFixed(2)}%`;

  // WEB-7 (t_77b2cd65): the exchange leg is a plain re-priced sale — line
  // discounts / promos / cart discounts don't ride along in v1, so the desk's
  // exchange toggle lights only for a clean cart.
  const cartExchangeable = useMemo(
    () => cart.items.every((i) => !i.lineDiscount && !i.promoCodeId && i.overridePrice === undefined)
      && !cart.promo && totals.discountTotal === 0,
    [cart.items, cart.promo, totals.discountTotal],
  );

  const activeBundles = useMemo(() => bundles.filter((b) => b.isActive && b.items.length > 0), [bundles]);
  const priceLine = work.id === "price" ? cart.items.find((i) => i.id === work.lineId) : undefined;

  const openLayaway = () => {
    const blocked = !isOnline ? OFFLINE_BLOCK_REASONS.layaway : !activeShift ? "Open the cash drawer first." : layawayBlockReason(cart);
    if (blocked) {
      setError(blocked);
      if (isOnline && activeShift && !cart.customerId && cart.items.length > 0) setWork({ id: "customer" });
      return;
    }
    setError(null);
    // Discounts and changed prices need the same manager as a normal sale.
    const open = () => setWork({ id: "layaway" });
    if (ensureSaleApproved(open)) open();
  };

  const paying = screen === "tender";
  const fullWidth = !paying && FULL_WIDTH_VIEWS.has(work.id);
  const returnsOpen = returnDeskOpen || work.id === "no-receipt-return";
  const specialOrdersOpen = work.id === "special-orders" || work.id === "special-order";
  const findableItems = useMemo(() => toFindableItems(products, variants), [products, variants]);
  const approvalContext = { cashierEmployeeId: employee.id, locationId: location.id, organizationId: employee.organizationId };
  const renderCustomerPicker: RenderCustomerPicker = (onPick, onCancel) => (
    <CustomerFinder
      customers={knownCustomers}
      isOnline={isOnline}
      onSelect={(customer) => onPick(toPanelCustomer(customer))}
      onAdded={rememberCustomer}
      onBack={onCancel}
    />
  );
  const payHint =
    cart.items.length === 0 ? "Ring up an item first" : !activeShift ? "Open the cash drawer first" : null;

  const [headerSlot, setHeaderSlot] = useState<HTMLElement | null>(null);
  useEffect(() => {
    setHeaderSlot(document.getElementById("bp-shell-header-slot"));
    try {
      setFkeysOn(window.localStorage.getItem(FKEYS_STORAGE_KEY) === "on");
    } catch {
      /* storage blocked: the setting stays off */
    }
  }, []);

  const isCashier = !(employee.roleKey === "manager" || employee.roleKey === "owner");

  return (
    <div className={`bp-root${fullWidth ? " bp-root--full" : ""}`} data-testid="sell-root">
      <RegisterNav
        disabled={paying}
        items={[
          { id: "sell", label: "Sell", current: !returnsOpen && !specialOrdersOpen && work.id !== "layaways", onSelect: showItems },
          { id: "layaways", label: "Layaways", current: !returnDeskOpen && work.id === "layaways", onSelect: () => setWork({ id: "layaways" }) },
          { id: "special-orders", label: "Special orders", current: !returnDeskOpen && specialOrdersOpen, onSelect: () => setWork({ id: "special-orders" }) },
          { id: "returns", label: "Returns", current: returnsOpen, onSelect: openReturnDesk },
        ]}
      />
      {/* LAY-2 (t_24e2933a): header ⋯ menu — the canvas-quiet homes for the
          cashier Z-draft entry (managers keep the header Manager menu; one
          home per flow, same gating as the removed in-column link) and the
          function-keys setting. Portal target is the shell header slot, the
          beside the cashier chip. */}
      {headerSlot &&
        createPortal(
          <div className="bp-headermenu">
            <button
              type="button"
              className="bp-headermenu__btn"
              aria-haspopup="menu"
              aria-expanded={headerMenuOpen}
              aria-label="Register menu"
              data-testid="register-kebab"
              onClick={() => setHeaderMenuOpen((v) => !v)}
            >
              <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="12" cy="5" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="12" cy="19" r="2"/></svg>
            </button>
            {headerMenuOpen && (
              <div className="bp-headermenu__menu" role="menu" aria-label="Register actions" data-testid="register-kebab-menu">
                {isCashier && (
                  <button
                    type="button"
                    role="menuitem"
                    className="bp-headermenu__item"
                    data-testid="z-draft-open"
                    onClick={() => {
                      setShowZDraft(true);
                      setHeaderMenuOpen(false);
                    }}
                  >
                    Z draft / EOD recon
                  </button>
                )}
                {([
                  ["reprint", "Reprint a receipt"],
                  ["no-sale", "Open drawer, no sale"],
                  ["printer", "Receipt printer"],
                ] as const).map(([panel, label]) => (
                  <button
                    key={panel}
                    type="button"
                    role="menuitem"
                    className="bp-headermenu__item"
                    data-testid={`menu-${panel}`}
                    onClick={() => {
                      openReceiptPanel(panel);
                      setHeaderMenuOpen(false);
                    }}
                  >
                    {label}
                  </button>
                ))}
                <button
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={fkeysOn}
                  className="bp-headermenu__item"
                  data-testid="fkeys-toggle"
                  onClick={() => {
                    toggleFkeys();
                    setHeaderMenuOpen(false);
                  }}
                >
                  Show function keys{fkeysOn ? " ✓" : ""}
                </button>
              </div>
            )}
          </div>,
          headerSlot,
        )}
      {/* ── Left: one work view at a time ─────────────────────────────────── */}
      <div className="bp-work" data-testid="work-area" data-view={work.id}>
        {restorableDraft && (
          <div className="bp-draftnote" role="status" data-testid="draft-restore">
            <span>
              Unsaved sale recovered from this register, saved {time.dateTime(restorableDraft.savedAt)}.
            </span>
            <span className="bp-draftnote__actions">
              <BpButton label="Restore saved sale" onClick={handleRestoreDraft} data-testid="draft-restore-yes">
                Restore sale
              </BpButton>
              <BpButton label="Discard saved sale" variant="secondary" onClick={handleDiscardDraft} data-testid="draft-restore-no">
                Discard
              </BpButton>
            </span>
          </div>
        )}

        {paying && (
          <PaymentPad
            totals={totals}
            processing={processing}
            isOnline={isOnline}
            customerId={cart.customerId}
            customerName={cart.customerName}
            paused={approvalRequest !== null}
            onBack={() => setScreen("selling")}
            onConfirm={(tenders) => {
              setCommitNoticeDismissed(false);
              void handleTenderConfirm(tenders);
            }}
          />
        )}

        {!paying && work.id === "items" && (
          <div className="bp-items" data-testid="products">
            <div className="bp-itembar">
              {/* One field: it filters the tiles as you type, and Enter adds an
                  exact SKU or barcode match, else the first tile. */}
              <div ref={scanEntryRef} data-testid="scan-entry" className="bp-scanentry" onKeyDownCapture={noteScanKey}>
                <BpTouchInput
                  label="Scan or search items"
                  value={scanText}
                  onChange={(v: string) => {
                    setScanText(v);
                    if (v) setScanNotFound(false);
                  }}
                  onEnter={handleScanEnter}
                  placeholder="Scan or search items"
                  size="lg"
                  width="100%"
                  controlStyle={{ minHeight: 56 }}
                  controlClassName="bp-amountcontrol"
                  data-testid="scan-box"
                />
              </div>
              {/* Buttons that open another work view go here. */}
              <button type="button" className="bp-btn" onClick={() => setWork({ id: "parked" })} data-testid="open-parked">
                Parked sales{parkedSales.length > 0 ? ` (${parkedSales.length})` : ""}
              </button>
              {activeBundles.length > 0 && (
                <button type="button" className="bp-btn" onClick={() => setWork({ id: "bundles" })} data-testid="open-bundles">
                  Bundles
                </button>
              )}
              <button type="button" className="bp-btn" onClick={() => setWork({ id: "gift-card" })} data-testid="open-gift-card">
                Gift card
              </button>
            </div>
            {scanNotFound && (
              <div className="bp-scannotfound" role="status" data-testid="scan-not-found">
                No match. Check the number, or tap a product below.
              </div>
            )}
            {catalogStatus && itemsLoading && (
              <div className="bp-itemsload" role={catalogStatus.failed ? "alert" : "status"} data-testid="items-loading">
                {catalogStatus.failed ? (
                  <>
                    <span>The items could not be loaded. Check the internet connection.</span>
                    <button type="button" className="bp-btn" onClick={catalogStatus.retry}>Try again</button>
                  </>
                ) : catalogStatus.total ? (
                  `Loading items: ${catalogStatus.loaded.toLocaleString("en-US")} of ${catalogStatus.total.toLocaleString("en-US")}`
                ) : (
                  "Loading items"
                )}
              </div>
            )}
            {categoryChips.length > 0 && (
              <div className="bp-chips" role="group" aria-label="Product categories" data-testid="category-chips">
                <button
                  type="button"
                  className="bp-chip"
                  aria-pressed={activeCategoryId === null}
                  onClick={() => setActiveCategoryId(null)}
                  data-testid="chip-all"
                >
                  All
                </button>
                {categoryChips.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    className="bp-chip"
                    style={toneStyle(c.id)}
                    aria-pressed={activeCategoryId === c.id}
                    data-testid={`chip-${c.id}`}
                    onClick={() => setActiveCategoryId((v) => (v === c.id ? null : c.id))}
                  >
                    {c.name}
                  </button>
                ))}
              </div>
            )}
            <div className="bp-tilewrap">
              {filteredItems.slice(0, MAX_TILES).map((item) => {
                const { noPrice, knownStock, stockCount, outOfStock, disabled } = tileFlags(item);
                const defaultVariant =
                  item.variants.find((v) => v.id === item.product.defaultVariantId) ?? item.variants[0];
                return (
                  <button
                    key={item.product.id}
                    type="button"
                    aria-label={`Add ${item.product.name}`}
                    disabled={disabled}
                    onClick={() => addFromTile(item)}
                    className="bp-tile"
                    style={toneStyle(item.category?.id)}
                    data-testid={`tile-${item.product.slug}`}
                  >
                    <span className="bp-tile__name">{item.product.name}</span>
                    <span className="bp-tile__facts">
                      <span className="bp-tile__price">{noPrice ? "No price" : formatCurrency(defaultVariant?.price ?? 0)}</span>
                      {knownStock && (
                        <span
                          className={`bp-tile__stock${stockCount < LOW_STOCK ? " bp-tile__stock--low" : ""}`}
                          data-testid={`stock-${item.product.slug}`}
                        >
                          {outOfStock ? "Out" : `${stockCount} left`}
                        </span>
                      )}
                    </span>
                  </button>
                );
              })}
            </div>
            {filteredItems.length > MAX_TILES && (
              <p className="bp-noproducts" data-testid="more-items">
                Showing {MAX_TILES} of {filteredItems.length.toLocaleString("en-US")} items. Search or pick a category to find the rest.
              </p>
            )}
            {filteredItems.length === 0 && !itemsLoading && (
              <p className="bp-noproducts">No items match. Check the number or clear the search.</p>
            )}
          </div>
        )}

        {!paying && work.id === "size" && (
          <SizeGrid
            product={work.item.product}
            variants={work.item.variants}
            stockByVariantId={stockByVariantId}
            inSaleByVariantId={inSaleByVariantId}
            isOnline={isOnline}
            onPick={(variant) => handleAddItem(variant, work.item.product)}
            onBack={showItems}
            renderZeroStock={(variant, dismiss) => (
              <>
                <button
                  type="button"
                  className="bp-btn bp-btn--primary"
                  data-testid="sell-anyway"
                  onClick={() => {
                    handleAddItem(variant, work.item.product);
                    dismiss();
                  }}
                >
                  Sell it anyway
                </button>
                <button
                  type="button"
                  className="bp-btn"
                  data-testid="special-order-it"
                  onClick={() => setWork({ id: "special-order", variantId: variant.id })}
                >
                  Special order it
                </button>
              </>
            )}
          />
        )}

        {!paying && work.id === "no-receipt-return" && (
          <NoReceiptReturn
            items={findableItems}
            initialCustomer={attachedCustomer && toPanelCustomer(attachedCustomer)}
            renderCustomerPicker={renderCustomerPicker}
            taxRate={location.taxRate ?? 0}
            isOnline={isOnline}
            approval={approvalContext}
            onClose={showItems}
            onDone={(result, customer, items) => {
              showItems();
              handleNoReceiptReturnDone(result, customer, items);
            }}
          />
        )}

        {!paying && work.id === "special-orders" && (
          <SpecialOrders
            isOnline={isOnline}
            approval={approvalContext}
            justDone={work.justDone}
            slipSetup={slip}
            onNew={() => setWork({ id: "special-order" })}
            onClose={showItems}
          />
        )}

        {!paying && work.id === "special-order" && (
          <NewSpecialOrder
            items={findableItems}
            firstItem={findableItems.find((i) => i.productVariantId === work.variantId)}
            initialCustomer={attachedCustomer && toPanelCustomer(attachedCustomer)}
            renderCustomerPicker={renderCustomerPicker}
            taxRate={location.taxRate ?? 0}
            isOnline={isOnline}
            slipSetup={slip}
            onClose={showItems}
            onDone={(justDone) => setWork({ id: "special-orders", justDone })}
          />
        )}

        {!paying && priceLine && (
          <PricePanel
            key={priceLine.id}
            item={priceLine}
            onBack={showItems}
            onApply={(price, reason) => {
              handlePriceOverrideConfirm(priceLine.id, price, reason);
              showItems();
            }}
            onClear={() => {
              handlePriceOverrideClear(priceLine.id);
              showItems();
            }}
          />
        )}

        {!paying && work.id === "promo" && (
          <PromoPanel promoCodes={promoCodes} applied={appliedPromo} onApply={handlePromoApply} onClear={handlePromoClear} onBack={showItems} />
        )}

        {!paying && work.id === "discount" && (
          <DiscountPanel
            cart={cart}
            approvalFrom={approvalThresholds.discountOver}
            onBack={showItems}
            onApply={(mode, value, reason) => {
              handleSaleDiscount(mode, value, reason);
              showItems();
            }}
          />
        )}

        {!paying && work.id === "bundles" && (
          <BundlesPanel
            bundles={activeBundles}
            variants={variants}
            inventory={inventory}
            locationId={location.id}
            onBack={showItems}
            onAdd={(bundle) => {
              handleAddBundle(bundle);
              showItems();
            }}
          />
        )}

        {!paying && work.id === "parked" && (
          <ParkedPanel
            parked={parkedSales}
            saleOpen={cart.items.length > 0}
            onBack={showItems}
            onDiscard={(key) => void handleDiscardParked(key)}
            onRetrieve={(key) => void handleRetrieveParked(key).then((opened) => { if (opened) showItems(); })}
          />
        )}

        {!paying && work.id === "layaway" && (
          <LayawayStartPanel
            totals={totals}
            customerName={cart.customerName ?? "this customer"}
            slip={slip}
            items={cart.items.map((i) => `${i.quantity} x ${i.productName}, ${i.variantName}`)}
            shortages={stockShortages}
            isOnline={isOnline}
            busy={processing}
            onStart={startLayaway}
            onDone={showItems}
            onBack={showItems}
          />
        )}

        {!paying && work.id === "customer" && (
          <CustomerPanel
            customers={knownCustomers}
            attached={attachedCustomer}
            isOnline={isOnline}
            canWaiveTax={hasPermission(employee.roleKey, TAX_EXEMPT_PERMISSION)}
            approvalContext={approvalContext}
            onAttach={(customer) => {
              handleAttachCustomer(customer);
              showItems();
            }}
            onChanged={rememberCustomer}
            onRemove={() => {
              handleClearCustomer();
              showItems();
            }}
            onBack={showItems}
          />
        )}

        {!paying && work.id === "layaways" && <LayawaysPanel slip={slip} isOnline={isOnline} onBack={showItems} />}

        {!paying && work.id === "gift-card" && (
          <GiftCardPanel slip={slip} isOnline={isOnline} drawerOpen={!!activeShift} customerId={cart.customerId} onBack={showItems} />
        )}

        {/* Sales waiting to sync. Stays mounted because it owns the replay; it
            hides itself when nothing is waiting. */}
        <div className="bp-outbox">
          <OutboxPanel />
        </div>
      </div>

      {/* ── Right: the current sale ───────────────────────────────────────── */}
      {!fullWidth && (
        <SalePanel
          cart={cart}
          totals={totals}
          taxLabel={taxLabel}
          openLineId={openLineId}
          onToggleLine={(id) => setOpenLineId((v) => (v === id ? null : id))}
          onQuantity={handleUpdateQuantity}
          onRemove={handleRemoveItemDirect}
          lineActions={(item) => (
            <>
              {/* The server refuses line discounts on bundles and free promo items. */}
              {!item.bundleId && !item.promoCodeId && (
                <>
                  <button
                    type="button"
                    className="bp-btn"
                    onClick={() => handleLineDiscountRequest(item.id)}
                    data-testid="line-discount"
                  >
                    Discount
                  </button>
                  <button
                    type="button"
                    className="bp-btn"
                    onClick={() => {
                      handlePriceOverrideRequest(item.id);
                      setWork({ id: "price", lineId: item.id });
                    }}
                    data-testid="change-price"
                  >
                    Change price
                  </button>
                </>
              )}
            </>
          )}
          customer={
            <CustomerStrip
              name={cart.customerId ? cart.customerName || "Customer" : null}
              customer={attachedCustomer}
              open={work.id === "customer"}
              locked={paying}
              onOpen={() => setWork({ id: "customer" })}
            />
          }
          promo={
            appliedPromo && {
              code: appliedPromo.code,
              needs: cart.promo && totals.subtotal + totals.modifiersTotal < cart.promo.minimumPurchase
                ? cart.promo.minimumPurchase
                : undefined,
            }
          }
          notice={
            <>
            <StockWarning shortages={stockShortages} />
            {parkedChanges.length > 0 ? (
              <div className="bp-undoset" role="status" data-testid="parked-changes">
                <div>
                  <span className="bp-undoset__label">This changed while the sale was parked:</span>
                  <ul className="sp-changes">
                    {parkedChanges.map((change) => <li key={change}>{change}</li>)}
                  </ul>
                </div>
                <button type="button" className="bp-btn" onClick={clearParkedChanges}>OK</button>
              </div>
            ) : liveUndoEntry && (
              <div className="bp-undoset" role="status" data-testid="undo-strip">
                <span className="bp-undoset__label">{undoLabel(liveUndoEntry)}</span>
                <button type="button" className="bp-btn" onClick={handleUndoLastRemove} data-testid="undo-btn">
                  Undo
                </button>
              </div>
            )}
            </>
          }
          saleActions={
            <>
              <button type="button" className="bp-btn" disabled={cart.items.length === 0} onClick={() => setWork({ id: "promo" })} data-testid="open-promo">
                Promo code
              </button>
              <button type="button" className="bp-btn" disabled={cart.items.length === 0} onClick={() => setWork({ id: "discount" })} data-testid="open-discount">
                Discount
              </button>
              <button type="button" className="bp-btn" disabled={cart.items.length === 0} onClick={openLayaway} data-testid="open-layaway">
                Layaway
              </button>
              <button
                type="button"
                className="bp-btn"
                disabled={cart.items.length === 0}
                onClick={() => void handleHoldCart().then((parked) => { if (parked) showItems(); })}
                data-testid="park-sale"
              >
                Park sale
              </button>
              <button
                type="button"
                className="bp-btn"
                disabled={cart.items.length === 0}
                onClick={handleVoidCart}
                data-testid="clear-cart"
              >
                Clear sale
              </button>
            </>
          }
          locked={paying}
          payHint={processing ? "One moment" : payHint}
          onPay={() => {
            showItems();
            handleCheckout();
          }}
        />
      )}

      {/* ── Overlays: the hook-driven modals ──────────────────────────────── */}
      {voidState && (
        <VoidReasonModal
          target={voidState.target}
          itemName={voidState.itemName}
          onConfirm={(reasonCode, note) => {
            if (voidState.target === "cart") {
              handleVoidCartConfirmed(reasonCode, note);
            } else if (voidState.lineItemId) {
              handleRemoveItemConfirmed(voidState.lineItemId, reasonCode, note);
            }
          }}
          onCancel={() => setVoidState(null)}
        />
      )}

      {lineDiscountLineId && !approvalRequest && (() => {
        const item = cart.items.find((i) => i.id === lineDiscountLineId);
        if (!item) return null;
        const effectivePrice = item.overridePrice ?? item.unitPrice;
        return (
          <LineDiscountModal
            lineItemId={item.id}
            productName={item.productName}
            variantName={item.variantName}
            lineSubtotal={effectivePrice * item.quantity}
            currentDiscount={item.lineDiscount?.scheduledId ? undefined : item.lineDiscount}
            onConfirm={handleLineDiscountConfirm}
            onClear={handleLineDiscountClear}
            onCancel={() => setLineDiscountLineId(null)}
          />
        );
      })()}

      {approvalRequest &&
        (isOnline ? (
          // Keyed: a second approval straight after the first starts empty.
          <ApprovalModal
            key={`${approvalRequest.actionType}:${approvalRequest.triggerAmount}`}
            request={approvalRequest}
            onApproved={handleApprovalResult}
            onDenied={handleApprovalDenied}
          />
        ) : (
          // OFF-2 (t_c83bcb8d): offline, the pad consumes against the matrix
          // cached at session start and queues the approval_consume op
          // (ADR-0003 §Offline approvals; G8 amended — same button, the
          // lane choice follows the live link).
          <OfflineApprovalPad
            key={`${approvalRequest.actionType}:${approvalRequest.triggerAmount}`}
            request={approvalRequest}
            onApproved={handleApprovalResult}
            onDenied={handleApprovalDenied}
          />
        ))}

      {(error || commitNotice) && (
        <div className="bp-errtoast" role="alert" data-testid="sell-error" data-source={error ? "action" : "commit"}>
          {error ?? commitNotice}
          <button
            type="button"
            className="bp-errtoast__x"
            onClick={() => { setError(null); setCommitNoticeDismissed(true); }}
          >
            Dismiss
          </button>
        </div>
      )}

      {screen === "receipt" && receipt && printable && (
        <ReceiptStub
          key={receipt.transactionId}
          receipt={receipt}
          printable={printable}
          printer={printer}
          isOnline={isOnline}
          isManager={!isCashier}
          onNewSale={() => { clearPrinterNotice(); handleNewSale(); }}
          onVoid={() => setVoidSaleOpen(true)}
          voiding={voiding}
          practice={props.practice}
        />
      )}

      {printer.portal}
      {receiptPanel === "reprint" && (
        <ReprintPanel printer={printer} isOnline={isOnline} isManager={!isCashier} onClose={closeReceiptPanel} />
      )}
      {receiptPanel === "no-sale" && (
        <NoSalePanel printer={printer} shiftId={activeShift?.id ?? null} isOnline={isOnline} cashierName={employee.displayName} onClose={closeReceiptPanel} />
      )}
      {receiptPanel === "printer" && (
        <PrinterSettingsPanel
          printer={printer}
          storeName={storeName ?? location.name}
          locationName={location.name}
          cashierName={employee.displayName}
          onClose={closeReceiptPanel}
        />
      )}

      {showZDraft && (
        <ZDraftPanel
          cashierName={employee.displayName}
          openingFloat={activeShift?.openingFloat ?? 0}
          onCancel={() => setShowZDraft(false)}
        />
      )}

      {/* Exactly ONE return surface mounts: online = ReturnDesk, offline = the
          OFF-2 op-log desk. The 381f5d06 merge union kept BOTH the legacy
          unconditional ReturnDesk and the paired branch, stacking two full-
          screen dialogs offline — the duplicate desk's row sat on top and the
          off2 e2e row-click looped on it (legs 02-04; found on rs3). */}
      {returnDeskOpen &&
        (isOnline ? (
          <ReturnDesk
            open
            onClose={closeReturnDesk}
            scopeKey={`${registerSession.id}:${employee.id}`}
            cartItems={cart.items}
            cartTotals={totals}
            customerId={attachedCustomer?.id}
            cartExchangeable={cartExchangeable}
            onNoReceipt={() => {
              closeReturnDesk();
              setWork({ id: "no-receipt-return" });
            }}
            onCommitted={handleReturnCommitted}
          />
        ) : (
          // OFF-2 (t_c83bcb8d): offline, the return desk runs on the op-log —
          // cached receipts in, queued `return` op out; server authority at replay.
          <OfflineReturnModal
            isManagerRole={employee.roleKey === "manager" || employee.roleKey === "owner"}
            onQueued={closeReturnDesk}
            onCancel={closeReturnDesk}
          />
        ))}

      {/* WEB-8 G2: void reason capture (receipt stub) */}
      {voidSaleOpen && (
        <VoidReasonModal
          target="sale"
          onConfirm={(reasonCode, note) => {
            setVoidSaleOpen(false);
            startVoidSale(note ? `${reasonCode}: ${note}` : reasonCode);
          }}
          onCancel={() => setVoidSaleOpen(false)}
        />
      )}

      {/* WEB-8 G2: void outcome notice (who/whether a card refund is pending) */}
      {voidedNotice && (
        <div className="fixed bottom-6 left-1/2 z-50 -translate-x-1/2 rounded-2xl bg-emerald-700 px-6 py-3 text-sm font-semibold text-white shadow-lg">
          {voidedNotice}
          <button type="button" onClick={clearVoidedNotice} className="ml-3 underline">Dismiss</button>
        </div>
      )}
    </div>
  );
}
