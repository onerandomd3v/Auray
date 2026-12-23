import assert from "node:assert/strict";
import test from "node:test";
import { ApiError } from "../../src/lib/api/errors";
import { createLiveApi } from "../../src/lib/api/http";
import { createMockApi, MOCK_PAYMENT_PATH, mockVariantId } from "../support/mock-api/api";
import { mockProducts } from "../support/mock-api/catalogue";
import type { StorefrontApi } from "../../src/lib/api/types";
import { fieldForPath, retryKeyAfterSameWhatsappChange, validateDetails, type DetailsDraft } from "../../src/lib/checkout/details";
import { paymentState, pollDelayMs } from "../../src/lib/checkout/payment-state";
import { checkPayment, placeOrder, startPayment, type PlaceOrderInput } from "../../src/lib/checkout/place-order";
import { receiptHref } from "../../src/lib/checkout/receipt-link";
import { decodeSession, encodeSession, establishReceiptCookieIfMissing, receiptCookieName, receiptCookieOptions, sessionCookieOptions, type CheckoutSession } from "../../src/lib/checkout/session";

let seq = 0;
const mock = () => createMockApi({ resolveImage: (key) => `/test-media/${key}.webp`, randomToken: () => `tok${++seq}`.padEnd(64, "x") });
const POLICY_ID = "00000000-0000-4000-8000-0000000000aa";
const slug = "draped-headwrap-set";
const line = { variantId: mockVariantId(mockProducts.findIndex((p) => p.slug === slug), 0), productSlug: slug, quantity: 2 };
const details = (overrides: Record<string, unknown> = {}) => ({
  name: "Ada Obi",
  email: "ada@example.com",
  phone: "0803 123 4567",
  line1: "12 Admiralty Way",
  line2: "",
  city: "Lekki",
  state: "Lagos",
  postalCode: "",
  country: "NG",
  ...overrides,
});
const input = (overrides: Partial<PlaceOrderInput> = {}): PlaceOrderInput => ({
  lines: [line],
  details: details(),
  acceptedPolicyVersionId: POLICY_ID,
  policyAccepted: true,
  idempotencyKey: crypto.randomUUID(),
  ...overrides,
});
const allowAll = () => true;
const mockOnly = (url: string) => url === MOCK_PAYMENT_PATH;

test("guest details are validated, normalised and mapped back from API paths", () => {
  const ok = validateDetails(details({ name: "  Ada   Obi ", email: "ADA@Example.com ", country: "ng" }));
  assert.equal(ok.details?.name, "Ada Obi");
  assert.equal(ok.details?.email, "ADA@example.com");
  assert.equal(ok.details?.deliveryAddress.country, "NG");
  assert.equal(ok.details?.deliveryAddress.line2, null);

  const bad = validateDetails(details({ name: "", email: "not-an-email", phone: "12", line1: "", city: "", state: "", country: "Nigeria" }));
  assert.equal(bad.details, null);
  assert.deepEqual(Object.keys(bad.errors).sort(), ["city", "country", "email", "line1", "name", "phone", "state"]);
  assert.match(validateDetails(details({ name: "x".repeat(241) })).errors.name ?? "", /240 characters/);
  assert.equal(validateDetails(null).details, null);
  assert.equal(validateDetails(details({ state: "", country: "NG" })).errors.state, "Enter your state or region.");
  assert.equal(validateDetails(details({ state: "", country: "AQ" }), { requireState: false }).details?.deliveryAddress.state, "");

  assert.equal(fieldForPath("customer.deliveryAddress.line1"), "line1");
  assert.equal(fieldForPath("customer.email"), "email");
  assert.equal(fieldForPath("policyAccepted"), "policy");
  assert.equal(fieldForPath("items[0].variantId"), null);
});

test("new checkout WhatsApp defaults to phone, supports alternate E.164 contact and bounds order notes", () => {
  const same = validateDetails(details({ whatsapp: "", sameWhatsappAsPhone: true, orderNote: "  Please call first  " }));
  assert.equal(same.details?.whatsapp, "+2348031234567");
  assert.equal(same.details?.orderNote, "Please call first");
  const alternate = validateDetails(details({ sameWhatsappAsPhone: false, whatsapp: "+1 (202) 555-0100" }));
  assert.equal(alternate.details?.whatsapp, "+12025550100");
  assert.match(validateDetails(details({ sameWhatsappAsPhone: false, whatsapp: "bad" })).errors.whatsapp ?? "", /valid phone number/);
  const uk = validateDetails(details({ phoneRegion: "GB", sameWhatsappAsPhone: false, whatsapp: "020 7031 3000" }));
  assert.equal(uk.details?.whatsapp, "+442070313000", "national formats use an explicit phone region, independent of delivery country");
  assert.match(validateDetails(details({ phoneRegion: "GB", sameWhatsappAsPhone: false, whatsapp: "0803 123 4567" })).errors.whatsapp ?? "", /country code/);
  assert.match(validateDetails(details({ phone: "12345", sameWhatsappAsPhone: true })).errors.phone ?? "", /valid phone number/);
  assert.equal(validateDetails(details({ phone: "12345", sameWhatsappAsPhone: true })).errors.whatsapp, undefined, "same-as-phone errors are attached to the visible phone input");
  assert.match(validateDetails(details({ orderNote: "x".repeat(501) })).errors.orderNote ?? "", /500 characters/);
  assert.equal(validateDetails(details({ orderNote: "😀".repeat(500) })).details?.orderNote, "😀".repeat(500), "the note limit counts Unicode code points");
  assert.match(validateDetails(details({ orderNote: "😀".repeat(501) })).errors.orderNote ?? "", /500 characters/);
});

test("a retryable failed checkout reuses its key unchanged, then drops it when WhatsApp changes", () => {
  const draft = { ...details(), sameWhatsappAsPhone: true, whatsapp: "0803 123 4567", phoneRegion: "NG" } as DetailsDraft;
  const retryKey = "retryable-checkout-key";
  assert.equal(retryKeyAfterSameWhatsappChange(retryKey, draft, false), retryKey, "unchecking without changing the effective number keeps the retry key");
  const changed = { ...draft, sameWhatsappAsPhone: false, whatsapp: "+1 (202) 555-0100" };
  assert.equal(retryKeyAfterSameWhatsappChange(retryKey, changed, false), retryKey, "an unchanged failed request remains safely retryable");
  assert.equal(retryKeyAfterSameWhatsappChange(retryKey, changed, true), null, "changing back to the phone number after a retryable failure starts a new idempotency attempt");
});

test("email validation preserves the format rules at and below the length limit", () => {
  const email = `${"a".repeat(308)}@example.com`;
  const mixedCaseEmail = `${"A".repeat(308)}@EXAMPLE.COM`;
  assert.equal(validateDetails(details({ email: ` ${mixedCaseEmail} ` })).details?.email, `${"A".repeat(308)}@example.com`);
  assert.equal(validateDetails(details({ email: `${email}m` })).errors.email, "Use 320 characters or fewer.");
  assert.equal(validateDetails(details({ email: "ada@.example.com" })).details?.email, "ada@.example.com");
  assert.equal(validateDetails(details({ email: "ada@.example" })).details, null);
  assert.equal(validateDetails(details({ email: "ada@example." })).details, null);
});

test("server checkout rejects oversized email before format validation or API calls", async () => {
  const api: StorefrontApi = {
    ...mock(),
    async createCheckout() {
      assert.fail("invalid details must not reach the checkout API");
    },
  };
  const result = await placeOrder(api, input({ details: details({ email: `a@${".".repeat(400)}@` }) }),
    () => assert.fail("invalid details must not create a session"), mockOnly);
  assert.deepEqual(result, { kind: "invalid", errors: { email: "Use 320 characters or fewer." } });
});

test("the checkout cookie round-trips and rejects tampering", () => {
  const session: CheckoutSession = { orderReference: "AUR-1", guestAccessToken: "g".repeat(40), paymentInitiationToken: "p".repeat(40) };
  assert.deepEqual(decodeSession(encodeSession(session)), session);
  assert.equal(decodeSession(undefined), null);
  assert.equal(decodeSession("not base64 json"), null);
  assert.equal(decodeSession(encodeSession({ ...session, orderReference: "../../admin" })), null);
  assert.equal(decodeSession(encodeSession({ ...session, guestAccessToken: "short" })), null);
  assert.deepEqual(sessionCookieOptions(true), { httpOnly: true, secure: true, sameSite: "lax", path: "/checkout", maxAge: 86400 });
  assert.deepEqual(receiptCookieOptions(true, "AUR-1", 1_000_000, 1_000_000), {
    httpOnly: true, secure: true, sameSite: "lax", path: "/api/receipt/AUR-1", maxAge: 7776000,
  });
  assert.deepEqual(receiptCookieOptions(true, "AUR-1", undefined, 1_000_000), {
    httpOnly: true, secure: true, sameSite: "lax", path: "/api/receipt/AUR-1", maxAge: 7689600,
  }, "legacy sessions are conservatively treated as one day old");
  assert.throws(() => receiptCookieName("../admin"), /Invalid receipt order reference/);
});

test("a paid check upgrades a legacy checkout session and issues an order-scoped receipt cookie", async () => {
  const api = mock();
  let saved: CheckoutSession | null = null;
  const placed = await placeOrder(api, input(), (session) => (saved = session), mockOnly);
  assert.equal(placed.kind, "redirect");
  const current = saved as unknown as CheckoutSession;
  await api.mockSettlePayment(current.orderReference, current.paymentInitiationToken, "succeeded");

  const legacySession = decodeSession(Buffer.from(JSON.stringify({
    orderReference: current.orderReference,
    guestAccessToken: current.guestAccessToken,
    paymentInitiationToken: current.paymentInitiationToken,
  })).toString("base64url"));
  assert.ok(legacySession);

  const writes: Array<{ name: string; token: string; options: ReturnType<typeof receiptCookieOptions> }> = [];
  const cookies = new Map<string, string>();
  const result = await checkPayment(api, legacySession, (session) => {
    establishReceiptCookieIfMissing(
      (name) => cookies.get(name),
      (name, token, options) => {
        writes.push({ name, token, options });
        cookies.set(name, token);
      },
      session,
      true,
      2_000_000_000_000,
    );
  });
  assert.deepEqual(result, {
    ok: true,
    state: "paid",
    orderReference: current.orderReference,
    receiptHref: `/receipt/${current.orderReference}`,
  });
  assert.equal(writes.length, 1);
  assert.equal(writes[0]!.name, receiptCookieName(current.orderReference));
  assert.equal(writes[0]!.token, current.guestAccessToken);
  assert.equal(writes[0]!.options.path, `/api/receipt/${current.orderReference}`);
  assert.equal(writes[0]!.options.maxAge, 7689600, "legacy credential does not receive a fresh 90-day lifetime");
  assert.doesNotMatch(JSON.stringify(result), new RegExp(current.guestAccessToken));

  await checkPayment(api, legacySession, (session) => {
    establishReceiptCookieIfMissing(
      (name) => cookies.get(name),
      (name, token, options) => writes.push({ name, token, options }),
      session,
      true,
      2_000_100_000_000,
    );
  });
  assert.equal(writes.length, 1, "subsequent paid checks do not extend the receipt cookie lifetime");
});

test("placing an order stores the tokens server-side, starts payment and never returns a token", async () => {
  const api = mock();
  let saved: CheckoutSession | null = null;
  const result = await placeOrder(api, input(), (s) => (saved = s), mockOnly);
  assert.equal(result.kind, "redirect");
  assert.ok(result.kind === "redirect" && result.url === MOCK_PAYMENT_PATH);
  assert.ok(saved, "session saved");
  const session = saved as CheckoutSession;
  assert.notEqual(session.guestAccessToken, session.paymentInitiationToken);
  assert.doesNotMatch(JSON.stringify(result), /tok\d/, "no token in the browser-facing result");

  const order = await api.getGuestOrder(session.orderReference, session.guestAccessToken);
  assert.equal(order.productTotal.amountKobo, 2 * 4500000, "total is computed by the API");
  assert.equal(paymentState(order), "confirming");
});

test("payment is never treated as complete until the API says so", async () => {
  const api = mock();
  let saved: CheckoutSession | null = null;
  await placeOrder(api, input(), (s) => (saved = s), mockOnly);
  const s = saved as unknown as CheckoutSession;
  await api.mockSettlePayment(s.orderReference, s.paymentInitiationToken, "failed");
  assert.equal(paymentState(await api.getGuestOrder(s.orderReference, s.guestAccessToken)), "not_completed");
  await api.mockSettlePayment(s.orderReference, s.paymentInitiationToken, "succeeded");
  assert.equal(paymentState(await api.getGuestOrder(s.orderReference, s.guestAccessToken)), "paid");
  // The payment token cannot read the order.
  await assert.rejects(api.getGuestOrder(s.orderReference, s.paymentInitiationToken), (e: unknown) => e instanceof ApiError && e.status === 404);
  assert.equal(paymentState({ productPayment: { status: "underpaid" } }), "review");
  assert.equal(pollDelayMs(0), 2000);
  assert.equal(pollDelayMs(40), null);
});

test("unsafe or missing payment URLs keep the order pending instead of redirecting", async () => {
  const api = mock();
  assert.equal((await placeOrder(api, input(), () => {}, () => false)).kind, "payment_pending");
  const pending = await placeOrder(api, input({ details: details({ email: "payment-pending@mock.test" }) }), () => {}, mockOnly);
  assert.equal(pending.kind, "payment_pending");

  const down: StorefrontApi = {
    ...api,
    async initiatePayment() {
      throw new ApiError({ status: 503, code: "SERVICE_UNAVAILABLE", message: "down" });
    },
  };
  assert.deepEqual(await startPayment(down, "AUR-1", "p".repeat(40), allowAll), { kind: "payment_pending", orderReference: "AUR-1" });
});

test("server-side guards: policy must be accepted, bag must have lines, key must be valid", async () => {
  const api = mock();
  const noPolicy = await placeOrder(api, input({ policyAccepted: "true" }), () => assert.fail("no order"), allowAll);
  assert.equal(noPolicy.kind, "invalid");
  assert.ok(noPolicy.kind === "invalid" && noPolicy.errors.policy);
  assert.equal((await placeOrder(api, input({ lines: [] }), () => assert.fail("no order"), allowAll)).kind, "unavailable");
  assert.equal((await placeOrder(api, input({ idempotencyKey: "has space" }), () => assert.fail("no order"), allowAll)).kind, "error");
  const badPolicyId = await placeOrder(api, input({ acceptedPolicyVersionId: "v1" }), () => assert.fail("no order"), allowAll);
  assert.equal(badPolicyId.kind, "policy_changed");
});

test("API errors map to recoverable checkout states", async () => {
  const api = mock();
  const stale = await placeOrder(api, input({ details: details({ email: "stale-policy@mock.test" }) }), () => {}, allowAll);
  assert.equal(stale.kind, "policy_changed");
  assert.ok(stale.kind === "policy_changed" && stale.policy?.versionId === POLICY_ID);
  assert.equal((await placeOrder(api, input({ details: details({ email: "out-of-stock@mock.test" }) }), () => {}, allowAll)).kind, "unavailable");
  const limited = await placeOrder(api, input({ details: details({ email: "rate-limited@mock.test" }) }), () => {}, allowAll);
  assert.ok(limited.kind === "error" && limited.retryAfterSeconds === 30);
  assert.equal((await placeOrder(api, input({ details: details({ email: "unavailable@mock.test" }) }), () => {}, allowAll)).kind, "error");

  const conflict: StorefrontApi = {
    ...api,
    async createCheckout() {
      throw new ApiError({ status: 409, code: "CHECKOUT_ALREADY_IN_PROGRESS", message: "in progress" });
    },
  };
  assert.equal((await placeOrder(conflict, input(), () => {}, allowAll)).kind, "in_progress");

  const rejected: StorefrontApi = {
    ...api,
    async createCheckout() {
      throw new ApiError({ status: 422, code: "VALIDATION_FAILED", message: "bad", fieldErrors: [{ path: "customer.phone", code: "INVALID_PHONE", message: "Enter a valid phone number." }] });
    },
  };
  assert.deepEqual(await placeOrder(rejected, input(), () => {}, allowAll), { kind: "invalid", errors: { phone: "Enter a valid phone number." } });
});

test("stale-policy refresh never returns a malformed bundle as displayable checkout policy", async () => {
  const base = mock();
  const api: StorefrontApi = {
    ...base,
    async createCheckout() { throw new ApiError({ status: 409, code: "POLICY_VERSION_STALE", message: "stale" }); },
    async getCurrentPolicy() { return { ...await base.getCurrentPolicy(), content: JSON.stringify({ format: "auray-policy-bundle/v1", documents: [] }) }; },
  };
  const result = await placeOrder(api, input(), () => assert.fail("no order can start before refreshed policy is displayed"), allowAll);
  assert.deepEqual(result, { kind: "policy_changed", policy: null });
});

test("a repeated key replays the reference only and never re-issues tokens", async () => {
  const api = mock();
  const key = crypto.randomUUID();
  let saves = 0;
  const first = await placeOrder(api, input({ idempotencyKey: key }), () => saves++, mockOnly);
  const again = await placeOrder(api, input({ idempotencyKey: key }), () => saves++, mockOnly);
  assert.equal(first.kind, "redirect");
  assert.equal(again.kind, "replay");
  assert.equal(saves, 1);
});

test("live client starts payment with the bearer header, an empty body and an encoded reference", async () => {
  let seen: { url: string; init: RequestInit } | null = null;
  const fetchImpl = (async (url: string, init: RequestInit) => {
    seen = { url, init };
    return new Response(JSON.stringify({ data: { status: "created", checkoutUrl: "https://pay.example/c/1", expiresAt: null } }), { status: 200 });
  }) as unknown as typeof fetch;
  const live = createLiveApi("https://api.example", fetchImpl);
  const result = await live.initiatePayment("AUR 1/2", "secret-token");
  const req = seen as unknown as { url: string; init: RequestInit };
  assert.equal(req.url, "https://api.example/v1/guest/orders/AUR%201%2F2/payment");
  assert.equal(req.init.method, "POST");
  assert.equal(req.init.body, undefined);
  assert.equal((req.init.headers as Record<string, string>).Authorization, "Bearer secret-token");
  assert.equal(result.checkoutUrl, "https://pay.example/c/1");
  assert.equal(receiptHref("AUR-1"), "/receipt/AUR-1");
});
