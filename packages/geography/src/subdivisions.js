import { iso31662 } from "iso-3166/2.js";
import { normalizeCountryCode } from "./countries.js";

const subdivisions = Object.freeze(iso31662.map((entry) => {
  const prefix = entry.code.split("-", 1)[0] ?? "";
  return Object.freeze({ code: entry.code, name: entry.name, parent: entry.parent, countryCode: normalizeCountryCode(prefix) ?? prefix });
}));

const byCode = new Map(subdivisions.map((entry) => [entry.code.toLocaleUpperCase("en-US"), entry]));
const byCountry = new Map();
for (const entry of subdivisions) {
  const list = byCountry.get(entry.countryCode) ?? [];
  byCountry.set(entry.countryCode, [...list, entry]);
}

function normalized(value) {
  return value.trim().normalize("NFKC").toLocaleLowerCase("en-US").replace(/[._-]+/g, " ").replace(/\s+/g, " ").replace(/\s+(state|province|region|territory)$/, "");
}

export function getSubdivisions(country) {
  const code = normalizeCountryCode(country);
  return code ? byCountry.get(code) ?? [] : [];
}

export function normalizeSubdivision(country, value) {
  const code = normalizeCountryCode(country);
  if (!code) return undefined;
  const exact = byCode.get(value.trim().toLocaleUpperCase("en-US"));
  if (exact?.countryCode === code) return exact;
  const needle = normalized(value);
  const matches = getSubdivisions(code).filter((entry) => normalized(entry.name) === needle || normalized(entry.code.split("-").slice(1).join("-")) === needle);
  if (code === "NG" && ["fct", "abuja", "federal capital territory"].includes(needle)) return byCode.get("NG-FC");
  if (code === "NG" && ["lagos", "state of lagos"].includes(needle)) return byCode.get("NG-LA");
  return matches.length === 1 ? matches[0] : undefined;
}

export function normalizeSubdivisionName(country, value) {
  return normalizeSubdivision(country, value)?.name;
}

export function hasSubdivisions(country) {
  return getSubdivisions(country).length > 0;
}
