import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { ProviderError, type ObjectStorage, type StoredObject } from "./contracts.js";

export interface R2Config { endpoint?: string; bucket?: string; accessKeyId?: string; secretAccessKey?: string; }
type S3Commands = Pick<S3Client, "send">;

export class R2ObjectStorage implements ObjectStorage {
  private readonly client: S3Commands | undefined;
  constructor(private readonly config: R2Config, client?: S3Commands) {
    if (client) this.client = client;
    else if (config.endpoint && config.bucket && config.accessKeyId && config.secretAccessKey) {
      this.client = new S3Client({ region: "auto", endpoint: validateEndpoint(config.endpoint), credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey } });
    }
  }
  async upload(object: StoredObject): Promise<void> {
    const client = this.requireClient(); const key = validateKey(object.key);
    if (!object.contentType || object.contentType.length > 255 || !Buffer.isBuffer(object.body)) throw new ProviderError("R2", "validation", false);
    try { await client.send(new PutObjectCommand({ Bucket: this.config.bucket, Key: key, Body: object.body, ContentType: object.contentType, Metadata: normalizeMetadata(object.metadata) })); }
    catch { throw new ProviderError("R2", "retryable", true); }
  }
  async get(key: string): Promise<StoredObject> {
    const client = this.requireClient(); const safeKey = validateKey(key);
    try {
      const result = await client.send(new GetObjectCommand({ Bucket: this.config.bucket, Key: safeKey }));
      if (!result.Body) throw new ProviderError("R2", "terminal", false);
      const chunks: Uint8Array[] = []; for await (const chunk of result.Body as AsyncIterable<Uint8Array>) chunks.push(chunk);
      return { key: safeKey, body: Buffer.concat(chunks), contentType: result.ContentType ?? "application/octet-stream", metadata: result.Metadata };
    } catch (error) { if (error instanceof ProviderError) throw error; throw new ProviderError("R2", "retryable", true); }
  }
  async delete(key: string): Promise<void> {
    const client = this.requireClient();
    try { await client.send(new DeleteObjectCommand({ Bucket: this.config.bucket, Key: validateKey(key) })); }
    catch { throw new ProviderError("R2", "retryable", true); }
  }
  private requireClient(): S3Commands {
    if (!this.client || !this.config.bucket) throw new ProviderError("R2", "configuration", false);
    return this.client;
  }
}
function validateKey(key: string): string {
  if (typeof key !== "string" || key.length > 512 || !/^products\/[A-Za-z0-9][A-Za-z0-9/_-]*\.[A-Za-z0-9]{1,12}$/.test(key) || key.split("/").some((part) => part === "." || part === ".." || part === "")) throw new ProviderError("R2", "validation", false);
  return key;
}
function validateEndpoint(value: string): string {
  try { const url = new URL(value); if (url.protocol !== "https:" || url.username || url.password) throw new Error(); return url.toString().replace(/\/$/, ""); }
  catch { throw new ProviderError("R2", "configuration", false); }
}
function normalizeMetadata(metadata?: Record<string, string>): Record<string, string> | undefined {
  if (!metadata) return undefined;
  const entries = Object.entries(metadata);
  if (entries.length > 20 || entries.some(([key, value]) => !/^[a-z0-9-]{1,128}$/i.test(key) || typeof value !== "string" || value.length > 1024)) throw new ProviderError("R2", "validation", false);
  return Object.fromEntries(entries);
}
