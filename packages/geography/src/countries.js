import { iso31661 } from "iso-3166/1.js";
import { iso31661NumericToAlpha2 } from "iso-3166/1-n-to-1-a2.js";

export const countries = Object.freeze(iso31661
  .filter((entry) => entry.state === "assigned")
  .map((entry) => Object.freeze({ code: entry.alpha2, alpha3: entry.alpha3, numeric: entry.numeric, name: entry.name }))
  .sort((left, right) => left.name.localeCompare(right.name)));

const byAlpha2 = new Map(countries.map((country) => [country.code, country]));
const byAlpha3 = new Map(countries.map((country) => [country.alpha3, country]));
const byName = new Map(countries.map((country) => [country.name.toLocaleUpperCase("en-US"), country]));
const aliases = new Map([["UK", "GB"], ["UNITED KINGDOM", "GB"], ["USA", "US"], ["EL", "GR"]]);

function normalized(value) {
  return value.trim().normalize("NFKC").toLocaleUpperCase("en-US").replace(/[._-]+/g, " ").replace(/\s+/g, " ");
}

export function getCountry(code) {
  const value = normalized(code);
  const alias = aliases.get(value) ?? value;
  return byAlpha2.get(alias) ?? byAlpha3.get(alias) ?? byAlpha2.get(iso31661NumericToAlpha2[alias] ?? "") ?? byName.get(alias);
}

export function normalizeCountryCode(value) {
  return getCountry(value)?.code;
}

export function countryName(value) {
  return getCountry(value)?.name ?? value;
}

export function isAssignedCountryCode(value) {
  return getCountry(value) !== undefined;
}
