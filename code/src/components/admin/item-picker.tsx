"use client";

import { useId, useState } from "react";
import { ITEM_SEARCH_LIMIT, type FoundItem } from "@/lib/catalog/item-search";
import { formatCurrency } from "@/lib/format";
import { searchItems, useItemSearch } from "@/lib/hooks/use-item-search";

/**
 * Find one item by typing part of its name, size or SKU, or by scanning its
 * barcode. A store can have tens of thousands of items, so they are searched
 * on the server and never listed in full.
 */
export function ItemPicker({ label, onPick }: { label: string; onPick: (item: FoundItem) => void }) {
  const id = useId();
  const [text, setText] = useState("");
  const [note, setNote] = useState<string | null>(null);
  const { items, searching, failed } = useItemSearch(text);

  const pick = (item: FoundItem) => {
    onPick(item);
    setText("");
    setNote(null);
  };

  // A scanner sends the code and Enter at once, before the list has caught up.
  const pickExact = async () => {
    const wanted = text.trim();
    if (!wanted) return;
    try {
      const result = await searchItems(wanted);
      if (result.exact || result.items.length === 1) pick(result.items[0]);
      else setNote(result.items.length === 0 ? `Nothing found for “${wanted}”` : "Several items match. Pick one below.");
    } catch {
      setNote("Items could not be searched. Check the connection and try again.");
    }
  };

  return (
    <div className="grid gap-1 text-sm font-medium" data-testid="item-picker">
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        type="search"
        autoComplete="off"
        value={text}
        placeholder="Type a name, size or SKU, or scan a barcode"
        onChange={(e) => { setText(e.target.value); setNote(null); }}
        onKeyDown={(e) => {
          if (e.key !== "Enter") return;
          e.preventDefault(); // Enter must not send the form around this field
          void pickExact();
        }}
        className="rounded-xl border border-zinc-300 px-3 py-2 text-sm"
      />
      <p role="status" className="min-h-4 text-xs font-normal text-zinc-500">
        {note
          ?? (failed ? "Items could not be searched. Check the connection and try again."
            : !text.trim() ? ""
              : searching ? "Searching…"
                : items.length === 0 ? "Nothing found"
                  : items.length === ITEM_SEARCH_LIMIT ? `Showing the first ${ITEM_SEARCH_LIMIT}. Type more to narrow it down.` : "")}
      </p>
      {text.trim() && items.length > 0 && (
        <ul className="max-h-60 overflow-y-auto rounded-xl border border-zinc-200 font-normal" aria-label="Matching items">
          {items.map((item) => (
            <li key={item.variantId} className="border-b border-zinc-100 last:border-b-0">
              <button type="button" onClick={() => pick(item)} className="flex w-full items-center justify-between gap-3 px-3 py-2 text-left hover:bg-zinc-50">
                <span className="min-w-0">
                  <span className="block truncate font-medium">{item.productName} — {item.variantName}</span>
                  <span className="block truncate text-xs text-zinc-500">{item.sku}</span>
                </span>
                <span className="shrink-0 text-xs text-zinc-600">{formatCurrency(item.price)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
