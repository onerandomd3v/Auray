import assert from "node:assert/strict";
import test from "node:test";
import { OrderDetailPage } from "../src/orders/order-detail-page";
import { OrdersPage } from "../src/orders/orders-page";
import { getOrdersAdapter } from "../src/orders/adapter";
import type { GuestDetailsCorrection, OrderRecord } from "../src/orders/types";
import { BareShell, testing } from "./interaction-test-setup";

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
  const adapter = {
    async listOrders(query: { q?: string; orderStatus?: string; productPaymentStatus?: string; page: number; pageSize: number }) {
      const filtered = rows.filter((row) => (!query.q || `${row.orderReference} ${row.customer.name} ${row.customer.email}`.toLowerCase().includes(query.q.toLowerCase())) && (!query.orderStatus || row.orderStatus === query.orderStatus) && (!query.productPaymentStatus || row.productPaymentStatus === query.productPaymentStatus));
      const start = (query.page - 1) * query.pageSize;
      return { data: filtered.slice(start, start + query.pageSize), total: filtered.length };
    },
    async getOrder(reference: string) { return rows.find((row) => row.orderReference === reference)!; },
    async correctGuestDetails() { return base; },
  };
  testing.render(<OrdersPage adapter={adapter} Shell={BareShell} />);
  await testing.screen.findByText("ARY-2026-00001");
  assert.ok(testing.screen.getAllByText("Order: Confirmed").length);
  assert.ok(testing.screen.getAllByText("Product payment: Paid").length);
  assert.ok(testing.screen.getAllByText("Fulfilment: Processing").length);
  assert.ok(testing.screen.getAllByText("Delivery payment: Unpaid").length);
  assert.equal(testing.screen.getByRole("navigation", { name: "Order pages" }).textContent?.includes("Page 1"), true);
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Next" }));
  await testing.screen.findByText("ARY-2026-00004");
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Previous" }));
  await testing.screen.findByText("ARY-2026-00001");
  testing.fireEvent.change(testing.screen.getByLabelText("Search"), { target: { value: "kola" } });
  testing.fireEvent.change(testing.screen.getByLabelText("Order status"), { target: { value: "pending" } });
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Apply filters" }));
  await testing.screen.findByText("ARY-2026-00002");
  assert.equal(testing.screen.queryByText("ARY-2026-00001"), null);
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
  await testing.screen.findByText(/We could not complete that request/);
  assert.equal(name.value, "Ada Updated");
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Confirm correction" }));
  await testing.screen.findByText(/were corrected/);
  assert.equal(adapter.correctionCalls, 2);
});

test("non-development order adapter fails closed without a verified owner endpoint", async () => {
  const adapter = await getOrdersAdapter();
  await assert.rejects(adapter.listOrders({ page: 1, pageSize: 24 }), /owner order API/);
});
