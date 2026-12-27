"use client";

/**
 * Size picker for one product: waist across and inseam down for pants, size
 * and fit for the rest. A panel, not a dialog, so the sell screen decides
 * where it sits.
 *
 * Offline: works. Everything comes from the catalog and stock counts already
 * on the register, and no request is made. The counts are then the last ones
 * this register received, and the panel says so.
 */
import { useEffect, useRef, useState, type ReactNode } from "react";

import type { Product, ProductVariant } from "@/lib/domain/types";
import { buildSizeGrid, sizeChoices, NO_COLOR, NO_FIT } from "@/lib/catalog/size-grid";
import { formatCurrency } from "@/lib/format";

import "./size-grid.css";

export interface SizeGridProps {
  product: Product;
  /** The product's active variants. */
  variants: ProductVariant[];
  /** Units in this store. Leave a variant out when it has never been counted. */
  stockByVariantId: ReadonlyMap<string, number>;
  /** Units already in the current sale. */
  inSaleByVariantId?: ReadonlyMap<string, number>;
  isOnline: boolean;
  onPick: (variant: ProductVariant) => void;
  onBack: () => void;
  /** Extra actions when a size has no stock left, such as selling it anyway. */
  renderZeroStock?: (variant: ProductVariant, dismiss: () => void) => ReactNode;
}

const LOW_STOCK = 2;

const SWATCHES: Record<string, string> = {
  black: "#1d1d1f", navy: "#1f2a44", white: "#ffffff", khaki: "#c2a878", tan: "#c8a97e", charcoal: "#5a5d61",
  grey: "#8a8d91", gray: "#8a8d91", brown: "#6b4a32", royal: "#2456a6", blue: "#2f6fd0", red: "#b3261e",
  burgundy: "#6d1f2f", maroon: "#6d1f2f", green: "#2f7d33", "hunter green": "#23472f", olive: "#5f6236",
  orange: "#f26b1d", yellow: "#d9f01f", pink: "#e58aa8", purple: "#6d28d9", teal: "#0f766e",
};

export function SizeGrid(props: SizeGridProps) {
  // A new product starts from its own first color with nothing asked.
  return <SizeGridPanel key={props.product.id} {...props} />;
}

function SizeGridPanel({
  product, variants, stockByVariantId, inSaleByVariantId, isOnline, onPick, onBack, renderZeroStock,
}: SizeGridProps) {
  const { colors, fits } = sizeChoices(variants);
  const first = variants.find((v) => v.id === product.defaultVariantId) ?? variants[0];
  const [pickedColor, setColor] = useState(first?.colorLabel?.trim() || NO_COLOR);
  const [pickedFit, setFit] = useState(first?.fit?.trim() || NO_FIT);
  const [askId, setAskId] = useState<string | null>(null);

  const choose = (options: string[], picked: string) =>
    options.find((o) => o.toLowerCase() === picked.toLowerCase()) ?? options[0];
  const color = choose(colors, pickedColor);
  const fit = choose(fits, pickedFit);
  const grid = buildSizeGrid(variants, color, fit);

  const prices = variants.map((v) => v.price);
  const low = Math.min(...prices);
  const high = Math.max(...prices);

  const inSale = (v: ProductVariant) => inSaleByVariantId?.get(v.id) ?? 0;
  const canAdd = (v: ProductVariant) => (stockByVariantId.get(v.id) ?? 0) > inSale(v);
  // Looked up fresh, so the question goes away if stock arrives meanwhile.
  const ask = variants.find((v) => v.id === askId && !canAdd(v));
  const dismiss = () => setAskId(null);

  // On a small screen the question can open below the fold, and the tap would
  // look like it did nothing.
  const askRef = useRef<HTMLDivElement>(null);
  const openAskId = ask?.id;
  useEffect(() => {
    if (openAskId) askRef.current?.scrollIntoView({ block: "nearest" });
  }, [openAskId]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (ask) setAskId(null);
      else onBack();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [ask, onBack]);

  const tap = (v: ProductVariant) => {
    if (!canAdd(v)) {
      setAskId(v.id);
      return;
    }
    setAskId(null);
    onPick(v);
  };

  const sizeButton = (v: ProductVariant, sizeText: string, showSize: boolean, showSku = false) => {
    const stock = stockByVariantId.get(v.id);
    const sold = inSale(v);
    const noPrice = !(v.price > 0);
    const tone = sold > 0 ? "sale" : !stock || stock <= 0 ? "none" : stock <= LOW_STOCK ? "low" : "ok";
    const stockText = stock === undefined ? "not counted" : `${stock} in stock`;
    const label = [
      colors.length > 0 && color, sizeText, showSku && v.sku, fits.length > 0 && fit, noPrice ? "no price" : low !== high && formatCurrency(v.price),
      stockText, sold > 0 && `${sold} in this sale`,
    ].filter(Boolean).join(", ");
    return (
      <button
        key={v.id}
        type="button"
        className={`bp-sizecell bp-sizecell--${tone}${ask?.id === v.id ? " bp-sizecell--asked" : ""}`}
        aria-label={label}
        disabled={noPrice}
        data-testid={`variant-${v.sku}`}
        onClick={() => tap(v)}
      >
        {showSize && <span className="bp-sizecell__size">{sizeText}</span>}
        <span className={showSize ? "bp-sizecell__sub" : "bp-sizecell__stock"}>
          {showSize ? (stock === undefined ? "Not counted" : `${stock} left`) : (stock ?? "?")}
        </span>
        {showSku && <span className="bp-sizecell__sub">{v.sku}</span>}
        {(noPrice || low !== high) && <span className="bp-sizecell__sub">{noPrice ? "No price" : formatCurrency(v.price)}</span>}
        {sold > 0 && <span className="bp-sizecell__sub">{sold} in sale</span>}
      </button>
    );
  };

  const choiceRow = (name: string, options: string[], picked: string, pick: (o: string) => void, swatches: boolean) =>
    options.length > 0 && (
      <div role="group" aria-label={name} className="bp-sizegrid__choices">
        {options.map((o) => (
          <button
            key={o}
            type="button"
            className="bp-sizechoice"
            aria-pressed={o === picked}
            onClick={() => { pick(o); dismiss(); }}
          >
            {swatches && SWATCHES[o.toLowerCase()] && (
              <span className="bp-sizechoice__swatch" aria-hidden="true" style={{ background: SWATCHES[o.toLowerCase()] }} />
            )}
            {o}
          </button>
        ))}
      </div>
    );

  const askCount = ask && stockByVariantId.get(ask.id);
  const askName = ask && [ask.colorLabel, ask.sizeLabel].filter(Boolean).join(", ");

  return (
    <section className="bp-sizegrid" aria-label={`Sizes for ${product.name}`} data-testid="size-grid">
      <div>
        <button type="button" className="bp-sizegrid__plain" onClick={onBack} data-testid="size-grid-back">
          Back to items
        </button>
      </div>
      <div className="bp-sizegrid__head">
        <h2 className="bp-sizegrid__name">{product.name}</h2>
        <span className="bp-sizegrid__price">
          {low === high ? formatCurrency(low) : `${formatCurrency(low)} to ${formatCurrency(high)}`}
        </span>
      </div>

      {choiceRow("Color", colors, color, setColor, true)}
      {choiceRow("Fit", fits, fit, setFit, false)}

      {grid.kind === "sizes" ? (
        <div className="bp-sizegrid__wrap">
          {grid.rows[0]?.cells.map((v, i) => v && sizeButton(v, grid.columns[i], true))}
        </div>
      ) : (
        <div className="bp-sizegrid__scroll">
          <table className="bp-sizegrid__table">
            <thead>
              <tr>
                <th scope="col" className="bp-sizegrid__corner">{grid.kind === "waist-inseam" ? "Waist" : "Size"}</th>
                {grid.columns.map((c) => <th key={c} scope="col">{c}</th>)}
              </tr>
            </thead>
            <tbody>
              {grid.rows.map((row) => (
                <tr key={row.label}>
                  <th scope="row">{grid.kind === "waist-inseam" ? `Inseam ${row.label}` : row.label}</th>
                  {row.cells.map((v, i) => (
                    <td key={grid.columns[i]}>
                      {v ? (
                        sizeButton(v, grid.kind === "waist-inseam" ? `${grid.columns[i]} x ${row.label}` : `${grid.columns[i]} ${row.label}`, false)
                      ) : (
                        <span className="bp-sizegrid__gap"><span className="bp-sizegrid__sr">Not made</span></span>
                      )}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {grid.others.length > 0 && (
        <div>
          <h3 className="bp-sizegrid__othershead">Other sizes</h3>
          <div className="bp-sizegrid__wrap bp-sizegrid__wrap--others">
            {grid.others.map((v) => sizeButton(v, v.name, true, true))}
          </div>
        </div>
      )}

      {ask ? (
        <div ref={askRef} role="alert" className="bp-sizegrid__ask" data-testid="size-grid-ask">
          <strong>
            {askCount === undefined
              ? `${askName || ask.name} has no stock count`
              : inSale(ask) > 0
                ? `All ${askCount} of ${askName || ask.name} are already in this sale`
                : `${askName || ask.name} shows ${askCount} in stock`}
          </strong>
          <div className="bp-sizegrid__choices">
            {renderZeroStock?.(ask, dismiss)}
            <button type="button" className="bp-sizegrid__plain" onClick={dismiss}>Pick another size</button>
          </div>
        </div>
      ) : (
        <p className="bp-sizegrid__hint">
          {isOnline
            ? "Numbers show stock in this store. Tap a size to add it to the sale."
            : "You are offline. Numbers show the last stock counts this register received. Tap a size to add it to the sale."}
        </p>
      )}

      <div className="bp-sizegrid__legend">
        <span><i className="bp-sizekey bp-sizecell--ok" aria-hidden="true" />In stock</span>
        <span><i className="bp-sizekey bp-sizecell--low" aria-hidden="true" />1 or 2 left</span>
        <span><i className="bp-sizekey bp-sizecell--none" aria-hidden="true" />None left</span>
        <span><i className="bp-sizekey bp-sizecell--sale" aria-hidden="true" />In this sale</span>
      </div>
    </section>
  );
}
