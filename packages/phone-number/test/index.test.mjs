import assert from "node:assert/strict";
import test from "node:test";
import { getPhoneRegions, normalizePhoneNumber } from "../src/index.js";

test("normalizes valid national and international numbers using explicit country context", () => {
  assert.equal(normalizePhoneNumber("0803 123 4567", "NG"), "+2348031234567");
  assert.equal(normalizePhoneNumber("234 803 123 4567"), "+2348031234567", "legacy Nigerian international digits stay compatible");
  assert.equal(normalizePhoneNumber("020 7031 3000", "GB"), "+442070313000");
  assert.equal(normalizePhoneNumber("009 44 20 7031 3000", "NG"), "+442070313000", "Nigeria's 009 dial-out prefix is parsed using the selected region");
  assert.equal(normalizePhoneNumber("00 234 (803) 123-4567", "NG"), "+2348031234567", "the previously supported international 00 form remains accepted");
  assert.equal(normalizePhoneNumber("+1 (202) 555-0100", "NG"), "+12025550100");
  assert.equal(normalizePhoneNumber("0012025550100"), "+12025550100");
  assert.equal(normalizePhoneNumber("00442070313000"), "+442070313000", "international 00 prefix remains supported without a region");
  assert.equal(normalizePhoneNumber("+6903101"), "+6903101", "valid seven-digit E.164 numbers remain valid");
});

test("rejects impossible, malformed and context-free national numbers", () => {
  for (const value of ["", "12345", "+1234567", "+1234567890123456", "+2341234567890", "++2348012345678", "1+2348012345678"])
    assert.equal(normalizePhoneNumber(value, "NG"), null, value);
  assert.equal(normalizePhoneNumber("020 7031 3000"), null);
  assert.ok(getPhoneRegions().some((region) => region.country === "NG" && region.callingCode === "234"));
});
