import test from "node:test";
import assert from "node:assert/strict";
import { createHmac, randomBytes } from "node:crypto";
import { createServer, request } from "node:http";
import { createConnection } from "node:net";

const key = randomBytes(32);
process.env.ADMIN_TRUSTED_PROXY_HMAC_KEY = key.toString("base64url");
process.env.ADMIN_PROXY_TRUSTED_CADDY_PEER = "127.0.0.1";
const { createAdminProxy, canonicalAddress, ADMIN_UPSTREAM_TIMEOUT_MS } = await import("./server.mjs");

test("Admin proxy deadline leaves time for the 30-second BFF request", () => {
  assert.equal(ADMIN_UPSTREAM_TIMEOUT_MS, 35_000);
});

function httpRequest(port, { headers = {}, localAddress = "127.0.0.1", path = "/" } = {}) {
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, path, localAddress, headers }, (response) => {
      const chunks = [];
      response.on("data", (chunk) => chunks.push(chunk));
      response.on("end", () => resolve({ status: response.statusCode, headers: response.headers, body: Buffer.concat(chunks).toString() }));
    });
    req.on("error", reject);
    req.end();
  });
}

function duplicateAddressRequest(port) {
  return new Promise((resolve, reject) => {
    const socket = createConnection({ host: "127.0.0.1", port, localAddress: "127.0.0.2" });
    const chunks = [];
    socket.on("connect", () => socket.write(
      "GET / HTTP/1.1\r\nHost: localhost\r\nX-Auray-Client-Address: 198.51.100.1\r\nX-Auray-Client-Address: 203.0.113.1\r\nConnection: close\r\n\r\n",
    ));
    socket.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
    socket.on("end", () => {
      const response = Buffer.concat(chunks).toString();
      resolve(Number(/^HTTP\/1\.1 (\d+)/.exec(response)?.[1]));
    });
    socket.on("error", reject);
  });
}

test("normalizes IPv4, IPv6 and IPv4-mapped IPv6 addresses", () => {
  assert.equal(canonicalAddress("203.0.113.4"), "203.0.113.4");
  assert.equal(canonicalAddress("2001:0DB8:0:0:0:0:0:1"), "2001:db8::1");
  assert.equal(canonicalAddress("::ffff:203.0.113.4"), "203.0.113.4");
  assert.equal(canonicalAddress("::ffff:cb00:7104"), "203.0.113.4");
  assert.equal(canonicalAddress("not-an-ip"), null);
});

test("signs trusted address, removes spoofed identity metadata, and preserves canonical Next origin", async (t) => {
  let captured;
  const admin = createServer((incoming, outgoing) => {
    captured = incoming.headers;
    outgoing.writeHead(200, { "content-type": "application/json" });
    outgoing.end("{}");
  });
  const adminPort = await new Promise((resolve) => admin.listen(0, "127.0.0.1", () => resolve(admin.address().port)));
  const signer = createAdminProxy({
    signingKey: key,
    adminOrigin: new URL(`http://127.0.0.1:${adminPort}`),
    browserOrigin: new URL("https://admin.example.test"),
    caddyPeer: "127.0.0.1",
  });
  const signerPort = await new Promise((resolve) => signer.listen(0, "127.0.0.1", () => resolve(signer.address().port)));
  t.after(() => { signer.close(); admin.close(); });

  const forged = {
    "x-auray-client-address": "203.0.113.4",
    "x-auray-client-address-signature": "forged-signature",
    "x-auray-client-id": "attacker-selected-id",
    "x-forwarded-for": "198.51.100.99",
    "x-forwarded-host": "attacker.example.test",
    "x-forwarded-proto": "http",
    "x-forwarded-client-cert": "attacker-cert",
    "x-real-ip": "198.51.100.98",
    forwarded: "for=198.51.100.97;host=attacker.example.test;proto=http",
    "cf-connecting-ip": "198.51.100.96",
    "cf-connecting-ipv6": "2001:db8::96",
    "true-client-ip": "198.51.100.93",
    "x-client-ip": "198.51.100.92",
    "x-authenticated-user": "attacker@example.test",
    "x-auth-request-user": "attacker@example.test",
    authorization: "Bearer forged",
    "x-envoy-external-address": "198.51.100.95",
    "x-original-forwarded-for": "198.51.100.94",
    connection: "x-private-hop",
    "x-private-hop": "remove-me",
    origin: "https://admin.example.test",
  };
  for (const path of ["http://admin.example.test/", "//admin.example.test/"]) {
    const rejected = await httpRequest(signerPort, { headers: forged, path });
    assert.equal(rejected.status, 400);
    assert.equal(rejected.headers["cache-control"], "no-store");
  }
  const parse = t.mock.method(URL, "parse", () => null);
  const unparseable = await httpRequest(signerPort, { headers: forged, path: "/invalid-target-fixture" });
  parse.mock.restore();
  assert.equal(unparseable.status, 400);
  assert.equal(unparseable.headers["cache-control"], "no-store");
  assert.equal(captured, undefined, "rejected targets do not reach the upstream");

  const response = await httpRequest(signerPort, { headers: forged, path: "/api/admin/auth/login" });
  assert.equal(response.status, 200);
  const normalized = "203.0.113.4";
  const expected = createHmac("sha256", key).update(`auray-admin-proxy-address-v1\0${normalized}`).digest("base64url");
  assert.equal(captured["x-auray-client-address"], normalized);
  assert.equal(captured["x-auray-client-address-signature"], expected);
  assert.equal(captured["x-auray-client-id"], undefined);
  for (const name of ["forwarded", "x-forwarded-for", "x-forwarded-client-cert", "x-real-ip", "cf-connecting-ip", "cf-connecting-ipv6", "true-client-ip", "x-client-ip", "x-authenticated-user", "x-auth-request-user", "authorization", "x-envoy-external-address", "x-original-forwarded-for", "x-private-hop"])
    assert.equal(captured[name], undefined, `${name} is removed`);
  assert.equal(captured["x-forwarded-host"], "admin.example.test");
  assert.equal(captured["x-forwarded-proto"], "https");
  assert.equal(captured.host, "admin.example.test");
  assert.equal(captured.origin, "https://admin.example.test");
});

test("rejects callers outside the Caddy network before inspecting headers", async (t) => {
  const signer = createAdminProxy({ signingKey: key, adminOrigin: new URL("http://127.0.0.1:1"), caddyPeer: "127.0.0.2" });
  const port = await new Promise((resolve) => signer.listen(0, "127.0.0.1", () => resolve(signer.address().port)));
  t.after(() => signer.close());
  const response = await httpRequest(port, { headers: { "x-auray-client-address": "203.0.113.4" } });
  assert.equal(response.status, 403);
});

test("rejects missing, malformed and duplicate trusted addresses from the Caddy peer", async (t) => {
  const signer = createAdminProxy({ signingKey: key, adminOrigin: new URL("http://127.0.0.1:1"), caddyPeer: "127.0.0.2" });
  const port = await new Promise((resolve) => signer.listen(0, "127.0.0.1", () => resolve(signer.address().port)));
  t.after(() => signer.close());
  const cases = [
    { headers: {}, expected: 503 },
    { headers: { "x-auray-client-address": "198.51.100.1, 203.0.113.1" }, expected: 503 },
  ];
  for (const testCase of cases) {
    const response = await httpRequest(port, { ...testCase, localAddress: "127.0.0.2" });
    assert.equal(response.status, testCase.expected);
  }
  assert.equal(await duplicateAddressRequest(port), 503);
});
