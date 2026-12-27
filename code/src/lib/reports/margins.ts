/** What /api/reports/margins answers. Cost and margin are null for items with no cost saved. */
export interface MarginReport {
  totals: { itemCount: number; retailValue: number; costValue: number; weightedMargin: number };
  highest: { productName: string; marginPercent: number } | null;
  lowest: { productName: string; marginPercent: number } | null;
  categories: { categoryId: string; itemCount: number; retailValue: number; costValue: number }[];
  rows: {
    id: string; productName: string; variantName: string; sku: string; price: number;
    cost: number | null; marginDollar: number | null; marginPercent: number | null; onHand: number;
  }[];
}
