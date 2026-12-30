"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { readCatalogCopy, saveCatalogCopy } from "@/lib/offline/catalog-copy";
import { registerFetch } from "@/lib/practice/practice-scope";
import type { CatalogPage } from "@/lib/register/catalog-rows";
import { createCatalogSync, INITIAL_CATALOG_STATE, type CatalogRequest, type CatalogState } from "@/lib/register/catalog-sync";

async function fetchPage(request: CatalogRequest): Promise<CatalogPage> {
  const query = new URLSearchParams(Object.entries(request).filter(([, value]) => value !== undefined));
  const response = await registerFetch(`/api/register/catalog?${query}`, { cache: "no-store" });
  if (!response.ok) throw new Error(`Items request failed (${response.status})`);
  return (await response.json()) as CatalogPage;
}

/**
 * The store's items for the sell screen. `renderedAt` is when the server last
 * rendered the page. The server renders it again after each sale, return and
 * drawer change, so a new value means prices or stock may have moved.
 */
export function useRegisterCatalog(
  organizationId: string,
  locationId: string,
  renderedAt: string,
): CatalogState & { retry: () => void } {
  const [state, setState] = useState<CatalogState>(INITIAL_CATALOG_STATE);
  const syncRef = useRef<ReturnType<typeof createCatalogSync> | null>(null);

  useEffect(() => {
    const catalog = createCatalogSync(
      { organizationId, locationId },
      { fetchPage, readCopy: readCatalogCopy, saveCopy: saveCatalogCopy, now: Date.now, onChange: setState },
    );
    syncRef.current = catalog;
    const syncNow = () => void catalog.sync();
    window.addEventListener("online", syncNow);
    return () => {
      window.removeEventListener("online", syncNow);
      catalog.stop();
      syncRef.current = null;
    };
  }, [organizationId, locationId]);

  // After the effect above, so a new store's sync starts here too.
  useEffect(() => {
    void syncRef.current?.sync();
  }, [organizationId, locationId, renderedAt]);

  const retry = useCallback(() => void syncRef.current?.sync(), []);
  return { ...state, retry };
}
