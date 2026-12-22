import assert from "node:assert/strict";
import test from "node:test";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createHmac, randomBytes } from "node:crypto";
import { createServer, request, type IncomingMessage, type Server } from "node:http";
import { request as httpsRequest } from "node:https";
import { AddressInfo } from "node:net";
import { resolve } from "node:path";
import { loginRoute, verifyMfaRoute } from "../../src/server/admin-auth-routes";
import { adminCookieNames } from "../../src/server/admin-bff";

const token = () => randomBytes(32).toString("base64url");
const proxyKey = randomBytes(32);
const bffKey = randomBytes(32);
const clientKey = randomBytes(32);
const challenge = token();
const challengeCsrf = token();
const session = token();
const sessionCsrf = token();
const realCaddyRuntime = process.env.AURAY_TEST_REAL_CADDY === "true";
const publicOrigin = realCaddyRuntime ? "https://admin.example.invalid" : "https://admin.example.test";
const expectedClientAddress = realCaddyRuntime ? "203.0.113.4" : "127.0.0.3";
let caddyHttpsPort = 443;

type ProxyFactory = (options: {
  signingKey: Buffer;
  adminOrigin: URL;
  browserOrigin: URL;
  caddyPeer: string;
}) => Server;

function listen(server: Server, host: string): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, host, () => resolve((server.address() as AddressInfo).port));
  });
}

function listenAt(server: Server, host: string, port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => resolve((server.address() as AddressInfo).port));
  });
}

async function unusedPort(host: string): Promise<number> {
  const server = createServer();
  const port = await listen(server, host);
  await closeServerBounded(server);
  return port;
}

async function bodyText(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString("utf8");
}

function requestThrough(host: string, port: number, path: string, headers: Record<string, string>, body?: string, localAddress = "127.0.0.3") {
  return new Promise<{ status: number; headers: import("node:http").IncomingHttpHeaders; body: string }>((resolve, reject) => {
    const outbound = request({ host, port, path, method: "POST", headers, localAddress }, (response) => {
      const chunks: Buffer[] = [];
      response.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
      response.on("end", () => resolve({ status: response.statusCode ?? 0, headers: response.headers, body: Buffer.concat(chunks).toString("utf8") }));
    });
    outbound.on("error", reject);
    outbound.setTimeout(5_000, () => outbound.destroy(new Error("HTTP test request timed out")));
    if (body !== undefined) outbound.write(body);
    outbound.end();
  });
}

function requestThroughCaddy(port: number, path: string, headers: Record<string, string>, body: string) {
  return new Promise<{ status: number; headers: import("node:http").IncomingHttpHeaders; body: string }>((resolve, reject) => {
    const outbound = httpsRequest({
      host: "127.0.0.1",
      port,
      path,
      method: "POST",
      headers,
      servername: "admin.example.invalid",
      rejectUnauthorized: false,
      localAddress: "127.0.0.1",
    }, (response) => {
      const chunks: Buffer[] = [];
      response.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
      response.on("end", () => resolve({ status: response.statusCode ?? 0, headers: response.headers, body: Buffer.concat(chunks).toString("utf8") }));
    });
    outbound.on("error", reject);
    outbound.setTimeout(5_000, () => outbound.destroy(new Error("Caddy HTTP integration request timed out")));
    outbound.write(body);
    outbound.end();
  });
}

async function waitForCaddy(child: ChildProcess, port: number, recentLogs: () => string): Promise<void> {
  for (let attempt = 0; attempt < 30; attempt += 1) {
    if (child.exitCode !== null) throw new Error(`Caddy exited before readiness (${child.exitCode}): ${recentLogs()}`);
    try {
      const response = await new Promise<number>((resolve, reject) => {
        const probe = httpsRequest({
          host: "127.0.0.1",
          port,
          path: "/health",
          method: "GET",
          headers: { host: "admin.example.invalid" },
          servername: "admin.example.invalid",
          rejectUnauthorized: false,
          localAddress: "127.0.0.1",
        }, (result) => { result.resume(); result.on("end", () => resolve(result.statusCode ?? 0)); });
        probe.on("error", reject);
        probe.setTimeout(1_000, () => probe.destroy(new Error("Caddy readiness timeout")));
        probe.end();
      });
      if (response === 200) return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
  throw new Error(`Caddy did not become ready for the HTTP trust-boundary test: ${recentLogs()}`);
}

async function closeServerBounded(server: Server): Promise<void> {
  await new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, 2_000);
    timer.unref();
    server.close(() => { clearTimeout(timer); resolve(); });
    server.closeAllConnections();
  });
}

test("Caddy trust-boundary HTTP harness carries login and MFA through signer and real BFF routes", { timeout: 20_000 }, async (t) => {
  const { createAdminProxy } = await import("../../../../../infra/admin-proxy/server.mjs") as unknown as { createAdminProxy: ProxyFactory };
  let apiCalls = 0;
  let clientId: string | undefined;
  const api = createServer(async (incoming, outgoing) => {
    apiCalls += 1;
    const headers = incoming.headers;
    assert.equal(headers["x-auray-bff-key"], bffKey.toString("base64url"));
    assert.equal(headers["x-forwarded-for"], undefined);
    assert.equal(headers["x-real-ip"], undefined);
    assert.equal(headers.forwarded, undefined);
    assert.equal(headers["x-auray-client-address"], undefined);
    assert.equal(headers["x-auray-client-address-signature"], undefined);
    assert.equal(headers["x-auray-client-id"], clientId ?? headers["x-auray-client-id"]);
    assert.match(String(headers["x-auray-client-id"]), /^[A-Za-z0-9_-]{43}$/);
    const expectedClientId = createHmac("sha256", clientKey).update(`auray-admin-client-v1\0${expectedClientAddress}`).digest("base64url");
    assert.equal(headers["x-auray-client-id"], expectedClientId);
    clientId ??= String(headers["x-auray-client-id"]);

    const body = JSON.parse(await bodyText(incoming)) as Record<string, unknown>;
    const payload = incoming.url === "/v1/admin/auth/login"
      ? { data: { nextStep: "verify", challengeToken: challenge, challengeCsrfToken: challengeCsrf, expiresInSeconds: 300 } }
      : { data: { sessionToken: session, csrfToken: sessionCsrf, idleTimeoutSeconds: 43_200 } };
    if (incoming.url === "/v1/admin/auth/login") assert.equal(body.email, "owner@example.test");
    else {
      assert.equal(incoming.url, "/v1/admin/auth/mfa/verify");
      assert.equal(body.challengeToken, challenge);
      assert.equal(headers["x-csrf-token"], challengeCsrf);
    }
    outgoing.writeHead(200, { "content-type": "application/json" });
    outgoing.end(JSON.stringify(payload));
  });
  const apiPort = await listen(api, "127.0.0.1");

  const env: NodeJS.ProcessEnv = {
    NODE_ENV: "production",
    ADMIN_API_ORIGIN: "https://api.example.test",
    ADMIN_PUBLIC_ORIGIN: publicOrigin,
    ADMIN_API_PRIVATE_NETWORK_VERIFIED: "true",
    ADMIN_BFF_KEY_ID: "current",
    ADMIN_BFF_KEY: bffKey.toString("base64url"),
    ADMIN_CLIENT_ID_HMAC_KEY: clientKey.toString("base64url"),
    ADMIN_TRUSTED_PROXY_HMAC_KEY: proxyKey.toString("base64url"),
  };
  const admin = createServer(async (incoming, outgoing) => {
    const rawBody = await bodyText(incoming);
    const headers = new Headers();
    for (const [name, value] of Object.entries(incoming.headers)) {
      if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(", ") : value);
    }
    if (headers.has("x-forwarded-host")) {
      assert.equal(headers.get("host"), new URL(publicOrigin).host);
      assert.equal(headers.get("x-forwarded-host"), new URL(publicOrigin).host);
      assert.equal(headers.get("x-forwarded-proto"), "https");
    }
    const bffRequest = new Request(`${publicOrigin}${incoming.url ?? "/"}`, {
      method: incoming.method,
      headers,
      ...(rawBody ? { body: rawBody } : {}),
    });
    const fetcher: typeof fetch = (input, init) => {
      const upstream = new URL(String(input));
      return fetch(`http://127.0.0.1:${apiPort}${upstream.pathname}${upstream.search}`, init);
    };
    const response = incoming.url === "/api/admin/auth/login"
      ? await loginRoute(bffRequest, { env, fetcher })
      : await verifyMfaRoute(bffRequest, { env, fetcher });
    const responseHeaders: Record<string, string | string[]> = Object.fromEntries(response.headers.entries());
    const cookies = response.headers.getSetCookie();
    if (cookies.length) responseHeaders["set-cookie"] = cookies;
    outgoing.writeHead(response.status, responseHeaders);
    outgoing.end(await response.text());
  });
  const adminPort = await listen(admin, "127.0.0.1");

  const signer = createAdminProxy({
    signingKey: proxyKey,
    adminOrigin: new URL(`http://127.0.0.1:${adminPort}`),
    browserOrigin: new URL(publicOrigin),
    caddyPeer: realCaddyRuntime ? "127.0.0.1" : "127.0.0.2",
  });
  const signerPort = realCaddyRuntime ? await listenAt(signer, "127.0.0.1", 3002) : await listen(signer, "127.0.0.1");

  let caddy: Server | undefined;
  let caddyProcess: ChildProcess | undefined;
  let caddyLogs = "";
  const caddyContainerName = `auray-caddy-e2e-${process.pid}`;
  t.after(async () => {
    if (caddyProcess) {
      caddyProcess.kill("SIGTERM");
      const removal = spawnSync("docker", ["rm", "-f", caddyContainerName], { stdio: "ignore", timeout: 10_000 });
      if (removal.error) caddyProcess.kill("SIGKILL");
      if (caddyProcess.exitCode === null) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 2_000);
          timer.unref();
          caddyProcess?.once("exit", () => { clearTimeout(timer); resolve(); });
        });
        if (caddyProcess.exitCode === null) caddyProcess.kill("SIGKILL");
      }
    }
    await Promise.all([api, admin, signer, ...(caddy ? [caddy] : [])].map(closeServerBounded));
  });
  if (realCaddyRuntime) {
    const workspaceRoot = resolve(process.cwd(), "../../..");
    const certPath = process.env.CADDY_TEST_CERT_PATH;
    const keyPath = process.env.CADDY_TEST_KEY_PATH;
    if (!certPath || !keyPath) throw new Error("CADDY_TEST_CERT_PATH and CADDY_TEST_KEY_PATH are required for real Caddy integration");
    const caddyHttpPort = await unusedPort("0.0.0.0");
    caddyHttpsPort = await unusedPort("0.0.0.0");
    caddyProcess = spawn("docker", [
      "run", "--rm", "--name", caddyContainerName, "--network", "host", "--add-host=admin-proxy:127.0.0.1",
      "-e", "STOREFRONT_HOST=shop.example.invalid",
      "-e", "ADMIN_HOST=admin.example.invalid",
      "-e", "API_HOST=api.example.invalid",
      "-e", `AURAY_CADDY_HTTP_PORT=${caddyHttpPort}`,
      "-e", `AURAY_CADDY_HTTPS_PORT=${caddyHttpsPort}`,
      "-e", "CADDY_TRUSTED_PROXY_CIDRS=127.0.0.1/32 ::1/128",
      "-e", "CADDY_ORIGIN_CERT_FILE=/run/secrets/caddy-origin.crt",
      "-e", "CADDY_ORIGIN_KEY_FILE=/run/secrets/caddy-origin.key",
      "-v", `${resolve(workspaceRoot, "infra/Caddyfile")}:/etc/caddy/Caddyfile:ro`,
      "-v", `${certPath}:/run/secrets/caddy-origin.crt:ro`,
      "-v", `${keyPath}:/run/secrets/caddy-origin.key:ro`,
      "caddy:2.11.9-alpine", "caddy", "run", "--config", "/etc/caddy/Caddyfile", "--adapter", "caddyfile",
    ], { stdio: ["ignore", "pipe", "pipe"] });
    const appendLogs = (chunk: Buffer) => { caddyLogs = (caddyLogs + chunk.toString()).slice(-4_000); };
    caddyProcess.stdout?.on("data", appendLogs);
    caddyProcess.stderr?.on("data", appendLogs);
    await waitForCaddy(caddyProcess, caddyHttpsPort, () => caddyLogs);
  } else {
    // Local HTTP Caddy-boundary harness for environments without Docker.
    caddy = createServer((incoming, outgoing) => {
      const headers = { ...incoming.headers, "x-auray-client-address": incoming.socket.remoteAddress ?? "" };
      const upstream = request({
        host: "127.0.0.1",
        port: signerPort,
        path: incoming.url,
        method: incoming.method,
        headers,
        localAddress: "127.0.0.2",
      }, (response) => {
        outgoing.writeHead(response.statusCode ?? 502, response.headers);
        response.pipe(outgoing);
      });
      upstream.on("error", () => { outgoing.writeHead(502); outgoing.end(); });
      incoming.pipe(upstream);
    });
  }
  const caddyPort = caddy ? await listen(caddy, "127.0.0.1") : 443;
  const forgedHeaders = {
    host: realCaddyRuntime ? "admin.example.invalid" : "attacker.example.test",
    origin: publicOrigin,
    "content-type": "application/json",
    "x-forwarded-for": "198.51.100.99",
    "x-forwarded-host": "attacker.example.test",
    "x-forwarded-proto": "http",
    "x-real-ip": "198.51.100.98",
    forwarded: "for=198.51.100.97;host=attacker.example.test;proto=http",
    "cf-connecting-ip": "198.51.100.96",
    "x-auray-client-id": "attacker-selected-client-id",
    "x-auray-client-address": "198.51.100.95",
    "x-auray-client-address-signature": "attacker-selected-signature",
  };
  const loginBody = JSON.stringify({
    email: "owner@example.test",
    password: "correct horse battery staple",
  });
  const login = realCaddyRuntime
    ? await requestThroughCaddy(caddyHttpsPort, "/api/admin/auth/login", { ...forgedHeaders, "cf-connecting-ip": expectedClientAddress }, loginBody)
    : await requestThrough("127.0.0.1", caddyPort, "/api/admin/auth/login", forgedHeaders, loginBody);
  assert.equal(login.status, 200, login.body);
  assert.match(login.body, /"nextStep":"verify"/);
  assert.equal(apiCalls, 1);

  const setCookies = login.headers["set-cookie"];
  assert.ok(Array.isArray(setCookies));
  const challengeCookie = setCookies.find((cookie) => cookie.startsWith(`${adminCookieNames.challenge}=`));
  const csrfCookie = setCookies.find((cookie) => cookie.startsWith(`${adminCookieNames.csrf}=`));
  assert.ok(challengeCookie);
  assert.ok(csrfCookie);
  const cookieHeader = `${challengeCookie.split(";")[0]}; ${csrfCookie.split(";")[0]}`;
  const mfaHeaders = {
    ...forgedHeaders,
    cookie: cookieHeader,
    "x-csrf-token": challengeCsrf,
    ...(realCaddyRuntime ? { "cf-connecting-ip": expectedClientAddress } : {}),
  };
  const mfa = realCaddyRuntime
    ? await requestThroughCaddy(caddyHttpsPort, "/api/admin/auth/mfa/verify", mfaHeaders, JSON.stringify({ code: "123456" }))
    : await requestThrough("127.0.0.1", caddyPort, "/api/admin/auth/mfa/verify", mfaHeaders, JSON.stringify({ code: "123456" }));
  assert.equal(mfa.status, 200, mfa.body);
  assert.equal(apiCalls, 2);
  assert.ok(clientId);
  assert.match(mfa.headers["set-cookie"]?.toString() ?? "", new RegExp(adminCookieNames.session));

  const directIdentities: Array<Record<string, string>> = [
    { "x-auray-client-address": "127.0.0.3" },
    {
      "x-auray-client-address": "127.0.0.3",
      "x-auray-client-address-signature": "incorrect-signature",
      "x-auray-client-id": "attacker-selected-client-id",
    },
  ];
  for (const directIdentity of directIdentities) {
    const direct = await requestThrough("127.0.0.1", adminPort, "/api/admin/auth/login", {
      host: new URL(publicOrigin).host,
      origin: publicOrigin,
      "content-type": "application/json",
      ...directIdentity,
    }, JSON.stringify({ email: "owner@example.test", password: "correct horse battery staple" }));
    assert.equal(direct.status, 503, direct.body);
  }
  assert.equal(apiCalls, 2, "direct BFF requests without a valid signer proof never reach the owner API");
});
