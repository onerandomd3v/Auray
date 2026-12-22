import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { AdminHttpError } from "../../src/client/admin-fetch";
import { BusinessSettingsPage } from "../../src/settings/business-settings-page";
import { validateBusinessSettings, type BusinessSettings, type BusinessSettingsAdapter, type BusinessSettingsInput } from "../../src/settings/business-settings";
import { BareShell, deferred, testing } from "../support/interaction-test-setup";

function record(overrides: Partial<BusinessSettings> = {}): BusinessSettings {
  return { businessName: "Auray", supportEmail: "help@example.test", supportPhone: "+2348012345678", whatsappUrl: "https://wa.me/2348012345678", businessAddress: "Lagos", lowStockThreshold: 5, version: 3, createdAt: "2026-11-19T10:00:00.000Z", updatedAt: "2026-11-19T10:00:00.000Z", ...overrides };
}

function render(adapter: BusinessSettingsAdapter) {
  return testing.render(<BusinessSettingsPage adapter={adapter} Shell={BareShell} />);
}

test("loads current settings and low-stock threshold into the owner form", async () => {
  const adapter: BusinessSettingsAdapter = { async get() { return record(); }, async save() { throw new Error("not expected"); } };
  const { container } = render(adapter);
  assert.equal((await testing.screen.findByLabelText(/^Business display name/) as HTMLInputElement).value, "Auray");
  assert.equal((testing.screen.getByLabelText("Customer support email") as HTMLInputElement).value, "help@example.test");
  assert.equal(container.querySelector("form")?.className.includes("max-w-2xl"), true);
  assert.equal((testing.screen.getByLabelText("Low-stock warning threshold") as HTMLInputElement).value, "5");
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
  assert.deepEqual(saved, { expectedVersion: null, businessName: "Auray Atelier", supportEmail: null, supportPhone: null, whatsappUrl: null, businessAddress: null, lowStockThreshold: 5 });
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
  assert.match(validateBusinessSettings({ businessName: "Auray", supportEmail: "bad", supportPhone: "", whatsappUrl: "", businessAddress: "", lowStockThreshold: "5" }), /valid support email/);
});

test("validates Unicode lengths, E.164 contacts, and WhatsApp URL forms", () => {
  const values = { businessName: "🌸".repeat(200), supportEmail: "support+owner@example.test", supportPhone: "+12345678", whatsappUrl: "https://wa.me/2348012345678", businessAddress: "🏠".repeat(500), lowStockThreshold: "5" };
  assert.equal(validateBusinessSettings(values), "");
  assert.match(validateBusinessSettings({ ...values, businessName: `${values.businessName}🌸` }), /supported length/);
  assert.match(validateBusinessSettings({ ...values, businessAddress: `${values.businessAddress}🏠` }), /supported length/);
  assert.match(validateBusinessSettings({ ...values, supportPhone: "+1234567" }), /E\.164/);
  assert.match(validateBusinessSettings({ ...values, supportPhone: "+1234567890123456" }), /supported length|E\.164/);
  assert.match(validateBusinessSettings({ ...values, whatsappUrl: "http://wa.me/2348012345678" }), /WhatsApp/);
  assert.match(validateBusinessSettings({ ...values, whatsappUrl: "https://user@wa.me/2348012345678" }), /WhatsApp/);
  assert.equal(validateBusinessSettings({ ...values, whatsappUrl: "https://api.whatsapp.com/send?phone=2348012345678" }), "");
  assert.match(validateBusinessSettings({ ...values, businessAddress: `Lagos${String.fromCodePoint(0x85)}` }), /control characters/);
});

test("validates low-stock threshold as a bounded integer", () => {
  const values = { businessName: "Auray", supportEmail: "", supportPhone: "", whatsappUrl: "", businessAddress: "", lowStockThreshold: "5" };
  assert.equal(validateBusinessSettings(values), "");
  assert.match(validateBusinessSettings({ ...values, lowStockThreshold: "" }), /whole number from 0 to 100,000/);
  assert.match(validateBusinessSettings({ ...values, lowStockThreshold: " \t " }), /whole number from 0 to 100,000/);
  assert.equal(validateBusinessSettings({ ...values, lowStockThreshold: "0" }), "");
  assert.match(validateBusinessSettings({ ...values, lowStockThreshold: "1.5" }), /whole number from 0 to 100,000/);
  assert.match(validateBusinessSettings({ ...values, lowStockThreshold: "100001" }), /whole number from 0 to 100,000/);
});

test("clearing the low-stock threshold rejects the save before any settings write", async () => {
  let writes = 0;
  const adapter: BusinessSettingsAdapter = { async get() { return record(); }, async save() { writes += 1; return record(); } };
  render(adapter);
  const threshold = await testing.screen.findByLabelText("Low-stock warning threshold");
  testing.fireEvent.change(threshold, { target: { value: "" } });
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Save settings" }));
  assert.match((await testing.screen.findByRole("alert")).textContent ?? "", /whole number from 0 to 100,000/);
  assert.equal(writes, 0);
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
  let reads = 0;
  const adapter: BusinessSettingsAdapter = { async get() { reads += 1; return record(); }, async save() { throw new AdminHttpError("expired", 401, "OWNER_SESSION_REQUIRED"); } };
  render(adapter);
  const name = await testing.screen.findByLabelText(/^Business display name/) as HTMLInputElement;
  testing.fireEvent.change(name, { target: { value: "Edited while offline" } });
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Save settings" }));
  await testing.screen.findByText(/session expired/);
  assert.equal(name.value, "Edited while offline");
  assert.equal(reads, 1, "a write failure must not trigger another settings read");
  assert.equal(testing.screen.queryByRole("button", { name: "Try again" }), null, "write recovery must not offer a read retry");
  assert.equal(testing.screen.queryByRole("button", { name: "Retry save" }), null, "an expired session is not a recoverable save failure");
});

test("retrying a recoverable save sends the current unsaved draft without reloading", async () => {
  let reads = 0;
  const writes: BusinessSettingsInput[] = [];
  const adapter: BusinessSettingsAdapter = {
    async get() { reads += 1; return record(); },
    async save(input) {
      writes.push(input);
      if (writes.length === 1) throw new Error("temporary network failure");
      return record({ businessName: input.businessName, version: 4 });
    },
  };
  render(adapter);
  const name = await testing.screen.findByLabelText(/^Business display name/) as HTMLInputElement;
  testing.fireEvent.change(name, { target: { value: "Draft before failure" } });
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Save settings" }));
  await testing.screen.findByText(/Check your connection and try again/);
  assert.equal(name.value, "Draft before failure");

  testing.fireEvent.change(name, { target: { value: "Updated draft for retry" } });
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Retry save" }));
  await testing.screen.findByText("Business settings saved.");
  assert.equal(reads, 1, "write retry must not reload and replace the draft");
  assert.equal(writes.length, 2);
  assert.equal(writes[1]?.businessName, "Updated draft for retry");
  assert.equal(name.value, "Updated draft for retry");
});

test("read retry reloads settings without repeating a failed write", async () => {
  let reads = 0;
  let writes = 0;
  const adapter: BusinessSettingsAdapter = {
    async get() {
      reads += 1;
      if (reads === 1) throw new Error("temporary read failure");
      return record({ businessName: "Loaded after read retry" });
    },
    async save() { writes += 1; return record(); },
  };
  render(adapter);
  await testing.screen.findByText("Business settings could not be loaded. Try again.");
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Try again" }));
  await testing.screen.findByDisplayValue("Loaded after read retry");
  assert.equal(reads, 2);
  assert.equal(writes, 0, "read retry must never repeat or start a write");
});

test("a synchronous save guard prevents duplicate writes and a response preserves edits made while saving", async () => {
  const firstSave = deferred<BusinessSettings>();
  const writes: BusinessSettingsInput[] = [];
  const adapter: BusinessSettingsAdapter = {
    async get() { return record(); },
    async save(input) {
      writes.push(input);
      return writes.length === 1 ? firstSave.promise : record({ businessName: input.businessName, version: 5 });
    },
  };
  render(adapter);
  const name = await testing.screen.findByLabelText(/^Business display name/) as HTMLInputElement;
  testing.fireEvent.change(name, { target: { value: "Submitted name" } });
  const form = testing.screen.getByRole("form", { name: "Business settings" });
  testing.fireEvent.submit(form);
  testing.fireEvent.submit(form);
  assert.equal(writes.length, 1, "a second event in the same render must not start another write");
  assert.equal(writes[0]?.expectedVersion, 3);

  testing.fireEvent.change(name, { target: { value: "Newer unsaved name" } });
  firstSave.resolve(record({ businessName: "Submitted name", version: 4 }));
  await testing.screen.findByText("Business settings saved. Your newer edits are still unsaved.");
  assert.equal(name.value, "Newer unsaved name");

  testing.fireEvent.submit(form);
  await testing.screen.findByText("Business settings saved.");
  assert.equal(writes.length, 2);
  assert.equal(writes[1]?.expectedVersion, 4, "the next write uses the version returned by the prior save");
  assert.equal(writes[1]?.businessName, "Newer unsaved name");
});

test("a stale settings read cannot replace a newer adapter response", async () => {
  const stale = deferred<BusinessSettings | null>();
  const first: BusinessSettingsAdapter = { get: () => stale.promise, async save() { throw new Error("not expected"); } };
  const latest: BusinessSettingsAdapter = { async get() { return record({ businessName: "Latest Auray", version: 9 }); }, async save() { throw new Error("not expected"); } };
  const view = render(first);
  view.rerender(<BusinessSettingsPage adapter={latest} Shell={BareShell} />);
  const name = await testing.screen.findByDisplayValue("Latest Auray") as HTMLInputElement;
  stale.resolve(record({ businessName: "Stale Auray", version: 2 }));
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(name.value, "Latest Auray");
});

test("a save response from a replaced adapter cannot overwrite the new adapter values or version", async () => {
  const staleSave = deferred<BusinessSettings>();
  const first: BusinessSettingsAdapter = {
    async get() { return record({ businessName: "First adapter", version: 3 }); },
    save() { return staleSave.promise; },
  };
  const latestWrites: BusinessSettingsInput[] = [];
  const latest: BusinessSettingsAdapter = {
    async get() { return record({ businessName: "Latest adapter", version: 9 }); },
    async save(input) { latestWrites.push(input); return record({ businessName: input.businessName, version: 10 }); },
  };
  const view = render(first);
  const name = await testing.screen.findByDisplayValue("First adapter") as HTMLInputElement;
  testing.fireEvent.change(name, { target: { value: "Old pending draft" } });
  testing.fireEvent.submit(testing.screen.getByRole("form", { name: "Business settings" }));

  view.rerender(<BusinessSettingsPage adapter={latest} Shell={BareShell} />);
  await testing.screen.findByDisplayValue("Latest adapter");
  staleSave.resolve(record({ businessName: "Stale save response", version: 4 }));
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal((testing.screen.getByLabelText(/^Business display name/) as HTMLInputElement).value, "Latest adapter");

  testing.fireEvent.submit(testing.screen.getByRole("form", { name: "Business settings" }));
  await testing.screen.findByText("Business settings saved.");
  assert.equal(latestWrites[0]?.expectedVersion, 9, "the replaced adapter's stale version must not be applied");
});
