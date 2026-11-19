/**
 * Delivery countries as ISO 3166-1 alpha-2 codes (the contract format), named in English with Intl.
 * This only describes where to deliver; it does not imply any payment method or currency.
 * Nigeria comes first because it is the default.
 */
const CODES =
  "NG GH KE ZA CM CI SN BJ TG NE BF ML LR SL GM GN EG MA TN DZ ET UG TZ RW ZM ZW BW NA AO MZ MW CD CG GA GQ GB IE FR DE NL BE LU ES PT IT CH AT SE NO DK FI PL CZ GR US CA MX BR AR CL CO PE AE SA QA KW BH OM TR IL IN PK BD LK CN HK JP KR SG MY ID PH TH VN AU NZ";

let cached: Array<{ code: string; name: string }> | null = null;

export function deliveryCountries(): Array<{ code: string; name: string }> {
  if (cached) return cached;
  const names = new Intl.DisplayNames(["en"], { type: "region" });
  const list = CODES.split(" ").map((code) => ({ code, name: names.of(code) ?? code }));
  const [first, ...rest] = list;
  cached = [first, ...rest.sort((a, b) => a.name.localeCompare(b.name))];
  return cached;
}

export function countryName(code: string): string {
  return deliveryCountries().find((c) => c.code === code)?.name ?? code;
}
