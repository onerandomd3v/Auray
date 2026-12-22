import assert from "node:assert/strict";
import test from "node:test";
import { CatalogueError } from "../../src/catalogue/errors";
import { OrderDetailPage } from "../../src/orders/order-detail-page";
import { OrdersPage } from "../../src/orders/orders-page";
import { apiOrdersAdapter, getOrdersAdapter } from "../../src/orders/adapter";
import type { GuestDetailsCorrection, OrderRecord } from "../../src/orders/types";
import { BareShell, deferred, testing } from "../support/interaction-test-setup";

function sampleOrder(overrides: Partial<OrderRecord> = {}): OrderRecord {
  return {
    orderReference: "ARY-2026-00001", createdAt: "2026-11-17T10:30:00.000Z", orderStatus: "confirmed", productPaymentStatus: "paid", fulfilmentStatus: "processing", deliveryPaymentStatus: "unpaid",
    items: [{ productName: "Linen Set", sku: "LINEN-M", size: "M", color: "Olive", quantity: 2, unitPriceKobo: 1250000, lineTotalKobo: 2500000 }], productTotalKobo: 2500000,
    customer: { name: "Ada Sample", email: "ada@example.test", phone: "+2348012345001" },
    deliveryAddress: { line1: "14 Sample Street", line2: null, city: "Lagos", state: "Lagos", postalCode: null, country: "NG" },
    acceptedPolicyVersionId: "policy-v2", history: [{ id: "created", at: "2026-11-17T10:30:00.000Z", kind: "order_created", summary: "Order created" }],
    ...overrides,
  };
}

function makeAdapter(initial: OrderRecord = sampleOrder()) {
  let current = initial;
  let correctionCalls = 0;
  let failCorrection = false;
  return {
    async listOrders(query: { q?: string; orderStatus?: string; productPaymentStatus?: string; page: number; pageSize: number }) {
      const rows = [current].filter((row) => (!query.q || `${row.orderReference} ${row.customer.name} ${row.customer.email}`.toLowerCase().includes(query.q.toLowerCase())) && (!query.orderStatus || row.orderStatus === query.orderStatus) && (!query.productPaymentStatus || row.productPaymentStatus === query.productPaymentStatus));
      const start = (query.page - 1) * query.pageSize;
      return { data: rows.slice(start, start + query.pageSize), total: rows.length };
    },
    async getOrder() { return current; },
    async correctGuestDetails(_reference: string, correction: GuestDetailsCorrection) {
      correctionCalls += 1;
      if (failCorrection) { failCorrection = false; throw new Error("Temporary write failure"); }
      current = { ...current, customer: correction.customer, deliveryAddress: correction.deliveryAddress, history: [...current.history, { id: "corrected", at: "2026-11-18T10:00:00.000Z", kind: "details_corrected", summary: "Details corrected", reasonCode: correction.reasonCode }] };
      return current;
    },
    get current() { return current; },
    get correctionCalls() { return correctionCalls; },
    failNextCorrection() { failCorrection = true; },
  };
}

test("orders list searches, filters, paginates and renders four independent status badges", async () => {
  const base = sampleOrder();
  const second = sampleOrder({ orderReference: "ARY-2026-00002", customer: { name: "Kola Sample", email: "kola@example.test", phone: "+2348012345002" }, orderStatus: "pending", productPaymentStatus: "pending", fulfilmentStatus: "unfulfilled", deliveryPaymentStatus: "not_quoted" });
  const third = sampleOrder({ orderReference: "ARY-2026-00003" });
  const rows = [base, second, third, sampleOrder({ orderReference: "ARY-2026-00004" })];
  const queries: Array<{ q?: string; orderStatus?: string; productPaymentStatus?: string; page: number; pageSize: number }> = [];
  const adapter = {
    async listOrders(query: { q?: string; orderStatus?: string; productPaymentStatus?: string; page: number; pageSize: number }) {
      queries.push(query);
      const filtered = rows.filter((row) => (!query.q || `${row.orderReference} ${row.customer.name} ${row.customer.email}`.toLowerCase().includes(query.q.toLowerCase())) && (!query.orderStatus || row.orderStatus === query.orderStatus) && (!query.productPaymentStatus || row.productPaymentStatus === query.productPaymentStatus));
      const start = (query.page - 1) * query.pageSize;
      return { data: filtered.slice(start, start + query.pageSize), total: filtered.length };
    },
    async getOrder(reference: string) { return rows.find((row) => row.orderReference === reference)!; },
    async correctGuestDetails() { return base; },
  };
  testing.render(<OrdersPage adapter={adapter} Shell={BareShell} />);
  await testing.screen.findAllByText("ARY-2026-00001");
  assert.ok(testing.screen.getAllByText("Order: Confirmed").length);
  assert.ok(testing.screen.getAllByText("Product payment: Paid").length);
  assert.ok(testing.screen.getAllByText("Fulfilment: Processing").length);
  assert.ok(testing.screen.getAllByText("Delivery payment: Unpaid").length);
  assert.equal(testing.screen.getByRole("navigation", { name: "Order pages" }).textContent?.includes("Page 1"), true);
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Next" }));
  await testing.screen.findAllByText("ARY-2026-00004");
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Previous" }));
  await testing.screen.findAllByText("ARY-2026-00001");
  testing.fireEvent.change(testing.screen.getByLabelText("Search"), { target: { value: "kola" } });
  testing.fireEvent.click(testing.screen.getByRole("combobox", { name: "Order status" }));
  testing.fireEvent.click(testing.screen.getAllByRole("option", { name: "Pending" })[0]!);
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Apply filters" }));
  await testing.screen.findAllByText("ARY-2026-00002");
  assert.equal(testing.screen.queryByText("ARY-2026-00001"), null);
  assert.ok(queries.some((query) => query.q === "kola" && query.orderStatus === "pending"), "the selected status is sent to the list adapter");
});

test("contact correction validates inputs and preserves item, amount, payment, fulfilment and policy snapshots", async () => {
  const original = sampleOrder();
  const adapter = makeAdapter(original);
  testing.render(<OrderDetailPage reference={original.orderReference} adapter={adapter} Shell={BareShell} />);
  await testing.screen.findByText("Linen Set");
  const immutableBefore = { items: adapter.current.items, total: adapter.current.productTotalKobo, orderStatus: adapter.current.orderStatus, payment: adapter.current.productPaymentStatus, fulfilment: adapter.current.fulfilmentStatus, deliveryPayment: adapter.current.deliveryPaymentStatus, policy: adapter.current.acceptedPolicyVersionId };
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Correct guest details" }));
  const dialog = testing.screen.getByRole("dialog");
  const email = dialog.querySelector("#correction-email") as HTMLInputElement;
  const reason = dialog.querySelector("#correction-reason") as HTMLSelectElement;
  assert.ok(email, "correction dialog should expose the email field");
  testing.fireEvent.change(email, { target: { value: "not-an-email" } });
  testing.fireEvent.change(reason, { target: { value: "customer_request" } });
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Confirm correction" }));
  assert.match((await testing.screen.findByRole("alert")).textContent ?? "", /valid email/);
  assert.equal(adapter.correctionCalls, 0);
  testing.fireEvent.change(email, { target: { value: "ada.new@example.test" } });
  testing.fireEvent.change(dialog.querySelector("#correction-line1")!, { target: { value: "99 Updated Road" } });
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Confirm correction" }));
  await testing.screen.findByText(/were corrected/);
  assert.equal(adapter.current.customer.email, "ada.new@example.test");
  assert.equal(adapter.current.deliveryAddress.line1, "99 Updated Road");
  assert.equal(adapter.current.history.at(-1)?.kind, "details_corrected");
  assert.equal(adapter.current.history.at(-1)?.reasonCode, "customer_request");
  assert.deepEqual({ items: adapter.current.items, total: adapter.current.productTotalKobo, orderStatus: adapter.current.orderStatus, payment: adapter.current.productPaymentStatus, fulfilment: adapter.current.fulfilmentStatus, deliveryPayment: adapter.current.deliveryPaymentStatus, policy: adapter.current.acceptedPolicyVersionId }, immutableBefore);
});

test("guest link recovery stays disabled pending approved verification and handoff policies", async () => {
  const order = sampleOrder();
  testing.render(<OrderDetailPage reference={order.orderReference} adapter={makeAdapter(order)} Shell={BareShell} />);
  await testing.screen.findByText("Linen Set");
  const button = testing.screen.getByRole("button", { name: "Reissue link unavailable" });
  assert.equal((button as HTMLButtonElement).disabled, true);
  assert.match(testing.screen.getByText(/Recovery is unavailable until the support verification and secure delivery procedures are approved/).textContent ?? "", /invalidate the previous link/);
});

test("failed correction retains entered values and permits retry", async () => {
  const adapter = makeAdapter();
  adapter.failNextCorrection();
  testing.render(<OrderDetailPage reference="ARY-2026-00001" adapter={adapter} Shell={BareShell} />);
  await testing.screen.findByText("Linen Set");
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Correct guest details" }));
  const dialog = testing.screen.getByRole("dialog");
  const name = dialog.querySelector("#correction-name") as HTMLInputElement;
  testing.fireEvent.change(name, { target: { value: "Ada Updated" } });
  testing.fireEvent.change(dialog.querySelector("#correction-reason")!, { target: { value: "customer_request" } });
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Confirm correction" }));
  await testing.screen.findByText(/The correction could not be saved/);
  assert.equal(testing.screen.queryByText(/Temporary write failure/), null);
  assert.equal(name.value, "Ada Updated");
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Confirm correction" }));
  await testing.screen.findByText(/were corrected/);
  assert.equal(adapter.correctionCalls, 2);
});

test("latest search response wins when older search results arrive late", async () => {
  const firstSearch = deferred<{ data: readonly OrderRecord[]; total: number }>();
  const secondSearch = deferred<{ data: readonly OrderRecord[]; total: number }>();
  const oldOrder = sampleOrder({ orderReference: "ARY-2026-OLD", customer: { name: "Old Search", email: "old-search@example.test", phone: "+2348012345000" } });
  const newOrder = sampleOrder({ orderReference: "ARY-2026-NEW", customer: { name: "New Search", email: "new-search@example.test", phone: "+2348012345003" } });
  let calls = 0;
  const adapter = {
    async listOrders(query: { q?: string }) {
      calls += 1;
      if (calls === 1) return { data: [sampleOrder()], total: 1 };
      return query.q === "old" ? firstSearch.promise : secondSearch.promise;
    },
    async getOrder() { return newOrder; },
    async correctGuestDetails() { return newOrder; },
  };
  testing.render(<OrdersPage adapter={adapter} Shell={BareShell} />);
  await testing.screen.findAllByText("ARY-2026-00001");

  testing.fireEvent.change(testing.screen.getByLabelText("Search"), { target: { value: "old" } });
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Apply filters" }));
  await testing.waitFor(() => assert.equal(calls, 2));
  testing.fireEvent.change(testing.screen.getByLabelText("Search"), { target: { value: "new" } });
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Apply filters" }));
  await testing.waitFor(() => assert.equal(calls, 3));

  await testing.act(async () => { secondSearch.resolve({ data: [newOrder], total: 1 }); await secondSearch.promise; });
  await testing.screen.findAllByText("ARY-2026-NEW");
  await testing.act(async () => { firstSearch.resolve({ data: [oldOrder], total: 1 }); await firstSearch.promise; });
  assert.ok(testing.screen.getAllByText("ARY-2026-NEW").length);
  assert.equal(testing.screen.queryByText("ARY-2026-OLD"), null);
});

test("latest filter response wins over a delayed pagination response", async () => {
  const delayedPage = deferred<{ data: readonly OrderRecord[]; total: number }>();
  const filteredPage = deferred<{ data: readonly OrderRecord[]; total: number }>();
  const pageOne = [1, 2, 3].map((number) => sampleOrder({ orderReference: `ARY-2026-P${number}` }));
  const staleOrder = sampleOrder({ orderReference: "ARY-2026-STALE-PAGE" });
  const filteredOrder = sampleOrder({ orderReference: "ARY-2026-FILTERED" });
  let calls = 0;
  const adapter = {
    async listOrders(query: { q?: string; page: number }) {
      calls += 1;
      if (query.q) return filteredPage.promise;
      if (query.page === 2) return delayedPage.promise;
      return { data: pageOne, total: 4 };
    },
    async getOrder() { return filteredOrder; },
    async correctGuestDetails() { return filteredOrder; },
  };
  testing.render(<OrdersPage adapter={adapter} Shell={BareShell} />);
  await testing.screen.findAllByText("ARY-2026-P1");
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Next" }));
  await testing.waitFor(() => assert.equal(calls, 2));
  testing.fireEvent.change(testing.screen.getByLabelText("Search"), { target: { value: "filtered" } });
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Apply filters" }));
  await testing.waitFor(() => assert.equal(calls, 3));

  await testing.act(async () => { filteredPage.resolve({ data: [filteredOrder], total: 1 }); await filteredPage.promise; });
  await testing.screen.findAllByText("ARY-2026-FILTERED");
  await testing.act(async () => { delayedPage.resolve({ data: [staleOrder], total: 4 }); await delayedPage.promise; });
  assert.ok(testing.screen.getAllByText("ARY-2026-FILTERED").length);
  assert.equal(testing.screen.queryByText("ARY-2026-STALE-PAGE"), null);
});

test("order detail drops stale reads after navigating to another reference", async () => {
  const delayedA = deferred<OrderRecord>();
  const delayedB = deferred<OrderRecord>();
  const orderA = sampleOrder({ orderReference: "ARY-2026-A", customer: { name: "Customer A", email: "a@example.test", phone: "+2348012345100" } });
  const orderB = sampleOrder({ orderReference: "ARY-2026-B", customer: { name: "Customer B", email: "b@example.test", phone: "+2348012345200" } });
  const adapter = {
    async listOrders() { return { data: [], total: 0 }; },
    getOrder(reference: string) { return reference === orderA.orderReference ? delayedA.promise : delayedB.promise; },
    async correctGuestDetails() { return orderB; },
  };
  const view = testing.render(<OrderDetailPage reference={orderA.orderReference} adapter={adapter} Shell={BareShell} />);
  await testing.screen.findByText("Loading order");
  view.rerender(<OrderDetailPage reference={orderB.orderReference} adapter={adapter} Shell={BareShell} />);
  assert.equal(testing.screen.queryByText("a@example.test"), null);
  assert.equal(testing.screen.getByRole("button", { name: "Correct guest details" }).hasAttribute("disabled"), true);
  await testing.act(async () => { delayedB.resolve(orderB); await delayedB.promise; });
  await testing.screen.findByText("b@example.test");
  await testing.act(async () => { delayedA.resolve(orderA); await delayedA.promise; });
  assert.ok(testing.screen.getByText("b@example.test"));
  assert.equal(testing.screen.queryByText("a@example.test"), null);
  assert.equal(testing.screen.getByRole("button", { name: "Correct guest details" }).hasAttribute("disabled"), false);
});

test("order detail clears old customer data on a failed navigation and sanitizes API text", async () => {
  const orderA = sampleOrder({ orderReference: "ARY-2026-A", customer: { name: "Customer A", email: "a@example.test", phone: "+2348012345100" } });
  const pendingB = deferred<OrderRecord>();
  const adapter = {
    async listOrders() { return { data: [], total: 0 }; },
    getOrder(reference: string) { return reference === orderA.orderReference ? Promise.resolve(orderA) : pendingB.promise; },
    async correctGuestDetails() { return orderA; },
  };
  const view = testing.render(<OrderDetailPage reference={orderA.orderReference} adapter={adapter} Shell={BareShell} />);
  await testing.screen.findByText("a@example.test");
  view.rerender(<OrderDetailPage reference="ARY-2026-MISSING" adapter={adapter} Shell={BareShell} />);
  assert.equal(testing.screen.queryByText("a@example.test"), null);
  assert.equal(testing.screen.getByRole("button", { name: "Correct guest details" }).hasAttribute("disabled"), true);
  await testing.act(async () => {
    pendingB.reject(new CatalogueError("postgres://private:secret", "INTERNAL", 500));
    await pendingB.promise.catch(() => undefined);
  });
  await testing.screen.findByText("Orders could not be loaded. Please try again.");
  assert.equal(testing.screen.queryByText(/postgres|private|secret/), null);
  assert.equal(testing.screen.queryByText("a@example.test"), null);
  assert.equal(testing.screen.getByRole("button", { name: "Correct guest details" }).hasAttribute("disabled"), true);
});

test("a correction response from the previous order cannot replace the current order", async () => {
  const delayedCorrection = deferred<OrderRecord>();
  const orderA = sampleOrder({ orderReference: "ARY-2026-A", customer: { name: "Customer A", email: "a@example.test", phone: "+2348012345100" } });
  const orderB = sampleOrder({ orderReference: "ARY-2026-B", customer: { name: "Customer B", email: "b@example.test", phone: "+2348012345200" } });
  const adapter = {
    async listOrders() { return { data: [], total: 0 }; },
    async getOrder(reference: string) { return reference === orderA.orderReference ? orderA : orderB; },
    async correctGuestDetails() { return delayedCorrection.promise; },
  };
  const view = testing.render(<OrderDetailPage reference={orderA.orderReference} adapter={adapter} Shell={BareShell} />);
  await testing.screen.findByText("a@example.test");
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Correct guest details" }));
  const dialog = testing.screen.getByRole("dialog");
  testing.fireEvent.change(dialog.querySelector("#correction-reason")!, { target: { value: "customer_request" } });
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Confirm correction" }));
  const pendingConfirm = await testing.screen.findByRole("button", { name: "Working…" });
  assert.equal(pendingConfirm.hasAttribute("disabled"), true);
  view.rerender(<OrderDetailPage reference={orderB.orderReference} adapter={adapter} Shell={BareShell} />);
  await testing.screen.findByText("b@example.test");
  const correctedA = { ...orderA, customer: { ...orderA.customer, name: "Stale corrected A" } };
  await testing.act(async () => { delayedCorrection.resolve(correctedA); await delayedCorrection.promise; });
  assert.ok(testing.screen.getByText("b@example.test"));
  assert.equal(testing.screen.queryByText("Stale corrected A"), null);
  assert.equal(testing.screen.queryByText(/were corrected/), null);
});

test("correction submission enforces field length and sanitized API errors", async () => {
  const adapter = makeAdapter();
  testing.render(<OrderDetailPage reference="ARY-2026-00001" adapter={adapter} Shell={BareShell} />);
  await testing.screen.findByText("Linen Set");
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Correct guest details" }));
  const dialog = testing.screen.getByRole("dialog");
  testing.fireEvent.change(dialog.querySelector("#correction-name")!, { target: { value: "n".repeat(241) } });
  testing.fireEvent.change(dialog.querySelector("#correction-reason")!, { target: { value: "customer_request" } });
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Confirm correction" }));
  await testing.screen.findByText("Customer name must be 240 characters or fewer.");
  assert.equal(adapter.correctionCalls, 0);
});

test("order list errors use sanitized user-facing messages", async () => {
  const adapter = {
    async listOrders() { throw new CatalogueError("database password: secret", "INTERNAL", 500); },
    async getOrder() { return sampleOrder(); },
    async correctGuestDetails() { return sampleOrder(); },
  };
  testing.render(<OrdersPage adapter={adapter} Shell={BareShell} />);
  await testing.screen.findByText("Orders could not be loaded. Please try again.");
  assert.equal(testing.screen.queryByText(/password|secret/), null);
});

test("production selects the authenticated API order adapter instead of development fixtures", async () => {
  const mutableEnv = process.env as Record<string, string | undefined>;
  const previous = mutableEnv.NODE_ENV;
  mutableEnv.NODE_ENV = "production";
  try { assert.equal(await getOrdersAdapter(), apiOrdersAdapter); }
  finally { if (previous === undefined) delete mutableEnv.NODE_ENV; else mutableEnv.NODE_ENV = previous; }
});

test("production order detail keeps guest correction disabled until the backend contract exists", async () => {
  const adapter = Object.assign(makeAdapter(), { canCorrectGuestDetails: false });
  testing.render(<OrderDetailPage reference="ARY-2026-00001" adapter={adapter} Shell={BareShell} />);
  await testing.screen.findByText("Linen Set");
  const correction = testing.screen.getByRole("button", { name: "Guest correction unavailable" });
  assert.equal(correction.hasAttribute("disabled"), true);
  assert.ok(testing.screen.getAllByRole("status").some((status) => status.textContent?.includes("validated, audited correction endpoint")));
});
