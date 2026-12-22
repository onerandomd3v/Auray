import assert from "node:assert/strict";
import test from "node:test";
import { FulfilmentPanel } from "../../src/orders/fulfilment-panel";
import { OrderDetailPage } from "../../src/orders/order-detail-page";
import type { OrderRecord } from "../../src/orders/types";
import { BareShell, deferred, testing } from "../support/interaction-test-setup";

const reference = "AUR-ABC123";
const quoteId = "00000000-0000-4000-8000-000000000001";
const initialFulfilment = { orderReference: reference, orderStatus: "paid", fulfilmentStatus: "unfulfilled", productPaymentStatus: "succeeded", productTotal: { amountKobo: 200000, currency: "NGN" }, latestDeliveryQuote: null, latestDeliveryPayment: null, version: "2026-11-19T10:00:00.000Z" };
const quote = { id: quoteId, amountKobo: "250000", currency: "NGN", status: "quoted", notes: "Courier", quotedAt: "2026-11-19T10:00:00.000Z", acceptedAt: null };

function order(overrides: Partial<OrderRecord> = {}): OrderRecord {
  return {
    orderReference: reference, createdAt: "2026-11-19T09:00:00.000Z", orderStatus: "confirmed", productPaymentStatus: "paid", fulfilmentStatus: "unfulfilled", deliveryPaymentStatus: "not_quoted",
    items: [], productTotalKobo: 200000, customer: { name: "Ada", email: "ada@example.test", phone: "+2348012345000" },
    deliveryAddress: { line1: "1 Road", line2: null, city: "Lagos", state: "Lagos", postalCode: null, country: "NG" }, acceptedPolicyVersionId: "policy-1", history: [], ...overrides,
  };
}

function response(data: unknown) { return new Response(JSON.stringify({ data }), { status: 200, headers: { "content-type": "application/json" } }); }
function provideCsrfCookie() {
  const original = Object.getOwnPropertyDescriptor(document, "cookie");
  Object.defineProperty(document, "cookie", { configurable: true, get: () => `__Host-auray-admin-csrf=${"a".repeat(43)}` });
  return () => { if (original) Object.defineProperty(document, "cookie", original); else Reflect.deleteProperty(document, "cookie"); };
}

test("fulfilment transition confirms, submits expected version, and reloads authoritative state", async () => {
  const originalFetch = globalThis.fetch;
  const restoreCookie = provideCsrfCookie();
  const calls: Array<{ url: string; method: string; body?: Record<string, unknown> }> = [];
  let state = initialFulfilment;
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input); const method = (init.method ?? "GET").toUpperCase();
    const body = typeof init.body === "string" ? JSON.parse(init.body) as Record<string, unknown> : undefined;
    calls.push({ url, method, body });
    if (method === "PATCH") { assert.equal(body?.status, "processing"); assert.equal(body?.expectedVersion, state.version); state = { ...state, fulfilmentStatus: "processing", version: "2026-11-19T10:01:00.000Z" }; return response({ ...state, unchanged: false }); }
    if (url.endsWith("/fulfilment")) return response(state);
    if (url.endsWith("/delivery-quotes")) return response([]);
    if (url.endsWith("/fulfilment/history")) return response([]);
    throw new Error(`Unexpected request ${method} ${url}`);
  };
  try {
    testing.render(<FulfilmentPanel order={order()} />);
    await testing.screen.findByText("Unfulfilled");
    testing.fireEvent.click(await testing.screen.findByRole("button", { name: "Mark processing" }));
    assert.match(testing.screen.getByRole("dialog").textContent ?? "", /Order AUR-ABC123 will move to Processing/);
    testing.fireEvent.click(testing.screen.getByRole("button", { name: "Confirm" }));
    await testing.screen.findByText("The owner record was updated.");
    assert.equal(calls.filter((call) => call.method === "PATCH").length, 1);
    assert.equal(calls.find((call) => call.method === "PATCH")?.body?.expectedVersion, "2026-11-19T10:00:00.000Z");
    assert.ok(testing.screen.getByText("Processing"));
  } finally { globalThis.fetch = originalFetch; restoreCookie(); }
});

test("unverified product payment blocks fulfilment, quote and payment mutations", async () => {
  const originalFetch = globalThis.fetch;
  let writes = 0;
  globalThis.fetch = async (input, init = {}) => {
    if (init.method && init.method !== "GET") writes += 1;
    const url = String(input);
    if (url.endsWith("/fulfilment")) return response({ ...initialFulfilment, orderStatus: "pending", productPaymentStatus: "created" });
    if (url.endsWith("/delivery-quotes")) return response([quote]);
    if (url.endsWith("/fulfilment/history")) return response([]);
    throw new Error(`Unexpected request ${url}`);
  };
  try {
    testing.render(<FulfilmentPanel order={order()} />);
    await testing.screen.findByText("Product payment is not verified");
    assert.equal((testing.screen.getByRole("button", { name: "Mark processing" }) as HTMLButtonElement).disabled, true);
    assert.equal((testing.screen.getByRole("button", { name: "Create delivery quote" }) as HTMLButtonElement).disabled, true);
    assert.equal((testing.screen.getByRole("button", { name: "Accept" }) as HTMLButtonElement).disabled, true);
    assert.equal(writes, 0);
  } finally { globalThis.fetch = originalFetch; }
});

test("stale fulfilment version reloads current state and explains the conflict before retry", async () => {
  const originalFetch = globalThis.fetch;
  const restoreCookie = provideCsrfCookie();
  let fulfilmentReads = 0;
  let writes = 0;
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    if (init.method === "PATCH") { writes += 1; return new Response(JSON.stringify({ error: { code: "ORDER_VERSION_CONFLICT" } }), { status: 409 }); }
    if (url.endsWith("/fulfilment")) { fulfilmentReads += 1; return response({ ...initialFulfilment, version: fulfilmentReads === 1 ? "2026-11-19T10:00:00.000Z" : "2026-11-19T10:05:00.000Z" }); }
    if (url.endsWith("/delivery-quotes")) return response([]);
    if (url.endsWith("/fulfilment/history")) return response([]);
    throw new Error(`Unexpected request ${url}`);
  };
  try {
    testing.render(<FulfilmentPanel order={order()} />);
    await testing.screen.findByText("Unfulfilled");
    testing.fireEvent.click(testing.screen.getByRole("button", { name: "Mark processing" }));
    testing.fireEvent.click(testing.screen.getByRole("button", { name: "Confirm" }));
    await testing.waitFor(() => assert.ok(testing.screen.getAllByText(/order changed while you were working/i).length > 0));
    assert.equal(fulfilmentReads, 2);
    assert.equal(writes, 1);
    assert.ok(testing.screen.getByRole("button", { name: "Mark processing" }));
  } finally { globalThis.fetch = originalFetch; restoreCookie(); }
});

test("delivery quote amount is validated as NGN and confirmation protects creation", async () => {
  const originalFetch = globalThis.fetch;
  const restoreCookie = provideCsrfCookie();
  const writes: Array<{ method: string; body?: Record<string, unknown> }> = [];
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input); const method = (init.method ?? "GET").toUpperCase();
    const body = typeof init.body === "string" ? JSON.parse(init.body) as Record<string, unknown> : undefined;
    if (method !== "GET") writes.push({ method, body });
    if (method === "POST") return response({ ...quote, amountKobo: String(body?.amountKobo), status: "quoted" });
    if (url.endsWith("/fulfilment")) return response(initialFulfilment);
    if (url.endsWith("/delivery-quotes")) return response(writes.length ? [{ ...quote, amountKobo: "12550" }] : []);
    if (url.endsWith("/fulfilment/history")) return response([]);
    throw new Error(`Unexpected request ${method} ${url}`);
  };
  try {
    testing.render(<FulfilmentPanel order={order()} />);
    await testing.screen.findByText("No delivery quotes have been recorded.");
    testing.fireEvent.change(testing.screen.getByLabelText("Amount (NGN)"), { target: { value: "0" } });
    testing.fireEvent.click(testing.screen.getByRole("button", { name: "Create delivery quote" }));
    assert.match((await testing.screen.findByRole("alert")).textContent ?? "", /positive delivery amount/);
    assert.equal(writes.length, 0);
    testing.fireEvent.change(testing.screen.getByLabelText("Amount (NGN)"), { target: { value: "125.50" } });
    testing.fireEvent.click(testing.screen.getByRole("button", { name: "Create delivery quote" }));
    assert.match(testing.screen.getByRole("dialog").textContent ?? "", /₦125\.50.*NGN delivery quote for order AUR-ABC123/);
    testing.fireEvent.click(testing.screen.getByRole("button", { name: "Create quote" }));
    await testing.screen.findByText("The owner record was updated.");
    await testing.waitFor(() => assert.equal(writes.length, 1));
    assert.equal(writes[0]?.body?.amountKobo, 12550);
    assert.equal(writes[0]?.body?.currency, undefined);
  } finally { globalThis.fetch = originalFetch; restoreCookie(); }
});

test("an unconfirmed quote write requires an authoritative reload before another quote can be created", async () => {
  const originalFetch = globalThis.fetch;
  const restoreCookie = provideCsrfCookie();
  let quoteCommitted = false;
  let quoteWrites = 0;
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input); const method = (init.method ?? "GET").toUpperCase();
    if (method === "POST") {
      quoteWrites += 1;
      quoteCommitted = true;
      return new Response(JSON.stringify({ error: { code: "ADMIN_SERVICE_UNAVAILABLE", message: "The owner service is temporarily unavailable." } }), { status: 503 });
    }
    if (url.endsWith("/fulfilment")) return response(initialFulfilment);
    if (url.endsWith("/delivery-quotes")) return response(quoteCommitted ? [quote] : []);
    if (url.endsWith("/fulfilment/history")) return response([]);
    throw new Error(`Unexpected request ${method} ${url}`);
  };
  try {
    testing.render(<FulfilmentPanel order={order()} />);
    await testing.screen.findByText("No delivery quotes have been recorded.");
    testing.fireEvent.change(testing.screen.getByLabelText("Amount (NGN)"), { target: { value: "2500" } });
    testing.fireEvent.click(testing.screen.getByRole("button", { name: "Create delivery quote" }));
    testing.fireEvent.click(testing.screen.getByRole("button", { name: "Create quote" }));
    await testing.screen.findByText(/could not confirm whether this quote was saved/i);
    assert.equal((testing.screen.getByRole("button", { name: "Create delivery quote" }) as HTMLButtonElement).disabled, true);
    assert.equal(quoteWrites, 1, "an uncertain write is never retried automatically");

    testing.fireEvent.click(testing.screen.getByRole("button", { name: "Reload records" }));
    await testing.screen.findByText(/₦2,500/);
    assert.equal((testing.screen.getByRole("button", { name: "Create delivery quote" }) as HTMLButtonElement).disabled, false);
    assert.equal(quoteWrites, 1);
  } finally { globalThis.fetch = originalFetch; restoreCookie(); }
});

test("accepted current quote scopes manually recorded delivery payment without product-payment writes", async () => {
  const originalFetch = globalThis.fetch;
  const restoreCookie = provideCsrfCookie();
  let currentQuote = { ...quote, status: "quoted" };
  let latestPaymentStatus = "none";
  let parentRefreshes = 0;
  const writes: Array<{ url: string; method: string; body?: Record<string, unknown> }> = [];
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input); const method = (init.method ?? "GET").toUpperCase();
    const body = typeof init.body === "string" ? JSON.parse(init.body) as Record<string, unknown> : undefined;
    if (method !== "GET") writes.push({ url, method, body });
    if (method === "PUT") { currentQuote = { ...currentQuote, status: String(body?.status) }; return response(currentQuote); }
    if (method === "POST") { latestPaymentStatus = String(body?.status); return response({ status: latestPaymentStatus, quoteId: body?.quoteId, notes: body?.notes, recordedAt: "2026-11-19T10:03:00.000Z", id: "payment-1" }); }
    if (url.endsWith("/fulfilment")) return response({ ...initialFulfilment, latestDeliveryQuote: currentQuote, latestDeliveryPayment: latestPaymentStatus === "none" ? null : { status: latestPaymentStatus, quoteId, recordedAt: "2026-11-19T10:03:00.000Z" } });
    if (url.endsWith("/delivery-quotes")) return response([currentQuote]);
    if (url.endsWith("/fulfilment/history")) return response([]);
    throw new Error(`Unexpected request ${method} ${url}`);
  };
  try {
    testing.render(<FulfilmentPanel order={order()} onMutationSuccess={() => { parentRefreshes += 1; }} />);
    await testing.screen.findByRole("button", { name: "Accept" });
    testing.fireEvent.click(testing.screen.getByRole("button", { name: "Accept" }));
    assert.match(testing.screen.getByRole("dialog").textContent ?? "", /Quote 00000000-0000-4000-8000-000000000001 for ₦2,500\.00 will change from Quoted to Accepted on order AUR-ABC123/);
    testing.fireEvent.click(testing.screen.getByRole("button", { name: "Confirm" }));
    await testing.waitFor(() => assert.equal(currentQuote.status, "accepted"));
    await testing.screen.findByText("The owner record was updated.");
    assert.equal(parentRefreshes, 1, "accepting a quote refreshes the parent order summary");

    testing.fireEvent.change(testing.screen.getByLabelText("Record status"), { target: { value: "paid" } });
    testing.fireEvent.change(testing.screen.getByLabelText("Notes (optional)", { selector: "input" }), { target: { value: "Cash received" } });
    testing.fireEvent.click(testing.screen.getByRole("button", { name: "Record delivery status" }));
    assert.match(testing.screen.getByRole("dialog").textContent ?? "", /Current quote 00000000-0000-4000-8000-000000000001 for ₦2,500\.00 will receive a manual Paid observation/);
    const confirm = testing.screen.getByRole("button", { name: "Record status" });
    testing.fireEvent.click(confirm);
    testing.fireEvent.click(confirm);
    await testing.waitFor(() => assert.equal(latestPaymentStatus, "paid"));
    await testing.waitFor(() => assert.equal(parentRefreshes, 2, "recording delivery payment refreshes the parent order summary"));
    assert.equal(writes.filter((entry) => entry.method === "POST").length, 1);
    assert.equal(writes.find((entry) => entry.method === "POST")?.body?.quoteId, quoteId);
    assert.equal(writes.some((entry) => entry.url.includes("payment-attempt") || entry.url.endsWith("/payment")), false);
  } finally { globalThis.fetch = originalFetch; restoreCookie(); }
});

test("stale quote payment conflict reloads current records without retry or false success", async () => {
  const originalFetch = globalThis.fetch;
  const restoreCookie = provideCsrfCookie();
  const replacement = { ...quote, id: "00000000-0000-4000-8000-000000000002" };
  const reads = new Map<string, number>();
  let writes = 0;
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    const method = (init.method ?? "GET").toUpperCase();
    if (method === "POST") {
      writes += 1;
      return new Response(JSON.stringify({ error: { code: "DELIVERY_PAYMENT_QUOTE_NOT_CURRENT" } }), { status: 409 });
    }
    reads.set(url, (reads.get(url) ?? 0) + 1);
    if (url.endsWith("/fulfilment")) return response({ ...initialFulfilment, latestDeliveryQuote: replacement });
    if (url.endsWith("/delivery-quotes")) return response([(reads.get(url) ?? 0) === 1 ? quote : replacement]);
    if (url.endsWith("/fulfilment/history")) return response([]);
    throw new Error(`Unexpected request ${method} ${url}`);
  };
  try {
    testing.render(<FulfilmentPanel order={order()} />);
    await testing.screen.findByText("Latest recorded status: Unpaid");
    testing.fireEvent.click(testing.screen.getByRole("button", { name: "Record delivery status" }));
    assert.match(testing.screen.getByRole("dialog").textContent ?? "", /Current quote 00000000-0000-4000-8000-000000000001/);
    testing.fireEvent.click(testing.screen.getByRole("button", { name: "Record status" }));

    await testing.screen.findByText(/This quote is no longer current/i);
    assert.equal(reads.get(`/api/admin/orders/${reference}/fulfilment`), 2);
    assert.equal(reads.get(`/api/admin/orders/${reference}/delivery-quotes`), 2);
    assert.equal(reads.get(`/api/admin/orders/${reference}/fulfilment/history`), 2);
    assert.equal(testing.screen.queryByRole("dialog"), null, "the confirmation for the stale quote is invalidated");
    assert.equal(testing.screen.queryByText("The owner record was updated."), null, "a rejected write never shows success");
    assert.equal(writes, 1, "the stale submission is not automatically retried against the replacement quote");
    assert.ok(testing.screen.getByText(/Latest recorded status: Unpaid/), "the panel shows the replacement quote's current payment state");
  } finally { globalThis.fetch = originalFetch; restoreCookie(); }
});

test("unlinked delivery payment is available only before quote history exists", async () => {
  const originalFetch = globalThis.fetch;
  const restoreCookie = provideCsrfCookie();
  let latestPayment: Record<string, unknown> | null = null;
  const writes: Array<Record<string, unknown>> = [];
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    if ((init.method ?? "GET") === "POST") {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      writes.push(body);
      latestPayment = { id: "payment-unlinked", status: body.status, quoteId: null, recordedAt: "2026-11-19T10:03:00.000Z" };
      return response(latestPayment);
    }
    if (url.endsWith("/fulfilment")) return response({ ...initialFulfilment, latestDeliveryPayment: latestPayment });
    if (url.endsWith("/delivery-quotes")) return response([]);
    if (url.endsWith("/fulfilment/history")) return response([]);
    throw new Error(`Unexpected request ${url}`);
  };
  try {
    testing.render(<FulfilmentPanel order={order()} />);
    await testing.screen.findByLabelText("Record status");
    testing.fireEvent.change(testing.screen.getByLabelText("Record status"), { target: { value: "paid" } });
    testing.fireEvent.click(testing.screen.getByRole("button", { name: "Record delivery status" }));
    assert.match(testing.screen.getByRole("dialog").textContent ?? "", /unlinked pre-quote delivery payment record/);
    testing.fireEvent.click(testing.screen.getByRole("button", { name: "Record status" }));
    await testing.waitFor(() => assert.equal(writes.length, 1));
    assert.equal(writes[0]?.quoteId, null);
    await testing.screen.findByText("Latest recorded status: Paid");
  } finally { globalThis.fetch = originalFetch; restoreCookie(); }
});

test("successful fulfilment mutation refreshes the parent order status badges", async () => {
  const originalFetch = globalThis.fetch;
  const restoreCookie = provideCsrfCookie();
  let status: OrderRecord["fulfilmentStatus"] = "unfulfilled";
  let detailReads = 0;
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    const method = (init.method ?? "GET").toUpperCase();
    if (url.endsWith(`/api/admin/orders/${reference}`)) {
      detailReads += 1;
      return response(order({ fulfilmentStatus: status }));
    }
    if (method === "PATCH") { status = "processing"; return response({ ...initialFulfilment, fulfilmentStatus: status }); }
    if (url.endsWith("/fulfilment")) return response({ ...initialFulfilment, fulfilmentStatus: status });
    if (url.endsWith("/delivery-quotes")) return response([]);
    if (url.endsWith("/fulfilment/history")) return response([]);
    throw new Error(`Unexpected request ${method} ${url}`);
  };
  try {
    testing.render(<OrderDetailPage reference={reference} Shell={BareShell} />);
    await testing.screen.findByRole("button", { name: "Mark processing" });
    testing.fireEvent.click(testing.screen.getByRole("button", { name: "Mark processing" }));
    testing.fireEvent.click(testing.screen.getByRole("button", { name: "Confirm" }));
    await testing.waitFor(() => assert.match(testing.screen.getByRole("region", { name: "Order states" }).textContent ?? "", /FulfilmentProcessing/));
    assert.ok(detailReads >= 2, "the order detail adapter is re-read after the fulfilment write");
  } finally { globalThis.fetch = originalFetch; restoreCookie(); }
});

test("status-aware WhatsApp contact is hidden when a successful fulfilment write cannot refresh the order summary", async () => {
  const originalFetch = globalThis.fetch;
  const restoreCookie = provideCsrfCookie();
  let status: OrderRecord["fulfilmentStatus"] = "unfulfilled";
  let detailReads = 0;
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    const method = (init.method ?? "GET").toUpperCase();
    if (url.endsWith(`/api/admin/orders/${reference}`)) {
      detailReads += 1;
      if (detailReads > 1) return new Response("{}", { status: 500 });
      return response(order({ customer: { name: "Ada", email: "ada@example.test", phone: "+2348012345000", whatsapp: "+2348012345000" } }));
    }
    if (method === "PATCH") { status = "processing"; return response({ ...initialFulfilment, fulfilmentStatus: status }); }
    if (url.endsWith("/fulfilment")) return response({ ...initialFulfilment, fulfilmentStatus: status });
    if (url.endsWith("/delivery-quotes")) return response([]);
    if (url.endsWith("/fulfilment/history")) return response([]);
    throw new Error(`Unexpected request ${method} ${url}`);
  };
  try {
    testing.render(<OrderDetailPage reference={reference} Shell={BareShell} />);
    await testing.screen.findByRole("link", { name: "Contact via WhatsApp" });
    testing.fireEvent.click(await testing.screen.findByRole("button", { name: "Mark processing" }));
    testing.fireEvent.click(testing.screen.getByRole("button", { name: "Confirm" }));
    await testing.waitFor(() => assert.equal(testing.screen.getAllByText(/order summary could not be refreshed/i).length, 2));
    assert.equal(testing.screen.queryByRole("link", { name: "Contact via WhatsApp" }), null,
      "stale payment and fulfilment badges cannot select a status-aware WhatsApp message");
  } finally { globalThis.fetch = originalFetch; restoreCookie(); }
});

test("refund-blocked outbound transition reloads authoritative state and leaves the valid return transition available", async () => {
  const originalFetch = globalThis.fetch;
  const restoreCookie = provideCsrfCookie();
  let state = { ...initialFulfilment, fulfilmentStatus: "unfulfilled" as OrderRecord["fulfilmentStatus"] };
  let reads = 0;
  let writes = 0;
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    if (init.method === "PATCH") {
      writes += 1;
      const body = JSON.parse(String(init.body)) as { status?: string };
      if (body.status === "returned") { state = { ...state, fulfilmentStatus: "returned", version: "2026-11-19T10:03:00.000Z" }; return response(state); }
      return new Response(JSON.stringify({ error: { code: "ORDER_REFUND_BLOCKS_FULFILMENT" } }), { status: 409 });
    }
    if (url.endsWith("/fulfilment")) { reads += 1; return response(state); }
    if (url.endsWith("/delivery-quotes")) return response([]);
    if (url.endsWith("/fulfilment/history")) return response([]);
    throw new Error(`Unexpected request ${url}`);
  };
  try {
    testing.render(<FulfilmentPanel order={order()} />);
    await testing.screen.findByRole("button", { name: "Mark processing" });
    testing.fireEvent.click(testing.screen.getByRole("button", { name: "Mark processing" }));
    testing.fireEvent.click(testing.screen.getByRole("button", { name: "Confirm" }));
    await testing.screen.findByText(/active product refund prevents this fulfilment step/i);
    assert.equal(reads, 2, "the API's conflict causes a refresh of authoritative fulfilment state");
    assert.equal(writes, 1);

    state = { ...state, fulfilmentStatus: "delivered", version: "2026-11-19T10:02:00.000Z" };
    testing.fireEvent.click(testing.screen.getByRole("button", { name: "Refresh" }));
    await testing.screen.findByRole("button", { name: "Mark returned" });
    testing.fireEvent.click(testing.screen.getByRole("button", { name: "Mark returned" }));
    testing.fireEvent.click(testing.screen.getByRole("button", { name: "Confirm" }));
    await testing.screen.findByText("The owner record was updated.");
    assert.equal(writes, 2, "the valid delivered-to-returned action is still sent to the backend");
  } finally { globalThis.fetch = originalFetch; restoreCookie(); }
});

test("refreshes disable confirmation and invalidate a mutation when the authoritative record changes", async () => {
  const originalFetch = globalThis.fetch;
  const restoreCookie = provideCsrfCookie();
  const refreshed = deferred<Response>();
  let reads = 0;
  let writes = 0;
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    if (init.method && init.method !== "GET") writes += 1;
    if (url.endsWith("/fulfilment")) {
      reads += 1;
      if (reads === 1) return response(initialFulfilment);
      return refreshed.promise;
    }
    if (url.endsWith("/delivery-quotes")) return response([]);
    if (url.endsWith("/fulfilment/history")) return response([]);
    throw new Error(`Unexpected request ${url}`);
  };
  try {
    testing.render(<FulfilmentPanel order={order()} />);
    await testing.screen.findByRole("button", { name: "Mark processing" });
    testing.fireEvent.click(testing.screen.getByRole("button", { name: "Mark processing" }));
    testing.fireEvent.click(testing.screen.getByRole("button", { name: "Refresh" }));
    const confirm = testing.screen.getByRole("button", { name: "Working…" }) as HTMLButtonElement;
    assert.equal(confirm.disabled, true, "confirmation is disabled during the serialized refresh");
    refreshed.resolve(response({ ...initialFulfilment, fulfilmentStatus: "processing", version: "2026-11-19T10:01:00.000Z" }));
    await testing.screen.findByText(/records changed/i);
    assert.equal(testing.screen.queryByRole("dialog"), null, "changed records close the stale confirmation");
    assert.equal(writes, 0, "a stale confirmation cannot write");
  } finally { globalThis.fetch = originalFetch; restoreCookie(); }
});

test("a refresh cannot overlap an in-flight mutation", async () => {
  const originalFetch = globalThis.fetch;
  const restoreCookie = provideCsrfCookie();
  const save = deferred<Response>();
  let fulfilmentReads = 0;
  let writes = 0;
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    if (init.method === "PATCH") { writes += 1; return save.promise; }
    if (url.endsWith("/fulfilment")) { fulfilmentReads += 1; return response(initialFulfilment); }
    if (url.endsWith("/delivery-quotes")) return response([]);
    if (url.endsWith("/fulfilment/history")) return response([]);
    throw new Error(`Unexpected request ${url}`);
  };
  try {
    testing.render(<FulfilmentPanel order={order()} />);
    await testing.screen.findByRole("button", { name: "Mark processing" });
    testing.fireEvent.click(testing.screen.getByRole("button", { name: "Mark processing" }));
    testing.fireEvent.click(testing.screen.getByRole("button", { name: "Confirm" }));
    await testing.screen.findByRole("button", { name: "Working…" });
    const refresh = testing.screen.getByRole("button", { name: "Refresh" }) as HTMLButtonElement;
    assert.equal(refresh.disabled, true);
    testing.fireEvent.click(refresh);
    assert.equal(fulfilmentReads, 1, "no refresh starts while the mutation owns the operation lock");
    save.resolve(response({ ...initialFulfilment, fulfilmentStatus: "processing", version: "2026-11-19T10:01:00.000Z" }));
    await testing.screen.findByText("The owner record was updated.");
    assert.equal(writes, 1);
    assert.equal(fulfilmentReads, 2, "the serialized post-write refresh runs after the mutation");
  } finally { globalThis.fetch = originalFetch; restoreCookie(); }
});

test("a replacement quote starts its own payment history after refresh", async () => {
  const originalFetch = globalThis.fetch;
  const restoreCookie = provideCsrfCookie();
  const accepted = { ...quote, status: "accepted" as const };
  const replacement = { ...quote, id: "00000000-0000-4000-8000-000000000002", status: "quoted" as const };
  let refresh = false;
  const writes: Array<Record<string, unknown>> = [];
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    const method = (init.method ?? "GET").toUpperCase();
    if (method === "POST") { writes.push(JSON.parse(String(init.body)) as Record<string, unknown>); return response({ id: "payment-1" }); }
    if (url.endsWith("/fulfilment")) return response({ ...initialFulfilment, latestDeliveryPayment: null });
    if (url.endsWith("/delivery-quotes")) return response(refresh ? [replacement, { ...accepted, status: "superseded" }] : [accepted]);
    if (url.endsWith("/fulfilment/history")) return response([]);
    throw new Error(`Unexpected request ${method} ${url}`);
  };
  try {
    testing.render(<FulfilmentPanel order={order()} />);
    await testing.screen.findByLabelText("Record status");
    testing.fireEvent.change(testing.screen.getByLabelText("Record status"), { target: { value: "paid" } });
    refresh = true;
    testing.fireEvent.click(testing.screen.getByRole("button", { name: "Refresh" }));
    await testing.screen.findByText("Latest recorded status: Unpaid");
    assert.deepEqual(Array.from((testing.screen.getByLabelText("Record status") as HTMLSelectElement).options).map((option) => option.value), ["unpaid", "waived"], "a quoted replacement cannot be recorded paid before acceptance");
    testing.fireEvent.change(testing.screen.getByLabelText("Record status"), { target: { value: "unpaid" } });
    testing.fireEvent.click(testing.screen.getByRole("button", { name: "Record delivery status" }));
    testing.fireEvent.click(testing.screen.getByRole("button", { name: "Record status" }));
    await testing.waitFor(() => assert.equal(writes.length, 1));
    assert.equal(writes[0]?.quoteId, replacement.id, "the replacement quote ID scopes the event");
  } finally { globalThis.fetch = originalFetch; restoreCookie(); }
});

test("replacement quotes do not inherit a delivery payment recorded against a superseded quote", async () => {
  const originalFetch = globalThis.fetch;
  const restoreCookie = provideCsrfCookie();
  const replacement = { ...quote, id: "00000000-0000-4000-8000-000000000002", amountKobo: "350000", status: "quoted" as const };
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.endsWith("/fulfilment")) return response({ ...initialFulfilment, latestDeliveryQuote: quote, latestDeliveryPayment: { id: "payment-old", status: "paid", quoteId, recordedAt: "2026-11-19T10:01:00.000Z" } });
    if (url.endsWith("/delivery-quotes")) return response([replacement, { ...quote, status: "superseded" }]);
    if (url.endsWith("/fulfilment/history")) return response([]);
    throw new Error(`Unexpected request ${url}`);
  };
  try {
    testing.render(<FulfilmentPanel order={order()} />);
    await testing.screen.findByText("Latest recorded status: Unpaid");
    assert.ok(testing.screen.getByText(/previous payment record is outside the current quote/i));
    assert.ok(testing.screen.getByRole("button", { name: "Record delivery status" }));
  } finally { globalThis.fetch = originalFetch; restoreCookie(); }
});
