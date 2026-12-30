import type { StockShortage } from "@/lib/inventory/stock-shortages";

import "./stock-warning.css";

const count = (s: StockShortage) =>
  `${s.label}: BUPOS shows ${Math.max(0, s.onHand)} in stock, and this sale has ${s.selling}.`;

/**
 * Tells the cashier the count disagrees with the item in their hand. Never
 * blocks the sale, and stays one line tall so it can't cover the sale itself.
 */
export function StockWarning({ shortages }: { shortages: StockShortage[] }) {
  if (shortages.length === 0) return null;
  if (shortages.length === 1) {
    return (
      <div className="bp-stockwarning" role="status" data-testid="stock-warning">
        {count(shortages[0])} You can still sell this.
      </div>
    );
  }
  return (
    <details className="bp-stockwarning" role="status" data-testid="stock-warning">
      <summary>The stock count is too low for {shortages.length} items. You can still sell these.</summary>
      <ul>
        {shortages.map((s) => <li key={s.productVariantId}>{count(s)}</li>)}
      </ul>
    </details>
  );
}
