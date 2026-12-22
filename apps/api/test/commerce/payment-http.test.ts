import assert from "node:assert/strict";
import test from "node:test";
import type { AddressInfo } from "node:net";
import { Module } from "@nestjs/common";
import { PaymentController } from "../../src/commerce/payment.controller.js";
import { PaymentService } from "../../src/commerce/payment.service.js";
import { RefundService } from "../../src/commerce/refund.service.js";
import { PAYMENT_GATEWAY } from "../../src/providers/providers.module.js";
import { createApiApplication } from "../../src/main.js";

const calls: Array<{ route: string; token: string; rawBody?: string; signature?: string }> = [];
const service = {
  initiate: async (route: string, token: string) => { calls.push({ route, token }); return { status: "pending", checkoutUrl: "https://sandbox-checkout.bachs.io/session" }; },
  receiveWebhook: async (rawBody: Buffer, signature: string | undefined) => {
    calls.push({ route: "webhook", token: "", rawBody: rawBody.toString("utf8"), signature });
    return { accepted: true, duplicate: false };
  },
};
const refunds = { receiveWebhook: async (rawBody: Buffer, signature: string | undefined) => {
  calls.push({ route: "refund-webhook", token: "", rawBody: rawBody.toString("utf8"), signature });
  return { received: true };
} };
const gateway = { verifyWebhook: (_body: Buffer, signature?: string) => signature !== "invalid" };

@Module({ controllers: [PaymentController], providers: [
  { provide: PaymentService, useValue: service },
  { provide: RefundService, useValue: refunds },
  { provide: PAYMENT_GATEWAY, useValue: gateway },
] })
class PaymentHttpTestModule {}

test("payment initiation uses a separate bearer token and webhook receives raw signed bytes", async (context) => {
  calls.length = 0;
  const app = await createApiApplication(PaymentHttpTestModule);
  await app.listen(0, "127.0.0.1");
  context.after(async () => app.close());
  const address = app.getHttpServer().address() as AddressInfo;
  const base = `http://127.0.0.1:${address.port}`;

  const initiate = await fetch(`${base}/guest/orders/AUR-ORDER/payment`, {
    method: "POST", headers: { authorization: "Bearer payment-scoped-token" },
  });
  assert.equal(initiate.status, 200);
  assert.equal(initiate.headers.get("cache-control"), "no-store");
  assert.equal(initiate.headers.get("referrer-policy"), "no-referrer");
  assert.deepEqual(calls[0], { route: "AUR-ORDER", token: "payment-scoped-token" });

  const raw = "{\n  \"type\": \"collection.succeeded\",\n  \"id\": \"evt_opaque\"\n}";
  const webhook = await fetch(`${base}/webhooks/bachs`, {
    method: "POST", headers: { "content-type": "application/json", "x-bachs-signature-v2": "t=123,v1=signature" }, body: raw,
  });
  assert.equal(webhook.status, 200);
  assert.deepEqual(calls[1], { route: "webhook", token: "", rawBody: raw, signature: "t=123,v1=signature" });

  const refundRaw = JSON.stringify({ type: "refund.succeeded", id: "evt_refund" });
  const refundWebhook = await fetch(`${base}/webhooks/bachs`, {
    method: "POST", headers: { "content-type": "application/json", "x-bachs-signature-v2": "t=124,v1=refund-signature" }, body: refundRaw,
  });
  assert.equal(refundWebhook.status, 200);
  assert.deepEqual(await refundWebhook.json(), { received: true });
  assert.deepEqual(calls[2], { route: "refund-webhook", token: "", rawBody: refundRaw, signature: "t=124,v1=refund-signature" });

  const rejected = await fetch(`${base}/webhooks/bachs`, {
    method: "POST", headers: { "content-type": "application/json", "x-bachs-signature-v2": "invalid" }, body: refundRaw,
  });
  assert.equal(rejected.status, 404);
  assert.equal(calls.length, 3, "invalid signatures never reach payment or refund processing");
});
