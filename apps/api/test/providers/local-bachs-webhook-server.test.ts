import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { once } from "node:events";
import { request as httpRequest } from "node:http";
import test from "node:test";
import { BachsPaymentGateway } from "../../src/providers/bachs.adapter.js";
import { createLocalBachsWebhookServer } from "../../src/providers/local-bachs-webhook-server.js";

const secret = "local-session-webhook-secret";

async function withServer(run: (url: string) => Promise<void>): Promise<void> {
  const server = createLocalBachsWebhookServer(new BachsPaymentGateway({ webhookSecret: secret }));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  try {
    await run(`http://127.0.0.1:${address.port}/webhooks/bachs`);
  } finally {
    server.close();
    await once(server, "close");
  }
}

function signedHeader(rawBody: Buffer, timestamp = String(Math.floor(Date.now() / 1000))): string {
  const signature = createHmac("sha256", secret).update(`${timestamp}.`).update(rawBody).digest("hex");
  return `t=${timestamp},v1=${signature}`;
}

test("local Bachs receiver accepts a valid event and safely acknowledges duplicate IDs without processing", async () => {
  await withServer(async (url) => {
    const rawBody = Buffer.from('{"id":"evt_local_1","type":"collection.succeeded","data":{"checkout_id":"chk_local_1","amount":"10.00","currency":"NGN"}}');
    const signature = signedHeader(rawBody);
    const expected = { received: true, verified: true, processed: false, eventId: "evt_local_1", type: "collection.succeeded", status: "succeeded" };
    for (let delivery = 0; delivery < 2; delivery += 1) {
      const response = await fetch(url, { method: "POST", headers: { "content-type": "application/json", "x-bachs-signature-v2": signature }, body: rawBody });
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), expected);
    }
  });
});

test("local Bachs receiver rejects invalid and stale signatures", async () => {
  await withServer(async (url) => {
    const rawBody = Buffer.from('{"id":"evt_local_2","type":"collection.succeeded","data":{}}');
    const invalid = await fetch(url, { method: "POST", headers: { "content-type": "application/json", "x-bachs-signature-v2": `t=${Math.floor(Date.now() / 1000)},v1=${"0".repeat(64)}` }, body: rawBody });
    assert.equal(invalid.status, 401);

    const staleTimestamp = String(Math.floor(Date.now() / 1000) - 301);
    const stale = await fetch(url, { method: "POST", headers: { "content-type": "application/json", "x-bachs-signature-v2": signedHeader(rawBody, staleTimestamp) }, body: rawBody });
    assert.equal(stale.status, 401);
  });
});

test("local Bachs receiver rejects malformed JSON and unrelated routes", async () => {
  await withServer(async (url) => {
    const malformed = Buffer.from("not-json");
    const badBody = await fetch(url, { method: "POST", headers: { "content-type": "application/json", "x-bachs-signature-v2": signedHeader(malformed) }, body: malformed });
    assert.equal(badBody.status, 400);

    const wrongPath = await fetch(url.replace("/webhooks/bachs", "/health"), { method: "POST", body: "{}" });
    assert.equal(wrongPath.status, 404);
  });
});

test("local Bachs receiver returns 413 for a chunked body that crosses the size limit", async () => {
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
