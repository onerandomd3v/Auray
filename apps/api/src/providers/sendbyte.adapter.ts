import { SendByte, SendByteError, verifyWebhookSignature } from "@sendbyte/node";
import { ProviderError, type EmailDeliveryEvent, type EmailMessage, type EmailSender, type EmailSendResult } from "./contracts.js";

export class SendByteEmailSender implements EmailSender {
  private readonly client: SendByte | undefined;
  constructor(apiKey?: string, private readonly webhookSecret?: string, client?: SendByte) { if (apiKey) this.client = client ?? new SendByte(apiKey); }

  async sendTransactional(message: EmailMessage): Promise<EmailSendResult> {
    if (!this.client) throw new ProviderError("SendByte", "configuration", false);
    try {
      const result = await this.client.emails.send({ from: message.from, to: message.to, subject: message.subject, html: message.html, idempotency_key: message.idempotencyKey });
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
function asRecord(value: unknown): Record<string, unknown> | undefined { return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined; }
function text(value: unknown): string | undefined { return typeof value === "string" && value.length ? value : undefined; }
