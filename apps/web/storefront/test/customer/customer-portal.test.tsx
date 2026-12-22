import assert from "node:assert/strict";
import test from "node:test";
import { setupDom, settle, testing } from "../support/dom-setup";
import { customerReceiptHtml } from "../../src/lib/customer-receipt";
import { customerDeliveryEstimateLabel, customerRefundStatusLabel, customerRequest, customerStatusLabel, formatCustomerDate, formatNgnKobo, isCustomerOrderReference, orderSupportLinks, safeCustomerDestination, type CustomerOrder } from "../../src/lib/customer-portal";
import { createMockApi, MOCK_GUEST_TOKEN } from "../support/mock-api/api";

setupDom("https://localhost:3000/orders");

const order: CustomerOrder = {
  reference: "AUR-123", createdAt: "2026-12-18T23:30:00.000Z", orderStatus: "paid", fulfilmentStatus: "processing",
  productTotal: { amountKobo: "123456", currency: "NGN" }, productPayment: { status: "paid" },
  deliveryEstimate: "Lagos: 4–5 working days",
  items: [{ name: "<img src=x onerror=alert(1)>", sku: "A&1", size: "M", color: "Navy", quantity: 2, unitPrice: { amountKobo: "61728", currency: "NGN" }, lineTotal: { amountKobo: "123456", currency: "NGN" } }],
};
const orderSummary = {
  reference: order.reference, createdAt: order.createdAt, orderStatus: order.orderStatus, fulfilmentStatus: order.fulfilmentStatus,
  itemCount: 1, productTotal: order.productTotal, productPayment: order.productPayment,
  productSummary: [{ name: "Snapshot blouse", quantity: 2 }], deliveryEstimate: order.deliveryEstimate,
};

test("customer order helpers preserve money precision, Lagos dates and safe destinations", () => {
  assert.equal(formatNgnKobo("123456"), "₦1,234.56");
  assert.equal(formatNgnKobo("900719925474099199"), "₦9,007,199,254,740,991.99");
  assert.equal(formatNgnKobo("1.5"), "Amount unavailable");
  assert.equal(formatCustomerDate("2026-12-18T23:30:00.000Z"), "19 Dec 2026");
  assert.equal(customerStatusLabel("disputed"), "Under review");
  assert.equal(customerDeliveryEstimateLabel("paid", "Lagos: 4–5 working days"), "Lagos: 4–5 working days");
  assert.equal(customerDeliveryEstimateLabel("pending", "Lagos: 4–5 working days"), "An estimate is available after product payment is confirmed.");
  assert.equal(customerDeliveryEstimateLabel("paid", null), "Delivery timing will be confirmed by support.");
  assert.equal(isCustomerOrderReference("AUR-123"), true);
  for (const malformed of ["", "AUR/123", "AUR%2F123", "AUR-123?", "x".repeat(41)]) assert.equal(isCustomerOrderReference(malformed), false, malformed);
  assert.equal(safeCustomerDestination("/orders/AUR-123"), "/orders/AUR-123");
  assert.equal(safeCustomerDestination("/receipt/AUR-123"), "/receipt/AUR-123");
  for (const unsafe of ["https://evil.example", "//evil.example", "/\\evil", "/orders/%2f%2fevil", "/orders/AUR-1?x=1", "/admin", "javascript:alert(1)"]) {
    assert.equal(safeCustomerDestination(unsafe), "/orders", unsafe);
  }
});

test("order-specific support links include only the public reference and omit missing or invalid contacts", () => {
  const links = orderSupportLinks("AUR-123", "help@example.test", "https://api.whatsapp.com/send?phone=2348012345678");
  assert.equal(links.supportPage, "/support?order=AUR-123");
  assert.equal(links.email, "mailto:help%40example.test?subject=Help%20with%20Auray%20order%20AUR-123");
  assert.equal(links.whatsapp, `https://wa.me/2348012345678?text=${encodeURIComponent("Hello, I need help with Auray order AUR-123.")}`);
  assert.doesNotMatch(JSON.stringify(links), /token|secret|session/i);
  assert.deepEqual(orderSupportLinks("AUR-123", null, "not-a-url"), {
    email: null, whatsapp: null, supportPage: "/support?order=AUR-123",
  });
  assert.equal(orderSupportLinks("AUR-123", "help#desk@example.test", null).email, "mailto:help%23desk%40example.test?subject=Help%20with%20Auray%20order%20AUR-123");
});

test("refund status labels distinguish no refund, pending, failed, partial and full refunds", () => {
  assert.equal(customerRefundStatusLabel("not_refunded"), "No refund issued");
  assert.equal(customerRefundStatusLabel("pending"), "Refund pending");
  assert.equal(customerRefundStatusLabel("confirming"), "Confirming refund status");
  assert.equal(customerRefundStatusLabel("not_completed"), "Refund not completed");
  assert.equal(customerRefundStatusLabel("partially_refunded"), "Partially refunded");
  assert.equal(customerRefundStatusLabel("refunded"), "Refund sent by the payment provider");
});

test("downloadable order receipt uses exact totals and escapes snapshots without credentials", () => {
  const html = customerReceiptHtml(order);
  assert.match(html, /₦1,234\.56/);
  assert.match(html, /Lagos: 4–5 working days/);
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.doesNotMatch(html, /<img src=x/);
  assert.doesNotMatch(html, /guestAccessToken|sessionBearer|providerReference/i);
  assert.match(html, /Delivery arrangements and payment are handled separately outside this website/);
  const pendingHtml = customerReceiptHtml({ ...order, productPayment: { status: "pending" } });
  assert.doesNotMatch(pendingHtml, /Lagos: 4–5 working days/);
  assert.match(pendingHtml, /An estimate is available after product payment is confirmed/);
});

test("passwordless form requests a code, enforces six digits and verifies via fixed BFF routes", async () => {
  const requests: Array<{ url: string; init?: RequestInit }> = [];
  globalThis.fetch = async (input, init) => {
    const url = String(input); requests.push({ url, init });
    if (url === "/api/customer/auth/challenges") return Response.json({ accepted: true, challengeId: "41da06c4-b89b-4088-841e-9fb168dca988", retryAfterSeconds: 60 }, { status: 202 });
    if (url === "/api/customer/auth/verify") { document.cookie = `__Host-customer-csrf=${"c".repeat(43)}; Path=/; Secure; SameSite=Lax`; return Response.json({ authenticated: true, expiresAt: "2026-12-20T00:00:00.000Z", sessionBinding: "b".repeat(43) }); }
    return Response.json({}, { status: 404 });
  };
  const { CustomerAuthFlow } = await import("../../src/components/customer/customer-auth-flow");
  let verification: unknown;
  testing.render(<CustomerAuthFlow onAuthenticated={(result) => { verification = result; }} />);
  testing.fireEvent.change(testing.screen.getByLabelText(/^Email address/), { target: { value: "buyer@example.test" } });
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Send a sign-in code" }));
  await settle();
  assert.ok(testing.screen.getByLabelText(/^Six-digit verification code/));
  assert.equal((testing.screen.getByRole("button", { name: "Resend in 60s" }) as HTMLButtonElement).disabled, true);
  const code = testing.screen.getByLabelText(/^Six-digit verification code/) as HTMLInputElement;
  assert.equal(code.pattern, "[0-9]{6}");
  assert.ok(document.activeElement === code, "focus moves to code entry after the challenge is accepted");
  testing.fireEvent.change(code, { target: { value: "012345" } });
  testing.fireEvent.submit(code.closest("form")!);
  await settle();
  assert.deepEqual(verification, { authenticated: true, expiresAt: "2026-12-20T00:00:00.000Z", sessionBinding: "b".repeat(43) });
  assert.equal("email" in (verification as Record<string, unknown>), false, "verification success does not pretend to be a session response");
  assert.deepEqual(requests.map((request) => request.url), ["/api/customer/auth/challenges", "/api/customer/auth/verify"]);
  assert.equal(JSON.parse(String(requests[0].init?.body)).email, "buyer@example.test");
  assert.deepEqual(JSON.parse(String(requests[1].init?.body)), { challengeId: "41da06c4-b89b-4088-841e-9fb168dca988", code: "012345" });
  assert.equal(new Headers(requests[1].init?.headers).get("authorization"), null);
});

test("invalid or expired one-time codes receive a generic retry message", async () => {
  globalThis.fetch = async (input) => String(input) === "/api/customer/auth/challenges"
    ? Response.json({ accepted: true, challengeId: "41da06c4-b89b-4088-841e-9fb168dca988", retryAfterSeconds: 60 }, { status: 202 })
    : Response.json({ error: { code: "CUSTOMER_AUTH_INVALID", message: "private detail" } }, { status: 401 });
  const { CustomerAuthFlow } = await import("../../src/components/customer/customer-auth-flow");
  testing.render(<CustomerAuthFlow />);
  testing.fireEvent.change(testing.screen.getByLabelText(/^Email address/), { target: { value: "buyer@example.test" } });
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Send a sign-in code" }));
  await settle();
  const code = testing.screen.getByLabelText(/^Six-digit verification code/) as HTMLInputElement;
  testing.fireEvent.change(code, { target: { value: "123456" } });
  testing.fireEvent.submit(code.closest("form")!);
  await settle();
  assert.match(testing.screen.getByRole("alert").textContent ?? "", /invalid or has expired/);
  assert.doesNotMatch(testing.screen.getByRole("alert").textContent ?? "", /private detail/);
});

test("an authenticated callback can be retried without submitting the consumed code again", async () => {
  let verifies = 0;
  let callbacks = 0;
  globalThis.fetch = async (input) => String(input) === "/api/customer/auth/challenges"
    ? Response.json({ accepted: true, challengeId: "41da06c4-b89b-4088-841e-9fb168dca988", retryAfterSeconds: 60 }, { status: 202 })
    : (verifies++, Response.json({ authenticated: true, expiresAt: "2026-12-20T00:00:00.000Z", sessionBinding: "b".repeat(43) }));
  const { CustomerAuthFlow } = await import("../../src/components/customer/customer-auth-flow");
  testing.render(<CustomerAuthFlow onAuthenticated={async () => { if (++callbacks === 1) throw new Error("Orders are temporarily unavailable."); }} />);
  testing.fireEvent.change(testing.screen.getByLabelText(/^Email address/), { target: { value: "buyer@example.test" } });
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Send a sign-in code" }));
  await settle();
  const code = testing.screen.getByLabelText(/^Six-digit verification code/) as HTMLInputElement;
  testing.fireEvent.change(code, { target: { value: "123456" } });
  testing.fireEvent.submit(code.closest("form")!);
  await settle();
  assert.ok(testing.screen.getAllByRole("alert").some((alert) => /email is verified/.test(alert.textContent ?? "")));
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Continue" }));
  await settle();
  assert.equal(verifies, 1);
  assert.equal(callbacks, 2);
});

test("unreadable successful JSON is a recoverable failure while scoped 204 responses remain valid", async () => {
  globalThis.fetch = async () => new Response("not-json", { status: 200 });
  await assert.rejects(customerRequest("/api/customer/orders"), /response could not be read/);
  globalThis.fetch = async () => new Response(null, { status: 204 });
  assert.equal((await customerRequest("/api/customer/auth/session", { method: "DELETE" })).ok, true);
  assert.equal((await customerRequest("/api/receipt/AUR-123/claim", { method: "POST" })).ok, true);
  await assert.rejects(customerRequest("/api/customer/orders"), /response could not be read/);
});

test("paid guest receipt can be optionally claimed after email verification without exposing its proof", async () => {
  const guestApi = createMockApi({ resolveImage: (key) => `/test-media/${key}.webp` });
  const guestOrder = await guestApi.getGuestOrder("AUR-MOCK-PAID", MOCK_GUEST_TOKEN);
  const requests: Array<{ url: string; init?: RequestInit }> = [];
  const binding = "b".repeat(43);
  let claimAttempts = 0;
  document.cookie = `__Host-customer-csrf=${"c".repeat(43)}; Path=/; Secure; SameSite=Lax`;
  globalThis.fetch = async (input, init) => {
    const url = String(input); requests.push({ url, init });
    if (url === "/api/receipt/AUR-MOCK-PAID") return Response.json({ status: "ok", order: guestOrder });
    if (url === "/api/customer/auth/session" && init?.method !== "DELETE") {
      if (new Headers(init?.headers).get("x-customer-session-binding") === binding) return Response.json({ authenticated: true, email: "buyer@example.test", expiresAt: "2026-12-20T00:00:00.000Z", sessionBinding: binding });
      return Response.json({ error: { code: "CUSTOMER_AUTH_REQUIRED" } }, { status: 401 });
    }
    if (url === "/api/customer/auth/challenges") return Response.json({ accepted: true, challengeId: "41da06c4-b89b-4088-841e-9fb168dca988", retryAfterSeconds: 60 }, { status: 202 });
    if (url === "/api/customer/auth/verify") { return Response.json({ authenticated: true, expiresAt: "2026-12-20T00:00:00.000Z", sessionBinding: binding }); }
    if (url === "/api/receipt/AUR-MOCK-PAID/claim") return ++claimAttempts === 1
      ? Response.json({ error: { code: "CUSTOMER_AUTH_UNAVAILABLE" } }, { status: 503 })
      : new Response(null, { status: 204 });
    return Response.json({}, { status: 404 });
  };
  document.cookie = `__Host-customer-csrf=${"c".repeat(43)}; Path=/; Secure; SameSite=Lax`;
  window.history.replaceState(null, "", `/receipt/AUR-MOCK-PAID#t=${MOCK_GUEST_TOKEN}`);
  const { ReceiptView } = await import("../../src/components/receipt/receipt-view");
  testing.render(<ReceiptView reference="AUR-MOCK-PAID" store={null} customerPortalEnabled />);
  await settle();
  assert.equal(window.location.hash, "", "legacy fragment proof is removed from the address bar");
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Verify email and link order" }));
  await settle();
  testing.fireEvent.change(testing.screen.getByLabelText(/^Email address/), { target: { value: "buyer@example.test" } });
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Send a sign-in code" }));
  await settle();
  const code = testing.screen.getByLabelText(/^Six-digit verification code/) as HTMLInputElement;
  testing.fireEvent.change(code, { target: { value: "123456" } });
  testing.fireEvent.submit(code.closest("form")!);
  await settle();
  assert.ok(testing.screen.getAllByRole("alert").some((alert) => /email is verified/.test(alert.textContent ?? "")));
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Continue" }));
  await settle();
  assert.match(testing.screen.getByRole("status").textContent ?? "", /now available in My Orders/);
  const receiptRead = requests.find((request) => request.url === "/api/receipt/AUR-MOCK-PAID")!;
  assert.equal(new Headers(receiptRead.init?.headers).get("authorization"), `Bearer ${MOCK_GUEST_TOKEN}`);
  const claim = requests.find((request) => request.url === "/api/receipt/AUR-MOCK-PAID/claim")!;
  assert.equal(new Headers(claim.init?.headers).get("authorization"), `Bearer ${MOCK_GUEST_TOKEN}`);
  assert.equal(claim.init?.body, undefined, "receipt proof is forwarded in the authorization header only");
  assert.equal(claim.url.includes(MOCK_GUEST_TOKEN), false);
  assert.equal(claim.init?.method, "POST");
  assert.equal(claimAttempts, 2, "the recoverable claim failure retries without asking for a second OTP");
});

test("order history reads one bounded page and requests the next opaque cursor on demand", async () => {
  const binding = "b".repeat(43);
  document.cookie = `__Host-customer-csrf=${"c".repeat(43)}; Path=/; Secure; SameSite=Lax`;
  const urls: string[] = [];
  globalThis.fetch = async (input) => {
    const url = String(input); urls.push(url);
    if (url === "/api/customer/auth/session") return Response.json({ authenticated: true, email: "buyer@example.test", expiresAt: "2026-12-20T00:00:00.000Z", sessionBinding: binding });
    if (url === "/api/customer/orders?limit=20") return Response.json({ items: [orderSummary], nextCursor: "opaque.cursor" });
    if (url === "/api/customer/orders?limit=20&cursor=opaque.cursor") return Response.json({ items: [{ ...orderSummary, reference: "AUR-456", itemCount: 2 }], nextCursor: null });
    return Response.json({}, { status: 404 });
  };
  const { CustomerOrderHistory } = await import("../../src/components/customer/customer-order-history");
  testing.render(<CustomerOrderHistory />);
  await settle();
  assert.ok(testing.screen.getByRole("heading", { name: "Order AUR-123" }));
  assert.ok(testing.screen.getByText(/Snapshot blouse × 2/));
  assert.ok(testing.screen.getByText(/Delivery estimate · Lagos: 4–5 working days/));
  assert.ok(testing.screen.getByRole("button", { name: "Load more orders" }));
  assert.deepEqual(urls, ["/api/customer/auth/session", "/api/customer/orders?limit=20"]);
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Load more orders" }));
  await settle();
  assert.ok(testing.screen.getByRole("heading", { name: "Order AUR-456" }));
  assert.equal(urls[2], "/api/customer/orders?limit=20&cursor=opaque.cursor");
});

test("first-page network failures recover through the visible retry action", async () => {
  const binding = "b".repeat(43);
  document.cookie = `__Host-customer-csrf=${"c".repeat(43)}; Path=/; Secure; SameSite=Lax`;
  let listAttempts = 0;
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url === "/api/customer/auth/session") return Response.json({ authenticated: true, email: "buyer@example.test", expiresAt: "2026-12-20T00:00:00.000Z", sessionBinding: binding });
    if (url === "/api/customer/orders?limit=20" && ++listAttempts === 1) throw new Error("offline");
    if (url === "/api/customer/orders?limit=20") return Response.json({ items: [orderSummary], nextCursor: null });
    return Response.json({}, { status: 404 });
  };
  const { CustomerOrderHistory } = await import("../../src/components/customer/customer-order-history");
  testing.render(<CustomerOrderHistory />);
  await settle();
  assert.ok(testing.screen.getByRole("alert").textContent?.includes("couldn't load your orders"));
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Try again" }));
  await settle();
  assert.ok(testing.screen.getByRole("heading", { name: "Order AUR-123" }));
  assert.equal(listAttempts, 2);
});

test("background refresh preserves an OTP challenge and takes ownership from stale pagination", async () => {
  const binding = "b".repeat(43);
  document.cookie = `__Host-customer-csrf=${"c".repeat(43)}; Path=/; Secure; SameSite=Lax`;
  let signedIn = false;
  let releaseNextPage!: (response: Response) => void;
  let nextCalls = 0;
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url === "/api/customer/auth/session") return signedIn
      ? Response.json({ authenticated: true, email: "buyer@example.test", expiresAt: "2026-12-20T00:00:00.000Z", sessionBinding: binding })
      : Response.json({ authenticated: false }, { status: 401 });
    if (url === "/api/customer/auth/challenges") return Response.json({ accepted: true, challengeId: "41da06c4-b89b-4088-841e-9fb168dca988", retryAfterSeconds: 60 }, { status: 202 });
    if (url === "/api/customer/auth/verify") { document.cookie = `__Host-customer-csrf=${"c".repeat(43)}; Path=/; Secure; SameSite=Lax`; return Response.json({ authenticated: true, expiresAt: "2026-12-20T00:00:00.000Z", sessionBinding: binding }); }
    if (url === "/api/customer/orders?limit=20") return Response.json({ items: [orderSummary], nextCursor: "opaque.cursor" });
    if (url === "/api/customer/orders?limit=20&cursor=opaque.cursor") {
      nextCalls++;
      if (nextCalls === 1) return new Promise<Response>((resolve) => { releaseNextPage = resolve; });
      return Response.json({ items: [], nextCursor: null });
    }
    return Response.json({}, { status: 404 });
  };
  const { CustomerOrderHistory } = await import("../../src/components/customer/customer-order-history");
  testing.render(<CustomerOrderHistory />);
  await settle();
  const email = testing.screen.getByRole("textbox", { name: "Email address" });
  testing.fireEvent.change(email, { target: { value: "buyer@example.test" } });
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Send a sign-in code" }));
  await settle();
  window.dispatchEvent(new Event("focus"));
  await settle();
  assert.ok(testing.screen.getByRole("textbox", { name: "Six-digit verification code" }), "background checks leave the challenge mounted");

  signedIn = true;
  testing.fireEvent.change(testing.screen.getByRole("textbox", { name: "Six-digit verification code" }), { target: { value: "123456" } });
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Verify email" }));
  await settle();
  assert.ok(testing.screen.getByRole("button", { name: "Load more orders" }));
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Load more orders" }));
  await settle();
  window.dispatchEvent(new Event("focus"));
  await settle();
  releaseNextPage(Response.json({}, { status: 503 }));
  await settle();
  assert.equal(testing.screen.queryByText(/couldn't load the next page/), null, "a superseded page failure cannot overwrite the refreshed view");
  assert.ok(testing.screen.getByRole("button", { name: "Load more orders" }), "refresh releases pagination loading ownership");
});

test("a replaced browser session discards stale orders and reloads under the replacement identity", async () => {
  const bindingA = "a".repeat(43), bindingB = "b".repeat(43);
  const csrfA = "c".repeat(43), csrfB = "d".repeat(43);
  document.cookie = `__Host-customer-csrf=${csrfA}; Path=/; Secure; SameSite=Lax`;
  let releaseFirstPage!: (response: Response) => void;
  let listCalls = 0;
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url === "/api/customer/auth/session") {
      const isA = document.cookie.includes(csrfA);
      return Response.json({ authenticated: true, email: isA ? "a@example.test" : "b@example.test", expiresAt: "2026-12-20T00:00:00.000Z", sessionBinding: isA ? bindingA : bindingB });
    }
    if (url === "/api/customer/orders?limit=20" && ++listCalls === 1) return new Promise<Response>((resolve) => { releaseFirstPage = resolve; });
    return Response.json({ items: [{ ...orderSummary, reference: "AUR-456" }], nextCursor: null });
  };
  const { CustomerOrderHistory } = await import("../../src/components/customer/customer-order-history");
  testing.render(<CustomerOrderHistory />);
  await settle();
  document.cookie = `__Host-customer-csrf=${csrfB}; Path=/; Secure; SameSite=Lax`;
  releaseFirstPage(Response.json({ items: [orderSummary], nextCursor: null }));
  await settle();
  assert.ok(testing.screen.getByText("Signed in as b@example.test"));
  assert.ok(testing.screen.getByRole("heading", { name: "Order AUR-456" }));
  assert.equal(testing.screen.queryByRole("heading", { name: "Order AUR-123" }), null);
});

test("sign out from a stale account view refreshes the replacement session instead of logging it out", async () => {
  const bindingA = "a".repeat(43), bindingB = "b".repeat(43);
  const csrfA = "c".repeat(43), csrfB = "d".repeat(43);
  document.cookie = `__Host-customer-csrf=${csrfA}; Path=/; Secure; SameSite=Lax`;
  let deletes = 0;
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url === "/api/customer/auth/session" && init?.method === "DELETE") { deletes++; return new Response(null, { status: 204 }); }
    if (url === "/api/customer/auth/session") {
      const isA = document.cookie.includes(csrfA);
      return Response.json({ authenticated: true, email: isA ? "a@example.test" : "b@example.test", expiresAt: "2026-12-20T00:00:00.000Z", sessionBinding: isA ? bindingA : bindingB });
    }
    return Response.json({ items: [{ ...orderSummary, reference: "AUR-456" }], nextCursor: null });
  };
  const { CustomerOrderHistory } = await import("../../src/components/customer/customer-order-history");
  testing.render(<CustomerOrderHistory />);
  await settle();
  assert.ok(testing.screen.getByText("Signed in as a@example.test"));
  document.cookie = `__Host-customer-csrf=${csrfB}; Path=/; Secure; SameSite=Lax`;
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Sign out" }));
  await settle();
  assert.equal(deletes, 0);
  assert.ok(testing.screen.getByText("Signed in as b@example.test"));
});

test("successful logout completes when a same-session background refresh races it", async () => {
  const binding = "b".repeat(43);
  const csrf = "c".repeat(43);
  document.cookie = `__Host-customer-csrf=${csrf}; Path=/; Secure; SameSite=Lax`;
  let releaseLogout!: (response: Response) => void;
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url === "/api/customer/auth/session" && init?.method === "DELETE") return new Promise<Response>((resolve) => { releaseLogout = resolve; });
    if (url === "/api/customer/auth/session") return document.cookie.includes(csrf)
      ? Response.json({ authenticated: true, email: "buyer@example.test", expiresAt: "2026-12-20T00:00:00.000Z", sessionBinding: binding })
      : Response.json({ authenticated: false }, { status: 401 });
    return Response.json({ items: [orderSummary], nextCursor: null });
  };
  const { CustomerOrderHistory } = await import("../../src/components/customer/customer-order-history");
  testing.render(<CustomerOrderHistory />);
  await settle();
  testing.fireEvent.click(testing.screen.getByRole("button", { name: "Sign out" }));
  await settle();
  window.dispatchEvent(new Event("focus"));
  await settle();
  releaseLogout(new Response(null, { status: 204 }));
  await settle();
  assert.ok(testing.screen.getByRole("heading", { name: "Sign in to view your orders" }));
  assert.equal(document.cookie.includes(csrf), false);
});
