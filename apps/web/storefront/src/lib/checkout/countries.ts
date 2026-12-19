/**
 * Delivery countries as ISO 3166-1 alpha-2 codes (the contract format), named in English with Intl.
 * This only describes where to deliver; it does not imply any payment method or currency.
 * Nigeria comes first because it is the default.
 */
import { countries as referenceCountries } from "@auray/geography/countries";

let cached: Array<{ code: string; name: string }> | null = null;

export function deliveryCountries(): Array<{ code: string; name: string }> {
  if (cached) return cached;
  const list = referenceCountries.map(({ code, name }) => ({ code, name }));
  const [first, ...rest] = list;
  cached = [first, ...rest.sort((a, b) => a.name.localeCompare(b.name))];
  return cached;
}

export function countryName(code: string): string {
  return deliveryCountries().find((c) => c.code === code)?.name ?? code;
}
