"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { activateGiftCardAction, disableGiftCardAction, reloadGiftCardAction } from "@/app/admin/gift-card-actions";
import type { GiftCardLedger } from "@/lib/admin/customer-ledgers";
import { orThrow } from "@/lib/admin/or-throw";
import type { Customer } from "@/lib/domain/types";
import { formatCurrency, formatDate as formatDateIn } from "@/lib/format";
import { usePasswordGate } from "@/components/shared/password-gate";

const STATUS_COLORS: Record<string, string> = {
  active: "bg-emerald-100 text-emerald-800",
  depleted: "bg-zinc-100 text-zinc-600",
  disabled: "bg-red-100 text-red-800",
  expired: "bg-amber-100 text-amber-800",
};

export function GiftCardManager({ ledger, customers, timeZone }: { ledger: GiftCardLedger; customers: Customer[]; timeZone: string }) {
  // The zone has to be passed in: see formatDateTime in lib/utils/date.ts.
  const formatDate = (iso: string) =>
    formatDateIn(iso, { month: "short", day: "numeric", year: "numeric", timeZone });
  const { cards, matching, search, totals } = ledger;
  const [showActivateForm, setShowActivateForm] = useState(false);
  const [selectedCard, setSelectedCard] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const [promptPassword, passwordGate] = usePasswordGate();

  return (
    <div className="space-y-4">
      {/* Summary */}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
        <div className="rounded-2xl border border-zinc-200 bg-zinc-50 px-4 py-3">
          <p className="text-xs text-zinc-500">Total cards</p>
          <p className="mt-1 text-2xl font-semibold">{totals.cards}</p>
        </div>
        <div className="rounded-2xl border border-zinc-200 bg-zinc-50 px-4 py-3">
          <p className="text-xs text-zinc-500">Active</p>
          <p className="mt-1 text-2xl font-semibold">{totals.active}</p>
        </div>
        <div className="rounded-2xl border border-zinc-200 bg-zinc-50 px-4 py-3">
          <p className="text-xs text-zinc-500">Still to be spent</p>
          <p className="mt-1 text-2xl font-semibold">{formatCurrency(totals.outstanding)}</p>
        </div>
      </div>

      {/* Action bar */}
      <button
        onClick={() => setShowActivateForm(!showActivateForm)}
        className="rounded-2xl bg-zinc-900 px-4 py-2 text-sm font-semibold text-white"
      >
        {showActivateForm ? "Cancel" : "Activate new gift card"}
      </button>

      {/* Activate form */}
      {showActivateForm && (
        <form
          onSubmit={async (e) => {
            // R52-I: step-up re-auth before activation. Server
            // (`activateGiftCardAction`) gates on
            // bucketKey:'gift-card-activate-stepup' (R45-H); prior UI
            // submitted without actorPassword so every activation
            // threw. Prompt for password, then submit with pwd
            // included in FormData.
            e.preventDefault();
            const form = e.currentTarget;
            const fd = new FormData(form);
            const amount = Number(fd.get("amount"));
            if (!Number.isFinite(amount) || amount <= 0) return;
            const pwd = await promptPassword({
              title: `Activate gift card for ${formatCurrency(amount)}?`,
              description:
                "Gift cards are cash-equivalent. Confirm with your password — activation can't be reversed (only disabled, which zeroes the balance).",
              confirmLabel: "Activate card",
              confirmVariant: "default",
            });
            if (!pwd) return;
            fd.set("actorPassword", pwd);
            startTransition(async () => {
              try {
                orThrow(await activateGiftCardAction(fd));
                setShowActivateForm(false);
              } catch (err) {
                window.alert(err instanceof Error ? err.message : "Failed to activate gift card");
              }
            });
          }}
          className="rounded-xl border border-zinc-200 bg-white p-4 space-y-3"
        >
          <div className="grid gap-3 md:grid-cols-3">
            <label className="grid gap-1 text-sm font-medium">
              <span>Card code</span>
              <input name="code" required className="rounded-xl border border-zinc-300 px-3 py-2 text-sm" placeholder="e.g. GC-2026-001" />
            </label>
            <label className="grid gap-1 text-sm font-medium">
              <span>Amount ($)</span>
              <input name="amount" type="number" step="0.01" min="0.01" required className="rounded-xl border border-zinc-300 px-3 py-2 text-sm" placeholder="25.00" />
            </label>
            <label className="grid gap-1 text-sm font-medium">
              <span>Customer (optional)</span>
              <select name="customerId" className="rounded-xl border border-zinc-300 px-3 py-2 text-sm">
                <option value="">No customer</option>
                {customers.map((c) => (
                  <option key={c.id} value={c.id}>{c.firstName} {c.lastName}</option>
                ))}
              </select>
            </label>
          </div>
          <button
            type="submit"
            disabled={isPending}
            className="rounded-xl bg-emerald-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
          >
            {isPending ? "Activating..." : "Activate card"}
          </button>
        </form>
      )}

      <form action="/admin/gift-cards" className="flex flex-wrap items-center gap-2">
        <input
          name="q"
          type="search"
          defaultValue={search}
          aria-label="Find a gift card"
          placeholder="Customer name, card code or its last 4"
          className="w-72 rounded-xl border border-zinc-300 px-3 py-2 text-sm"
        />
        <button type="submit" className="rounded-xl border border-zinc-300 px-4 py-2 text-sm font-semibold">Find</button>
        {search ? <Link href="/admin/gift-cards" className="text-sm text-zinc-600 underline">Show all</Link> : null}
        {matching > cards.length ? (
          <span className="text-sm text-zinc-500">Showing the {cards.length} used most recently of {matching}.</span>
        ) : null}
      </form>

      {/* Card list */}
      {cards.length === 0 ? (
        <p className="py-6 text-center text-sm text-zinc-500">{search ? "No gift cards match." : "No gift cards yet."}</p>
      ) : (
        <div className="space-y-2">
          {cards.map((gc) => {
            const isExpanded = selectedCard === gc.id;

            return (
              <div key={gc.id} className="rounded-xl border border-zinc-200 bg-white">
                <button
                  onClick={() => setSelectedCard(isExpanded ? null : gc.id)}
                  className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-sm font-semibold">Ends in {gc.codeEnding}</span>
                      <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${STATUS_COLORS[gc.status]}`}>{gc.status}</span>
                    </div>
                    <p className="text-xs text-zinc-500">
                      {formatCurrency(gc.balance)} / {formatCurrency(gc.initialBalance)}
                      {gc.customerName ? ` · ${gc.customerName}` : ""}
                      {` · Activated ${formatDate(gc.activatedAt)}`}{gc.activatedBy ? ` by ${gc.activatedBy}` : ""}
                    </p>
                  </div>
                  <span className="text-lg font-semibold">{formatCurrency(gc.balance)}</span>
                </button>

                {isExpanded && (
                  <div className="border-t border-zinc-100 px-4 py-3 space-y-3">
                    {/* Transaction history */}
                    <p className="text-xs font-semibold uppercase tracking-wider text-zinc-500">Transaction history</p>
                    {gc.history.length === 0 ? (
                      <p className="text-xs text-zinc-400">No transactions.</p>
                    ) : (
                      <div className="space-y-1">
                        {gc.history.map((txn) => (
                          <div key={txn.id} className="flex items-center justify-between text-sm">
                            <span className="text-zinc-600">{txn.type} · {formatDate(txn.createdAt)}</span>
                            <span className={`font-medium ${txn.amount >= 0 ? "text-emerald-700" : "text-red-700"}`}>
                              {txn.amount > 0 ? "+" : ""}{formatCurrency(txn.amount)}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}

                    {/* Actions */}
                    <div className="flex gap-2">
                      {gc.status === "active" && (
                        <>
                          <form
                            onSubmit={async (e) => {
                              // R52-I: step-up re-auth before
                              // reload. Server gates on
                              // bucketKey:'gift-card-reload-stepup';
                              // prior UI didn't prompt so every
                              // reload threw with a generic error.
                              e.preventDefault();
                              const form = e.currentTarget;
                              const fd = new FormData(form);
                              const amount = Number(fd.get("amount"));
                              if (!Number.isFinite(amount) || amount <= 0) return;
                              const pwd = await promptPassword({
                                title: `Reload the card ending in ${gc.codeEnding} with ${formatCurrency(amount)}?`,
                                description:
                                  "Gift-card reloads are cash-equivalent. Confirm with your password.",
                                confirmLabel: "Reload",
                                confirmVariant: "default",
                              });
                              if (!pwd) return;
                              fd.set("actorPassword", pwd);
                              startTransition(async () => {
                                try {
                                  orThrow(await reloadGiftCardAction(fd));
                                  form.reset();
                                } catch (err) {
                                  window.alert(err instanceof Error ? err.message : "Failed to reload gift card");
                                }
                              });
                            }}
                            className="flex items-center gap-2"
                          >
                            <input type="hidden" name="giftCardId" value={gc.id} />
                            <input name="amount" type="number" step="0.01" min="0.01" placeholder="Reload $" className="w-24 rounded-lg border border-zinc-300 px-2 py-1 text-xs" />
                            <button type="submit" disabled={isPending} className="rounded-lg bg-emerald-600 px-3 py-1 text-xs font-semibold text-white disabled:opacity-50">
                              Reload
                            </button>
                          </form>
                          <button
                            onClick={async () => {
                              // R37-H3 → R41-1: step-up via shared
                              // <PasswordGate> modal instead of
                              // window.prompt. Replaces native-ugly
                              // browser prompt with a proper in-page
                              // modal + inline error surface.
                              const pwd = await promptPassword({
                                title: `Disable the card ending in ${gc.codeEnding}?`,
                                description:
                                  "This zeroes the customer's balance and can't be undone. Enter your password to confirm.",
                                confirmLabel: "Disable",
                                confirmVariant: "destructive",
                              });
                              if (!pwd) return;
                              startTransition(async () => {
                                const r = await disableGiftCardAction(gc.id, pwd);
                                if (!r.success) {
                                  window.alert(r.error);
                                }
                              });
                            }}
                            disabled={isPending}
                            className="rounded-lg border border-red-300 px-3 py-1 text-xs font-medium text-red-700 hover:bg-red-50 disabled:opacity-50"
                          >
                            Disable
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
      {/* R41-1: <PasswordGate> renders nothing when no prompt is
          active; safe to mount once at the component root. */}
      {passwordGate}
    </div>
  );
}
