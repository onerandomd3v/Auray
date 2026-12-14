import assert from "node:assert/strict";
import test from "node:test";
import { normalizeWhatsappE164 } from "../src/commerce/commerce.service.js";

test("WhatsApp numbers normalize supported international and Nigerian local forms to E.164", () => {
  assert.equal(normalizeWhatsappE164("+1 (202) 555-0100"), "+12025550100");
  assert.equal(normalizeWhatsappE164("0012025550100"), "+12025550100");
  assert.equal(normalizeWhatsappE164("0803 123 4567"), "+2348031234567");
});

test("WhatsApp normalization rejects malformed and out-of-range numbers", () => {
  for (const value of ["", "letters", "+012345678", "+1234567", "+1234567890123456", "++2348012345678", "1+2348012345678"])
    assert.equal(normalizeWhatsappE164(value), null, value);
});
