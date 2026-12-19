import { SendByte, SendByteError, verifyWebhookSignature } from "@sendbyte/node";
import { ProviderError, type EmailDeliveryEvent, type EmailMessage, type EmailSender, type EmailSendResult } from "./contracts.js";

const SENDBYTE_REQUEST_TIMEOUT_MS = 30_000;
const SENDBYTE_MAX_ATTEMPTS = 3;

export class SendByteEmailSender implements EmailSender {
  private readonly client: SendByte | undefined;
  private readonly singleAttemptClient: SendByte | undefined;
  constructor(apiKey?: string, private readonly webhookSecret?: string, client?: SendByte) {
    if (apiKey) {
      const options = { timeoutMs: SENDBYTE_REQUEST_TIMEOUT_MS, fetch: withBoundedResponseBody(fetch, SENDBYTE_REQUEST_TIMEOUT_MS) };
      this.client = client ?? new SendByte(apiKey, { ...options, maxAttempts: SENDBYTE_MAX_ATTEMPTS });
      this.singleAttemptClient = client ? undefined : new SendByte(apiKey, { ...options, maxAttempts: 1 });
    }
  }

  async sendTransactional(message: EmailMessage): Promise<EmailSendResult> {
    const client = message.maxAttempts === 1 ? this.singleAttemptClient ?? this.client : this.client;
    if (!client) throw new ProviderError("SendByte", "configuration", false);
    try {
      const result = await client.emails.send({ from: message.from, to: message.to, subject: message.subject, html: message.html, idempotency_key: message.idempotencyKey });
      if (!result.id) throw new ProviderError("SendByte", "terminal", false);
      return { providerMessageId: result.id };
    } catch (error) {
      if (error instanceof ProviderError) throw error;
      if (error instanceof SendByteError) {
        const status = error.status;
        const retryable = status === 0 || status === 408 || status === 429 || status >= 500;
        throw new ProviderError("SendByte", status === 401 || status === 403 ? "permission" : retryable ? "retryable" : "terminal", retryable);
      }
      throw new ProviderError("SendByte", "retryable", true);
    }
  }

  verifyWebhook(rawBody: Buffer, signature: string | undefined, _timestamp?: string): boolean {
    void _timestamp;
    const secret = this.webhookSecret;
    if (!secret || !Buffer.isBuffer(rawBody) || !signature) return false;
    const body = rawBody.toString("utf8");
    if (!Buffer.from(body, "utf8").equals(rawBody)) return false;
    return verifyWebhookSignature(secret, signature, body);
  }

  normalizeDeliveryEvent(payload: unknown, deliveryId?: string): EmailDeliveryEvent {
    const root = asRecord(payload); const data = asRecord(root?.data); const type = text(root?.type) ?? "unknown";
    const status = type === "email.delivered" ? "delivered" : type === "email.bounced" ? "bounced" : type === "email.complained" ? "complained" : type === "email.deferred" ? "deferred" : "unknown";
    const retryable = status === "deferred" || (status === "bounced" && text(data?.reason)?.toLowerCase().includes("temporary") === true);
    const createdAt = typeof root?.created_at === "string" ? new Date(root.created_at) : undefined;
    return { eventId: text(deliveryId) ?? text(root?.id) ?? "", providerMessageId: text(data?.email_id) ?? text(data?.message_id) ?? "", status, retryable, ...(createdAt && Number.isFinite(createdAt.getTime()) ? { createdAt } : {}) };
  }
}

/** Keep SendByte's request deadline active until the response body has been consumed. */
export function withBoundedResponseBody(fetchImpl: typeof fetch, timeoutMs: number): typeof fetch {
  return async (input, init) => {
    const upstreamSignal = init?.signal;
    const controller = new AbortController();
    const forwardAbort = () => controller.abort(upstreamSignal?.reason);
    if (upstreamSignal?.aborted) forwardAbort();
    else upstreamSignal?.addEventListener("abort", forwardAbort, { once: true });
    let rejectDeadline!: (error: DOMException) => void;
    const deadline = new Promise<never>((_resolve, reject) => { rejectDeadline = reject; });
    const timeout = new DOMException("SendByte request timed out", "TimeoutError");
    const deadlineTimer = setTimeout(() => { controller.abort(timeout); rejectDeadline(timeout); }, timeoutMs);
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    try {
      const response = await Promise.race([fetchImpl(input, { ...init, signal: controller.signal }), deadline]);
      if (!response.body) return response;
      const bodyReader = response.body.getReader();
      reader = bodyReader;
      const readBody = async (): Promise<ArrayBuffer> => {
        const chunks: Uint8Array[] = [];
        let size = 0;
        while (true) {
          const chunk = await bodyReader.read();
          if (chunk.done) break;
          chunks.push(chunk.value);
          size += chunk.value.byteLength;
        }
        const body = new ArrayBuffer(size);
        const bodyView = new Uint8Array(body);
        let offset = 0;
        for (const chunk of chunks) {
          bodyView.set(chunk, offset);
          offset += chunk.byteLength;
        }
        return body;
      };
      const body = await Promise.race([readBody(), deadline]);
      return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
    } catch (error) {
      if (reader) void reader.cancel(error).catch(() => undefined);
      throw error;
    } finally {
      clearTimeout(deadlineTimer);
      upstreamSignal?.removeEventListener("abort", forwardAbort);
    }
  };
}

function asRecord(value: unknown): Record<string, unknown> | undefined { return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined; }
function text(value: unknown): string | undefined { return typeof value === "string" && value.length ? value : undefined; }
