import { parseTotpEncryptionKeyring } from "./admin-auth/totp-keyring.js";
import { parseCheckoutClientIpKeyRing } from "@auray/checkout-client-ip";

export interface RuntimeConfig {
  port: number;
  databaseUrl?: string;
  mcpEnabled: boolean;
}

export interface McpRouteConfiguration {
  resourceUri: string;
  issuerUri: string;
  adminOrigin: string;
  resourceMetadataPath: string;
  issuerPath: string;
  issuerMetadataPath: string;
  jsonParserExclusions: string[];
}

function exactHttpsUri(value: string | undefined, name: string): URL {
  try {
    const uri = new URL(value ?? "");
    if (uri.href !== value || uri.protocol !== "https:" || uri.username || uri.password || uri.search || uri.hash || uri.pathname === "/" || uri.pathname.endsWith("/")) throw new Error();
    return uri;
  } catch {
    throw new Error(`${name} must be an exact HTTPS URI with a path.`);
  }
}

function pathsOverlap(left: string, right: string): boolean {
  return left === right || left.startsWith(`${right}/`) || right.startsWith(`${left}/`);
}

/** Parses MCP routes only when enabled; both route mounting and parser exclusions use this result. */
export function loadMcpRouteConfiguration(env: NodeJS.ProcessEnv): McpRouteConfiguration | null {
  if (env.MCP_ENABLED !== "true") return null;
  const resource = exactHttpsUri(env.MCP_RESOURCE_URI, "MCP_RESOURCE_URI");
  const issuer = exactHttpsUri(env.MCP_OAUTH_ISSUER, "MCP_OAUTH_ISSUER");
  const adminOrigin = new URL(env.ADMIN_AUTH_ORIGIN ?? "");
  if (adminOrigin.protocol !== "https:" || adminOrigin.origin !== env.ADMIN_AUTH_ORIGIN || adminOrigin.username || adminOrigin.password || adminOrigin.search || adminOrigin.hash) {
    throw new Error("ADMIN_AUTH_ORIGIN must be an exact HTTPS origin when MCP_ENABLED=true.");
  }
  const reserved = ["/mcp", "/v1", "/health", "/ready", "/.well-known"];
  if (reserved.some((path) => pathsOverlap(issuer.pathname, path))) {
    throw new Error("MCP_OAUTH_ISSUER path must not overlap MCP, REST, health, readiness, or well-known routes.");
  }
  const resourceMetadataPath = "/.well-known/oauth-protected-resource/mcp";
  const issuerMetadataPath = `/.well-known/oauth-authorization-server${issuer.pathname}`;
  return {
    resourceUri: resource.href,
    issuerUri: issuer.href,
    adminOrigin: adminOrigin.origin,
    resourceMetadataPath,
    issuerPath: issuer.pathname,
    issuerMetadataPath,
    jsonParserExclusions: ["/mcp", resourceMetadataPath, issuer.pathname],
  };
}

function validKeyring(value: string | undefined): boolean {
  if (!value) return false;
  try {
    const entries = Object.entries(
      JSON.parse(value) as Record<string, unknown>,
    );
    return (
      entries.length >= 1 &&
      entries.length <= 2 &&
      entries.every(([id, secret]) => {
        if (
          !/^[A-Za-z_][A-Za-z0-9_-]{0,31}$/.test(id) ||
          typeof secret !== "string" ||
          !/^[A-Za-z0-9_-]{43}$/.test(secret)
        )
          return false;
        const decoded = Buffer.from(secret, "base64url");
        return (
          decoded.length === 32 && decoded.toString("base64url") === secret
        );
      })
    );
  } catch {
    return false;
  }
}

function validAdminOrigin(value: string | undefined): boolean {
  if (!value) return false;
  try {
    const parsed = new URL(value);
    return parsed.origin === value && parsed.protocol === "https:";
  } catch {
    return false;
  }
}

function validCustomerAuthConfiguration(env: NodeJS.ProcessEnv): boolean {
  if (!env.SENDBYTE_API_KEY || !env.SENDBYTE_FROM) return false;
  const secretValues: string[] = [];
  const collectRing = (encoded: string | undefined): boolean => {
    if (!encoded || !validKeyring(encoded)) return false;
    try {
      const parsed = JSON.parse(encoded) as Record<string, unknown>;
      const values = Object.values(parsed);
      if (values.some((value) => typeof value !== "string")) return false;
      secretValues.push(...values as string[]);
      return true;
    } catch { return false; }
  };
  const keyrings = [
    [env.CUSTOMER_OTP_HMAC_KEYS, env.CUSTOMER_OTP_HMAC_ACTIVE_KEY_ID],
    [env.CUSTOMER_DELIVERY_ENCRYPTION_KEYS, env.CUSTOMER_DELIVERY_ENCRYPTION_ACTIVE_KEY_ID],
    [env.CUSTOMER_RATE_LIMIT_HMAC_KEYS, env.CUSTOMER_RATE_LIMIT_HMAC_ACTIVE_KEY_ID],
  ] as const;
  for (const [encoded, activeId] of keyrings) {
    if (!encoded || !activeId || !/^[A-Za-z_][A-Za-z0-9_-]{0,31}$/.test(activeId)) return false;
    try {
      const parsed = JSON.parse(encoded) as Record<string, unknown>;
      if (Object.keys(parsed).length < 1 || Object.keys(parsed).length > 2 || !Object.hasOwn(parsed, activeId) || !validKeyring(encoded)) return false;
      if (!collectRing(encoded)) return false;
    } catch { return false; }
  }
  const bffKeys = env.CUSTOMER_AUTH_BFF_KEYS;
  try {
    const parsed = JSON.parse(bffKeys ?? "") as Record<string, unknown>;
    if (Object.keys(parsed).length < 1 || Object.keys(parsed).length > 2 || !validKeyring(bffKeys)) return false;
    if (!collectRing(bffKeys)) return false;
  } catch { return false; }
  const ipKey = env.CUSTOMER_CLIENT_IP_HMAC_KEY;
  if (!ipKey || !/^[A-Za-z0-9_-]{43}$/.test(ipKey) || Buffer.from(ipKey, "base64url").length !== 32 || Buffer.from(ipKey, "base64url").toString("base64url") !== ipKey) return false;
  secretValues.push(ipKey);
  for (const adminRing of [env.ADMIN_BFF_KEYS, env.ADMIN_AUTH_ENCRYPTION_KEYS]) {
    if (adminRing && !collectRing(adminRing)) return false;
  }
  if (new Set(secretValues).size !== secretValues.length) return false;
  const sendLimit15m = env.CUSTOMER_OTP_SEND_LIMIT_15M ?? "100";
  const sendLimitDaily = env.CUSTOMER_OTP_SEND_LIMIT_1D ?? "1000";
  if (!/^[1-9]\d{0,2}$/.test(sendLimit15m) || Number(sendLimit15m) > 100 || !/^[1-9]\d{0,3}$/.test(sendLimitDaily) || Number(sendLimitDaily) > 1_000) return false;
  const storefrontOrigin = env.AURAY_STOREFRONT_ORIGIN;
  try {
    const parsed = new URL(storefrontOrigin ?? "");
    if (parsed.origin !== storefrontOrigin || parsed.username || parsed.password || parsed.search || parsed.hash || parsed.pathname !== "/" || env.NODE_ENV === "production" && parsed.protocol !== "https:") return false;
  } catch { return false; }
  return true;
}

export function validateEnvironment(env: NodeJS.ProcessEnv): RuntimeConfig {
  const rawPort = env.PORT ?? "4000";
  if (!/^[0-9]+$/.test(rawPort)) {
    throw new Error("PORT must be an integer between 1 and 65535.");
  }
  const port = Number(rawPort);
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) {
    throw new Error("PORT must be an integer between 1 and 65535.");
  }

  const databaseUrl = env.DATABASE_URL?.trim();
  if (env.NODE_ENV === "production" && !databaseUrl) {
    throw new Error("DATABASE_URL is required in production.");
  }
  if (env.NODE_ENV === "production") {
    if (!validKeyring(env.ADMIN_BFF_KEYS))
      throw new Error(
        "ADMIN_BFF_KEYS must contain one current and at most one previous 32-byte base64url key.",
      );
    if (
      !parseTotpEncryptionKeyring(
        env.ADMIN_AUTH_ENCRYPTION_KEYS,
        env.ADMIN_AUTH_ENCRYPTION_ACTIVE_KEY_ID,
      )
    )
      throw new Error(
        "ADMIN_AUTH_ENCRYPTION_KEYS and ADMIN_AUTH_ENCRYPTION_ACTIVE_KEY_ID must identify one current and at most one previous 32-byte base64url key.",
      );
    if (!validAdminOrigin(env.ADMIN_AUTH_ORIGIN))
      throw new Error(
        "ADMIN_AUTH_ORIGIN must be the exact HTTPS admin origin.",
      );
    if (!parseCheckoutClientIpKeyRing(env.CHECKOUT_CLIENT_IP_HMAC_KEYS, env.CHECKOUT_CLIENT_IP_HMAC_ACTIVE_KEY_ID))
      throw new Error("CHECKOUT_CLIENT_IP_HMAC_KEYS and CHECKOUT_CLIENT_IP_HMAC_ACTIVE_KEY_ID must identify one current and at most one previous 32-byte base64url key.");
  }
  if (databaseUrl) {
    let parsed: URL;
    try {
      parsed = new URL(databaseUrl);
    } catch {
      throw new Error(
        "DATABASE_URL must be a valid PostgreSQL connection URL.",
      );
    }
    if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
      throw new Error("DATABASE_URL must use the PostgreSQL protocol.");
    }
    if (!parsed.hostname || parsed.pathname.length < 2) {
      throw new Error(
        "DATABASE_URL must include a PostgreSQL host and database name.",
      );
    }
  }
  if (env.MCP_ENABLED !== undefined && env.MCP_ENABLED !== "true" && env.MCP_ENABLED !== "false")
    throw new Error("MCP_ENABLED must be exactly true or false.");
  if (env.CUSTOMER_AUTH_ENABLED !== undefined && env.CUSTOMER_AUTH_ENABLED !== "true" && env.CUSTOMER_AUTH_ENABLED !== "false")
    throw new Error("CUSTOMER_AUTH_ENABLED must be exactly true or false.");
  if (env.CUSTOMER_ORDER_ACCESS_ENABLED !== undefined && env.CUSTOMER_ORDER_ACCESS_ENABLED !== "true" && env.CUSTOMER_ORDER_ACCESS_ENABLED !== "false")
    throw new Error("CUSTOMER_ORDER_ACCESS_ENABLED must be exactly true or false.");
  if (env.CUSTOMER_AUTH_ENABLED === "true" && !validCustomerAuthConfiguration(env))
    throw new Error("Customer authentication requires valid separate BFF, OTP, delivery-encryption, rate-limit and client-IP keys plus an exact storefront origin.");
  if (env.CUSTOMER_ORDER_ACCESS_ENABLED === "true") {
    const cursorKey = env.CUSTOMER_ORDER_CURSOR_HMAC_KEY;
    const decodedCursorKey = cursorKey && /^[A-Za-z0-9_-]{43}$/.test(cursorKey) ? Buffer.from(cursorKey, "base64url") : undefined;
    const customerSecrets = [env.CUSTOMER_OTP_HMAC_KEYS, env.CUSTOMER_DELIVERY_ENCRYPTION_KEYS, env.CUSTOMER_RATE_LIMIT_HMAC_KEYS, env.CUSTOMER_AUTH_BFF_KEYS]
      .flatMap((ring) => { try { return Object.values(JSON.parse(ring ?? "{}") as Record<string, unknown>); } catch { return []; } });
    if (env.CUSTOMER_AUTH_ENABLED !== "true" || !decodedCursorKey || decodedCursorKey.length !== 32 || decodedCursorKey.toString("base64url") !== cursorKey || customerSecrets.includes(cursorKey) || env.CUSTOMER_CLIENT_IP_HMAC_KEY === cursorKey)
      throw new Error("Customer order access requires enabled customer authentication and a separate 32-byte cursor key.");
  }
  const mcpRoutes = loadMcpRouteConfiguration(env);
  const mcpEnabled = mcpRoutes !== null;
  if (mcpRoutes) {
    if (!databaseUrl) throw new Error("DATABASE_URL is required when MCP_ENABLED=true.");
    const cookieKeys = (env.MCP_COOKIE_KEYS ?? "").split(",").map((entry) => entry.trim()).filter(Boolean);
    if (cookieKeys.length < 1 || cookieKeys.length > 2 || cookieKeys.some((key) => {
      if (!/^[A-Za-z0-9_-]{43}$/.test(key)) return true;
      const decoded = Buffer.from(key, "base64url");
      return decoded.length !== 32 || decoded.toString("base64url") !== key;
    })) throw new Error("MCP_COOKIE_KEYS must contain one current and at most one previous 32-byte base64url key.");
    try {
      const parsed = JSON.parse(env.MCP_OAUTH_JWKS ?? "") as { keys?: Array<Record<string, unknown>> };
      if (!Array.isArray(parsed.keys) || parsed.keys.length < 1 || parsed.keys.length > 3 || new Set(parsed.keys.map((key) => key.kid)).size !== parsed.keys.length || parsed.keys.some((key) => typeof key.kid !== "string" || (key.kty === "RSA" ? typeof key.d !== "string" || typeof key.n !== "string" || typeof key.e !== "string" : key.kty === "EC" ? typeof key.d !== "string" || typeof key.x !== "string" || typeof key.y !== "string" : key.kty === "OKP" ? typeof key.d !== "string" || typeof key.x !== "string" : true))) throw new Error();
    } catch {
      throw new Error("MCP_OAUTH_JWKS must contain one to three unique private signing JWKs.");
    }
  }
  return { port, ...(databaseUrl ? { databaseUrl } : {}), mcpEnabled };
}
