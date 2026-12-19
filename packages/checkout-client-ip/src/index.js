import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";

const HEADER_NAMES = ["x-auray-checkout-client-ip", "x-auray-checkout-issued-at", "x-auray-checkout-key-id", "x-auray-checkout-signature"];
const KEY_ID = /^[A-Za-z_][A-Za-z0-9_-]{0,31}$/;
const SIGNATURE = /^[A-Za-z0-9_-]{43}$/;

function header(headers, name) {
  const value = headers[name];
  return typeof value === "string" ? value : undefined;
}

export function parseCheckoutClientIpKeyRing(encoded, activeKeyId) {
  if (!encoded || !activeKeyId || !KEY_ID.test(activeKeyId)) return undefined;
  try {
    const record = JSON.parse(encoded);
    const entries = Object.entries(record);
    if (entries.length < 1 || entries.length > 2 || !Object.hasOwn(record, activeKeyId)) return undefined;
    const keys = new Map();
    for (const [id, value] of entries) {
      if (!KEY_ID.test(id) || typeof value !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(value)) return undefined;
      const key = Buffer.from(value, "base64url");
      if (key.length !== 32 || key.toString("base64url") !== value) return undefined;
      keys.set(id, key);
    }
    return { activeKeyId, keys };
  } catch { return undefined; }
}

export function canonicalCheckoutClientIp(address) {
  if (isIP(address) === 4) return address;
  if (isIP(address) !== 6) return undefined;
  try {
    const normalized = new URL(`http://[${address}]/`).hostname.slice(1, -1);
    const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(normalized);
    if (!mapped) return normalized;
    const high = Number.parseInt(mapped[1], 16);
    const low = Number.parseInt(mapped[2], 16);
    return `${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`;
  } catch { return undefined; }
}

function hashCredential(value) {
  return createHash("sha256").update(value ?? "", "utf8").digest("hex");
}

export function checkoutClientIpSigningPayload(input) {
  return ["auray-checkout-client-ip-v1", input.keyId, input.address, input.issuedAt, "POST", "/v1/checkouts", input.idempotencyKey,
    input.bffKeyId ?? "", hashCredential(input.bffKey), hashCredential(input.customerSession)].join("\0");
}

export function signCheckoutClientIp(address, idempotencyKey, credentials, env = process.env, nowSeconds = Math.floor(Date.now() / 1000)) {
  const canonical = address ? canonicalCheckoutClientIp(address.trim()) : undefined;
  const ring = parseCheckoutClientIpKeyRing(env.CHECKOUT_CLIENT_IP_HMAC_KEYS, env.CHECKOUT_CLIENT_IP_HMAC_ACTIVE_KEY_ID);
  if (!canonical || !ring) return undefined;
  const keyId = ring.activeKeyId;
  const issuedAt = String(nowSeconds);
  const payload = checkoutClientIpSigningPayload({ keyId, address: canonical, issuedAt, idempotencyKey,
    bffKeyId: credentials.bffKeyId, bffKey: credentials.bffKey, customerSession: credentials.session });
  const signature = createHmac("sha256", ring.keys.get(keyId)).update(payload).digest("base64url");
  return {
    "X-Auray-Checkout-Client-IP": canonical,
    "X-Auray-Checkout-Issued-At": issuedAt,
    "X-Auray-Checkout-Key-Id": keyId,
    "X-Auray-Checkout-Signature": signature,
  };
}

export function verifyCheckoutClientIpProof(headers, idempotencyKey, env, nowSeconds = Math.floor(Date.now() / 1000)) {
  const values = HEADER_NAMES.map((name) => header(headers, name));
  const present = values.some((value) => value !== undefined);
  if (!present) return { present: false, valid: false };
  const [address, issuedAt, keyId, signature] = values;
  if (!address || !issuedAt || !keyId || !signature || !KEY_ID.test(keyId) || !SIGNATURE.test(signature) || !/^(0|[1-9][0-9]{0,11})$/.test(issuedAt)) return { present: true, valid: false };
  const canonical = canonicalCheckoutClientIp(address);
  const issued = Number(issuedAt);
  const ring = parseCheckoutClientIpKeyRing(env.CHECKOUT_CLIENT_IP_HMAC_KEYS, env.CHECKOUT_CLIENT_IP_HMAC_ACTIVE_KEY_ID);
  const key = ring?.keys.get(keyId);
  if (!canonical || canonical !== address || !Number.isSafeInteger(issued) || issued < nowSeconds - 60 || issued > nowSeconds + 5 || !key) return { present: true, valid: false };
  const expected = createHmac("sha256", key).update(checkoutClientIpSigningPayload({
    keyId, address, issuedAt, idempotencyKey,
    bffKeyId: header(headers, "x-customer-bff-key-id"),
    bffKey: header(headers, "x-customer-bff-key"),
    customerSession: header(headers, "x-customer-session"),
  })).digest();
  const supplied = Buffer.from(signature, "base64url");
  if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) return { present: true, valid: false };
  return { present: true, valid: true, clientAddress: canonical };
}
