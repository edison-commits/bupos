import { describe, expect, it } from "vitest";
import { getCitiesForState, getTaxEntry, getTaxRate } from "@/lib/tax-rates";

// Los Angeles County rates published by CDTFA, operative October 1, 2026.
// Sources: notice L-1037 and CDTFA-95 (REV. 39). Cities without their own
// district tax use the countywide rate.
const COUNTYWIDE_RATE = 0.1025;

const CITIES_AT_COUNTYWIDE_RATE = [
  "Beverly Hills", "Diamond Bar", "Hermosa Beach", "Los Angeles",
  "Redondo Beach", "San Dimas", "Santa Clarita", "Walnut", "West Covina",
  "Westlake Village",
];

const CITIES_WITH_DISTRICT_TAX: Record<string, number> = {
  Arcadia: 0.11,
  Azusa: 0.1125,
  Bellflower: 0.11,
  Burbank: 0.11,
  Carson: 0.11,
  Compton: 0.1125,
  Covina: 0.1125,
  "Culver City": 0.1125,
  Downey: 0.11,
  "El Monte": 0.11,
  "El Segundo": 0.1075,
  Glendale: 0.11,
  Glendora: 0.1125,
  Hawthorne: 0.11,
  Inglewood: 0.1075,
  Lakewood: 0.11,
  Lancaster: 0.1175,
  "Long Beach": 0.11,
  Malibu: 0.1075,
  "Manhattan Beach": 0.1075,
  Monrovia: 0.11,
  Norwalk: 0.11,
  Palmdale: 0.1175,
  Pasadena: 0.11,
  Pomona: 0.11,
  "Santa Monica": 0.1125,
  Torrance: 0.1075,
  "West Hollywood": 0.11,
};

describe("Los Angeles County sales tax rates (CDTFA, October 1, 2026)", () => {
  it("suggests 11% for Bellflower", () => {
    expect(getTaxRate("Bellflower", "CA")).toBe(0.11);
  });

  it.each(CITIES_AT_COUNTYWIDE_RATE)("%s uses the countywide rate", (city) => {
    expect(getTaxEntry(city, "CA")?.rate).toBe(COUNTYWIDE_RATE);
  });

  it.each(Object.entries(CITIES_WITH_DISTRICT_TAX))("%s is %d", (city, rate) => {
    expect(getTaxEntry(city, "CA")?.rate).toBe(rate);
  });

  it("covers every city the table labels as LA County", () => {
    const labelled = getCitiesForState("CA").filter((city) =>
      getTaxEntry(city, "CA")?.description?.startsWith("LA County"),
    );
    const expected = [
      ...CITIES_AT_COUNTYWIDE_RATE,
      ...Object.keys(CITIES_WITH_DISTRICT_TAX),
    ];
    expect(labelled.sort()).toEqual(expected.sort());
  });
});
