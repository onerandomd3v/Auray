import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { once } from "node:events";
import { request as httpRequest } from "node:http";
import test from "node:test";
import { SendByteEmailSender } from "../../src/providers/sendbyte.adapter.js";
import { createLocalSendByteWebhookServer } from "../../src/providers/local-sendbyte-webhook-server.js";

const secret = "local-sendbyte-webhook-secret";

async function withServer(run: (url: string) => Promise<void>): Promise<void> {
  const server = createLocalSendByteWebhookServer(new SendByteEmailSender(undefined, secret));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  try {
    await run(`http://127.0.0.1:${address.port}/webhooks/sendbyte`);
  } finally {
    server.close();
    await once(server, "close");
  }
}

function signedHeader(rawBody: Buffer, timestamp = String(Math.floor(Date.now() / 1000))): string {
  const digest = createHmac("sha256", secret).update(`${timestamp}.`).update(rawBody).digest("hex");
  return `t=${timestamp},v1=${digest}`;
}

test("local SendByte receiver verifies exact raw bytes and uses webhook-id for the normalized event", async () => {
  await withServer(async (url) => {
    const rawBody = Buffer.from('{ "type": "email.delivered", "data": { "email_id": "em_synthetic_1" } }');
    const response = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", "sendbyte-signature": signedHeader(rawBody), "webhook-id": "wh_evt_synthetic_1" },
      body: rawBody,
    });

    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      received: true,
      verified: true,
      processed: false,
      eventId: "wh_evt_synthetic_1",
      providerMessageId: "em_synthetic_1",
      status: "delivered",
      retryable: false,
    });
    assert.equal(response.headers.get("cache-control"), "no-store");
  });
});

test("local SendByte receiver rejects missing, altered, and expired signatures", async () => {
  await withServer(async (url) => {
    const body = Buffer.from('{"type":"email.bounced","data":{"email_id":"em_synthetic_2"}}');
    const headers = { "content-type": "application/json", "webhook-id": "wh_evt_synthetic_2" };

    const missing = await fetch(url, { method: "POST", headers, body });
    assert.equal(missing.status, 401);

    const alteredBody = Buffer.from(body.toString("utf8").replace("bounced", "delivered"));
    const altered = await fetch(url, {
      method: "POST",
      headers: { ...headers, "sendbyte-signature": signedHeader(body) },
      body: alteredBody,
    });
    assert.equal(altered.status, 401);

    const staleTimestamp = String(Math.floor(Date.now() / 1000) - 301);
    const expired = await fetch(url, {
      method: "POST",
      headers: { ...headers, "sendbyte-signature": signedHeader(body, staleTimestamp) },
      body,
    });
    assert.equal(expired.status, 401);
  });
});

test("local SendByte receiver rejects malformed payloads, invalid delivery IDs, and unrelated routes", async () => {
  await withServer(async (url) => {
    const malformed = Buffer.from("not-json");
    const badPayload = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", "sendbyte-signature": signedHeader(malformed), "webhook-id": "wh_evt_synthetic_3" },
      body: malformed,
    });
    assert.equal(badPayload.status, 400);

    const body = Buffer.from('{"type":"email.opened"}');
    const missingId = await fetch(url, {
      method: "POST",
      headers: { "sendbyte-signature": signedHeader(body) },
      body,
    });
    assert.equal(missingId.status, 400);

    const wrongPath = await fetch(url.replace("/webhooks/sendbyte", "/health"), { method: "POST", body: "{}" });
    assert.equal(wrongPath.status, 404);
  });
});

test("local SendByte receiver enforces the request body size limit", async () => {
  await withServer(async (url) => {
    const response = await new Promise<{ statusCode?: number; body: string }>((resolve, reject) => {
      const request = httpRequest(url, { method: "POST", headers: { "transfer-encoding": "chunked" } }, (incoming) => {
        let body = "";
        incoming.setEncoding("utf8");
        incoming.on("data", (chunk: string) => { body += chunk; });
        incoming.on("end", () => resolve({ statusCode: incoming.statusCode, body }));
      });
      request.on("error", reject);
      request.write(Buffer.alloc(600 * 1024, 0x61));
      request.write(Buffer.alloc(600 * 1024, 0x62));
      setTimeout(() => request.end("remaining request body"), 10);
    });

    assert.equal(response.statusCode, 413);
    assert.deepEqual(JSON.parse(response.body), { error: "Invalid webhook request." });
  });
});
