import assert from "node:assert/strict";
import test from "node:test";
import { CatalogueError } from "../../src/catalogue/errors";
import { CustomerDetailPage } from "../../src/customers/customer-detail-page";
import { CustomersPage } from "../../src/customers/customers-page";
import type { CustomersAdapter } from "../../src/customers/adapter";
import type { CustomerDetail, CustomerPage, CustomerSummary } from "../../src/customers/types";
import { BareShell, testing } from "../support/interaction-test-setup";

const id = "00000000-0000-4000-8000-000000000001";
const targetId = "00000000-0000-4000-8000-000000000002";
const summary: CustomerSummary = { id, displayName: "Ada Sample", email: "ada@example.test", phone: "+2348012345001", whatsappNumber: "+2348012345002", firstOrderAt: "2026-12-01T00:00:00.000Z", mostRecentOrderAt: "2026-12-12T00:00:00.000Z", orderCount: 3, paidOrderCount: 2, returningCustomer: true, netProductSpendKobo: "9876543210987654321", currency: "NGN", reportingTimezone: "Africa/Lagos" };
const target: CustomerSummary = { ...summary, id: targetId, displayName: "Kola Sample", email: "kola@example.test", paidOrderCount: 1, returningCustomer: false };
const targetPage = (data: CustomerSummary[] = [target], total = data.length, pageNumber = 1) => ({ data, total, page: pageNumber, pageSize: 20 });
const page: CustomerPage = { data: [summary], total: 1, page: 1, pageSize: 25 };
const detail: CustomerDetail = { ...summary, orders: [{ orderReference: "ARY-2026-00481", createdAt: "2026-12-12T00:00:00.000Z", orderStatus: "confirmed", productPaymentStatus: "paid", fulfilmentStatus: "processing", productTotalKobo: "2500000", customerName: "Ada Order Snapshot", customerEmail: "ada-order@example.test", customerPhone: "+2348012345001", customerWhatsapp: null }], orderHistory: { total: 1, page: 1, pageSize: 20 } };

test("directory loads server metrics and read rollout gate is not rendered as empty data", async () => {
  let queried = "";
  const adapter: CustomersAdapter = { async list(_page, _size, q) { queried = q; return page; }, async correctionTargets() { return targetPage(); }, async detail() { return detail; }, async correctAssociation() { return { orderReference: detail.orders[0]!.orderReference, previousCustomerId: id, customerId: targetId }; } };
  const view = testing.render(<CustomersPage adapter={adapter} />, { wrapper: BareShell });
  try {
    await testing.waitFor(() => assert.ok(view.getByText("Ada Sample")));
    assert.ok(view.getByText("Returning customer"));
    assert.ok(view.getByText(/₦98,765,432,109,876,543\.21/));
    await testing.act(async () => { testing.fireEvent.change(view.getByLabelText("Search customers"), { target: { value: "  ada@example.test  " } }); });
    await testing.waitFor(() => assert.equal(queried, "ada@example.test"), { timeout: 1500 });
  } finally { view.unmount(); }

  const disabled: CustomersAdapter = { ...adapter, async list() { throw new CatalogueError("disabled", "CUSTOMERS_READS_NOT_READY", 503); } };
  const gated = testing.render(<CustomersPage adapter={disabled} />, { wrapper: BareShell });
  try { await testing.waitFor(() => assert.ok(gated.getByText("Customer records are not ready yet"))); assert.equal(gated.queryByText("No customer records"), null); } finally { gated.unmount(); }
});

test("directory resets pagination for search and ignores an older response", async () => {
  let resolveOld!: (value: CustomerPage) => void;
  const requests: Array<{ page: number; query: string }> = [];
  const adapter: CustomersAdapter = {
    list(pageNumber, _size, query) {
      requests.push({ page: pageNumber, query });
      if (requests.length === 1) return new Promise(resolve => { resolveOld = resolve; });
      return Promise.resolve({ ...page, data: [{ ...summary, displayName: "Fresh Search Result" }] });
    },
    async correctionTargets() { return targetPage(); }, async detail() { return detail; }, async correctAssociation() { return { orderReference: detail.orders[0]!.orderReference, previousCustomerId: id, customerId: targetId }; },
  };
  const view = testing.render(<CustomersPage adapter={adapter} />, { wrapper: BareShell });
  try {
    await testing.act(async () => { testing.fireEvent.change(view.getByLabelText("Search customers"), { target: { value: "fresh" } }); });
    await testing.waitFor(() => assert.ok(view.getByText("Fresh Search Result")), { timeout: 1500 });
    await testing.act(async () => { resolveOld({ ...page, data: [{ ...summary, displayName: "Stale Result" }] }); });
    assert.equal(view.queryByText("Stale Result"), null);
    assert.deepEqual(requests.map(request => request.query), ["", "fresh"]);
    assert.ok(requests.every(request => request.page === 1));
  } finally { view.unmount(); }
});

test("directory displays empty and retryable error states", async () => {
  const empty: CustomersAdapter = { async list() { return { ...page, data: [], total: 0 }; }, async correctionTargets() { return targetPage(); }, async detail() { return detail; }, async correctAssociation() { return { orderReference: detail.orders[0]!.orderReference, previousCustomerId: id, customerId: targetId }; } };
  const emptyView = testing.render(<CustomersPage adapter={empty} />, { wrapper: BareShell });
  try { await testing.waitFor(() => assert.ok(emptyView.getByText("No customer records"))); } finally { emptyView.unmount(); }

  let attempts = 0;
  const retrying: CustomersAdapter = { async list() { attempts += 1; if (attempts === 1) throw new Error("offline"); return page; }, async correctionTargets() { return targetPage(); }, async detail() { return detail; }, async correctAssociation() { return { orderReference: detail.orders[0]!.orderReference, previousCustomerId: id, customerId: targetId }; } };
  const failed = testing.render(<CustomersPage adapter={retrying} />, { wrapper: BareShell });
  try {
    await testing.waitFor(() => assert.ok(failed.getByText("Customers couldn't be loaded")));
    await testing.act(async () => { await testing.fireEvent.click(failed.getByRole("button", { name: "Try again" })); });
    await testing.waitFor(() => assert.ok(failed.getByText("Ada Sample")));
    assert.equal(attempts, 2);
  } finally { failed.unmount(); }
});

test("directory recovers when the requested page shrinks out of range", async () => {
  const requested: number[] = [];
  const adapter: CustomersAdapter = { async list(pageNumber) { requested.push(pageNumber); return pageNumber === 2 ? { ...page, data: [], total: 25, page: 2 } : { ...page, total: 26, page: pageNumber }; }, async correctionTargets() { return targetPage(); }, async detail() { return detail; }, async correctAssociation() { return { orderReference: detail.orders[0]!.orderReference, previousCustomerId: id, customerId: targetId }; } };
  const view = testing.render(<CustomersPage adapter={adapter} />, { wrapper: BareShell });
  try {
    await testing.waitFor(() => assert.ok(view.getByText("Ada Sample")));
    await testing.act(async () => { await testing.fireEvent.click(view.getByRole("button", { name: "Next" })); });
    await testing.waitFor(() => assert.ok(requested.includes(2)));
    await testing.waitFor(() => assert.equal(requested.at(-1), 1));
    assert.ok(view.getByText("Ada Sample"), "shrunk directory returns to a valid page and reloads it");
    assert.equal(view.getByRole("navigation", { name: "Customer pages" }).textContent?.includes("Page 1"), true);
  } finally { view.unmount(); }
});

test("detail history clamps a removed final page and reloads the last valid page", async () => {
  const requested: number[] = [];
  const adapter: CustomersAdapter = {
    async list() { return page; }, async correctionTargets() { return targetPage(); },
    async detail(_customerId, pageNumber) { requested.push(pageNumber); return pageNumber === 2 ? { ...detail, orders: [], orderHistory: { total: 20, page: 2, pageSize: 20 } } : { ...detail, orderHistory: { total: 21, page: 1, pageSize: 20 } }; },
    async correctAssociation() { return { orderReference: detail.orders[0]!.orderReference, previousCustomerId: id, customerId: targetId }; },
  };
  const view = testing.render(<CustomerDetailPage customerId={id} adapter={adapter} />, { wrapper: BareShell });
  try {
    await testing.waitFor(() => assert.ok(view.getByText("Ada Order Snapshot")));
    await testing.act(async () => { await testing.fireEvent.click(view.getByRole("navigation", { name: "Customer order history pages" }).querySelector('button:not([disabled])')!); });
    await testing.waitFor(() => assert.ok(requested.includes(2)));
    await testing.waitFor(() => assert.equal(requested.at(-1), 1));
    assert.ok(view.getByText("Ada Order Snapshot"), "the valid page is fetched after the only order on the later page is removed");
    assert.equal(view.queryByText("No associated orders"), null);
  } finally { view.unmount(); }
});

test("detail uses order WhatsApp snapshot without profile fallback and links to order", async () => {
  const adapter: CustomersAdapter = { async list() { return { ...page, data: [target] }; }, async correctionTargets() { return targetPage(); }, async detail() { return detail; }, async correctAssociation() { return { orderReference: detail.orders[0]!.orderReference, previousCustomerId: id, customerId: targetId }; } };
  const view = testing.render(<CustomerDetailPage customerId={id} adapter={adapter} />, { wrapper: BareShell });
  try {
    await testing.waitFor(() => assert.ok(view.getByText("Ada Order Snapshot")));
    assert.equal(view.getByRole("link", { name: "Open order detail" }).getAttribute("href"), "/orders/ARY-2026-00481");
    assert.ok(view.getByText("No WhatsApp number was provided for this order."));
    assert.equal(view.getAllByRole("link").some(link => link.textContent?.includes("Contact about this order")), false);
    assert.ok(view.getByRole("link", { name: "General contact via stored profile WhatsApp" }));
    assert.ok(view.getByText(/Africa\/Lagos|Net product/));
  } finally { view.unmount(); }
});

test("order WhatsApp action uses the selected order contact snapshot", async () => {
  const withOrderWhatsapp: CustomerDetail = { ...detail, orders: [{ ...detail.orders[0]!, customerWhatsapp: "+2348099991111" }] };
  const adapter: CustomersAdapter = { async list() { return page; }, async correctionTargets() { return targetPage(); }, async detail() { return withOrderWhatsapp; }, async correctAssociation() { return { orderReference: detail.orders[0]!.orderReference, previousCustomerId: id, customerId: targetId }; } };
  const view = testing.render(<CustomerDetailPage customerId={id} adapter={adapter} />, { wrapper: BareShell });
  try {
    const contact = await view.findByRole("link", { name: "Contact about this order via WhatsApp" });
    assert.equal(new URL(contact.getAttribute("href")!).pathname, "/2348099991111");
    const message = new URL(contact.getAttribute("href")!).searchParams.get("text") ?? "";
    assert.match(message, /ARY-2026-00481/);
    assert.doesNotMatch(message, /address|receipt|note|spend/i);
  } finally { view.unmount(); }
});

test("association correction requires a target and reason, then refreshes the detail", async () => {
  let corrections = 0;
  let reads = 0;
  const adapter: CustomersAdapter = {
    async list() { return { ...page, data: [target] }; }, async detail() { reads += 1; return detail; },
    async correctionTargets() { return targetPage(); },
    async correctAssociation(_reference, input) { corrections += 1; assert.equal(input.expectedCustomerId, id); assert.equal(input.targetCustomerId, targetId); assert.equal(input.reasonCode, "INCORRECT_ASSOCIATION"); return { orderReference: detail.orders[0]!.orderReference, previousCustomerId: id, customerId: targetId }; },
  };
  const view = testing.render(<CustomerDetailPage customerId={id} adapter={adapter} />, { wrapper: BareShell });
  try {
    await testing.waitFor(() => assert.ok(view.getByText("Ada Order Snapshot")));
    await testing.act(async () => { await testing.fireEvent.click(view.getByRole("button", { name: "Correct association" })); });
    await testing.waitFor(() => assert.ok(view.getByRole("dialog")));
    await testing.waitFor(() => assert.ok(view.getByRole("option", { name: /Kola Sample/ })));
    assert.equal((view.getByRole("button", { name: "Confirm correction" }) as HTMLButtonElement).disabled, true);
    await testing.act(async () => { testing.fireEvent.change(view.getByRole("combobox", { name: "Destination customer" }), { target: { value: targetId } }); });
    assert.equal((view.getByRole("button", { name: "Confirm correction" }) as HTMLButtonElement).disabled, true, "a supported reason must also be selected");
    await testing.act(async () => { testing.fireEvent.change(view.getByRole("combobox", { name: "Reason for correction" }), { target: { value: "INCORRECT_ASSOCIATION" } }); });
    await testing.act(async () => { await testing.fireEvent.click(view.getByRole("button", { name: "Confirm correction" })); });
    await testing.waitFor(() => assert.equal(corrections, 1));
    await testing.waitFor(() => assert.ok(reads >= 2));
    assert.ok(view.getByText(/Contact and financial records were left unchanged/));
  } finally { view.unmount(); }
});

test("stale association conflict refreshes authoritative detail and does not retry the write", async () => {
  let writes = 0; let reads = 0;
  const adapter: CustomersAdapter = {
    async list() { return { ...page, data: [target] }; }, async correctionTargets() { return targetPage(); }, async detail() { reads += 1; return detail; },
    async correctAssociation() { writes += 1; throw new CatalogueError("stale", "CUSTOMER_ASSOCIATION_STALE", 409); },
  };
  const view = testing.render(<CustomerDetailPage customerId={id} adapter={adapter} />, { wrapper: BareShell });
  try {
    await testing.waitFor(() => assert.ok(view.getByText("Ada Order Snapshot")));
    await testing.act(async () => { await testing.fireEvent.click(view.getByRole("button", { name: "Correct association" })); });
    await testing.waitFor(() => assert.ok(view.getByRole("option", { name: /Kola Sample/ })));
    await testing.act(async () => { testing.fireEvent.change(view.getByRole("combobox", { name: "Destination customer" }), { target: { value: targetId } }); });
    await testing.act(async () => { testing.fireEvent.change(view.getByRole("combobox", { name: "Reason for correction" }), { target: { value: "INCORRECT_ASSOCIATION" } }); });
    await testing.act(async () => { await testing.fireEvent.click(view.getByRole("button", { name: "Confirm correction" })); });
    await testing.waitFor(() => assert.ok(view.getByText(/changed while you were viewing it/)));
    assert.equal(writes, 1); assert.ok(reads >= 2);
  } finally { view.unmount(); }
});

test("separate-profile correction needs no destination and sends the controlled reason", async () => {
  let sent: unknown;
  const adapter: CustomersAdapter = {
    async list() { return page; }, async correctionTargets() { return targetPage(); }, async detail() { return detail; },
    async correctAssociation(_reference, correction) { sent = correction; return { orderReference: detail.orders[0]!.orderReference, previousCustomerId: id, customerId: targetId }; },
  };
  const view = testing.render(<CustomerDetailPage customerId={id} adapter={adapter} />, { wrapper: BareShell });
  try {
    await testing.waitFor(() => assert.ok(view.getByText("Ada Order Snapshot")));
    await testing.act(async () => { await testing.fireEvent.click(view.getByRole("button", { name: "Correct association" })); });
    await testing.act(async () => { testing.fireEvent.change(view.getByRole("combobox", { name: "Correction" }), { target: { value: "separate" } }); });
    assert.equal((view.getByRole("button", { name: "Confirm correction" }) as HTMLButtonElement).disabled, true);
    await testing.act(async () => { testing.fireEvent.change(view.getByRole("combobox", { name: "Reason for correction" }), { target: { value: "INCORRECT_ASSOCIATION" } }); });
    await testing.act(async () => { await testing.fireEvent.click(view.getByRole("button", { name: "Confirm correction" })); });
    await testing.waitFor(() => assert.ok(sent));
    assert.deepEqual(sent, { expectedCustomerId: id, action: "create_separate_profile", reasonCode: "INCORRECT_ASSOCIATION" });
  } finally { view.unmount(); }
});

test("destination selection is invalidated immediately and stale IDs cannot be submitted", async () => {
  const otherTargetId = "00000000-0000-4000-8000-000000000003";
  const otherTarget: CustomerSummary = { ...target, id: otherTargetId, displayName: "Another Target", email: "another@example.test" };
  let writes = 0;
  const adapter: CustomersAdapter = {
    async list() { return page; },
    async correctionTargets(_page, _size, q) { if (q === "offline") throw new Error("unavailable"); return targetPage(q ? [otherTarget] : [target]); },
    async detail() { return detail; },
    async correctAssociation() { writes += 1; return { orderReference: detail.orders[0]!.orderReference, previousCustomerId: id, customerId: targetId }; },
  };
  const view = testing.render(<CustomerDetailPage customerId={id} adapter={adapter} />, { wrapper: BareShell });
  try {
    await testing.waitFor(() => assert.ok(view.getByText("Ada Order Snapshot")));
    await testing.act(async () => { await testing.fireEvent.click(view.getByRole("button", { name: "Correct association" })); });
    await testing.waitFor(() => assert.ok(view.getByRole("option", { name: /Kola Sample/ })));
    await testing.act(async () => { testing.fireEvent.change(view.getByRole("combobox", { name: "Destination customer" }), { target: { value: targetId } }); });
    await testing.act(async () => { testing.fireEvent.change(view.getByRole("combobox", { name: "Reason for correction" }), { target: { value: "INCORRECT_ASSOCIATION" } }); });
    assert.equal((view.getByRole("button", { name: "Confirm correction" }) as HTMLButtonElement).disabled, false);
    await testing.act(async () => { testing.fireEvent.change(view.getByLabelText("Find customer record"), { target: { value: "another" } }); });
    assert.equal((view.getByRole("button", { name: "Confirm correction" }) as HTMLButtonElement).disabled, true, "changing search invalidates the previous ID immediately");
    await testing.waitFor(() => assert.ok(view.getByRole("option", { name: /Another Target/ })), { timeout: 1500 });
    assert.equal((view.getByRole("button", { name: "Confirm correction" }) as HTMLButtonElement).disabled, true, "an ID absent from the current results is never confirmable");
    await testing.act(async () => { testing.fireEvent.change(view.getByRole("combobox", { name: "Destination customer" }), { target: { value: otherTargetId } }); });
    await testing.act(async () => { testing.fireEvent.change(view.getByLabelText("Find customer record"), { target: { value: "offline" } }); });
    await testing.waitFor(() => assert.ok(view.getAllByRole("alert").some(alert => alert.textContent === "Destination customers could not be loaded.")), { timeout: 1500 });
    assert.equal((view.getByRole("button", { name: "Confirm correction" }) as HTMLButtonElement).disabled, true, "failed destination search clears the selected ID");
    await testing.act(async () => { await testing.fireEvent.click(view.getByRole("button", { name: "Confirm correction" })); });
    assert.equal(writes, 0);
  } finally { view.unmount(); }
});

test("destination pagination loads later matches and clears selections when switching pages", async () => {
  const firstPage = Array.from({ length: 20 }, (_, index) => ({ ...target, id: `page-one-${index}`, displayName: `Page One ${index}`, email: `one-${index}@example.test` }));
  const laterTarget: CustomerSummary = { ...target, id: "page-two-target", displayName: "Page Two Target", email: "page-two@example.test" };
  const requested: number[] = [];
  const adapter: CustomersAdapter = {
    async list() { return page; },
    async correctionTargets(pageNumber) { requested.push(pageNumber); return targetPage(pageNumber === 1 ? firstPage : [laterTarget], 51, pageNumber); },
    async detail() { return detail; },
    async correctAssociation() { return { orderReference: detail.orders[0]!.orderReference, previousCustomerId: id, customerId: targetId }; },
  };
  const view = testing.render(<CustomerDetailPage customerId={id} adapter={adapter} />, { wrapper: BareShell });
  try {
    await testing.waitFor(() => assert.ok(view.getByText("Ada Order Snapshot")));
    await testing.act(async () => { await testing.fireEvent.click(view.getByRole("button", { name: "Correct association" })); });
    await testing.waitFor(() => assert.ok(view.getByRole("option", { name: /Page One 0/ })));
    await testing.act(async () => { testing.fireEvent.change(view.getByRole("combobox", { name: "Destination customer" }), { target: { value: firstPage[0]!.id } }); });
    await testing.act(async () => { testing.fireEvent.change(view.getByRole("combobox", { name: "Reason for correction" }), { target: { value: "INCORRECT_ASSOCIATION" } }); });
    assert.equal((view.getByRole("button", { name: "Confirm correction" }) as HTMLButtonElement).disabled, false);
    await testing.act(async () => { await testing.fireEvent.click(view.getByRole("navigation", { name: "Destination customer pages" }).querySelector('button:not([disabled])')!); });
    await testing.waitFor(() => assert.ok(view.getByRole("option", { name: /Page Two Target/ })));
    assert.equal(requested.at(-1), 2);
    assert.equal((view.getByRole("button", { name: "Confirm correction" }) as HTMLButtonElement).disabled, true);
  } finally { view.unmount(); }
});

test("successful correction remains visible when the original profile becomes orderless", async () => {
  let reads = 0;
  const adapter: CustomersAdapter = {
    async list() { return page; }, async correctionTargets() { return targetPage(); },
    async detail() { reads += 1; if (reads > 1) throw new CatalogueError("missing", "CUSTOMER_NOT_FOUND", 404); return detail; },
    async correctAssociation() { return { orderReference: detail.orders[0]!.orderReference, previousCustomerId: id, customerId: targetId }; },
  };
  const view = testing.render(<CustomerDetailPage customerId={id} adapter={adapter} />, { wrapper: BareShell });
  try {
    await testing.waitFor(() => assert.ok(view.getByText("Ada Order Snapshot")));
    await testing.act(async () => { await testing.fireEvent.click(view.getByRole("button", { name: "Correct association" })); });
    await testing.waitFor(() => assert.ok(view.getByRole("option", { name: /Kola Sample/ })));
    await testing.act(async () => { testing.fireEvent.change(view.getByRole("combobox", { name: "Destination customer" }), { target: { value: targetId } }); });
    await testing.act(async () => { testing.fireEvent.change(view.getByRole("combobox", { name: "Reason for correction" }), { target: { value: "INCORRECT_ASSOCIATION" } }); });
    await testing.act(async () => { await testing.fireEvent.click(view.getByRole("button", { name: "Confirm correction" })); });
    await testing.waitFor(() => assert.ok(view.getByText(/Customer association updated for order/)));
    assert.ok(view.getByText("This customer profile has no associated orders now"));
    assert.ok(view.getByRole("link", { name: "Open resulting customer record" }));
    assert.ok(view.getAllByRole("link", { name: "Back to customers" }).length >= 1);
    assert.equal(view.queryByText("Customer record couldn't be loaded"), null);
  } finally { view.unmount(); }
});

test("mutation failures appear in the dialog and clear on edits without automatic retries", async () => {
  let writes = 0;
  const adapter: CustomersAdapter = {
    async list() { return page; }, async correctionTargets() { return targetPage(); }, async detail() { return detail; },
    async correctAssociation() { writes += 1; throw new CatalogueError("failure", "ADMIN_SERVICE_UNAVAILABLE", 503); },
  };
  const view = testing.render(<CustomerDetailPage customerId={id} adapter={adapter} />, { wrapper: BareShell });
  try {
    await testing.waitFor(() => assert.ok(view.getByText("Ada Order Snapshot")));
    await testing.act(async () => { await testing.fireEvent.click(view.getByRole("button", { name: "Correct association" })); });
    await testing.waitFor(() => assert.ok(view.getByRole("option", { name: /Kola Sample/ })));
    await testing.act(async () => { testing.fireEvent.change(view.getByRole("combobox", { name: "Destination customer" }), { target: { value: targetId } }); });
    await testing.act(async () => { testing.fireEvent.change(view.getByRole("combobox", { name: "Reason for correction" }), { target: { value: "INCORRECT_ASSOCIATION" } }); });
    await testing.act(async () => { await testing.fireEvent.click(view.getByRole("button", { name: "Confirm correction" })); });
    const dialog = view.getByRole("dialog");
    await testing.waitFor(() => assert.ok(dialog.querySelector('[role="alert"]')));
    assert.equal(writes, 1, "a failed request is not automatically retried");
    await testing.act(async () => { testing.fireEvent.change(view.getByRole("combobox", { name: "Reason for correction" }), { target: { value: "OPERATOR_REVIEW" } }); });
    assert.equal(dialog.querySelector('[role="alert"]'), null, "editing the correction clears its error");
  } finally { view.unmount(); }
});
