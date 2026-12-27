import "server-only";

import type { Cart } from "@/lib/cart/types";
import type { GiftCard, GiftCardTransaction, Layaway } from "@/lib/domain/types";
import type { LocalStoreData } from "@/lib/persistence/types";

/**
 * The gift cards and layaways shown in the back office. They are read here
 * rather than with the store overview, which is cached for a while and does not
 * hold them: a card sold at the register has to show up straight away.
 */

const LIST_LIMIT = 300;
const CLOSED_LAYAWAY_LIMIT = 100;

export interface GiftCardEntry {
  id: string;
  /** Only the end of the code, since anyone holding the whole code can spend the card. */
  codeEnding: string;
  status: GiftCard["status"];
  balance: number;
  initialBalance: number;
  customerName: string | null;
  activatedBy: string | null;
  activatedAt: string;
  history: { id: string; type: GiftCardTransaction["transactionType"]; amount: number; createdAt: string }[];
}

export interface GiftCardLedger {
  /** Newest activity first, up to a few hundred. The totals cover every card. */
  cards: GiftCardEntry[];
  matching: number;
  search: string;
  totals: { cards: number; active: number; outstanding: number };
}

export interface LayawayEntry {
  id: string;
  status: Layaway["status"];
  customerName: string;
  customerPhone: string | null;
  storeName: string;
  startedBy: string | null;
  createdAt: string;
  dueDate: string | null;
  notes: string | null;
  grandTotal: number;
  paid: number;
  balanceDue: number;
  items: { name: string; variant: string; quantity: number }[];
  payments: { id: string; tenderType: string; amount: number; takenBy: string | null; createdAt: string }[];
}

export interface LayawayLedger {
  /** Every open layaway, then the most recently closed ones. */
  layaways: LayawayEntry[];
  totals: { open: number; readyForPickup: number; paidOnOpen: number; balanceDue: number };
}

type Row = Record<string, unknown>;

const text = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : null);
const isoDate = (value: unknown) => new Date(value as string).toISOString();
const fullName = (first: unknown, last: unknown) => [text(first), text(last)].filter(Boolean).join(" ");

/** At most the last four characters, and never more than half of a short code. */
export function codeEnding(code: string): string {
  return code.slice(code.length - Math.min(4, Math.floor(code.length / 2)));
}

async function query(orgId: string, sql: string, params: unknown[]): Promise<Row[]> {
  const { orgQuery } = await import("@/lib/supabase-rest");
  return (await orgQuery(orgId, sql, params)).rows as Row[];
}

async function devStore(): Promise<LocalStoreData> {
  const { readStore } = await import("@/lib/persistence/store");
  return readStore();
}

/**
 * Search takes a customer's name, a whole code, or the last characters shown on
 * the page. A longer piece of a code finds nothing, so a code can't be worked
 * out one character at a time.
 */
export async function readGiftCardLedger(orgId: string, searchText = ""): Promise<GiftCardLedger> {
  const search = searchText.trim().slice(0, 100);
  if (!process.env.USE_POSTGRES) return devGiftCards(await devStore(), search);

  const [totals, rows] = await Promise.all([
    query(
      orgId,
      `SELECT count(*)::int AS cards,
              count(*) FILTER (WHERE status = 'active')::int AS active,
              COALESCE(sum(balance) FILTER (WHERE status = 'active'), 0)::float8 AS outstanding
         FROM gift_cards WHERE organization_id = $1`,
      [orgId],
    ),
    query(
      orgId,
      `WITH found AS (
         SELECT gc.id, gc.code, gc.status, gc.balance, gc.initial_balance, gc.activated_at, gc.activated_by, gc.updated_at,
                c.first_name, c.last_name, count(*) OVER ()::int AS matching
           FROM gift_cards gc
           LEFT JOIN customers c ON c.id = gc.customer_id AND c.organization_id = $1
          WHERE gc.organization_id = $1
            AND ($2 = '' OR lower(gc.code) = lower($2)
                 OR (length($2) <= least(4, length(gc.code) / 2) AND lower(right(gc.code, length($2))) = lower($2))
                 OR strpos(lower(concat_ws(' ', c.first_name, c.last_name)), lower($2)) > 0)
          ORDER BY gc.updated_at DESC, gc.id
          LIMIT ${LIST_LIMIT}
       )
       SELECT f.*, e.display_name AS activated_by_name,
              COALESCE((SELECT json_agg(json_build_object('id', t.id, 'type', t.transaction_type,
                               'amount', t.amount::float8, 'createdAt', t.created_at) ORDER BY t.created_at DESC)
                          FROM gift_card_transactions t WHERE t.gift_card_id = f.id), '[]'::json) AS history
         FROM found f
         LEFT JOIN employees e ON e.id = f.activated_by AND e.organization_id = $1
        ORDER BY f.updated_at DESC, f.id`,
      [orgId, search],
    ),
  ]);
  return {
    search,
    matching: Number(rows[0]?.matching ?? 0),
    totals: {
      cards: Number(totals[0].cards), active: Number(totals[0].active), outstanding: Number(totals[0].outstanding),
    },
    cards: rows.map((r) => ({
      id: r.id as string,
      codeEnding: codeEnding(r.code as string),
      status: r.status as GiftCardEntry["status"],
      balance: Number(r.balance),
      initialBalance: Number(r.initial_balance),
      customerName: fullName(r.first_name, r.last_name) || null,
      activatedBy: text(r.activated_by_name),
      activatedAt: isoDate(r.activated_at),
      history: r.history as GiftCardEntry["history"],
    })),
  };
}

export async function readLayawayLedger(orgId: string): Promise<LayawayLedger> {
  if (!process.env.USE_POSTGRES) return withTotals(devLayaways(await devStore()));

  const rows = await query(
    orgId,
    `WITH listed AS (
       SELECT l.*, l.status IN ('active', 'partially_paid', 'paid_in_full') AS is_open,
              row_number() OVER (PARTITION BY l.status IN ('active', 'partially_paid', 'paid_in_full')
                                 ORDER BY l.updated_at DESC, l.id) AS place
         FROM layaways l WHERE l.organization_id = $1
     )
     SELECT l.id, l.status, l.created_at, l.due_date, l.notes, l.grand_total, l.deposit_paid, l.balance_due,
            l.cart_snapshot, c.first_name, c.last_name, c.phone, loc.name AS store_name, e.display_name AS started_by,
            COALESCE((SELECT json_agg(json_build_object('id', p.id, 'tenderType', p.tender_type,
                             'amount', p.amount::float8, 'takenBy', pe.display_name, 'createdAt', p.created_at)
                             ORDER BY p.created_at)
                        FROM layaway_payments p
                        LEFT JOIN employees pe ON pe.id = p.employee_id AND pe.organization_id = $1
                       WHERE p.layaway_id = l.id), '[]'::json) AS payments
       FROM listed l
       LEFT JOIN customers c ON c.id = l.customer_id AND c.organization_id = $1
       LEFT JOIN locations loc ON loc.id = l.location_id AND loc.organization_id = $1
       LEFT JOIN employees e ON e.id = l.employee_id AND e.organization_id = $1
      WHERE l.is_open OR l.place <= ${CLOSED_LAYAWAY_LIMIT}
      ORDER BY l.is_open DESC,
               CASE WHEN l.is_open THEN l.due_date END ASC NULLS LAST,
               l.updated_at DESC, l.id`,
    [orgId],
  );
  return withTotals(rows.map((r) => ({
    id: r.id as string,
    status: r.status as LayawayEntry["status"],
    customerName: fullName(r.first_name, r.last_name) || "Customer removed",
    customerPhone: text(r.phone),
    storeName: text(r.store_name) ?? "",
    startedBy: text(r.started_by),
    createdAt: isoDate(r.created_at),
    dueDate: r.due_date ? isoDate(r.due_date) : null,
    notes: text(r.notes),
    grandTotal: Number(r.grand_total),
    paid: Number(r.deposit_paid),
    balanceDue: Number(r.balance_due),
    items: itemsIn(typeof r.cart_snapshot === "string" ? JSON.parse(r.cart_snapshot) : r.cart_snapshot),
    payments: r.payments as LayawayEntry["payments"],
  })));
}

function itemsIn(snapshot: unknown): LayawayEntry["items"] {
  return ((snapshot as Partial<Cart> | null)?.items ?? []).map((i) => ({
    name: i.productName, variant: i.variantName, quantity: i.quantity,
  }));
}

const isOpen = (l: Pick<LayawayEntry, "status">) => ["active", "partially_paid", "paid_in_full"].includes(l.status);

function withTotals(layaways: LayawayEntry[]): LayawayLedger {
  const open = layaways.filter(isOpen);
  const sum = (pick: (l: LayawayEntry) => number) => Number(open.reduce((total, l) => total + pick(l), 0).toFixed(2));
  return {
    layaways,
    totals: {
      open: open.length,
      readyForPickup: open.filter((l) => l.status === "paid_in_full").length,
      paidOnOpen: sum((l) => l.paid),
      balanceDue: sum((l) => l.balanceDue),
    },
  };
}

/* The JSON-file store used in development without a database. */

function devGiftCards(store: LocalStoreData, search: string): GiftCardLedger {
  const wanted = search.toLowerCase();
  const cards = store.giftCards.flatMap((gc) => {
    const customer = store.customers.find((c) => c.id === gc.customerId);
    const customerName = customer ? fullName(customer.firstName, customer.lastName) : null;
    const code = gc.code.toLowerCase();
    if (wanted && code !== wanted && codeEnding(code) !== wanted && !customerName?.toLowerCase().includes(wanted)) return [];
    return [{
      id: gc.id, codeEnding: codeEnding(gc.code), status: gc.status, balance: gc.balance,
      initialBalance: gc.initialBalance, customerName, activatedAt: gc.activatedAt,
      activatedBy: store.employees.find((e) => e.id === gc.activatedBy)?.displayName ?? null,
      history: store.giftCardTransactions.filter((t) => t.giftCardId === gc.id)
        .map((t) => ({ id: t.id, type: t.transactionType, amount: t.amount, createdAt: t.createdAt })),
    }];
  });
  const active = store.giftCards.filter((gc) => gc.status === "active");
  return {
    search, matching: cards.length, cards: cards.slice(0, LIST_LIMIT),
    totals: {
      cards: store.giftCards.length, active: active.length,
      outstanding: active.reduce((total, gc) => total + gc.balance, 0),
    },
  };
}

function devLayaways(store: LocalStoreData): LayawayEntry[] {
  const employeeName = (id: string) => store.employees.find((e) => e.id === id)?.displayName ?? null;
  return store.layaways.map((l) => {
    const customer = store.customers.find((c) => c.id === l.customerId);
    return {
      id: l.id, status: l.status, createdAt: l.createdAt, dueDate: l.dueDate ?? null, notes: l.notes ?? null,
      customerName: customer ? fullName(customer.firstName, customer.lastName) : "Customer removed",
      customerPhone: customer?.phone ?? null,
      storeName: store.locations.find((loc) => loc.id === l.locationId)?.name ?? "",
      startedBy: employeeName(l.employeeId),
      grandTotal: l.grandTotal, paid: l.depositPaid, balanceDue: l.balanceDue, items: itemsIn(l.cartSnapshot),
      payments: store.layawayPayments.filter((p) => p.layawayId === l.id).map((p) => ({
        id: p.id, tenderType: p.tenderType, amount: p.amount, takenBy: employeeName(p.employeeId), createdAt: p.createdAt,
      })),
    };
  }).sort((a, b) => Number(isOpen(b)) - Number(isOpen(a)));
}
