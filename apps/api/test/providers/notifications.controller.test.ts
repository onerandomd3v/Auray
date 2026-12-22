import assert from "node:assert/strict";
import test from "node:test";
import { NotFoundException, ServiceUnavailableException } from "@nestjs/common";
import { NotificationsController } from "../../src/notifications/notifications.controller.js";
import type { NotificationsService } from "../../src/notifications/notifications.service.js";
import type { EmailDeliveryEvent, EmailSender } from "../../src/providers/contracts.js";

const delivery: EmailDeliveryEvent = { eventId: "wh_evt_1", providerMessageId: "msg_1", status: "delivered", retryable: false };

test("verified SendByte webhook passes exact raw bytes and persists normalized delivery status", async () => {
  const rawBody = Buffer.from('{"type":"email.delivered","data":{"email_id":"msg_1"}}');
  const checks: unknown[] = [];
  const persisted: EmailDeliveryEvent[] = [];
  const sender = {
    verifyWebhook: (raw: Buffer, signature?: string) => { checks.push({ raw, signature }); return signature === "valid"; },
    normalizeDeliveryEvent: (_payload: unknown, deliveryId?: string) => ({ ...delivery, eventId: deliveryId ?? "" }),
  } as unknown as EmailSender;
  const service = { recordDelivery: async (event: EmailDeliveryEvent) => { persisted.push(event); return { duplicate: false, matched: true }; } } as NotificationsService;
  const controller = new NotificationsController(service, sender);
  const result = await controller.receive({ rawBody, headers: { "content-encoding": "identity" } }, "valid", "wh_evt_1");
  assert.deepEqual(checks, [{ raw: rawBody, signature: "valid" }]);
  assert.deepEqual(persisted, [delivery]);
  assert.deepEqual(result, { received: true, processed: true, duplicate: false });
});

test("invalid signatures do not reach delivery persistence", async () => {
  let persisted = false;
  const controller = new NotificationsController(
    { recordDelivery: async () => { persisted = true; return { duplicate: false, matched: true }; } } as unknown as NotificationsService,
    { verifyWebhook: () => false, normalizeDeliveryEvent: () => delivery } as unknown as EmailSender,
  );
  await assert.rejects(() => controller.receive({ rawBody: Buffer.from("{}"), headers: {} }, "invalid", "wh_evt_1"),
    (error: unknown) => error instanceof NotFoundException);
  assert.equal(persisted, false);
});

test("verified delivery received before its outbox mapping gets a retryable response", async () => {
  const controller = new NotificationsController(
    { recordDelivery: async () => ({ duplicate: false, matched: false }) } as unknown as NotificationsService,
    { verifyWebhook: () => true, normalizeDeliveryEvent: () => delivery } as unknown as EmailSender,
  );
  await assert.rejects(() => controller.receive({ rawBody: Buffer.from("{}"), headers: {} }, "valid", "wh_evt_1"),
    (error: unknown) => error instanceof ServiceUnavailableException);
});
