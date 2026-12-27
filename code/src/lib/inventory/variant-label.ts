/** Many items repeat the product inside the variant name ("Polo · M · Navy"). This is the rest of it. */
export function variantLabel(productName: string, variantName: string): string {
  if (!productName || !variantName.startsWith(productName)) return variantName;
  return variantName.slice(productName.length).replace(/^[\s·,–—-]+/, "");
}
