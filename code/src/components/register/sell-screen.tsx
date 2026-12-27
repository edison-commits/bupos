"use client";

/**
 * WEB-5 sell screen (card t_2283264c) — the spike SellScreen composition
 * (bupos-web-astryx-spike @240b7b6, src/SellScreen.tsx + sellScreen.css) on
 * LIVE sandbox catalog/cart data, driven entirely by the EXISTING
 * `usePOSTerminal` cart state machine (add / qty / remove via the void-reason
 * modal / line discount / threshold approval). No new cart state, no cart
 * schema changes, no checkout path — the commit pad lands WEB-6, so TAKE
 * PAYMENT and the tender strip render as disabled skeletons and the
 * sale-discount actions stay inert (dispositioned in the receipt).
 *
 * Shell chrome (clock / status pill / keycap strip) is WEB-4's RegisterShell —
 * this component renders the content slot only (parity rows 16/20 live there).
 * Customer attach is OUT of this card (cash-only trial): the customer strip is
 * a static display, not a control.
 *
 * Approval seam (ADR-0001 §5.1): the threshold watch below mirrors
 * usePOSTerminal.handleLineDiscountConfirm's client gate — crossing
 `registerConfig.approvalThresholds.discountOver` with no registered exception
 * raises the existing ApprovalModal (server-side PBKDF2 verify + bounded
 * exception row via approval-action, already live). On approval the pending
 * discount is reconfirmed through the same hook action (the exception is
 * registered, so it applies); the commit-side consumption check stays WEB-6.
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { usePOSTerminal, type POSTerminalProps } from "./usePOSTerminal";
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
import { PaymentPad } from "./payment-pad";
import { ReceiptStub } from "./receipt-stub";
import { ReprintPanel } from "./reprint-panel";
import { NoSalePanel } from "./no-sale-panel";
import { PrinterSettingsPanel } from "./printer-settings-panel";
import { useReceiptPrinter } from "./use-receipt-printer";
import { printableFromRegister } from "@/lib/receipt/printable-receipt";
import { ReturnDesk } from "./return-desk";
import type { ProductGridItem } from "./product-grid";
import type { Product, ProductVariant } from "@/lib/domain/types";
import type { LineDiscount } from "@/lib/cart/types";
import { lineDiscountAmount } from "@/lib/cart/cart";
import { UNDO_IDLE_MS, undoLabel, type UndoEntry } from "@/lib/cart/undo";
import { MANAGER_OPEN_EOD_EVENT, MANAGER_OPEN_ZDRAFT_EVENT } from "./manager-menu";
import { FKEYS_STORAGE_KEY, REGISTER_FKEYS_EVENT } from "./shell-chrome";
import { formatCurrency } from "@/lib/format";

import "./sell-screen.css";

/** A pending line discount that raised the approval pad, waiting to reapply. */
interface PendingLineDiscount {
  lineItemId: string;
  discount: LineDiscount;
}

/**
 * WEB-6 (t_406ef922): the sell screen now owns the money path — TAKE PAYMENT
 * opens the PaymentPad, which commits through the existing checkout action;
 * the receipt stub renders the committed sale. `commitNotice` is the server
 * action's refusal message (checkout redirects with ?error=…), surfaced here
 * so a refused commit is visible instead of silently bouncing the page.
 */
export function SellScreen(props: POSTerminalProps & { commitNotice?: string; practice?: boolean }) {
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
    approvedExceptions,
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
    handleCheckout,
    handleTenderConfirm,
    handleNewSale,
    registerSession,
    returnDeskOpen,
    openReturnDesk,
    closeReturnDesk,
    handleReturnCommitted,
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
  const printable = useMemo(() => receipt && printableFromRegister(receipt, {
    storeName,
    locationName: location.name,
    receiptHeader: props.receiptHeader,
    receiptFooter: props.receiptFooter,
    cashierName: employee.displayName,
  }), [receipt, storeName, location.name, props.receiptHeader, props.receiptFooter, employee.displayName]);

  // ── View state (presentation only — the cart machine above owns the data) ─
  const [selectedLineId, setSelectedLineId] = useState<string | null>(null);
  // WEB-8 G2: reason capture for a committed-sale void (live receipt stub).
  const [voidSaleOpen, setVoidSaleOpen] = useState(false);
  const [pickerItem, setPickerItem] = useState<ProductGridItem | null>(null);
  // LAY-2 (t_24e2933a): ONE entry field -- scan (exact SKU/barcode on Enter)
  // and search (live grid filter; Enter adds the top hit) are the same box.
  const [scanText, setScanText] = useState("");
  const [scanNotFound, setScanNotFound] = useState(false);
  // LAY-2: category chip filter -- chips render ONLY because the catalog data
  // already carries categories (no new fetch, no new source); tap toggles.
  const [activeCategoryId, setActiveCategoryId] = useState<string | null>(null);
  // LAY-2: per-line overflow kebab + header menu (presentation state only;
  // every menu item calls the SAME handler the removed button called).
  const [kebabLineId, setKebabLineId] = useState<string | null>(null);
  const [headerMenuOpen, setHeaderMenuOpen] = useState(false);
  const [fkeysOn, setFkeysOn] = useState(false);
  // UX-1 P2.2: inline out-of-stock notice (tile taps are never dead).
  const [stockNotice, setStockNotice] = useState<string | null>(null);
  const scanEntryRef = useRef<HTMLDivElement | null>(null);
  const lastDiscountRef = useRef<PendingLineDiscount | null>(null);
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

  // LAY-2: outside pointer / Esc closes the kebab + header menus.
  useEffect(() => {
    if (!kebabLineId && !headerMenuOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setKebabLineId(null);
      setHeaderMenuOpen(false);
    };
    const onPtr = (e: MouseEvent) => {
      const t = e.target;
      if (!(t instanceof Element)) return;
      if (kebabLineId && !t.closest(".bp-cartkebab")) setKebabLineId(null);
      if (headerMenuOpen && !t.closest(".bp-headermenu")) setHeaderMenuOpen(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onPtr);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onPtr);
    };
  }, [kebabLineId, headerMenuOpen]);

  const liveUndoEntry = useMemo<UndoEntry | null>(() => {
    void undoTick;
    if (!undoEntry) return null;
    return Date.now() - undoEntry.removedAt <= UNDO_IDLE_MS ? undoEntry : null;
  }, [undoEntry, undoTick]);
  const commitNotice = props.commitNotice && !commitNoticeDismissed ? props.commitNotice : null;

  // Keep the selection valid as lines come and go; default to the first row
  // (the spike's items state renders row 1 selected).
  useEffect(() => {
    if (cart.items.length === 0) {
      if (selectedLineId !== null) setSelectedLineId(null);
      return;
    }
    if (selectedLineId && cart.items.some((i) => i.id === selectedLineId)) return;
    setSelectedLineId(cart.items[0].id);
  }, [cart.items, selectedLineId]);

  // Esc dismisses the variant picker (same contract as the legacy grid, R82).
  useEffect(() => {
    if (!pickerItem) return;
    const h = (e: KeyboardEvent) => {
      if (e.key === "Escape") setPickerItem(null);
    };
    document.addEventListener("keydown", h);
    return () => document.removeEventListener("keydown", h);
  }, [pickerItem]);

  // UX-1 P1.3: the scan field owns focus on mount and after every add — but
  // NEVER steals it from an active interaction: a open modal/picker/desk, a
  // non-selling screen, or a populated/ocused filter box all win.
  const refocusScan = useCallback(() => {
    if (
      pickerItem ||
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
    const active = document.activeElement;
    if (active && active !== document.body && (active === input || input.contains(active))) return;
    input.focus();
  }, [pickerItem, voidState, lineDiscountLineId, approvalRequest, returnDeskOpen, showZDraft, receiptPanel, screen]);

  useEffect(() => {
    refocusScan();
    // mount-only: put the cashier straight on the scan field
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);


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
    const seen = new Map<string, string>();
    for (const i of gridItems) if (i.category) seen.set(i.category.id, i.category.name);
    return Array.from(seen, ([id, name]) => ({ id, name }));
  }, [gridItems]);

  const stockByVariantId = useMemo(() => {
    const m = new Map<string, number>();
    for (const item of gridItems) {
      for (const inv of item.inventory) {
        m.set(inv.productVariantId, (m.get(inv.productVariantId) ?? 0) + inv.onHand);
      }
    }
    return m;
  }, [gridItems]);

  // UX-1 P2.2: the stock badge reflects KNOWN state only — a tile with no
  // inventory records shows no badge (unknown ≠ zero). Out tiles stay
  // tappable: online the tap explains itself (inline notice, no dead tap);
  // offline the add runs the existing queue semantics unchanged.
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
      const known = item.inventory.length > 0;
      const out = known && item.inventory.reduce((s, inv) => s + inv.onHand, 0) <= 0;
      if (out && isOnline) {
        // Online with known-zero stock: the tap is never dead — it explains,
        // and the cashier path is the physical shelf, not a phantom unit.
        setStockNotice(`${item.product.name} is out of stock`);
        return;
      }
      setStockNotice(null);
      if (item.variants.length === 1) {
        handleAddItem(item.variants[0], item.product);
        refocusScan();
        return;
      }
      setPickerItem(item);
    },
    [handleAddItem, refocusScan, isOnline],
  );

  const pickVariant = useCallback(
    (variant: ProductVariant, product: Product) => {
      handleAddItem(variant, product);
      setPickerItem(null);
      refocusScan();
    },
    [handleAddItem, refocusScan],
  );

  // Scan box: exact SKU / barcode match adds straight to the cart (the
  // hook's document-level listener covers unfocused hardware scanners; this
  // is the keyed entry for the same path).
  const scanEntries = useMemo(() => {
    const m = new Map<string, { variant: ProductVariant; product: Product }>();
    for (const v of variants) {
      const product = products.find((p) => p.id === v.productId);
      if (!product) continue;
      if (v.sku) m.set(v.sku.toLowerCase(), { variant: v, product });
      if (v.barcode) m.set(v.barcode.toLowerCase(), { variant: v, product });
    }
    return m;
  }, [variants, products]);

  const handleScanEnter = useCallback(() => {
    const q = scanText.trim().toLowerCase();
    if (!q) return;
    const match = scanEntries.get(q);
    if (match) {
      // Exact SKU/barcode: the scan contract (UX-1 P1.3) -- add + clear.
      handleAddItem(match.variant, match.product);
      setScanText("");
      setScanNotFound(false);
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
      return;
    }
    addFromTile(top);
    setScanNotFound(false);
  }, [scanText, scanEntries, handleAddItem, filteredItems, addFromTile, refocusScan]);

  // Line-discount confirm wrapper: mirror the hook's client-side threshold
  // gate so the component knows whether the confirm raised the approval pad
  // (the hook owns the actual raise — this only remembers the pending
  // discount for the post-approval reapply).
  const wrappedLineDiscountConfirm = useCallback(
    (lineItemId: string, discount: LineDiscount) => {
      const item = cart.items.find((i) => i.id === lineItemId);
      if (!item) return;
      const effectivePrice = item.overridePrice ?? item.unitPrice;
      const lineSubtotal = effectivePrice * item.quantity;
      const discountAmt =
        discount.mode === "percent"
          ? Number((lineSubtotal * Math.min(100, discount.value) / 100).toFixed(2))
          : Math.min(discount.value, lineSubtotal);
      const needsApproval =
        discountAmt >= approvalThresholds.discountOver && !approvedExceptions.includes("discount_threshold");
      if (needsApproval) {
        lastDiscountRef.current = { lineItemId, discount };
      }
      handleLineDiscountConfirm(lineItemId, discount);
    },
    [cart.items, approvalThresholds.discountOver, approvedExceptions, handleLineDiscountConfirm],
  );

  // Post-approval reapply: once the approval modal closes, reconfirm the
  // pending discount — the exception is registered server-side by then, so
  // the same hook action applies it (ADR-0001 §5.1 seam, see header note).
  useEffect(() => {
    if (approvalRequest === null && lastDiscountRef.current) {
      const pending = lastDiscountRef.current;
      lastDiscountRef.current = null;
      handleLineDiscountConfirm(pending.lineItemId, pending.discount);
    }
  }, [approvalRequest, handleLineDiscountConfirm]);

  const wrapApproval = useCallback(
    (fn: () => void) => () => {
      fn();
      lastDiscountRef.current = null;
    },
    [],
  );

  const taxPct = ((location.taxRate ?? 0) * 100).toFixed(2);

  // WEB-7 (t_77b2cd65): the exchange leg is a plain re-priced sale — line
  // discounts / promos / cart discounts don't ride along in v1, so the desk's
  // exchange toggle lights only for a clean cart.
  const cartExchangeable = useMemo(
    () => cart.items.every((i) => !i.lineDiscount && !i.promoCodeId) && totals.discountTotal === 0,
    [cart.items, totals.discountTotal],
  );

  const qtyMinus = (lineId: string, qty: number) => {
    if (qty <= 1) return;
    handleUpdateQuantity(lineId, qty - 1);
  };

  // ── UX-1 P3.1: anchored checkout flag (card t_34560e00) ─────────────────
  // `ux1_anchored_checkout` in localStorage: 'on' | 'off'; UNSET means the
  // default — ON at >=1100px, stacked below (which is also the kiosk shape,
  // so the kiosk contract is respected by the same media query). The initial
  // render is the classic stacked layout and the flag resolves in a layout
  // effect (pre-paint) — no mount-time reflow, no CLS.
  const [anchoredOn, setAnchoredOn] = useState(false);
  const [wideViewport, setWideViewport] = useState(false);
  // LAY-1 (t_ea9d9e66): the anchored-mode toggle renders into the shell
  // header's slot (next to the sync chip) via portal — the cart header row
  // regains full width. Null until the layout effect runs; the in-cart
  // fallback below keeps isolated renders (storybook) unchanged.
  const [headerSlot, setHeaderSlot] = useState<HTMLElement | null>(null);
  // useLayoutEffect: the flag must resolve BEFORE first paint — as a plain
  // effect it flipped after paint and cost a measurable layout shift on load
  // (CLS audit: 0.178 vs 0.153 stacked baseline; layout effect => parity).
  useLayoutEffect(() => {
    // Wide = >=1100px wide AND >=768px tall: the anchored chrome (scan row +
    // cart + actions + pinned totals, all with untouched 44/72px floors) needs
    // ~760px of viewport height; below that (e.g. the 1280x720 kiosk class)
    // the proven stacked layout stays — the kiosk contract is respected by
    // the same media query, not a special case.
    const wide = window.matchMedia("(min-width: 1100px) and (min-height: 768px)");
    const resolve = () => {
      const stored = window.localStorage.getItem("ux1_anchored_checkout");
      setWideViewport(wide.matches);
      setAnchoredOn(stored ? stored === "on" : wide.matches);
      // LAY-2: mirror the fkeys setting for the header toggle's aria state.
      try {
        setFkeysOn(window.localStorage.getItem(FKEYS_STORAGE_KEY) === "on");
      } catch {
        setFkeysOn(false);
      }
    };
    resolve();
    // LAY-1: same pre-paint pass grabs the header portal mount, so the
    // toggle appears with the anchored chrome in one commit (no extra CLS).
    setHeaderSlot(document.getElementById("bp-shell-header-slot"));
    wide.addEventListener("change", resolve);
    return () => wide.removeEventListener("change", resolve);
  }, []);
  const toggleAnchored = useCallback(() => {
    const next = !anchoredOn;
    window.localStorage.setItem("ux1_anchored_checkout", next ? "on" : "off");
    setAnchoredOn(next);
  }, [anchoredOn]);
  // Offline keeps its own right-column contract (the queue panel owns it).
  const anchored = anchoredOn && isOnline;

  const isCashier = !(employee.roleKey === "manager" || employee.roleKey === "owner");

  return (
    <div className={`bp-root${anchored ? " bp-root--anchored" : ""}`} data-testid="sell-root" data-anchored={anchored ? "true" : "false"}>
      {/* LAY-2 (t_24e2933a): header ⋯ menu — the canvas-quiet homes for the
          cashier Z-draft entry (managers keep the header Manager menu; one
          home per flow, same gating as the removed in-column link) and the
          function-keys setting. Portal target is the shell header slot, the
          same mount LAY-1 gave the layout toggle. */}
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
      {/* ── Left: entry / products / cart ─────────────────────────────────── */}
      <div className="bp-main">
        {restorableDraft && (
          <div className="bp-draftnote" role="status" data-testid="draft-restore">
            <span>
              Unsaved sale recovered from this register — saved {new Date(restorableDraft.savedAt).toLocaleString()}.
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

        <div className="bp-colL">
        {/* LAY-2: ONE entry field. The separate FILTER box and both hint
            lines are gone — this box filters the grid live AND takes the
            scan Enter-contract (exact SKU/barcode, else top hit). */}
        <div ref={scanEntryRef} data-testid="scan-entry" className="bp-scanentry">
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
            controlStyle={{ minHeight: 48 }}
            controlClassName="bp-amountcontrol"
            data-testid="scan-box"
          />
          {scanNotFound && (
            <div className="bp-scannotfound" role="status" data-testid="scan-not-found">
              No match — check the number, or tap a product below
            </div>
          )}
        </div>

        <div className="bp-products" data-testid="products">
          {/* LAY-2: no section caption — the tiles speak. Category chip row
              renders only because the catalog data already carries categories. */}
          {categoryChips.length > 0 && (
            <div className="bp-chips" role="group" aria-label="Product categories" data-testid="category-chips">
              {categoryChips.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  className={`bp-chip${activeCategoryId === c.id ? " bp-chip--on" : ""}`}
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
            {filteredItems.map((item) => {
              const { noPrice, knownStock, stockCount, outOfStock, disabled } = tileFlags(item);
              const defaultVariant =
                item.variants.find((v) => v.id === item.product.defaultVariantId) ?? item.variants[0];
              return (
                <BpButton
                  key={item.product.id}
                  label={`Add ${item.product.name}`}
                  variant="secondary"
                  isDisabled={disabled}
                  onClick={() => addFromTile(item)}
                  className={`bp-tilebtn${outOfStock ? " bp-tilebtn--out" : ""}`}
                  style={{
                    width: 170, /* ProductTile 170x110 */
                    height: 110,
                    position: "relative",
                    borderRadius: 8 /* CardCornerRadius */,
                  }}
                  data-testid={`tile-${item.product.slug}`}
                >
                  {knownStock && (
                    <span className="bp-tilestock" data-testid={`stock-${item.product.slug}`}>
                      {outOfStock ? "Out" : `${stockCount} left`}
                    </span>
                  )}
                  <span className="bp-tileinner">
                    <span className="bp-tilename">{item.product.name}</span>
                    <span className="bp-tileprice">{noPrice ? "—" : formatCurrency(defaultVariant?.price ?? 0)}</span>
                  </span>
                </BpButton>
              );
            })}
            {filteredItems.length === 0 && <span className="bp-noproducts">No products match.</span>}
            {stockNotice && (
              <div className="bp-stocknotice" role="status" data-testid="stock-notice">
                {stockNotice} — check the shelf or receive stock first
              </div>
            )}
          </div>
        </div>

        </div>

        <div className="bp-colC">
        <div className="bp-cartbox" data-testid="cart-box">
          {anchored &&
            (headerSlot ? (
              createPortal(
                <button
                  type="button"
                  className="bp-layouttoggle bp-layouttoggle--header"
                  onClick={toggleAnchored}
                  data-testid="anchored-toggle-cart"
                  aria-pressed={anchored}
                >
                  <span className="bp-layouttoggle__icon" aria-hidden="true">
                    ▤
                  </span>
                  Stacked layout
                </button>,
                headerSlot,
              )
            ) : (
              <button
                type="button"
                className="bp-layouttoggle bp-layouttoggle--cart"
                onClick={toggleAnchored}
                data-testid="anchored-toggle-cart"
                aria-pressed={anchored}
              >
                Stacked layout
              </button>
            ))}
          <div className="bp-cartcols bp-carthead">
            <span>QTY</span>
            <span>SKU</span>
            <span>DESCRIPTION</span>
            <span style={{ textAlign: "right" }}>UNIT</span>
            <span style={{ textAlign: "right" }}>DISC</span>
            <span style={{ textAlign: "right" }}>TOTAL</span>
          </div>
          {cart.items.map((item) => {
            const disc = lineDiscountAmount(item);
            const effective = item.overridePrice ?? item.unitPrice;
            const selected = item.id === selectedLineId;
            return (
              <div
                key={item.id}
                className="bp-cartrow"
                data-selected={selected}
                data-testid="cart-row"
                onClick={() => setSelectedLineId(item.id)}
              >
                <span className="bp-cartaccent" />
                <span className="bp-stepper">
                  <BpButton
                    label="Decrease quantity"
                    variant="secondary"
                    isDisabled={item.quantity <= 1}
                    isIconOnly
                    icon="−"
                    onClick={() => qtyMinus(item.id, item.quantity)}
                  />
                  <span className="bp-qtybox" data-testid="qty-value">{String(item.quantity)}</span>
                  <BpButton
                    label="Increase quantity"
                    variant="secondary"
                    isIconOnly
                    icon="+"
                    onClick={() => handleUpdateQuantity(item.id, item.quantity + 1)}
                  />
                </span>
                <span className="bp-cartcell bp-money" data-testid="row-sku">{item.sku}</span>
                <span className="bp-cartcell" >
                  {item.productName} — {item.variantName}
                </span>
                <span className="bp-cartcell bp-money">{formatCurrency(effective)}</span>
                <span className="bp-cartcell bp-money" data-testid="row-disc">{disc > 0 ? `−${formatCurrency(disc)}` : ""}</span>
                <span className="bp-cartcell bp-money bp-money-strong">
                  {formatCurrency(Number((effective * item.quantity - disc).toFixed(2)))}
                </span>
                <span className="bp-cartkebab">
                  <button
                    type="button"
                    className="bp-kebabbtn"
                    aria-label={`Actions for ${item.productName} ${item.variantName}`}
                    aria-haspopup="menu"
                    aria-expanded={kebabLineId === item.id}
                    data-testid="line-kebab"
                    onClick={(e) => {
                      e.stopPropagation();
                      setSelectedLineId(item.id);
                      setKebabLineId((v) => (v === item.id ? null : item.id));
                    }}
                  >
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="12" cy="5" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="12" cy="19" r="2"/></svg>
                  </button>
                  {kebabLineId === item.id && (
                    <div className="bp-kebabmenu" role="menu" aria-label="Line actions" data-testid="line-menu">
                      <button
                        type="button"
                        role="menuitem"
                        className="bp-kebabitem"
                        data-testid="remove-line"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleRemoveItemDirect(item.id);
                          setKebabLineId(null);
                        }}
                      >
                        Remove
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        className="bp-kebabitem"
                        data-testid="line-discount"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleLineDiscountRequest(item.id);
                          setKebabLineId(null);
                        }}
                      >
                        Discount line
                      </button>
                      <button type="button" role="menuitem" className="bp-kebabitem" disabled>
                        Sale discount <span className="bp-actionhint">— with sale discounts</span>
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        className="bp-kebabitem"
                        onClick={(e) => {
                          e.stopPropagation();
                          openReturnDesk();
                          setKebabLineId(null);
                        }}
                      >
                        Returns / Exchange
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        className="bp-kebabitem"
                        onClick={(e) => {
                          e.stopPropagation();
                          openReceiptPanel("reprint");
                          setKebabLineId(null);
                        }}
                      >
                        Reprint a receipt
                      </button>
                    </div>
                  )}
                </span>
              </div>
            );
          })}
          {cart.items.length === 0 && (
            <div className="bp-empty" data-testid="cart-empty">
              Cart is empty — scan or search above, or tap a product.
            </div>
          )}
        </div>

        {/* LAY-2 utility row: the six-button action grid is gone — per-line
            actions live in the row kebab; this slim row keeps Undo + Clear. */}
        <div className="bp-cartutility" data-testid="cart-actions">
          {liveUndoEntry && (
            <span className="bp-undoset" role="status" data-testid="undo-strip">
              <span className="bp-undoset__label">{undoLabel(liveUndoEntry)}</span>
              <BpButton
                label="Undo last line removal"
                variant="secondary"
                onClick={handleUndoLastRemove}
                data-testid="undo-btn"
              >
                Undo
              </BpButton>
            </span>
          )}
          <span className="bp-cartutility__spacer" />
          <BpButton
            label="Clear cart"
            variant="secondary"
            isDisabled={cart.items.length === 0}
            onClick={handleVoidCart}
            data-testid="clear-cart"
          >
            Clear cart
          </BpButton>
        </div>

        </div>
      </div>

      {/* ── Right: totals + tender strip skeleton ─────────────────────────── */}
      <div className="bp-aside" data-testid="aside">
        {!anchored && wideViewport && (
          <button
            type="button"
            className="bp-layouttoggle"
            onClick={toggleAnchored}
            data-testid="anchored-toggle"
            aria-pressed={anchored}
          >
            Anchored layout
          </button>
        )}
        <div className="bp-totalbox">
          <div className="bp-trow">
            <span>Subtotal</span>
            <span className="bp-tmoney" data-testid="subtotal">{formatCurrency(totals.subtotal + totals.modifiersTotal)}</span>
          </div>
          {totals.discountTotal > 0 && (
            <div className="bp-trow">
              <span>Discount</span>
              <span className="bp-tmoney" data-testid="discount-total">−{formatCurrency(totals.discountTotal)}</span>
            </div>
          )}
          <div className="bp-trow">
            <span>Tax</span>
            <span className="bp-tmoney" data-testid="tax">{formatCurrency(totals.taxTotal)}</span>
          </div>
          <div className="bp-totalrow">
            <span className="bp-totallabel">TOTAL</span>
            <span className="bp-totalamount" data-testid="total">
              {formatCurrency(totals.grandTotal)}
            </span>
          </div>
          <div className="bp-rate" data-testid="tax-rate">Sales tax {taxPct}%</div>
          <BpButton
            label="Take payment"
            variant="primary"
            isDisabled={cart.items.length === 0 || !activeShift || processing}
            onClick={handleCheckout}
            className="bp-paybtn"
            style={{ width: "100%", borderRadius: "var(--radius-element, 12px)" }}
            data-testid="take-payment"
          >
            <span className="bp-paybtn__stack">
              <span className="bp-paybtn__title">TAKE PAYMENT</span>
              <span className="bp-paybtn__hint">
                {cart.items.length === 0 ? "— ring a sale first" : !activeShift ? "— open a shift" : "— payment pad"}
              </span>
            </span>
          </BpButton>
        </div>

        {/* WEB-9 (t_02cbceea): operator-visible offline outbox. LAY-2: the
            at-rest strip ("nothing pending") hides — the sync dot + its
            popover carry queue state (alternate path); entries, held rows and
            sync-now appear the moment there is something to reconcile. The
            panel stays MOUNTED (useOutbox owns the reconciler — unmounting
            would stop auto-replay; display only). */}
        <div className="bp-colB">
          <OutboxPanel />
        </div>
      </div>

      {/* ── Overlays: picker + the hook-driven modals ─────────────────────── */}
      {pickerItem && (
        <div role="dialog" aria-modal="true" aria-label="Pick variant" className="bp-pickerbackdrop" data-testid="variant-picker">
          <div className="bp-picker">
            <div className="bp-pickerhead">
              <span className="bp-pickertitle">{pickerItem.product.name}</span>
              <span className="bp-pickersub">Choose a variant</span>
            </div>
            <div className="bp-pickerrows">
              {pickerItem.variants.map((v) => {
                const stock = stockByVariantId.get(v.id) ?? 0;
                return (
                  <BpButton
                    key={v.id}
                    label={`Add ${v.name}`}
                    variant="secondary"
                    isDisabled={stock <= 0}
                    onClick={() => pickVariant(v, pickerItem.product)}
                    className="bp-variantrow"
                    data-testid={`variant-${v.sku}`}
                  >
                    <span className="bp-variantname">{v.name}</span>
                    <span className="bp-variantmeta">
                      <span>{stock > 0 ? `${stock} in stock` : "Out"}</span>
                      <span className="bp-variantprice">{formatCurrency(v.price)}</span>
                    </span>
                  </BpButton>
                );
              })}
            </div>
            <BpButton label="Close variant picker" variant="secondary" onClick={() => setPickerItem(null)} className="bp-pickerdone">
              Done
            </BpButton>
          </div>
        </div>
      )}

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
            currentDiscount={item.lineDiscount}
            onConfirm={wrappedLineDiscountConfirm}
            onClear={handleLineDiscountClear}
            onCancel={() => setLineDiscountLineId(null)}
          />
        );
      })()}

      {approvalRequest &&
        (isOnline ? (
          <ApprovalModal
            request={approvalRequest}
            onApproved={handleApprovalResult}
            onDenied={wrapApproval(handleApprovalDenied)}
          />
        ) : (
          // OFF-2 (t_c83bcb8d): offline, the pad consumes against the matrix
          // cached at session start and queues the approval_consume op
          // (ADR-0003 §Offline approvals; G8 amended — same button, the
          // lane choice follows the live link).
          <OfflineApprovalPad
            request={approvalRequest}
            onApproved={handleApprovalResult}
            onDenied={wrapApproval(handleApprovalDenied)}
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

      {screen === "tender" && (
        <PaymentPad
          totals={totals}
          processing={processing}
          isOnline={isOnline}
          onBack={() => setScreen("selling")}
          onConfirm={handleTenderConfirm}
        />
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
            cartExchangeable={cartExchangeable}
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
