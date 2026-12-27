import type { Customer } from "@/lib/domain/types";

const digits = (s: string) => s.replace(/\D/g, "");

/**
 * Finds customers by name, phone or email. Every word has to match, in any
 * order. A phone number matches however either side is punctuated.
 */
export function searchCustomers(customers: Customer[], query: string): Customer[] {
  const active = customers.filter((c) => c.isActive);
  const q = query.trim().toLowerCase();
  if (!q) return [...active].sort(byName);

  const phone = /^[\d\s().+-]+$/.test(q) ? digits(q) : "";
  const words = q.split(/\s+/);
  return active
    .filter((c) => {
      if (phone && digits(c.phone ?? "").includes(phone)) return true;
      const text = `${c.firstName} ${c.lastName} ${c.email ?? ""} ${c.phone ?? ""}`.toLowerCase();
      return words.every((w) => text.includes(w));
    })
    .sort(byName);
}

function byName(a: Customer, b: Customer): number {
  return `${a.firstName} ${a.lastName}`.localeCompare(`${b.firstName} ${b.lastName}`);
}

/** Starts the new-customer form with whatever the cashier already typed. */
export function customerFromQuery(query: string): { firstName: string; lastName: string; phone: string; email: string } {
  const q = query.trim();
  const blank = { firstName: "", lastName: "", phone: "", email: "" };
  if (!q) return blank;
  if (q.includes("@")) return { ...blank, email: q };
  if (/^[\d\s().+-]+$/.test(q)) return { ...blank, phone: q };
  const [firstName, ...rest] = q.split(/\s+/);
  return { ...blank, firstName, lastName: rest.join(" ") };
}
