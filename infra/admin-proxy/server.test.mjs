import test from "node:test";
import assert from "node:assert/strict";
import { createHmac, randomBytes } from "node:crypto";
import { createServer } from "node:http";

const key = randomBytes(32);
process.env.ADMIN_TRUSTED_PROXY_HMAC_KEY = key.toString("base64url");
const { createAdminProxy, canonicalAddress } = await import("./server.mjs");

test("canonicalizes IPv4 and IPv6 addresses", () => {
  assert.equal(canonicalAddress("203.0.113.4"), "203.0.113.4");
  assert.equal(canonicalAddress("2001:0DB8:0:0:0:0:0:1"), "2001:db8::1");
  assert.equal(canonicalAddress("not-an-ip"), null);
});

test("overwrites forged signatures and signs the address from ingress", async (t) => {
  let captured;
  const admin = createServer((request, response) => {
    captured = request.headers;
    response.writeHead(200, { "content-type": "application/json" });
    response.end("{}");
  });
  const adminPort = await new Promise((resolve) => admin.listen(0, "127.0.0.1", () => resolve(admin.address().port)));
  const signer = createAdminProxy({ signingKey: key, adminOrigin: new URL(`http://127.0.0.1:${adminPort}`) });
  const signerPort = await new Promise((resolve) => signer.listen(0, "127.0.0.1", () => resolve(signer.address().port)));
  t.after(() => { signer.close(); admin.close(); });

  const address = "2001:0DB8:0:0:0:0:0:1";
  const response = await fetch(`http://127.0.0.1:${signerPort}/api/admin/login`, {
    headers: {
      "x-auray-client-address": address,
      "x-auray-client-address-signature": "forged-client-signature",
      "x-forwarded-for": "198.51.100.99",
    },
  });
  assert.equal(response.status, 200);
  const normalized = "2001:db8::1";
  const expected = createHmac("sha256", key).update(`auray-admin-proxy-address-v1\0${normalized}`).digest("base64url");
  assert.equal(captured["x-auray-client-address"], normalized);
  assert.equal(captured["x-auray-client-address-signature"], expected);
  assert.notEqual(captured["x-auray-client-address-signature"], "forged-client-signature");
  assert.equal(captured["x-forwarded-for"], "198.51.100.99");
});

test("rejects absent and malformed trusted client addresses", async (t) => {
  const signer = createAdminProxy({ signingKey: key, adminOrigin: new URL("http://127.0.0.1:1") });
  const port = await new Promise((resolve) => signer.listen(0, "127.0.0.1", () => resolve(signer.address().port)));
  t.after(() => signer.close());
  for (const headers of [{}, { "x-auray-client-address": "198.51.100.1, 203.0.113.1" }]) {
    const response = await fetch(`http://127.0.0.1:${port}/`, { headers });
    assert.equal(response.status, 503);
  }
});
