import assert from "node:assert/strict";
import test from "node:test";
import { BusinessSettingsService, type BusinessSettingsInput } from "../../src/settings/business-settings.service.js";

const actor = { adminId: 1, email: "owner@example.invalid", sessionId: "session", csrfTokenHash: "hash" };
const valid: BusinessSettingsInput = {
  expectedVersion: null,
  businessName: "Auray Atelier",
  supportEmail: "support@example.test",
  supportPhone: "+2348012345678",
  whatsappUrl: "https://wa.me/2348012345678",
  businessAddress: "Lagos, Nigeria",
  lowStockThreshold: 5,
};

test("business settings reject malformed public contacts before opening a database transaction", async () => {
  const service = new BusinessSettingsService(undefined);
  const cases: Array<[string, Partial<BusinessSettingsInput>]> = [
    ["invalid email", { supportEmail: "not-an-email" }],
    ["unsafe email display name", { supportEmail: "Owner <owner@example.test>" }],
    ["non-E.164 phone", { supportPhone: "08012345678" }],
    ["arbitrary URL", { whatsappUrl: "https://attacker.example/collect" }],
    ["non-HTTPS URL", { whatsappUrl: "javascript:alert(1)" }],
    ["WhatsApp URL query payload", { whatsappUrl: "https://wa.me/2348012345678?text=hello" }],
    ["empty business name", { businessName: "   " }],
    ["business name control character", { businessName: "Auray\u0000 Atelier" }],
    ["oversized business address", { businessAddress: "x".repeat(501) }],
    ["threshold below range", { lowStockThreshold: -1 }],
    ["threshold above range", { lowStockThreshold: 100001 }],
    ["fractional threshold", { lowStockThreshold: 1.5 }],
  ];
  for (const [name, patch] of cases) {
    await assert.rejects(service.update({ ...valid, ...patch }, actor), (error: unknown) => {
      assert.equal((error as { getStatus?: () => number }).getStatus?.(), 422, name);
      return true;
    });
  }
});

test("business settings accept clearing optional contact fields and a safe WhatsApp short link", async () => {
  const service = new BusinessSettingsService(undefined);
  const input = { ...valid, supportEmail: "", supportPhone: null, businessAddress: "", whatsappUrl: "https://wa.me/2348012345678" };
  // Validation runs before database access; this call reaches the configured-database guard only after normalization.
  await assert.rejects(service.update(input, actor), (error: unknown) =>
    (error as { getStatus?: () => number }).getStatus?.() === 503);
});

test("business name limits count Unicode code points", async () => {
  const service = new BusinessSettingsService(undefined);
  await assert.rejects(service.update({ ...valid, businessName: "🧵".repeat(200) }, actor), (error: unknown) =>
    (error as { getStatus?: () => number }).getStatus?.() === 503);
  await assert.rejects(service.update({ ...valid, businessName: "🧵".repeat(201) }, actor), (error: unknown) =>
    (error as { getStatus?: () => number }).getStatus?.() === 422);
});

test("low-stock threshold accepts the default and bounded integer endpoints", async () => {
  const service = new BusinessSettingsService(undefined);
  for (const lowStockThreshold of [0, 5, 100000]) {
    await assert.rejects(service.update({ ...valid, lowStockThreshold }, actor), (error: unknown) =>
      (error as { getStatus?: () => number }).getStatus?.() === 503);
  }
});
