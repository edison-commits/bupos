/** Price, tax and total for a list of items with no discounts, in whole cents. */
export function totalWithTax(lines: { price: number; quantity: number }[], taxRate: number) {
  const subtotalCents = lines.reduce((sum, l) => sum + Math.round(l.price * 100) * l.quantity, 0);
  // toFixed first: 2850 * 0.07 is 199.50000000000003 in floating point.
  const taxCents = Math.round(Number((subtotalCents * taxRate).toFixed(4)));
  return {
    subtotal: subtotalCents / 100,
    tax: taxCents / 100,
    total: (subtotalCents + taxCents) / 100,
  };
}
