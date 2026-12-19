import assert from "node:assert/strict";
import test from "node:test";
import { iso31662 } from "iso-3166/2.js";
import { countries, getCountry, normalizeCountryCode } from "../src/countries.js";
import { getSubdivisions, hasSubdivisions, normalizeSubdivision, normalizeSubdivisionName } from "../src/subdivisions.js";

test("country snapshot contains every assigned alpha-2 country and common code aliases", () => {
  assert.equal(countries.length, 249);
  assert.equal(new Set(countries.map(({ code }) => code)).size, 249);
  assert.equal(normalizeCountryCode("IS"), "IS");
  assert.equal(normalizeCountryCode("ISL"), "IS");
  assert.equal(normalizeCountryCode("352"), "IS");
  assert.equal(normalizeCountryCode("United Kingdom"), "GB");
  assert.equal(normalizeCountryCode("Guinea Bissau"), "GW");
  assert.equal(normalizeCountryCode("Timor Leste"), "TL");
  assert.equal(normalizeCountryCode("Virgin Islands (U.S.)"), "VI");
  assert.equal(normalizeCountryCode("UK"), "GB");
  assert.equal(normalizeCountryCode("ZZ"), undefined);
  assert.equal(getCountry("is")?.name, "Iceland");
});

test("subdivision snapshot is complete and keeps hierarchical parent information", () => {
  assert.equal(iso31662.length, 5070);
  assert.equal(new Set(iso31662.map(({ code }) => code)).size, 5070);
  assert.equal(getSubdivisions("NG").length, 37);
  const nigeria = getSubdivisions("NG");
  assert.equal(nigeria.length, 37);
  assert.equal(new Set(nigeria.map(({ code }) => code)).size, 37);
  assert.equal(normalizeSubdivision("NG", "NG-LA")?.name, "Lagos");
  assert.equal(normalizeSubdivisionName("NG", "Lagos State"), "Lagos");
  assert.equal(normalizeSubdivision("NG", "FCT")?.code, "NG-FC");
  assert.equal(normalizeSubdivision("FR", "FR-01")?.parent, "FR-ARA");
  assert.equal(getSubdivisions("FR").some(({ parent }) => parent === "FR-ARA"), true);
});

test("unknown and subdivision-free destinations remain distinguishable", () => {
  assert.equal(hasSubdivisions("AQ"), false);
  assert.equal(getSubdivisions("ZZ").length, 0);
  assert.equal(normalizeSubdivision("US", "nonstandard local region"), undefined);
});
