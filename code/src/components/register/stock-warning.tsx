import type { StockShortage } from "@/lib/inventory/stock-shortages";

import "./stock-warning.css";

/** Tells the cashier the count disagrees with the item in their hand. Never blocks the sale. */
export function StockWarning({ shortages }: { shortages: StockShortage[] }) {
  if (shortages.length === 0) return null;
  return (
    <div className="bp-stockwarning" role="status" data-testid="stock-warning">
      <strong>You can still sell {shortages.length === 1 ? "this" : "these"}</strong>
      <ul>
        {shortages.map((s) => (
          <li key={s.productVariantId}>
            {s.label}: BUPOS shows {Math.max(0, s.onHand)} in stock, and this sale has {s.selling}.
          </li>
        ))}
      </ul>
      <span>Count {shortages.length === 1 ? "it" : "them"} when you have time.</span>
    </div>
  );
}
