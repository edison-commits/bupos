import { useEffect, useState } from "react";
import { authFetch } from "@/lib/api/client";
import type { ItemSearchResult } from "@/lib/catalog/item-search";
import { useDebouncedValue } from "@/lib/hooks/use-debounced-value";

export async function searchItems(text: string, signal?: AbortSignal): Promise<ItemSearchResult> {
  const res = await authFetch(`/api/items/search?q=${encodeURIComponent(text)}`, { signal });
  if (!res.ok) throw new Error("Items could not be searched");
  return (await res.json()) as ItemSearchResult;
}

const NOTHING: ItemSearchResult = { items: [], exact: false };

/** Items matching what is being typed, looked up a moment after the typing stops. */
export function useItemSearch(text: string): ItemSearchResult & { searching: boolean; failed: boolean } {
  const wanted = useDebouncedValue(text.trim(), 250);
  const [found, setFound] = useState({ text: "", result: NOTHING, failed: false });

  useEffect(() => {
    if (!wanted) return;
    const abort = new AbortController();
    searchItems(wanted, abort.signal)
      .then((result) => setFound({ text: wanted, result, failed: false }))
      .catch(() => { if (!abort.signal.aborted) setFound({ text: wanted, result: NOTHING, failed: true }); });
    return () => abort.abort();
  }, [wanted]);

  const current = text.trim();
  if (!current) return { ...NOTHING, searching: false, failed: false };
  return { ...found.result, searching: found.text !== current, failed: found.failed };
}
