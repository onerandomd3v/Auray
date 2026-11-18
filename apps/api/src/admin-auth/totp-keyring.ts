import { Buffer } from "node:buffer";

export interface TotpEncryptionKeyring {
  activeKeyId: string;
  keys: Map<string, Buffer>;
}

function decodeCanonicalBase64Url(value: string): Buffer | undefined {
  if (!/^[A-Za-z0-9_-]{43}$/.test(value)) return undefined;
  const decoded = Buffer.from(value, "base64url");
  return decoded.length === 32 && decoded.toString("base64url") === value
    ? decoded
    : undefined;
}

/** Parses the one canonical TOTP encryption keyring contract used by startup, runtime, and operator scripts. */
export function parseTotpEncryptionKeyring(
  encodedKeys: string | undefined,
  activeKeyId: string | undefined,
): TotpEncryptionKeyring | undefined {
  if (!encodedKeys || !activeKeyId) return undefined;
  try {
    const parsed = JSON.parse(encodedKeys) as unknown;
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
      return undefined;
    const entries = Object.entries(parsed);
    if (entries.length < 1 || entries.length > 2) return undefined;
    const keys = new Map<string, Buffer>();
    for (const [id, encoded] of entries) {
      if (!/^[A-Za-z_][A-Za-z0-9_-]{0,31}$/.test(id) || typeof encoded !== "string")
        return undefined;
      const key = decodeCanonicalBase64Url(encoded);
      if (!key) return undefined;
      keys.set(id, key);
    }
    if (!keys.has(activeKeyId)) return undefined;
    return { activeKeyId, keys };
  } catch {
    return undefined;
  }
}
