"use client";

import { useEffect, useState, useTransition } from "react";
import {
  deleteScheduledDiscountAction,
  saveScheduledDiscountAction,
  setScheduledDiscountActiveAction,
} from "@/app/admin/scheduled-discount-actions";
import type { ActionResult } from "@/lib/admin/action-result";
import { usePasswordGate } from "@/components/shared/password-gate";
import { formatCurrency, formatDate } from "@/lib/format";
import { useItemSearch } from "@/lib/hooks/use-item-search";
import type { ScheduledDiscountList } from "@/lib/register/scheduled-discount-service";
import { isRunning, storeClock, type DiscountSchedule, type ScheduledDiscount } from "@/lib/register/scheduled-discounts";

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const FIELD = "w-full rounded-xl border border-zinc-300 px-3 py-2 text-sm";

const amountOf = (d: Pick<ScheduledDiscount, "mode" | "value">) =>
  d.mode === "percent" ? `${d.value}% off` : `${formatCurrency(d.value)} off each`;

function clockTime(time: string): string {
  const [hours, minutes] = time.split(":").map(Number);
  return `${hours % 12 || 12}:${String(minutes).padStart(2, "0")} ${hours < 12 ? "AM" : "PM"}`;
}

function whenOf(schedule: DiscountSchedule): string {
  if (schedule.type === "dates") {
    // A date has no time zone, so it is read and shown in the same one.
    const day = (date: string) => formatDate(`${date}T00:00:00Z`, { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
    return schedule.from === schedule.to ? day(schedule.from) : `${day(schedule.from)} to ${day(schedule.to)}`;
  }
  const days = schedule.days.length === 7 ? "Every day" : schedule.days.map((d) => DAYS[d].slice(0, 3)).join(", ");
  const allDay = schedule.from === "00:00" && schedule.to === "23:59";
  return allDay ? `${days}, all day` : `${days}, ${clockTime(schedule.from)} to ${clockTime(schedule.to)}`;
}

interface Draft extends Omit<ScheduledDiscount, "id" | "value"> {
  replacesId: string | null;
  value: string;
}

const NEW_DRAFT: Draft = {
  replacesId: null, name: "", mode: "percent", value: "", scope: "all", categoryId: null, productIds: [],
  schedule: { type: "weekly", days: [1, 2, 3, 4, 5], from: "00:00", to: "23:59" }, isActive: true,
};

export function DiscountScheduler({
  list,
  categories,
  timeZone,
}: {
  list: ScheduledDiscountList;
  categories: { id: string; name: string }[];
  timeZone: string;
}) {
  const [draft, setDraft] = useState<Draft | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const [promptPassword, passwordGate] = usePasswordGate();
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    const tick = () => setNow(Date.now());
    tick();
    const timer = setInterval(tick, 30_000);
    return () => clearInterval(timer);
  }, []);

  const submit = (work: () => Promise<ActionResult>, onSaved?: () => void) => {
    setError(null);
    startTransition(async () => {
      try {
        const result = await work();
        if (!result.ok) setError(result.error);
        else onSaved?.();
      } catch {
        setError("Could not reach the server. Check the connection and try again.");
      }
    });
  };

  const save = async (d: Draft) => {
    const { replacesId, value, ...rest } = d;
    const amount = Number(value);
    if (!d.name.trim()) return setError("Give the discount a name.");
    if (!(amount > 0)) return setError("Enter how much to take off.");
    const password = await promptPassword({
      title: `Save ${d.name.trim()}?`,
      description: `The register will take ${amountOf({ mode: d.mode, value: amount })} by itself, with no manager needed. Confirm with your password.`,
      confirmLabel: "Save discount",
      confirmVariant: "default",
    });
    if (!password) return;
    submit(() => saveScheduledDiscountAction({ ...rest, value: amount }, replacesId, password), () => setDraft(null));
  };

  const setActive = async (d: ScheduledDiscount) => {
    if (d.isActive) return submit(() => setScheduledDiscountActiveAction(d.id, false));
    const password = await promptPassword({
      title: `Turn on ${d.name}?`,
      description: "The register will use it again on its days. Confirm with your password.",
      confirmLabel: "Turn on",
      confirmVariant: "default",
    });
    if (password) submit(() => setScheduledDiscountActiveAction(d.id, true, password));
  };

  const appliesTo = (d: ScheduledDiscount) => {
    if (d.scope === "all") return "all products";
    if (d.scope === "category") return categories.find((c) => c.id === d.categoryId)?.name ?? "a removed category";
    const names = d.productIds.map((id) => list.productNames[id]).filter(Boolean);
    return names.length <= 3 ? names.join(", ") : `${names.slice(0, 3).join(", ")} and ${names.length - 3} more`;
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-2xl text-sm text-zinc-600">
          The register takes these off by itself. If two cover the same item, the customer gets the bigger one. Bundles,
          free items and items with a changed price are left out.
        </p>
        <button
          type="button"
          onClick={() => { setError(null); setDraft(draft ? null : NEW_DRAFT); }}
          className="rounded-2xl bg-zinc-900 px-4 py-2 text-sm font-semibold text-white"
        >
          {draft ? "Cancel" : "New discount"}
        </button>
      </div>

      {error && <p role="alert" className="rounded-xl bg-red-50 px-4 py-2 text-sm text-red-700">{error}</p>}

      {draft && (
        <DraftForm
          draft={draft}
          onChange={setDraft}
          onSave={() => void save(draft)}
          categories={categories}
          productNames={list.productNames}
          today={storeClock(now ?? 0, timeZone).date}
          isPending={isPending}
        />
      )}

      {list.discounts.length === 0 ? (
        !draft && <p className="py-6 text-center text-sm text-zinc-500">No scheduled discounts yet.</p>
      ) : (
        <ul className="space-y-2">
          {list.discounts.map((d) => {
            const running = now !== null && isRunning(d, now, timeZone);
            return (
              <li key={d.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-zinc-200 bg-white px-4 py-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-semibold">{d.name}</span>
                    <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${running ? "bg-emerald-100 text-emerald-800" : "bg-zinc-100 text-zinc-600"}`}>
                      {!d.isActive ? "Off" : running ? "Running now" : "Not running now"}
                    </span>
                  </div>
                  <p className="text-xs text-zinc-500">{amountOf(d)} {appliesTo(d)} · {whenOf(d.schedule)}</p>
                </div>
                <div className="flex gap-2 text-xs font-medium">
                  <button type="button" disabled={isPending} onClick={() => void setActive(d)} className="rounded-lg border border-zinc-300 px-3 py-1">
                    {d.isActive ? "Turn off" : "Turn on"}
                  </button>
                  <button
                    type="button"
                    disabled={isPending}
                    onClick={() => {
                      const { id, value, ...rest } = d;
                      setError(null);
                      setDraft({ ...rest, value: String(value), replacesId: id });
                    }}
                    className="rounded-lg border border-zinc-300 px-3 py-1"
                  >
                    Edit
                  </button>
                  <button
                    type="button"
                    disabled={isPending}
                    onClick={() => {
                      if (window.confirm(`Delete ${d.name}?`)) submit(() => deleteScheduledDiscountAction(d.id));
                    }}
                    className="rounded-lg border border-red-300 px-3 py-1 text-red-700"
                  >
                    Delete
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {passwordGate}
    </div>
  );
}

function DraftForm({
  draft,
  onChange,
  onSave,
  categories,
  productNames,
  today,
  isPending,
}: {
  draft: Draft;
  onChange: (draft: Draft) => void;
  onSave: () => void;
  categories: { id: string; name: string }[];
  productNames: Record<string, string>;
  today: string;
  isPending: boolean;
}) {
  const [searchText, setSearchText] = useState("");
  const [pickedNames, setPickedNames] = useState<Record<string, string>>({});
  const { items, searching, failed } = useItemSearch(searchText);
  const found = new Map(items.map((item) => [item.productId, item.productName]));
  const { schedule } = draft;

  return (
    <form
      onSubmit={(e) => { e.preventDefault(); onSave(); }}
      className="space-y-4 rounded-xl border border-zinc-200 bg-zinc-50 p-4"
      aria-label={draft.replacesId ? "Edit discount" : "New discount"}
    >
      <div className="grid gap-3 md:grid-cols-3">
        <label className="grid gap-1 text-sm font-medium">
          Name
          <input value={draft.name} maxLength={80} onChange={(e) => onChange({ ...draft, name: e.target.value })} placeholder="Weekend sale" className={FIELD} />
        </label>
        <label className="grid gap-1 text-sm font-medium">
          Kind
          <select value={draft.mode} onChange={(e) => onChange({ ...draft, mode: e.target.value as Draft["mode"] })} className={FIELD}>
            <option value="percent">Percent off</option>
            <option value="fixed">Dollars off each item</option>
          </select>
        </label>
        <label className="grid gap-1 text-sm font-medium">
          {draft.mode === "percent" ? "Percent" : "Dollars"}
          <input
            type="number" min="0.01" step="0.01" max={draft.mode === "percent" ? 100 : 10_000}
            value={draft.value} onChange={(e) => onChange({ ...draft, value: e.target.value })} className={FIELD}
          />
        </label>
      </div>

      <div className="grid gap-3 md:grid-cols-3">
        <label className="grid gap-1 text-sm font-medium">
          When
          <select
            value={schedule.type}
            onChange={(e) => onChange({
              ...draft,
              schedule: e.target.value === "weekly" ? NEW_DRAFT.schedule : { type: "dates", from: today, to: today },
            })}
            className={FIELD}
          >
            <option value="weekly">Every week</option>
            <option value="dates">Between two dates</option>
          </select>
        </label>
        <label className="grid gap-1 text-sm font-medium">
          {schedule.type === "weekly" ? "From" : "First day"}
          <input
            type={schedule.type === "weekly" ? "time" : "date"} required value={schedule.from}
            onChange={(e) => onChange({ ...draft, schedule: { ...schedule, from: e.target.value } })} className={FIELD}
          />
        </label>
        <label className="grid gap-1 text-sm font-medium">
          {schedule.type === "weekly" ? "Until" : "Last day"}
          <input
            type={schedule.type === "weekly" ? "time" : "date"} required value={schedule.to}
            onChange={(e) => onChange({ ...draft, schedule: { ...schedule, to: e.target.value } })} className={FIELD}
          />
        </label>
      </div>

      {schedule.type === "weekly" && (
        <div className="flex flex-wrap gap-2" role="group" aria-label="Days">
          {DAYS.map((name, day) => {
            const on = schedule.days.includes(day);
            return (
              <button
                key={name} type="button" aria-label={name} aria-pressed={on}
                onClick={() => onChange({
                  ...draft,
                  schedule: { ...schedule, days: on ? schedule.days.filter((d) => d !== day) : [...schedule.days, day].sort() },
                })}
                className={`rounded-lg border px-3 py-2 text-sm font-medium ${on ? "border-teal-700 bg-teal-700 text-white" : "border-zinc-300 bg-white"}`}
              >
                {name.slice(0, 3)}
              </button>
            );
          })}
        </div>
      )}

      <div className="grid gap-3 md:grid-cols-3">
        <label className="grid gap-1 text-sm font-medium">
          Applies to
          <select value={draft.scope} onChange={(e) => onChange({ ...draft, scope: e.target.value as Draft["scope"] })} className={FIELD}>
            <option value="all">All products</option>
            <option value="category">One category</option>
            <option value="products">Chosen products</option>
          </select>
        </label>
        {draft.scope === "category" && (
          <label className="grid gap-1 text-sm font-medium">
            Category
            <select value={draft.categoryId ?? ""} onChange={(e) => onChange({ ...draft, categoryId: e.target.value || null })} className={FIELD}>
              <option value="">Choose a category</option>
              {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </label>
        )}
        {draft.scope === "products" && (
          <label className="grid gap-1 text-sm font-medium">
            Find products
            <input
              type="search" value={searchText} onChange={(e) => setSearchText(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") e.preventDefault(); }}
              placeholder="Name or SKU" className={FIELD}
            />
          </label>
        )}
      </div>

      {draft.scope === "products" && (
        <div className="flex flex-wrap gap-2 text-sm">
          {draft.productIds.map((id) => (
            <button
              key={id} type="button" aria-label={`Remove ${pickedNames[id] ?? productNames[id] ?? "product"}`}
              onClick={() => onChange({ ...draft, productIds: draft.productIds.filter((p) => p !== id) })}
              className="rounded-full bg-teal-700 px-3 py-1 font-medium text-white"
            >
              {pickedNames[id] ?? productNames[id] ?? "Product"} ×
            </button>
          ))}
          {[...found].filter(([id]) => !draft.productIds.includes(id)).map(([id, name]) => (
            <button
              key={id} type="button" aria-label={`Add ${name}`}
              onClick={() => {
                setPickedNames((names) => ({ ...names, [id]: name }));
                onChange({ ...draft, productIds: [...draft.productIds, id] });
              }}
              className="rounded-full border border-zinc-300 bg-white px-3 py-1"
            >
              + {name}
            </button>
          ))}
          {searchText.trim() && !searching && found.size === 0 && (
            <span className="text-zinc-500">{failed ? "Products could not be searched. Try again." : "Nothing found."}</span>
          )}
        </div>
      )}

      <button type="submit" disabled={isPending} className="rounded-xl bg-emerald-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">
        {isPending ? "Saving…" : "Save discount"}
      </button>
    </form>
  );
}
