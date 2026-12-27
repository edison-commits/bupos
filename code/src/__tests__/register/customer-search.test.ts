import { describe, expect, it } from "vitest";
import type { Customer } from "@/lib/domain/types";
import { customerFromQuery, searchCustomers } from "@/lib/register/customer-search";

const person = (firstName: string, lastName: string, extra: Partial<Customer> = {}): Customer => ({
  id: `${firstName}-${lastName}`, organizationId: "org", firstName, lastName,
  loyaltyPoints: 0, totalSpend: 0, visitCount: 0, storeCreditBalance: 0,
  isActive: true, createdAt: "", updatedAt: "", ...extra,
});

const people = [
  person("Rosa", "Martinez", { phone: "(562) 555-0148" }),
  person("Maria", "Rosales", { email: "maria@clinic.example" }),
  person("Dan", "Okafor", { phone: "562.555.0199" }),
  person("Rosa", "Closed", { isActive: false }),
];
const names = (q: string) => searchCustomers(people, q).map((c) => `${c.firstName} ${c.lastName}`);

describe("searchCustomers", () => {
  it("lists every active customer by name when nothing is typed", () => {
    expect(names("  ")).toEqual(["Dan Okafor", "Maria Rosales", "Rosa Martinez"]);
  });
  it("matches part of a first or last name, and all words in any order", () => {
    expect(names("rosa")).toEqual(["Maria Rosales", "Rosa Martinez"]);
    expect(names("mart rosa")).toEqual(["Rosa Martinez"]);
  });
  it("matches a phone number whatever the punctuation", () => {
    expect(names("5625550148")).toEqual(["Rosa Martinez"]);
    expect(names("555-0199")).toEqual(["Dan Okafor"]);
    expect(names("(562) 555")).toEqual(["Dan Okafor", "Rosa Martinez"]);
  });
  it("matches an email", () => {
    expect(names("clinic.ex")).toEqual(["Maria Rosales"]);
  });
  it("punctuation alone finds nobody instead of everybody with a phone", () => {
    expect(names("()")).toEqual([]);
  });
});

describe("customerFromQuery", () => {
  it("puts what was typed in the right field", () => {
    expect(customerFromQuery("Rosa De Leon")).toMatchObject({ firstName: "Rosa", lastName: "De Leon" });
    expect(customerFromQuery("562 555 0101")).toMatchObject({ firstName: "", phone: "562 555 0101" });
    expect(customerFromQuery("a@b.co")).toMatchObject({ firstName: "", email: "a@b.co" });
  });
});
