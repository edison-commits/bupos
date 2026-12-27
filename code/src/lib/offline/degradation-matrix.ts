/**
 * OFF-5 (t_6c9aa2a8) — the enforced offline degradation matrix.
 *
 * ONE table answering, for every register surface: what happens when the
 * link is down? (ADR-0003; PHASE-PLAN-full-offline OFF-5.)
 *
 *   oplog             — works fully offline: the surface runs on the typed
 *                       op-log (intent + entry-time inputs + preconditions;
 *                       the server re-validates everything at replay).
 *   local             — works fully offline WITHOUT the queue: device-local
 *                       state/channel only, no server round trip to fake.
 *   degraded_readonly — serves from cached, version-stamped projections
 *                       with the staleness/advisory banner VISIBLE; the
 *                       server re-derives truth at replay (never a merge).
 *   hard_blocked      — offline, the surface renders its blocking state with
 *                       the EXACT operator reason string from
 *                       OFFLINE_BLOCK_REASONS. No silent half-path.
 *
 * The storage-honesty probe (OFF-4 / WEB-4) governs ENTRY: until the probe
 * verifies the IndexedDB substrate, no surface may promise the queue
 * (WEB-9: no durable queue => no offline promises). `evaluateOfflineSurface`
 * therefore BLOCKS oplog surfaces on `substrateOk: false` and forces a loud
 * advisory onto read-only/local surfaces — degraded banner states are the
 * contract, never a silent recreate (the probe reports; it never repairs).
 *
 * Non-negotiables restated here so every consumer sees them next to the
 * table (ADR-0002 invariants, normative throughout):
 *   - NO LOCAL LEDGER OF RECORD: the server stays the single writer and the
 *     only books-of-record; every offline row above is queue/cache, never
 *     a second book.
 *   - record-retry != charge-retry: money movement never auto-retries; the
 *     replay lanes restate it in source (pinned by the OFF-5 matrix test).
 *   - dead-letter rows resolve by OPERATOR action only — there is no
 *     auto-resolve path in the reconciler.
 *   - IDB schema stays one-way versioned (ADR-0002 rule; probe never bumps).
 */

/** The offline posture of a surface, per the matrix legend above. */
export const OFFLINE_SURFACE_MODES = ["oplog", "local", "degraded_readonly", "hard_blocked"] as const;
export type OfflineSurfaceMode = (typeof OFFLINE_SURFACE_MODES)[number];
/** Verdict mode: `online` when the link is up (gate is a passthrough). */
export type EffectiveMode = OfflineSurfaceMode | "online";

/** Every register surface, by stable id (test-pinned to stay total). */
export type SurfaceId =
  | "sale"
  | "no_sale"
  | "cart_void_unsent"
  | "return"
  | "return_no_receipt"
  | "special_orders"
  | "approval_consume"
  | "manager_override"
  | "z_close"
  | "cart_drafts"
  | "customer_display"
  | "price_read"
  | "stock_read"
  | "customer_attach"
  | "customer_edit"
  | "receipt_reprint"
  | "receipt_email"
  | "session_open"
  | "session_close"
  | "backoffice_edits"
  | "dead_letter_resolution"
  | "promo_code"
  | "layaway"
  | "gift_card_sale"
  | "balance_tender";

/**
 * EXACT operator reason strings for the hard-blocked rows and the
 * substrate gate. The blocking UI renders these verbatim
 * (`OfflineSurfaceGate`); the matrix test pins row === constant. Never
 * reword one side without the other.
 */
export const OFFLINE_BLOCK_REASONS = {
  sessionOpen:
    "Clock-in needs the store server. Reconnect to start the session — the register unlock waits for the link; nothing was recorded yet.",
  sessionClose:
    "Closing the shift is recorded by the store server. Reconnect to close it — your offline Z draft keeps counting the day meanwhile, and the drawer count stays on paper.",
  emailReceipt:
    "Emailing a receipt needs the store server. Offer a printed copy now — the sale itself is already safe in the offline queue.",
  backofficeEdits:
    "Prices, catalog and customer edits are server records — this register never keeps its own book. Reconnect to make the change; selling continues on the last synced prices.",
  specialOrders:
    "Special orders need the internet, because every register shares the same list and deposits. Reconnect to continue. No money has been recorded.",
  returnNoReceipt:
    "A return without a receipt needs the internet, because it uses today's prices and the customer's store credit. Reconnect to finish it. Nothing has been returned yet.",
  limitedPromo:
    "This code can only be used a set number of times, so it needs a connection. Reconnect to use it, or ring the sale without it.",
  layaway:
    "Layaways need a connection, so two registers can't promise the same item or take the same payment. Park the sale and finish it when you are back online.",
  giftCardSale:
    "Gift cards are sold online only, so a card is never handed over without its balance. Reconnect to sell it.",
  balanceTender:
    "Store credit, points and gift cards need a connection to check the balance. Take cash or card instead.",
  customerEdits:
    "Adding a customer or changing their tax needs the store server. Finish the sale without it, or reconnect first. Customers already on this register can still be added to a sale.",
  /** Probe verdict unverified/degraded: no durable queue => no offline promise (WEB-9). */
  substrateDown:
    "This register has not passed its storage check, so the offline queue cannot promise to keep your work. Reconnect once to re-run the check before ringing anything offline.",
  /** Reads survive without the queue, but the degraded state must be VISIBLE. */
  substrateAdvisory:
    "Storage check has not passed — offline reads below come from the last verified sync and may be empty. Nothing you see here is a promise the queue holds.",
} as const;

export interface SurfaceContract {
  /** Operator-facing name (outbox panel / docs share this wording). */
  label: string;
  mode: OfflineSurfaceMode;
  /** Why: ADR/plan/carde cite — the matrix never asserts without provenance. */
  basis: string;
  /** The file whose code enforces this row (test asserts the file exists). */
  enforcement: string;
  /** Exact blocking reason; required for hard_blocked rows. */
  blockedReason?: string;
  /** What the degraded fallback IS; required for degraded_readonly rows. */
  degradedNote?: string;
}

/**
 * THE matrix. One row per register surface. The offline-day contract:
 * nothing here invents a local book of record, a merge, or an auto-retry.
 */
export const DEGRADATION_MATRIX: Record<SurfaceId, SurfaceContract> = {
  sale: {
    label: "Sale checkout",
    mode: "oplog",
    basis: "ADR-0003 §Op-log; WEB-9 lane (pre-OFF legacy op)",
    enforcement: "src/lib/offline/outbox-reconciler.ts",
  },
  no_sale: {
    label: "No-sale (drawer event)",
    mode: "oplog",
    basis: "ADR-0003 §Op-log; WEB-9 lane (pre-OFF legacy op)",
    enforcement: "src/lib/offline/outbox-reconciler.ts",
  },
  cart_void_unsent: {
    label: "Void of a not-yet-replayed sale",
    mode: "oplog",
    basis: "ADR-0003 §Returns/voids — same-device queue amend before first send; server voids of replayed sales stay online-only",
    enforcement: "src/lib/offline/offline-ops.ts",
  },
  return: {
    label: "Returns (offline return desk)",
    mode: "oplog",
    basis: "OFF-2 — cached verbatim receipts in, `return` op out; restock/ledger computed at replay from authority",
    enforcement: "src/components/register/offline-return-modal.tsx",
  },
  special_orders: {
    label: "Special orders and deposits",
    mode: "hard_blocked",
    basis: "ADR-0003 §What stays online-only — the order list, the deposit and the balance are server records shared by every register",
    enforcement: "src/components/register/special-orders.tsx",
    blockedReason: OFFLINE_BLOCK_REASONS.specialOrders,
  },
  return_no_receipt: {
    label: "Return without a receipt",
    mode: "hard_blocked",
    basis: "ADR-0003 §What stays online-only — today's price, the manager's PIN and the store credit balance are all server records",
    enforcement: "src/components/register/no-receipt-return.tsx",
    blockedReason: OFFLINE_BLOCK_REASONS.returnNoReceipt,
  },
  approval_consume: {
    label: "Offline approval (consume)",
    mode: "oplog",
    basis: "OFF-2 — consumes the session-start cached matrix; `approval_consume` burns symmetrically at replay; ADR-0001 G8 amended",
    enforcement: "src/components/register/offline-approval-pad.tsx",
  },
  manager_override: {
    label: "Manager override (PIN-gated exception)",
    mode: "oplog",
    basis:
      "ADR-0003 §Offline approvals — PIN captured offline, verified at REPLAY against the live credential table; a matrix change dead-letters approval_matrix_changed, never a silent stale threshold",
    enforcement: "src/components/register/offline-approval-pad.tsx",
  },
  z_close: {
    label: "Z close (end of day)",
    mode: "oplog",
    basis:
      "OFF-3 + ADR-0003 §Z-close — DRAFT only: day-so-far projection + pending op aggregates; the server Z stays the only close; variance blocks until reconciled",
    enforcement: "src/components/register/z-draft-panel.tsx",
  },
  cart_drafts: {
    label: "Parked sales / autosave drafts",
    mode: "local",
    basis: "Device-local IDB drafts (WEB-9 recovery discipline) — no server round trip to fake, nothing to replay",
    enforcement: "src/lib/offline/idb-store.ts",
  },
  customer_display: {
    label: "Customer-facing display",
    mode: "local",
    basis:
      "R27-H7 validated BroadcastChannel mirror (device-local, WEB-9-era) — works with the link down; nothing server-derived is shown",
    enforcement: "src/app/customer-display/page.tsx",
  },
  price_read: {
    label: "Prices on the selling screen",
    mode: "degraded_readonly",
    basis:
      "OFF-4 staleness gate — cached catalog prices serve with the freshness banner VISIBLE; the server re-prices at replay, so a stale price can never mislabel money",
    enforcement: "src/lib/offline/read-models.ts",
    degradedNote:
      "Prices come from the last sync (age on the banner above). The server re-prices every line when the sale replays — the customer is never overcharged by a stale screen.",
  },
  stock_read: {
    label: "Stock counts on the selling screen",
    mode: "degraded_readonly",
    basis:
      "OFF-4 staleness gate — cached counts serve with the banner; two registers selling the last unit both replay, and the count goes below zero",
    enforcement: "src/lib/offline/read-models.ts",
    degradedNote:
      "Stock counts are as of the last sync. You can sell an item that shows none left. The sale is recorded and the count goes below zero, so count the item when you can.",
  },
  customer_attach: {
    label: "Customer on a sale",
    mode: "degraded_readonly",
    basis:
      "OFF-4 cached customer list: a known customer can go on an offline sale; tax exemption and points are worked out again at replay",
    enforcement: "src/components/register/customer-panel.tsx",
    degradedNote:
      "Customers come from the last sync. Anyone added elsewhere since then won't show until the link is back.",
  },
  customer_edit: {
    label: "Add a customer, tax-exempt, past purchases",
    mode: "hard_blocked",
    basis: "ADR-0003 §What stays online-only: customers are server records",
    enforcement: "src/components/register/customer-panel.tsx",
    blockedReason: OFFLINE_BLOCK_REASONS.customerEdits,
  },
  receipt_reprint: {
    label: "Receipt reprint",
    mode: "degraded_readonly",
    basis:
      "OFF-2 ack-time receipt cache (verbatim-receipt discipline) — this device reprints what it issued; other registers' receipts are not on this device",
    enforcement: "src/components/register/reprint-panel.tsx",
    degradedNote:
      "Offline reprint serves this register's own cached copy, verbatim as issued. Copies from other registers wait for the link.",
  },
  receipt_email: {
    label: "Email the receipt",
    mode: "hard_blocked",
    basis: "Server send — no local mailer, no second outbox; ADR-0003 keeps side channels out of the queue",
    enforcement: "src/components/register/receipt-email-form.tsx",
    blockedReason: OFFLINE_BLOCK_REASONS.emailReceipt,
  },
  session_open: {
    label: "Session open (clock-in / register unlock)",
    mode: "hard_blocked",
    basis:
      "No local ledger of record — the session is a server row; ADR-0003 §What stays online-only extends to session identity",
    enforcement: "src/components/register/store-clock-in.tsx",
    blockedReason: OFFLINE_BLOCK_REASONS.sessionOpen,
  },
  session_close: {
    label: "Session close (shift close)",
    mode: "hard_blocked",
    basis:
      "No local ledger of record — distinct from the OFF-3 Z DRAFT, which queues; the shift itself closes on the server only",
    enforcement: "src/components/register/shift-close-modal.tsx",
    blockedReason: OFFLINE_BLOCK_REASONS.sessionClose,
  },
  backoffice_edits: {
    label: "Catalog / customer / price / admin edits",
    mode: "hard_blocked",
    basis: "ADR-0003 §What stays online-only — read models refresh on sync; the register never authors master data",
    enforcement: "src/app/register/page.tsx",
    blockedReason: OFFLINE_BLOCK_REASONS.backofficeEdits,
  },
  dead_letter_resolution: {
    label: "Dead-letter resolution",
    mode: "local",
    basis:
      "ADR-0003 acceptance 3 — the row resolution UI is an operator decision on device state; no auto-resolve path exists anywhere in the reconciler",
    enforcement: "src/components/register/outbox-panel.tsx",
  },
  promo_code: {
    label: "Promo code",
    mode: "oplog",
    basis:
      "ADR-0003 §Op-log. Travels inside the queued sale, and checkout judges its dates by when the sale was rung up. A code with a limited number of uses is refused at entry with OFFLINE_BLOCK_REASONS.limitedPromo",
    enforcement: "src/components/register/usePOSTerminal.ts",
  },
  layaway: {
    label: "Layaway: start, take a payment, pick up",
    mode: "hard_blocked",
    basis: "ADR-0003 §What stays online-only. Holds stock and moves a shared balance, both server records",
    enforcement: "src/components/register/layaway-panels.tsx",
    blockedReason: OFFLINE_BLOCK_REASONS.layaway,
  },
  gift_card_sale: {
    label: "Sell a gift card",
    mode: "hard_blocked",
    basis: "ADR-0003 §What stays online-only. The card must exist on the server before the customer leaves with it",
    enforcement: "src/components/register/gift-card-panel.tsx",
    blockedReason: OFFLINE_BLOCK_REASONS.giftCardSale,
  },
  balance_tender: {
    label: "Pay with store credit, points or a gift card",
    mode: "hard_blocked",
    basis: "ADR-0003 §What stays online-only. The balance is a server record; an offline copy could be spent twice",
    enforcement: "src/components/register/payment-pad.tsx",
    blockedReason: OFFLINE_BLOCK_REASONS.balanceTender,
  },
} as const;

export interface OfflineCaps {
  /** Live link (useOnlineStatus — active /api/health probe, not navigator.onLine alone). */
  linkUp: boolean;
  /** Storage-honesty verdict: the probe verified the IDB substrate at session open. */
  substrateOk: boolean;
}

export interface OfflineGateVerdict {
  mode: EffectiveMode;
  allowed: boolean;
  /** Exact operator reason when blocked, the visible advisory when degraded-with-caveat, else null. */
  reason: string | null;
}

/**
 * The single gate every offline-capable surface consults. Pure — the UI
 * adapter (`OfflineSurfaceGate`) supplies the live caps from
 `useOnlineStatus` + the storage probe and renders the verdict.
 */
export function evaluateOfflineSurface(surface: SurfaceId, caps: OfflineCaps): OfflineGateVerdict {
  const row = DEGRADATION_MATRIX[surface];
  if (caps.linkUp) return { mode: "online", allowed: true, reason: null };
  if (row.mode === "hard_blocked") {
    return { mode: "hard_blocked", allowed: false, reason: row.blockedReason ?? null };
  }
  if (!caps.substrateOk) {
    // Storage honesty governs entry: oplog surfaces cannot promise the
    // queue => block. Reads degrade LOUDLY with the advisory — never silent.
    if (row.mode === "oplog") {
      return { mode: "hard_blocked", allowed: false, reason: OFFLINE_BLOCK_REASONS.substrateDown };
    }
    return { mode: row.mode, allowed: true, reason: OFFLINE_BLOCK_REASONS.substrateAdvisory };
  }
  return { mode: row.mode, allowed: true, reason: null };
}
