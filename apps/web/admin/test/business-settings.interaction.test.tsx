import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { AdminHttpError } from "../src/client/admin-fetch";
import { BusinessSettingsPage } from "../src/settings/business-settings-page";
import { validateBusinessSettings, type BusinessSettings, type BusinessSettingsAdapter, type BusinessSettingsInput } from "../src/settings/business-settings";
import { BareShell, testing } from "./interaction-test-setup";

function record(overrides: Partial<BusinessSettings> = {}): BusinessSettings {
  return { businessName: "Auray", supportEmail: "help@example.test", supportPhone: "+2348012345678", whatsappUrl: "https://wa.me/2348012345678", businessAddress: "Lagos", version: 3, createdAt: "2026-11-19T10:00:00.000Z", updatedAt: "2026-11-19T10:00:00.000Z", ...overrides };
}

function render(adapter: BusinessSettingsAdapter) {
  return testing.render(<BusinessSettingsPage adapter={adapter} Shell={BareShell} />);
}

test("loads current settings into labeled, responsive owner form", async () => {
  const adapter: BusinessSettingsAdapter = { async get() { return record(); }, async save() { throw new Error("not expected"); } };
  const { container } = render(adapter);
  assert.equal((await testing.screen.findByLabelText(/^Business display name/) as HTMLInputElement).value, "Auray");
  assert.equal((testing.screen.getByLabelText("Customer support email") as HTMLInputElement).value, "help@example.test");
  assert.equal(container.querySelector("form")?.className.includes("max-w-2xl"), true);
  assert.equal(testing.screen.getByRole("button", { name: "Save settings" }).hasAttribute("disabled"), false);
});

test("uninitialized settings send expectedVersion null and normalize blank optional contacts", async () => {
  let saved: BusinessSettingsInput | undefined;
  const adapter: BusinessSettingsAdapter = {
    async get() { return null; },
    async save(input) { saved = input; return record({ businessName: input.businessName, supportEmail: input.supportEmail, supportPhone: input.supportPhone, whatsappUrl: input.whatsappUrl, businessAddress: input.businessAddress, version: 1 }); },
  };
  render(adapter);
  await testing.screen.findByText("Set up the customer-facing business details for the first time.");
  testing.fireEvent.change(testing.screen.getByLabelText(/^Business display name/), { target: { value: "Auray Atelier" } });
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Save settings" }));
  await testing.screen.findByRole("status");
  assert.deepEqual(saved, { expectedVersion: null, businessName: "Auray Atelier", supportEmail: null, supportPhone: null, whatsappUrl: null, businessAddress: null });
});

test("rejects invalid values before sending a write", async () => {
  let writes = 0;
  const adapter: BusinessSettingsAdapter = { async get() { return null; }, async save() { writes += 1; return record(); } };
  render(adapter);
  await testing.screen.findByLabelText(/^Business display name/);
  testing.fireEvent.change(testing.screen.getByLabelText(/^Business display name/), { target: { value: " " } });
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Save settings" }));
  assert.equal(await testing.screen.findByRole("alert").then((node) => node.textContent), "Enter a business display name.");
  assert.equal(writes, 0);
  assert.match(validateBusinessSettings({ businessName: "Auray", supportEmail: "bad", supportPhone: "", whatsappUrl: "", businessAddress: "" }), /valid support email/);
});

test("version conflicts preserve edits until explicit reload of current values", async () => {
  let reads = 0;
  const adapter: BusinessSettingsAdapter = {
    async get() { reads += 1; return record({ businessName: reads === 1 ? "Auray" : "Latest Auray", version: reads === 1 ? 3 : 4 }); },
    async save() { throw new AdminHttpError("conflict", 409, "BUSINESS_SETTINGS_VERSION_CONFLICT"); },
  };
  render(adapter);
  const name = await testing.screen.findByLabelText(/^Business display name/) as HTMLInputElement;
  testing.fireEvent.change(name, { target: { value: "My unsaved edit" } });
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Save settings" }));
  await testing.screen.findByText(/changed in another session/);
  assert.equal(name.value, "My unsaved edit");
  assert.equal(testing.screen.getByRole("button", { name: "Save settings" }).hasAttribute("disabled"), true);
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Reload latest values" }));
  await testing.screen.findByDisplayValue("Latest Auray");
  assert.equal(reads, 2);
});

test("keeps edits after expired-session and recoverable write errors", async () => {
  const adapter: BusinessSettingsAdapter = { async get() { return record(); }, async save() { throw new AdminHttpError("expired", 401, "OWNER_SESSION_REQUIRED"); } };
  render(adapter);
  const name = await testing.screen.findByLabelText(/^Business display name/) as HTMLInputElement;
  testing.fireEvent.change(name, { target: { value: "Edited while offline" } });
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Save settings" }));
  await testing.screen.findByText(/session expired/);
  assert.equal(name.value, "Edited while offline");
});
