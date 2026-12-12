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
  async uploadIfAbsent(object: StoredObject, signal?: AbortSignal): Promise<void> {
    const client = this.requireClient(); const key = validateKey(object.key);
    if (!object.contentType || object.contentType.length > 255 || !Buffer.isBuffer(object.body)) throw new ProviderError("R2", "validation", false);
    const command = new PutObjectCommand({ Bucket: this.config.bucket, Key: key, Body: object.body, ContentType: object.contentType, CacheControl: object.cacheControl, Metadata: normalizeMetadata(object.metadata), IfNoneMatch: "*" });
    try { await client.send(command, signal ? { abortSignal: signal } : undefined); }
    catch (error) { throw normalizeR2Error(error); }
  }
  async putRecoveryFence(key: string): Promise<void> {
    const client = this.requireClient();
    const command = new PutObjectCommand({ Bucket: this.config.bucket, Key: validateKey(key), Body: Buffer.from("Auray upload recovery fence. Do not delete without proving all legacy writers have stopped."), ContentType: "application/x-auray-recovery-fence", CacheControl: "no-store", Metadata: { "auray-recovery-fence": "v1" } });
    try { await client.send(command); }
    catch (error) { throw normalizeR2Error(error); }
  }
  async get(key: string): Promise<StoredObject> {
    const client = this.requireClient(); const safeKey = validateKey(key);
    try {
      const result = await client.send(new GetObjectCommand({ Bucket: this.config.bucket, Key: safeKey }));
      if (!result.Body) throw new ProviderError("R2", "terminal", false);
      const chunks: Uint8Array[] = []; for await (const chunk of result.Body as AsyncIterable<Uint8Array>) chunks.push(chunk);
      return { key: safeKey, body: Buffer.concat(chunks), contentType: result.ContentType ?? "application/octet-stream", metadata: result.Metadata };
    } catch (error) { throw normalizeR2Error(error); }
  }
  async delete(key: string): Promise<void> {
    const client = this.requireClient(); const command = new DeleteObjectCommand({ Bucket: this.config.bucket, Key: validateKey(key) });
    try { await client.send(command); }
    catch (error) { throw normalizeR2Error(error); }
  }
  private requireClient(): S3Commands {
    if (!this.client || !this.config.bucket) throw new ProviderError("R2", "configuration", false);
    return this.client;
  }
}
function normalizeR2Error(error: unknown): ProviderError {
  if (error instanceof ProviderError) return error;
  const record = typeof error === "object" && error !== null ? error as Record<string, unknown> : {};
  const name = typeof record.name === "string" ? record.name : "";
  const code = typeof record.Code === "string" ? record.Code : name;
  const metadata = typeof record.$metadata === "object" && record.$metadata !== null ? record.$metadata as Record<string, unknown> : {};
  const status = typeof metadata.httpStatusCode === "number" ? metadata.httpStatusCode : typeof record.statusCode === "number" ? record.statusCode : undefined;
  if (["NoSuchKey", "NoSuchBucket", "NotFound", "NotFoundException"].includes(code) || status === 404) return new ProviderError("R2", "terminal", false);
  if (status === 401 || status === 403 || ["AccessDenied", "InvalidAccessKeyId", "SignatureDoesNotMatch", "ExpiredToken"].includes(code)) return new ProviderError("R2", "permission", false);
  if (status === 400 || status === 422 || ["InvalidArgument", "InvalidRequest", "InvalidBucketName", "EntityTooLarge", "MetadataTooLarge", "InvalidDigest"].includes(code)) return new ProviderError("R2", "validation", false);
  if (status === 409 || status === 412) return new ProviderError("R2", "terminal", false);
  return new ProviderError("R2", "retryable", true);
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
