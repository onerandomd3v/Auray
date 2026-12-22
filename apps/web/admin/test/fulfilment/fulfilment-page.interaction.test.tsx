import assert from "node:assert/strict";
import test from "node:test";
import { FulfilmentPage } from "../../src/orders/fulfilment-page";
import type { FulfilmentQueueAdapter } from "../../src/orders/fulfilment-adapter";
import type { FulfilmentQueuePage, FulfilmentQueueStatus } from "../../src/orders/types";
import { BareShell, testing } from "../support/interaction-test-setup";

const counts = { unfulfilled: 1, processing: 0, dispatched: 0, delivered: 0, returned: 0 } as const;
const queue: FulfilmentQueuePage = { total: 1, counts, data: [{
  orderReference: "ARY-2026-00001", createdAt: "2026-11-17T10:30:00.000Z", orderStatus: "confirmed", productPaymentStatus: "paid", fulfilmentStatus: "unfulfilled", deliveryPaymentStatus: "unpaid", productTotalKobo: 2500000,
  customer: { name: "Ada Sample", email: "ada@example.test", whatsapp: "+2348012345001" }, itemCount: 2, locality: "Lagos, Lagos, NG",
}] };

test("Fulfilment workspace shows paid order details, safe contact action, counts, and order navigation", async () => {
  const requests: FulfilmentQueueStatus[] = [];
  const adapter: FulfilmentQueueAdapter = { async list(status) { requests.push(status); return { ...queue, data: queue.data.map(order => ({ ...order, fulfilmentStatus: status })) }; } };
  const view = testing.render(<FulfilmentPage adapter={adapter} />, { wrapper: BareShell });
  try {
    await testing.waitFor(() => assert.ok(view.getByText("Ada Sample")));
    assert.ok(view.getByText("Awaiting processing"));
    assert.ok(view.getByText("Product payment"));
    assert.ok(view.getByText("Delivery payment"));
    assert.equal(view.getByRole("link", { name: "Contact Ada Sample via WhatsApp" }).getAttribute("href")?.startsWith("https://wa.me/"), true);
    assert.equal(view.getByRole("link", { name: "Open order" }).getAttribute("href"), "/orders/ARY-2026-00001");
    await testing.act(async () => { await testing.fireEvent.click(view.getByRole("tab", { name: /Processing/ })); });
    await testing.waitFor(() => assert.equal(requests.at(-1), "processing"));
    const requestCount = requests.length;
    await testing.act(async () => { await testing.fireEvent.click(view.getByRole("tab", { name: /Processing/ })); });
    assert.equal(requests.length, requestCount, "reselecting the active stage leaves the loaded data intact without a redundant fetch");
    assert.equal(view.queryByRole("status", { name: "Loading fulfilment orders" }), null);
  } finally { view.unmount(); }
});

test("a queue page that becomes empty keeps previous-page navigation available", async () => {
  const requestedPages: number[] = [];
  const adapter: FulfilmentQueueAdapter = { async list(_status, page) {
    requestedPages.push(page);
    return page === 1 ? { ...queue, total: 21 } : { ...queue, data: [], total: 19 };
  } };
  const view = testing.render(<FulfilmentPage adapter={adapter} />, { wrapper: BareShell });
  try {
    await testing.waitFor(() => assert.ok(view.getByText("Ada Sample")));
    await testing.act(async () => { await testing.fireEvent.click(view.getByRole("button", { name: "Next" })); });
    await testing.waitFor(() => assert.ok(view.getByText("No orders on this page")));
    const previous = view.getByRole("button", { name: "Previous" });
    assert.equal((previous as HTMLButtonElement).disabled, false);
    await testing.act(async () => { await testing.fireEvent.click(previous); });
    await testing.waitFor(() => assert.equal(requestedPages.at(-1), 1));
    assert.equal(requestedPages.join(","), "1,2,1");
  } finally { view.unmount(); }
});

test("a queue stage that becomes empty resets an out-of-range page to page one", async () => {
  const requestedPages: number[] = [];
  const adapter: FulfilmentQueueAdapter = { async list(_status, page) {
    requestedPages.push(page);
    return page === 1 ? { ...queue, total: 21 } : { ...queue, data: [], total: 0, counts: { ...counts } };
  } };
  const view = testing.render(<FulfilmentPage adapter={adapter} />, { wrapper: BareShell });
  try {
    await testing.waitFor(() => assert.ok(view.getByText("Ada Sample")));
    await testing.act(async () => { await testing.fireEvent.click(view.getByRole("button", { name: "Next" })); });
    await testing.waitFor(() => assert.deepEqual(requestedPages, [1, 2, 1]));
    await testing.waitFor(() => assert.equal(view.getByRole("navigation", { name: "Fulfilment queue pages" }).textContent?.includes("Page 1"), true));
    assert.ok(view.getByText("Ada Sample"));
  } finally { view.unmount(); }
});

test("Fulfilment workspace renders empty and retryable error states", async () => {
  const empty: FulfilmentQueueAdapter = { async list() { return { data: [], total: 0, counts: { ...counts } }; } };
  const view = testing.render(<FulfilmentPage adapter={empty} />, { wrapper: BareShell });
  try { await testing.waitFor(() => assert.ok(view.getByText("No awaiting processing orders"))); } finally { view.unmount(); }
  const broken: FulfilmentQueueAdapter = { async list() { throw new Error("offline"); } };
  const failed = testing.render(<FulfilmentPage adapter={broken} />, { wrapper: BareShell });
  try { await testing.waitFor(() => assert.ok(failed.getByText("Fulfilment queue couldn't be loaded"))); assert.ok(failed.getByRole("button", { name: "Try again" })); } finally { failed.unmount(); }
});
