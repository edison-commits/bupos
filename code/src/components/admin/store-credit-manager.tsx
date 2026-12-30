"use client";

import { useState, useTransition } from "react";
import { issueStoreCreditAction } from "@/app/admin/store-credit-actions";
import type { StoreCreditLedger } from "@/lib/admin/customer-ledgers";
import { orThrow } from "@/lib/admin/or-throw";
import type { Customer } from "@/lib/domain/types";
import { formatCurrency } from "@/lib/format";
// R68-H3: store-credit issuance is cash-equivalent minting. Server
// (`issueStoreCreditAction`) requires step-up; prior UI form
// didn't prompt → every issuance 400'd with "password required".
import { usePasswordGate } from "@/components/shared/password-gate";
import { useStoreTime } from "@/components/system/store-time-zone";

const TYPE = { issuance: "Given by hand", redemption: "Used", adjustment: "Adjusted", refund: "Refund", void: "Sale voided" };

export function StoreCreditManager({
  customers,
  ledger: { accounts, accountCount, totals, issuedBy },
}: {
  customers: Customer[];
  ledger: StoreCreditLedger;
}) {
  const time = useStoreTime();
  const [showIssueForm, setShowIssueForm] = useState(false);
  const [selectedCustomerId, setSelectedCustomerId] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const [promptPassword, passwordGate] = usePasswordGate();

  return (
    <div className="space-y-4">
      {/* Summary */}
      <div className="grid grid-cols-2 gap-3">
        <div className="rounded-2xl border border-zinc-200 bg-zinc-50 px-4 py-3">
          <p className="text-xs text-zinc-500">Outstanding balance</p>
          <p className="mt-1 text-2xl font-semibold">{formatCurrency(totals.outstanding)}</p>
        </div>
        <div className="rounded-2xl border border-zinc-200 bg-zinc-50 px-4 py-3">
          <p className="text-xs text-zinc-500">Customers with credit</p>
          <p className="mt-1 text-2xl font-semibold">{totals.customersWithCredit}</p>
        </div>
        <div className="rounded-2xl border border-zinc-200 bg-zinc-50 px-4 py-3">
          <p className="text-xs text-zinc-500">Total added</p>
          <p className="mt-1 text-2xl font-semibold">{formatCurrency(totals.added)}</p>
        </div>
        <div className="rounded-2xl border border-zinc-200 bg-zinc-50 px-4 py-3">
          <p className="text-xs text-zinc-500">Total used</p>
          <p className="mt-1 text-2xl font-semibold">{formatCurrency(totals.used)}</p>
        </div>
      </div>

      {/* Issue form */}
      <button
        onClick={() => setShowIssueForm(!showIssueForm)}
        className="rounded-2xl bg-zinc-900 px-4 py-2 text-sm font-semibold text-white"
      >
        {showIssueForm ? "Cancel" : "Issue store credit"}
      </button>

      {showIssueForm && (
        <form
          onSubmit={async (e) => {
            // R68-H3: server gates issueStoreCreditAction on step-
            // up (bucketKey 'store-credit-issue-stepup'). Prompt
            // before dispatch + thread actorPassword through the
            // FormData so the action can succeed. Store-credit is
            // cash-equivalent — same pattern as gift-card activate.
            e.preventDefault();
            const form = e.currentTarget;
            const fd = new FormData(form);
            const amountRaw = Number(fd.get("amount"));
            if (!Number.isFinite(amountRaw) || amountRaw <= 0) return;
            const pwd = await promptPassword({
              title: `Issue ${formatCurrency(amountRaw)} store credit?`,
              description:
                "Store credit is cash-equivalent. Confirm with your password.",
              confirmLabel: "Issue credit",
              confirmVariant: "default",
            });
            if (!pwd) return;
            fd.set("actorPassword", pwd);
            startTransition(async () => {
              try {
                orThrow(await issueStoreCreditAction(fd));
                setShowIssueForm(false);
              } catch (err) {
                window.alert(err instanceof Error ? err.message : "Failed to issue store credit");
              }
            });
          }}
          className="rounded-xl border border-zinc-200 bg-white p-4 space-y-3"
        >
          <div className="grid gap-3 md:grid-cols-3">
            <label className="grid gap-1 text-sm font-medium">
              <span>Customer</span>
              <select name="customerId" required className="rounded-xl border border-zinc-300 px-3 py-2 text-sm">
                <option value="">Select customer</option>
                {customers.map((c) => (
                  <option key={c.id} value={c.id}>{c.firstName} {c.lastName}</option>
                ))}
              </select>
            </label>
            <label className="grid gap-1 text-sm font-medium">
              <span>Amount ($)</span>
              <input name="amount" type="number" step="0.01" min="0.01" required className="rounded-xl border border-zinc-300 px-3 py-2 text-sm" placeholder="10.00" />
            </label>
            <label className="grid gap-1 text-sm font-medium">
              <span>Reason</span>
              <input name="reason" required className="rounded-xl border border-zinc-300 px-3 py-2 text-sm" placeholder="Return credit, goodwill, etc." />
            </label>
          </div>
          <button type="submit" disabled={isPending} className="rounded-xl bg-emerald-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">
            {isPending ? "Issuing..." : "Issue credit"}
          </button>
        </form>
      )}

      <div className="space-y-2">
        <p className="text-xs font-semibold uppercase tracking-wider text-zinc-500">Customers and their history</p>
        {accounts.length === 0 && <p className="text-sm text-zinc-500">No customer has had store credit yet.</p>}
        {accounts.map((account) => {
          const isExpanded = selectedCustomerId === account.customerId;
          return (
            <div key={account.customerId} className="rounded-xl border border-zinc-200 bg-white">
              <button
                type="button"
                aria-expanded={isExpanded}
                onClick={() => setSelectedCustomerId(isExpanded ? null : account.customerId)}
                className="flex w-full items-center justify-between px-4 py-3 text-left"
              >
                <span className="text-sm font-medium">{account.customerName}</span>
                <span className="text-sm font-semibold">{formatCurrency(account.balance)}</span>
              </button>
              {isExpanded && (
                <div className="space-y-2 border-t border-zinc-100 px-4 py-3">
                  {account.history.length === 0 && <p className="text-sm text-zinc-500">No changes recorded.</p>}
                  {account.history.map((entry) => (
                    <div key={entry.id} className="flex items-start justify-between gap-3 text-sm">
                      <div>
                        <span className="font-medium">{TYPE[entry.type]}</span>
                        {entry.reason && <span className="text-zinc-500">: {entry.reason}</span>}
                        <span className="block text-xs text-zinc-500">
                          {time.dateTime(entry.createdAt)}{entry.employeeName && `, ${entry.employeeName}`}
                        </span>
                      </div>
                      <span className={`whitespace-nowrap font-medium ${entry.amount >= 0 ? "text-emerald-700" : "text-red-700"}`}>
                        {entry.amount > 0 ? "+" : ""}{formatCurrency(entry.amount)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          );
        })}
        {accountCount > accounts.length && (
          <p className="text-sm text-zinc-500">Showing the {accounts.length} most recent of {accountCount} customers.</p>
        )}
      </div>

      {issuedBy.length > 0 && (
        <div className="space-y-2">
          <p className="text-xs font-semibold uppercase tracking-wider text-zinc-500">Given by hand, by employee</p>
          {issuedBy.map((row, index) => (
            <div key={index} className="flex items-center justify-between rounded-xl bg-zinc-50 px-4 py-2 text-sm">
              <span className="font-medium">{row.employeeName}</span>
              <span>{row.count} {row.count === 1 ? "time" : "times"}, {formatCurrency(row.total)}</span>
            </div>
          ))}
        </div>
      )}
      {/* R68-H3: <PasswordGate> renders nothing when inactive. */}
      {passwordGate}
    </div>
  );
}
