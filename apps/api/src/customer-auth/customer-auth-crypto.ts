import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export interface CustomerKeyring {
  activeKeyId: string;
  keys: Map<string, Buffer>;
}

function decodeKey(value: unknown): Buffer | undefined {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(value)) return undefined;
  const decoded = Buffer.from(value, "base64url");
  return decoded.length === 32 && decoded.toString("base64url") === value ? decoded : undefined;
}

export function parseCustomerKeyring(encoded: string | undefined, activeKeyId: string | undefined): CustomerKeyring | undefined {
  if (!encoded || !activeKeyId) return undefined;
  try {
    const parsed = JSON.parse(encoded) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
    const entries = Object.entries(parsed);
    if (entries.length < 1 || entries.length > 2) return undefined;
    const keys = new Map<string, Buffer>();
    for (const [id, value] of entries) {
      const key = decodeKey(value);
      if (!/^[A-Za-z_][A-Za-z0-9_-]{0,31}$/.test(id) || !key) return undefined;
      if ([...keys.values()].some((existing) => timingSafeEqual(existing, key))) return undefined;
      keys.set(id, key);
    }
    return keys.has(activeKeyId) ? { activeKeyId, keys } : undefined;
  } catch {
    return undefined;
  }
}

export function parseCustomerBffKeyring(encoded: string | undefined): Map<string, Buffer> {
  try {
    const parsed = JSON.parse(encoded ?? "") as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return new Map();
    const entries = Object.entries(parsed);
    if (entries.length < 1 || entries.length > 2) return new Map();
    const keys = new Map<string, Buffer>();
    for (const [id, value] of entries) {
      const key = decodeKey(value);
      if (!/^[A-Za-z_][A-Za-z0-9_-]{0,31}$/.test(id) || !key) return new Map();
      if ([...keys.values()].some((existing) => timingSafeEqual(existing, key))) return new Map();
      keys.set(id, key);
    }
    return keys;
  } catch {
    return new Map();
  }
}

export function hashSecret(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

export function createOtpMac(key: Buffer, challengeId: string, flowHash: string, email: string, code: string): string {
  return createHmac("sha256", key).update(`auray-customer-otp-v1\0customer_sign_in\0${challengeId}\0${flowHash}\0${email}\0${code}`, "utf8").digest("hex");
}

export function safeEqualHex(expectedHex: string, suppliedHex: string): boolean {
  if (!/^[0-9a-f]{64}$/.test(expectedHex) || !/^[0-9a-f]{64}$/.test(suppliedHex)) return false;
  return timingSafeEqual(Buffer.from(expectedHex, "hex"), Buffer.from(suppliedHex, "hex"));
}

function deliveryAad(challengeId: string, flowHash: string, email: string): Buffer {
  return Buffer.from(`auray-customer-delivery-v1\0customer_sign_in\0${challengeId}\0${flowHash}\0${email}`, "utf8");
}

export function encryptDeliveryMaterial(key: Buffer, challengeId: string, flowHash: string, email: string, code: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(deliveryAad(challengeId, flowHash, email));
  const encrypted = Buffer.concat([cipher.update(code, "utf8"), cipher.final()]);
  return [iv, cipher.getAuthTag(), encrypted].map((part) => part.toString("base64url")).join(".");
}

export function decryptDeliveryMaterial(key: Buffer, challengeId: string, flowHash: string, email: string, value: string): string | undefined {
  try {
    const [ivPart, tagPart, dataPart, ...rest] = value.split(".");
    if (!ivPart || !tagPart || !dataPart || rest.length || !/^[A-Za-z0-9_-]+$/.test(ivPart) || !/^[A-Za-z0-9_-]+$/.test(tagPart) || !/^[A-Za-z0-9_-]+$/.test(dataPart)) return undefined;
    const iv = Buffer.from(ivPart, "base64url");
    const tag = Buffer.from(tagPart, "base64url");
    const data = Buffer.from(dataPart, "base64url");
    if (iv.length !== 12 || tag.length !== 16 || data.length !== 6) return undefined;
    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAAD(deliveryAad(challengeId, flowHash, email));
    decipher.setAuthTag(tag);
    const code = Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
    return /^\d{6}$/.test(code) ? code : undefined;
  } catch {
    return undefined;
  }
}

export function randomToken(): string {
  return randomBytes(32).toString("base64url");
}

export function signClientIp(key: Buffer, address: string): string {
  return createHmac("sha256", key).update(`auray-customer-client-ip-v1\0${address}`, "utf8").digest("base64url");
}

export function verifyClientIpSignature(key: Buffer, address: string, signature: string): boolean {
  if (!/^[A-Za-z0-9_-]{43}$/.test(signature)) return false;
  const expected = Buffer.from(signClientIp(key, address), "base64url");
  const supplied = Buffer.from(signature, "base64url");
  return supplied.length === expected.length && timingSafeEqual(expected, supplied);
}
