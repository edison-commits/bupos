export interface LocationName {
  name: string | null;
  city?: string | null;
  code?: string | null;
}

/** A location can be saved with a blank name, and a blank code too, so fall back to its city. */
export const locationLabel = ({ name, city, code }: LocationName) =>
  name?.trim() || `Unnamed store (${city?.trim() || code?.trim() || "no address"})`;
