import { createHmac } from "node:crypto";
import { isIP } from "node:net";
import { createServer, request as proxyRequest } from "node:http";

const port = Number(process.env.PORT ?? 3002);
const target = new URL(process.env.ADMIN_ORIGIN ?? "http://admin:3001");
const keyText = process.env.ADMIN_TRUSTED_PROXY_HMAC_KEY ?? "";
const key = Buffer.from(keyText, "base64url");

if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid PORT");
if (target.protocol !== "http:" || !target.hostname || target.pathname !== "/") throw new Error("Invalid ADMIN_ORIGIN");
if (!/^[A-Za-z0-9_-]{43}$/.test(keyText) || key.length !== 32 || key.toString("base64url") !== keyText) {
  throw new Error("ADMIN_TRUSTED_PROXY_HMAC_KEY must be a canonical 32-byte base64url key");
}

export function createAdminProxy({ signingKey = key, adminOrigin = target } = {}) {
  return createServer((incoming, outgoing) => {
    if (incoming.url === "/health") {
      outgoing.writeHead(200, { "content-type": "text/plain", "cache-control": "no-store" });
      outgoing.end("ok");
      return;
    }
    const address = incoming.headers["x-auray-client-address"];
    if (typeof address !== "string" || isIP(address) === 0 || address.includes(",")) {
      outgoing.writeHead(503, { "cache-control": "no-store", "content-type": "application/json" });
      outgoing.end('{"error":{"code":"TRUSTED_CLIENT_IDENTITY_UNAVAILABLE"}}');
      return;
    }

    const normalizedAddress = canonicalAddress(address);
    const signature = createHmac("sha256", signingKey)
      .update(`auray-admin-proxy-address-v1\0${normalizedAddress}`)
      .digest("base64url");
    const headers = { ...incoming.headers };
    headers.host = adminOrigin.host;
    headers["x-auray-client-address"] = normalizedAddress;
    headers["x-auray-client-address-signature"] = signature;

    const requestPath = incoming.url ?? "/";
    const upstreamUrl = new URL(requestPath, adminOrigin);
    if (!requestPath.startsWith("/") || requestPath.startsWith("//") || upstreamUrl.origin !== adminOrigin.origin) {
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
    upstream.setTimeout(15_000, () => upstream.destroy(new Error("Admin upstream timeout")));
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
  return family === 4 ? address : new URL(`http://[${address}]/`).hostname.slice(1, -1);
}

if (process.argv[1] && new URL(import.meta.url).pathname === process.argv[1].replaceAll("\\", "/")) {
  createAdminProxy().listen(port, "0.0.0.0");
}
