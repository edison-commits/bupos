"use server";

/**
 * WEB-6 (t_406ef922): gift-card lookup for the payment pad.
 *
 * The register's read-store snapshot does not carry gift_cards on the PG path
 * (`postgres-read-store.ts` returns `giftCards: []`), so a pad that looked up
 * the card from props rendered a dead GIFT CARD button on live data. This is a
 * READ-ONLY action (no money moves; the commit path still debits the card and
 * writes gift_card_transactions inside the checkout transaction) scoped to the
 * caller's register session + org, so the pad can prove the card exists and
 * show its real balance before recording the tender.
 *
 * Not a commit endpoint: it returns { id, code, balance } only, and every
 * value is re-derived server-side again at commit time.
 */

import { requireRegisterPermission } from "@/lib/authz";
import { orgQuery } from "@/lib/supabase-rest";
import { readStore } from "@/lib/persistence/store";

const isPg = () => !!process.env.USE_POSTGRES;

export interface GiftCardLookup {
  id: string;
  code: string;
  balance: number;
  expiresAt?: string;
}

export async function lookupGiftCardAction(codeInput: string): Promise<GiftCardLookup | null> {
  const ctx = await requireRegisterPermission("register.open");
  const organizationId = ctx.employee.organizationId;
  const code = String(codeInput ?? "").trim();
  if (!code) return null;

  let row: { id: string; code: string; balance: string | number; status: string; expires_at: string | null } | undefined;

  if (isPg()) {
    const { rows } = await orgQuery(
      organizationId,
      `SELECT id, code, balance, status, expires_at
         FROM gift_cards
        WHERE organization_id = $1 AND lower(code) = lower($2)
        LIMIT 1`,
      [organizationId, code],
    );
    row = rows[0] as typeof row;
  } else {
    const store = await readStore(organizationId);
    const card = store.giftCards.find((g) => g.code.toLowerCase() === code.toLowerCase());
    if (card) {
      row = {
        id: card.id,
        code: card.code,
        balance: card.balance,
        status: card.status,
        expires_at: card.expiresAt ?? null,
      };
    }
  }

  if (!row) return null;
  if (row.status !== "active") return null;
  if (row.expires_at && new Date(row.expires_at).getTime() < Date.now()) return null;
  return { id: row.id, code: row.code, balance: Number(row.balance), expiresAt: row.expires_at ?? undefined };
}
