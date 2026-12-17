import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";
import { GetObjectCommand, PutObjectCommand, DeleteObjectCommand } from "@aws-sdk/client-s3";
import { SendByteError } from "@sendbyte/node";
import { BachsPaymentGateway, koboToNgnDecimal } from "../src/providers/bachs.adapter.js";
import { ProviderError } from "../src/providers/contracts.js";
import { R2ObjectStorage } from "../src/providers/r2.adapter.js";
import { SendByteEmailSender, withBoundedResponseBody } from "../src/providers/sendbyte.adapter.js";

const response = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });

test("Bachs converts integer kobo to exact NGN strings and rejects invalid amounts", () => {
  assert.equal(koboToNgnDecimal(123456789012345n), "1234567890123.45");
  assert.equal(koboToNgnDecimal(1n), "0.01");
  assert.throws(() => koboToNgnDecimal(0n), ProviderError);
});

test("Bachs checkout carries exact amount and stable idempotency identity", async () => {
  const calls: RequestInit[] = [];
  const gateway = new BachsPaymentGateway({ apiKey: "sandbox-key" }, async (_input, init) => { calls.push(init ?? {}); return response({ checkout_id: "chk_1", checkout_url: "https://checkout.bachs.io/c/1", status: "open" }); });
  const input = { orderReference: "AUR-1", amountKobo: 1001n, currency: "NGN" as const, customerEmail: "test@example.com", idempotencyKey: "cod395:order-1", successUrl: "https://shop.test/success", cancelUrl: "https://shop.test/cancel" };
  const first = await gateway.initiateCheckout(input); const again = await gateway.initiateCheckout(input);
  assert.equal(first.providerSessionId, "chk_1"); assert.deepEqual(again, first); assert.equal(calls.length, 2);
  assert.equal((calls[0]!.headers as Record<string, string>)["Idempotency-Key"], input.idempotencyKey);
  assert.equal(JSON.parse(String(calls[0]!.body)).pricing.amount, "10.01");
  await assert.rejects(() => gateway.initiateCheckout({ ...input, currency: "USD" as "NGN" }), ProviderError);
});

test("Bachs checkout can restrict payment methods to an eligible NGN card route", async () => {
  let requestBody: Record<string, unknown> | undefined;
  const gateway = new BachsPaymentGateway({ apiKey: "sandbox-key" }, async (_input, init) => {
    requestBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
    return response({ checkout_id: "chk_card", checkout_url: "https://checkout.bachs.io/c/card", status: "open" });
  });
  const input = { orderReference: "AUR-CARD", amountKobo: 10000n, currency: "NGN" as const, customerEmail: "card@example.test", idempotencyKey: "synthetic-card-only", successUrl: "https://shop.test/success", cancelUrl: "https://shop.test/cancel", paymentMethodTypes: ["NGN_CARD"] as const };
  await gateway.initiateCheckout(input);
  assert.deepEqual(requestBody?.payment_method_types, ["NGN_CARD"]);
  await assert.rejects(() => gateway.initiateCheckout({ ...input, paymentMethodTypes: [] }), (error: unknown) => error instanceof ProviderError && error.kind === "validation");
});

test("Bachs classifies request timeout as ambiguous and hides provider response bodies", async () => {
  const timeout = new BachsPaymentGateway({ apiKey: "sandbox-key", timeoutMs: 2 }, async (_input, init) => new Promise((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(new Error("secret leaked")))));
  await assert.rejects(() => timeout.initiateCheckout({ orderReference: "A", amountKobo: 100n, currency: "NGN", customerEmail: "x@y.z", idempotencyKey: "stable", successUrl: "https://a.test", cancelUrl: "https://a.test" }), (e: unknown) => e instanceof ProviderError && e.kind === "ambiguous" && !e.message.includes("secret"));
  const denied = new BachsPaymentGateway({ apiKey: "sandbox-key" }, async () => response({ message: "private response" }, 403));
  await assert.rejects(() => denied.getPaymentStatus("chk_1"), (e: unknown) => e instanceof ProviderError && e.kind === "permission" && !e.message.includes("private"));
  const malformed = new BachsPaymentGateway({ apiKey: "sandbox-key" }, async () => response({ checkout_url: "https://checkout.bachs.io/c/1" }));
  await assert.rejects(() => malformed.initiateCheckout({ orderReference: "A", amountKobo: 100n, currency: "NGN", customerEmail: "x@y.z", idempotencyKey: "stable", successUrl: "https://a.test", cancelUrl: "https://a.test" }), (e: unknown) => e instanceof ProviderError && e.kind === "terminal");
  const serverError = new BachsPaymentGateway({ apiKey: "sandbox-key" }, async () => response({}, 503));
  await assert.rejects(() => serverError.initiateCheckout({ orderReference: "A", amountKobo: 100n, currency: "NGN", customerEmail: "x@y.z", idempotencyKey: "stable", successUrl: "https://a.test", cancelUrl: "https://a.test" }), (e: unknown) => e instanceof ProviderError && e.kind === "ambiguous" && e.retryable);
  const throttled = new BachsPaymentGateway({ apiKey: "sandbox-key" }, async () => response({}, 429));
  await assert.rejects(() => throttled.initiateCheckout({ orderReference: "A", amountKobo: 100n, currency: "NGN", customerEmail: "x@y.z", idempotencyKey: "stable", successUrl: "https://a.test", cancelUrl: "https://a.test" }), (e: unknown) => e instanceof ProviderError && e.kind === "retryable");
});

test("Bachs status normalization and raw body webhook verification", () => {
  const secret = "webhook-secret"; const gateway = new BachsPaymentGateway({ webhookSecret: secret }); const body = Buffer.from('{"id":"evt_1","type":"collection.succeeded","data":{"checkout_id":"chk_1","amount":"10.00","currency":"NGN"}}');
  const timestamp = String(Math.floor(Date.now() / 1000)); const sig = createHmac("sha256", secret).update(`${timestamp}.`).update(body).digest("hex");
  const staleTimestamp = String(Number(timestamp) - 301); const staleSig = createHmac("sha256", secret).update(`${staleTimestamp}.`).update(body).digest("hex");
  assert.equal(gateway.verifyWebhook(body, `t=${timestamp},v1=${sig}`), true); assert.equal(gateway.verifyWebhook(Buffer.from("{}"), `t=${timestamp},v1=${sig}`), false);
  assert.equal(gateway.verifyWebhook(body, `t=${timestamp},v1=${"0".repeat(64)}`), false);
  assert.equal(gateway.verifyWebhook(body, `t=${staleTimestamp},v1=${staleSig}`), false);
  assert.equal(gateway.verifyWebhook(body, `t=${timestamp},v1=${"0".repeat(64)},v1=${sig}`), true);
  assert.equal(gateway.normalizePaymentEvent(JSON.parse(body.toString())).status, "succeeded");
  const firstDelivery = gateway.normalizePaymentEvent(JSON.parse(body.toString()));
  const duplicateDelivery = gateway.normalizePaymentEvent(JSON.parse(body.toString()));
  assert.equal(firstDelivery.eventId, "evt_1", "first delivery retains the provider event ID");
  assert.equal(duplicateDelivery.eventId, "evt_1", "duplicate delivery retains the provider event ID for caller-side deduplication");
  assert.equal(gateway.normalizePaymentEvent({ checkout_id: "chk_2", status: "completed", payment_status: "succeeded", amount: "10.00", currency: "NGN", reference: "AUR-2", charge: { payment_id: "pay_2", status: "succeeded", amount: "10.00", currency: "NGN" } }).status, "succeeded");
  assert.equal(gateway.normalizePaymentEvent({ id: "evt", type: "collection.underpaid", data: {} }).status, "failed");
});

test("Bachs gateway defaults to the sandbox host and carries an unchanged initiation key on retry", async () => {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const gateway = new BachsPaymentGateway({ apiKey: "sandbox-key" }, async (input, init) => {
    calls.push({ url: String(input), init: init ?? {} });
    return response({ checkout_id: "chk_sandbox", checkout_url: "https://checkout.bachs.io/c/test", expires_at: "2026-11-17T12:00:00Z", status: "open" });
  });
  const input = { orderReference: "AUR-LOCAL-VERIFY", amountKobo: 250n, currency: "NGN" as const, customerEmail: "sandbox@example.invalid", idempotencyKey: "synthetic-local-verification-unique", successUrl: "https://shop.test/success", cancelUrl: "https://shop.test/cancel" };
  const first = await gateway.initiateCheckout(input); const retry = await gateway.initiateCheckout(input);
  assert.match(calls[0]!.url, /^https:\/\/sandbox-api\.bachs\.io\//);
  assert.equal(first.providerSessionId, "chk_sandbox"); assert.equal(first.status, "open");
  assert.equal(first.expiresAt?.toISOString(), "2026-11-17T12:00:00.000Z"); assert.deepEqual(retry, first);
  assert.deepEqual(calls.map(({ init }) => (init.headers as Record<string, string>)["Idempotency-Key"]), [input.idempotencyKey, input.idempotencyKey]);
});

test("Bachs inquiry preserves expired and cancelled session statuses", async () => {
  const results = ["expired", "cancelled"];
  const gateway = new BachsPaymentGateway({ apiKey: "sandbox-key" }, async () => response({ status: results.shift() }));
  assert.equal((await gateway.getPaymentStatus("chk_expired")).status, "expired");
  assert.equal((await gateway.getPaymentStatus("chk_cancelled")).status, "failed");
});

test("Bachs null checkout payment status normalizes to the documented no-payment state", async () => {
  const gateway = new BachsPaymentGateway({ apiKey: "sandbox-key" }, async () => response({
    checkout_id: "chk_not_attempted", status: "expired", payment_status: null, charge: null,
  }));
  const inquiry = await gateway.getCheckoutSession("chk_not_attempted");
  assert.equal(inquiry.paymentStatus, "none");
  assert.equal(inquiry.status, "expired");
  assert.equal(inquiry.chargeId, undefined);
});

test("Bachs missing and malformed checkout payment statuses remain unknown", async () => {
  const values: unknown[] = [undefined, 0, {}];
  const gateway = new BachsPaymentGateway({ apiKey: "sandbox-key" }, async () => {
    const paymentStatus = values.shift();
    return response({ checkout_id: "chk_unknown", status: "expired", ...(paymentStatus === undefined ? {} : { payment_status: paymentStatus }) });
  });
  assert.equal((await gateway.getCheckoutSession("chk_unknown")).paymentStatus, "unknown");
  assert.equal((await gateway.getCheckoutSession("chk_unknown")).paymentStatus, "unknown");
  assert.equal((await gateway.getCheckoutSession("chk_unknown")).paymentStatus, "unknown");
});

test("Bachs inquiry retains the checkout ID returned by the provider", async () => {
  const gateway = new BachsPaymentGateway({ apiKey: "sandbox-key" }, async () => response({ checkout_id: "chk_provider", status: "completed", payment_status: "succeeded" }));
  const inquiry = await gateway.getPaymentStatus("chk_requested");
  assert.equal(inquiry.providerSessionId, "chk_provider");
});

test("Bachs reconciliation reads retain the checkout, charge, and processing-fee facts", async () => {
  const calls: string[] = [];
  const gateway = new BachsPaymentGateway({ apiKey: "sandbox-key" }, async (input) => {
    calls.push(String(input));
    if (String(input).endsWith("/v1/checkout-sessions/chk_exact")) return response({
      checkout_id: "chk_exact", status: "completed", payment_status: "succeeded", amount: "100.00", currency: "NGN",
      reference: "AUR-ORDER-1", charge: { payment_id: "ch_exact", status: "succeeded", amount: "102.00", currency: "NGN" },
    });
    return response({
      payment_id: "ch_exact", checkout_id: "chk_exact", status: "succeeded", is_refundable: true,
      amount: "102.00", amount_paid: "102.00", currency: "NGN", payment_method: "NGN_CARD",
      fees: { amount: "2.00", currency: "NGN" }, merchant_bears_cost: false, fee_paid_by: "customer",
    });
  });
  const checkout = await gateway.getCheckoutSession("chk_exact");
  const payment = await gateway.getPayment("ch_exact");
  assert.deepEqual(checkout, {
    checkoutId: "chk_exact", status: "completed", paymentStatus: "succeeded", amount: "100.00", currency: "NGN",
    reference: "AUR-ORDER-1", chargeId: "ch_exact", chargeStatus: "succeeded", chargeAmount: "102.00", chargeCurrency: "NGN",
  });
  assert.deepEqual(payment, {
    paymentId: "ch_exact", checkoutId: "chk_exact", status: "succeeded", refundable: true, amount: "102.00",
    amountPaid: "102.00", currency: "NGN", paymentMethod: "NGN_CARD", feeAmount: "2.00", feeCurrency: "NGN",
    merchantBearsCost: false, feePaidBy: "customer",
  });
  assert.deepEqual(calls, [
    "https://sandbox-api.bachs.io/v1/checkout-sessions/chk_exact",
    "https://sandbox-api.bachs.io/v1/payments/ch_exact",
  ]);
});

test("Bachs retries only IDEMPOTENCY_IN_PROGRESS conflicts", async () => {
  const inProgress = new BachsPaymentGateway({ apiKey: "sandbox-key" }, async () => response({ error_code: "IDEMPOTENCY_IN_PROGRESS" }, 409));
  const conflict = new BachsPaymentGateway({ apiKey: "sandbox-key" }, async () => response({ error_code: "IDEMPOTENCY_CONFLICT" }, 409));
  const input = { orderReference: "AUR-1", amountKobo: 1001n, currency: "NGN" as const, customerEmail: "test@example.com", idempotencyKey: "stable", successUrl: "https://shop.test/success", cancelUrl: "https://shop.test/cancel" };
  await assert.rejects(() => inProgress.initiateCheckout(input), (e: unknown) => e instanceof ProviderError && e.retryable && e.code === "IDEMPOTENCY_IN_PROGRESS");
  await assert.rejects(() => conflict.initiateCheckout(input), (e: unknown) => e instanceof ProviderError && !e.retryable && e.kind === "terminal");
  const insufficientBalance = new BachsPaymentGateway({ apiKey: "sandbox-key", refundFeeBearer: "org" }, async () => response({ error_code: "INSUFFICIENT_BALANCE" }, 422));
  await assert.rejects(() => insufficientBalance.initiateRefund({ chargeId: "ch_1", currency: "NGN", idempotencyKey: "refund-insufficient", reference: "refund-1" }),
    (error: unknown) => error instanceof ProviderError && error.kind === "terminal" && error.code === "INSUFFICIENT_BALANCE");
  const badRequestBalance = new BachsPaymentGateway({ apiKey: "sandbox-key", refundFeeBearer: "org" }, async () => response({ error_code: "INSUFFICIENT_BALANCE" }, 400));
  await assert.rejects(() => badRequestBalance.initiateRefund({ chargeId: "ch_1", currency: "NGN", idempotencyKey: "refund-insufficient-400", reference: "refund-1" }),
    (error: unknown) => error instanceof ProviderError && error.kind === "terminal" && error.code === "INSUFFICIENT_BALANCE");
});

test("Bachs blocks NGN bank transfer refunds and requires credentials", async () => {
  let requests = 0;
  const gateway = new BachsPaymentGateway({ apiKey: "sandbox-key", refundFeeBearer: "org" }, async () => { requests += 1; return response({}); });
  await assert.rejects(() => gateway.initiateRefund({ chargeId: "ch_1", currency: "NGN", idempotencyKey: "r1", reference: "r1", method: "bank_transfer" }),
    (error: unknown) => error instanceof ProviderError && error.kind === "validation");
  assert.equal(requests, 0, "unsupported bank-transfer refunds are rejected before contacting Bachs");
  const forbidden = new BachsPaymentGateway({ apiKey: "sandbox-key", refundFeeBearer: "org" }, async () => response({ detail: "credential secret not for output" }, 403));
  await assert.rejects(() => forbidden.initiateRefund({ chargeId: "ch_1", currency: "NGN", idempotencyKey: "r1", reference: "r1" }), (e: unknown) => e instanceof ProviderError && e.kind === "permission" && !e.message.includes("credential"));
  await assert.rejects(() => new BachsPaymentGateway({}).getPaymentStatus("chk_1"), (e: unknown) => e instanceof ProviderError && e.kind === "configuration");
});

test("Bachs merchant inquiry returns a stable account identity", async () => {
  const calls: string[] = [];
  const gateway = new BachsPaymentGateway({ apiKey: "sandbox-key" }, async (input) => {
    calls.push(String(input));
    return response({ account: { id: "acct_sandbox_example" } });
  });
  assert.deepEqual(await gateway.getMerchantIdentity(), { id: "acct_sandbox_example" });
  assert.deepEqual(calls, ["https://sandbox-api.bachs.io/v1/accounts/me"]);
});

test("Bachs refund requests carry stable idempotency and retain provider identity and fee evidence", async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const gateway = new BachsPaymentGateway({ apiKey: "sandbox-key", refundFeeBearer: "org" }, async (input, init) => {
    calls.push({ url: String(input), init });
    assert.equal(new URL(String(input)).pathname, calls.length === 1 ? "/v1/refunds" : "/v1/refunds/rf_exact");
    assert.equal(init?.method, calls.length === 1 ? "POST" : "GET");
    if (calls.length === 1) return response({ refund_id: "rf_exact", charge_id: "ch_exact", reference: "AUR-REF-123", status: "processing",
      requested_amount: "100.00", refunded_amount: "0.00", refund_fee_amount: "1.00", fee_bearer: "org" });
    return response({
      refund_id: "rf_exact", charge_id: "ch_exact", reference: "AUR-REF-123", status: "paid",
      requested_amount: "100.00", refunded_amount: "100.00", refund_fee_amount: "1.00", fee_bearer: "org",
    });
  });
  const created = await gateway.initiateRefund({ chargeId: "ch_exact", amountKobo: 10000n, currency: "NGN",
    idempotencyKey: "auray-refund-stable-123", reference: "AUR-REF-123", reason: "Customer request" });
  assert.equal(created.status, "pending");
  assert.equal(created.providerRefundId, "rf_exact");
  assert.equal(created.chargeId, "ch_exact");
  assert.equal(created.reference, "AUR-REF-123");
  assert.equal(created.requestedAmount, "100.00");
  assert.equal(created.refundedAmount, "0.00");
  assert.equal(created.refundedAmountPresent, true);
  assert.equal(created.currency, undefined, "the adapter does not invent a provider-reported currency");
  assert.equal(created.currencyPresent, false, "a genuinely omitted currency remains distinguishable from an invalid explicit value");
  assert.equal(created.feeAmount, "1.00");
  assert.equal(created.feeBearer, "org");
  assert.equal(new Headers(calls[0]?.init?.headers).get("Idempotency-Key"), "auray-refund-stable-123");
  assert.deepEqual(JSON.parse(String(calls[0]?.init?.body)), {
    charge_id: "ch_exact", reference: "AUR-REF-123", idempotency_key: "auray-refund-stable-123", amount: "100.00", reason: "Customer request", fee_bearer: "org",
  });
  const completed = await gateway.getRefundStatus("rf_exact");
  assert.equal(completed.status, "succeeded");
  assert.equal(completed.refundedAmount, "100.00");
});

test("Bachs refund recovery reads by charge and normalizes signed refund event identities", async () => {
  const paths: string[] = [];
  const gateway = new BachsPaymentGateway({ apiKey: "sandbox-key" }, async (input, init) => {
    paths.push(`${init?.method}:${new URL(String(input)).pathname}`);
    assert.equal(init?.method, "GET");
    if (String(input).endsWith("/ch_missing")) return response({ detail: "Not found" }, 404);
    return response({ refund: {
      refund_id: "rf_found", charge_id: "ch_found", reference: "AUR-REF-FOUND", status: "paid",
      requested_amount: "12.34", refunded_amount: "12.34",
    } });
  });
  assert.equal(await gateway.getRefundByCharge("ch_missing"), null);
  assert.equal(paths[0], "GET:/v1/refunds/by-charge/ch_missing");
  const recovered = await gateway.getRefundByCharge("ch_found");
  assert.equal(paths[1], "GET:/v1/refunds/by-charge/ch_found");
  assert.equal(recovered?.providerRefundId, "rf_found");
  assert.equal(recovered?.chargeId, "ch_found");
  assert.equal(recovered?.reference, "AUR-REF-FOUND");
  assert.equal(recovered?.requestedAmount, "12.34");
  assert.equal(recovered?.refundedAmount, "12.34");
  assert.equal(recovered?.currency, undefined);
  assert.equal(recovered?.currencyPresent, false);
  const malformedSuccess = new BachsPaymentGateway({ apiKey: "sandbox-key" }, async () => response({}));
  await assert.rejects(() => malformedSuccess.getRefundByCharge("ch_malformed"),
    (error: unknown) => error instanceof ProviderError && error.code === "INVALID_REFUND_RESPONSE",
    "only an HTTP 404 is treated as a confirmed by-charge miss");
  const emptyCurrency = new BachsPaymentGateway({ apiKey: "sandbox-key" }, async () => response({ refund_id: "rf_empty_currency",
    charge_id: "ch_found", reference: "AUR-REF-FOUND", status: "success", currency: "" }));
  const invalidCurrency = await emptyCurrency.getRefundStatus("rf_empty_currency");
  assert.equal(invalidCurrency.currency, undefined);
  assert.equal(invalidCurrency.currencyPresent, true, "an explicitly present empty currency is not normalized as omission");
  assert.deepEqual(gateway.normalizeRefundEvent({ id: "evt_refund", type: "refund.paid", data: {
    refund_id: "rf_found", charge_id: "ch_found", reference: "AUR-REF-FOUND", requested_amount: "12.34", refunded_amount: "12.34",
    refund_fee_amount: "0.00", fee_bearer: "org",
  } }), {
    eventId: "evt_refund", type: "refund.paid", status: "succeeded", providerRefundId: "rf_found",
    chargeId: "ch_found", reference: "AUR-REF-FOUND", requestedAmount: "12.34", refundedAmount: "12.34", currency: undefined,
    feeAmount: "0.00", feeBearer: "org",
  });
});

test("SendByte uses stable idempotency key, verifies signed webhooks and classifies missing credentials", async () => {
  const sent: unknown[] = [];
  const mock = { emails: { send: async (payload: unknown) => { sent.push(payload); return { id: "em_1" }; } } } as never;
  const sender = new SendByteEmailSender("sk_test_test", "whsec", mock);
  const message = { from: "Auray <orders@example.test>", to: "customer@example.test", subject: "Order", html: "<p>ok</p>", idempotencyKey: "synthetic:outbox-1" };
  assert.equal((await sender.sendTransactional(message)).providerMessageId, "em_1"); assert.equal((sent[0] as { idempotency_key: string }).idempotency_key, message.idempotencyKey);
  const body = Buffer.from("{}"); const time = String(Math.floor(Date.now() / 1000)); const signature = `t=${time},v1=${createHmac("sha256", "whsec").update(`${time}.`).update(body).digest("hex")}`;
  // Verify via SDK format; SDK owns timestamp and signature parsing.
  assert.equal(sender.verifyWebhook(body, signature), true); assert.equal(sender.verifyWebhook(Buffer.from("x"), signature), false);
  assert.equal(sender.normalizeDeliveryEvent({ id: "evt", type: "email.bounced", data: { email_id: "em_1" } }).status, "bounced");
  assert.equal(sender.normalizeDeliveryEvent({ type: "email.delivered", data: { email_id: "em_1" } }, "delivery-42").eventId, "delivery-42");
  await assert.rejects(() => new SendByteEmailSender().sendTransactional(message), (e: unknown) => e instanceof ProviderError && e.kind === "configuration");
  const failing = new SendByteEmailSender("sk_test_test", undefined, { emails: { send: async () => { throw new Error("secret provider response"); } } } as never);
  await assert.rejects(() => failing.sendTransactional(message), (e: unknown) => e instanceof ProviderError && e.retryable && !e.message.includes("secret"));
  for (const status of [0, 408]) {
    const transportError = new SendByteEmailSender("sk_test_test", undefined, { emails: { send: async () => { throw new SendByteError("request_failed", "offline", status); } } } as never);
    await assert.rejects(() => transportError.sendTransactional(message), (e: unknown) => e instanceof ProviderError && e.retryable && e.kind === "retryable");
  }
});

test("SendByte response body stays inside the request deadline", async () => {
  const boundedFetch = withBoundedResponseBody(async () => new Response("accepted", { status: 202 }), 100);
  const response = await boundedFetch("https://api.sendbyte.africa/v1/emails");
  assert.equal(response.status, 202);
  assert.equal(await response.text(), "accepted");

  let bodyCancelled = false;
  const stalledBodyFetch = withBoundedResponseBody(async () => new Response(new ReadableStream<Uint8Array>({
    cancel: () => { bodyCancelled = true; },
  }), { status: 202 }), 5);
  await assert.rejects(stalledBodyFetch("https://api.sendbyte.africa/v1/emails"), /SendByte request timed out/);
  assert.equal(bodyCancelled, true, "timed-out response streams are cancelled");
});

test("R2 uploads, retrieves and deletes using restricted keys and safe errors", async () => {
  const commands: unknown[] = [];
  const fake = { send: async (command: unknown) => { commands.push(command); if (command instanceof GetObjectCommand) return { Body: { async *[Symbol.asyncIterator]() { yield Buffer.from("media"); } }, ContentType: "image/png", Metadata: { alt: "sample" } }; return {}; } } as never;
  const storage = new R2ObjectStorage({ endpoint: "https://account.r2.cloudflarestorage.com", bucket: "media", accessKeyId: "key", secretAccessKey: "secret" }, fake);
  await storage.uploadIfAbsent({ key: "products/items/one.png", body: Buffer.from("media"), contentType: "image/png", cacheControl: "public, max-age=31536000, immutable", metadata: { alt: "sample" } });
  await storage.uploadIfAbsent({ key: "products/items/two.png", body: Buffer.from("new"), contentType: "image/png" });
  await storage.putRecoveryFence("products/items/two.png");
  const downloaded = await storage.get("products/items/one.png"); await storage.delete(downloaded.key);
  assert.equal(downloaded.body.toString(), "media"); assert.ok(commands[0] instanceof PutObjectCommand); assert.ok(commands[1] instanceof PutObjectCommand); assert.ok(commands[2] instanceof PutObjectCommand); assert.ok(commands[3] instanceof GetObjectCommand); assert.ok(commands[4] instanceof DeleteObjectCommand);
  assert.equal((commands[0] as PutObjectCommand).input.CacheControl, "public, max-age=31536000, immutable");
  assert.equal((commands[1] as PutObjectCommand).input.IfNoneMatch, "*");
  assert.equal((commands[2] as PutObjectCommand).input.ContentType, "application/x-auray-recovery-fence");
  await assert.rejects(() => storage.get("../secret"), ProviderError);
  await assert.rejects(() => storage.get("products//items/a.png"), ProviderError);
  await assert.rejects(() => storage.delete("../secret"), (e: unknown) => e instanceof ProviderError && e.kind === "validation" && !e.retryable);
  const oversizedMetadata = Object.fromEntries(Array.from({ length: 21 }, (_, index) => [`tag-${index}`, "x"]));
  await assert.rejects(() => storage.uploadIfAbsent({ key: "products/a.png", body: Buffer.alloc(0), contentType: "image/png", metadata: oversizedMetadata }), (e: unknown) => e instanceof ProviderError && e.kind === "validation" && !e.retryable);
  await assert.rejects(() => new R2ObjectStorage({}).uploadIfAbsent({ key: "products/a.png", body: Buffer.alloc(0), contentType: "image/png" }), (e: unknown) => e instanceof ProviderError && e.kind === "configuration");
  const failing = new R2ObjectStorage({ bucket: "media" }, { send: async () => { throw new Error("secret endpoint"); } } as never);
  await assert.rejects(() => failing.delete("products/a.png"), (e: unknown) => e instanceof ProviderError && !e.message.includes("secret"));
  const permission = new R2ObjectStorage({ bucket: "media" }, { send: async () => { throw Object.assign(new Error("denied"), { name: "AccessDenied", $metadata: { httpStatusCode: 403 } }); } } as never);
  await assert.rejects(() => permission.uploadIfAbsent({ key: "products/a.png", body: Buffer.alloc(0), contentType: "image/png" }), (e: unknown) => e instanceof ProviderError && e.kind === "permission" && !e.retryable);
  const missing = new R2ObjectStorage({ bucket: "media" }, { send: async () => { throw Object.assign(new Error("missing"), { name: "NoSuchKey", $metadata: { httpStatusCode: 404 } }); } } as never);
  await assert.rejects(() => missing.get("products/missing.png"), (e: unknown) => e instanceof ProviderError && e.kind === "terminal" && !e.retryable);
});
