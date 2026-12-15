import { createHmac } from "node:crypto";
import { isIP } from "node:net";
import { createServer, request as proxyRequest } from "node:http";

const port = Number(process.env.PORT ?? 3002);
const target = new URL(process.env.ADMIN_ORIGIN ?? "http://admin:3001");
const publicOrigin = new URL(process.env.ADMIN_PUBLIC_ORIGIN ?? "https://admin.example.invalid");
const trustedCaddyPeer = canonicalAddress(process.env.ADMIN_PROXY_TRUSTED_CADDY_PEER ?? "");
const keyText = process.env.ADMIN_TRUSTED_PROXY_HMAC_KEY ?? "";
const key = Buffer.from(keyText, "base64url");
export const ADMIN_UPSTREAM_TIMEOUT_MS = 35_000;

if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid PORT");
if (target.protocol !== "http:" || !target.hostname || target.pathname !== "/") throw new Error("Invalid ADMIN_ORIGIN");
const allowedRequestHeaders = new Set([
  "accept", "accept-encoding", "accept-language", "cache-control", "content-length", "content-type", "cookie", "if-modified-since",
  "if-none-match", "origin", "pragma", "range", "referer", "user-agent", "sec-fetch-dest", "sec-fetch-mode", "sec-fetch-site",
  "sec-fetch-user", "x-csrf-token",
]);
const hopByHopHeaders = new Set([
  "connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "te", "trailer", "transfer-encoding", "upgrade",
]);

export function createAdminProxy({
  signingKey = key,
  adminOrigin = target,
  browserOrigin = publicOrigin,
  caddyPeer = trustedCaddyPeer,
} = {}) {
  if (browserOrigin.protocol !== "https:" || !browserOrigin.hostname || browserOrigin.pathname !== "/" || browserOrigin.search || browserOrigin.hash)
    throw new Error("ADMIN_PUBLIC_ORIGIN must be an HTTPS origin");
  if (!caddyPeer) throw new Error("ADMIN_PROXY_TRUSTED_CADDY_PEER must be an IP address");
  if (!Buffer.isBuffer(signingKey) || signingKey.length !== 32)
    throw new Error("ADMIN_TRUSTED_PROXY_HMAC_KEY must be a canonical 32-byte base64url key");
  if (signingKey === key && (!/^[A-Za-z0-9_-]{43}$/.test(keyText) || key.toString("base64url") !== keyText))
    throw new Error("ADMIN_TRUSTED_PROXY_HMAC_KEY must be a canonical 32-byte base64url key");
  return createServer((incoming, outgoing) => {
    if (incoming.url === "/health") {
      outgoing.writeHead(200, { "content-type": "text/plain", "cache-control": "no-store" });
      outgoing.end("ok");
      return;
    }
    const remotePeer = canonicalAddress(incoming.socket.remoteAddress ?? "");
    if (!remotePeer || remotePeer !== caddyPeer) {
      outgoing.writeHead(403, { "cache-control": "no-store" });
      outgoing.end();
      return;
    }

    const addressValues = incoming.headersDistinct["x-auray-client-address"];
    const address = addressValues?.length === 1 ? addressValues[0] : undefined;
    if (!address || !canonicalAddress(address)) {
      outgoing.writeHead(503, { "cache-control": "no-store", "content-type": "application/json" });
      outgoing.end('{"error":{"code":"TRUSTED_CLIENT_IDENTITY_UNAVAILABLE"}}');
      return;
    }

    const normalizedAddress = canonicalAddress(address);
    const signature = createHmac("sha256", signingKey)
      .update(`auray-admin-proxy-address-v1\0${normalizedAddress}`)
      .digest("base64url");
    const connectionHeaders = new Set(
      (incoming.headers.connection ?? "").split(",").map((header) => header.trim().toLowerCase()).filter(Boolean),
    );
    const headers = {};
    for (const [name, value] of Object.entries(incoming.headers)) {
      if (!allowedRequestHeaders.has(name) || hopByHopHeaders.has(name) || connectionHeaders.has(name)) continue;
      headers[name] = value;
    }
    headers.host = browserOrigin.host;
    headers["x-forwarded-host"] = browserOrigin.host;
    headers["x-forwarded-proto"] = browserOrigin.protocol.slice(0, -1);
    headers["x-auray-client-address"] = normalizedAddress;
    headers["x-auray-client-address-signature"] = signature;

    const requestPath = incoming.url ?? "/";
    const upstreamUrl = requestPath.startsWith("/") && !requestPath.startsWith("//")
      ? URL.parse(requestPath, adminOrigin)
      : null;
    if (!upstreamUrl || upstreamUrl.origin !== adminOrigin.origin) {
      outgoing.writeHead(400, { "cache-control": "no-store" });
      outgoing.end();
      return;
    }

    const upstream = proxyRequest(upstreamUrl, {
      method: incoming.method,
      headers,
    }, (response) => {
      outgoing.writeHead(response.statusCode ?? 502, response.headers);
      response.pipe(outgoing);
    });
    upstream.setTimeout(ADMIN_UPSTREAM_TIMEOUT_MS, () => upstream.destroy(new Error("Admin upstream timeout")));
    upstream.on("error", () => {
      if (!outgoing.headersSent) outgoing.writeHead(503, { "cache-control": "no-store" });
      outgoing.end();
    });
    incoming.pipe(upstream);
  });
}

export function canonicalAddress(address) {
  const family = isIP(address);
  if (family === 0) return null;
  if (family === 4) return address;
  const normalized = new URL(`http://[${address}]/`).hostname.slice(1, -1);
  const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(normalized);
  if (!mapped) return normalized;
  const high = Number.parseInt(mapped[1], 16);
  const low = Number.parseInt(mapped[2], 16);
  return `${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`;
}

if (process.argv[1] && new URL(import.meta.url).pathname === process.argv[1].replaceAll("\\", "/")) {
  createAdminProxy().listen(port, "0.0.0.0");
}
