import { createHmac, timingSafeEqual } from "node:crypto";
import { ProviderError, type BachsCheckoutRecord, type BachsMerchantIdentity, type BachsPaymentRecord, type NormalizedPaymentEvent, type NormalizedRefundEvent, type PaymentCheckout, type PaymentCheckoutInput, type PaymentGateway, type RefundInput, type RefundResult } from "./contracts.js";

export interface BachsConfig { apiKey?: string; webhookSecret?: string; environment?: "sandbox" | "production"; timeoutMs?: number; refundFeeBearer?: "org" | "customer"; }
type JsonRecord = Record<string, unknown>;

export function koboToNgnDecimal(amountKobo: bigint): string {
  if (amountKobo <= 0n || amountKobo > BigInt(Number.MAX_SAFE_INTEGER)) throw new ProviderError("Bachs", "validation", false);
  return `${amountKobo / 100n}.${(amountKobo % 100n).toString().padStart(2, "0")}`;
}

export class BachsPaymentGateway implements PaymentGateway {
  private readonly baseUrl: string;
  constructor(private readonly config: BachsConfig, private readonly request: typeof fetch = fetch) {
    this.baseUrl = config.environment === "production" ? "https://api.bachs.io" : "https://sandbox-api.bachs.io";
  }

  async getMerchantIdentity(): Promise<BachsMerchantIdentity> {
    const response = await this.call("/v1/accounts/me", { method: "GET" });
    const account = record(response.account) ?? response;
    const id = string(account.id) ?? string(account.account_id) ?? string(account.organization_id);
    if (!id || !/^[A-Za-z0-9_-]{1,128}$/.test(id)) throw new ProviderError("Bachs", "terminal", false);
    return { id };
  }

  async initiateCheckout(input: PaymentCheckoutInput): Promise<PaymentCheckout> {
    if (input.currency !== "NGN") throw new ProviderError("Bachs", "validation", false);
    if (!isHttps(input.successUrl) || !isHttps(input.cancelUrl) || !input.customerEmail.includes("@")) throw new ProviderError("Bachs", "validation", false);
    if (input.paymentMethodTypes && (input.paymentMethodTypes.length === 0 || input.paymentMethodTypes.some((method) => method !== "NGN_CARD" && method !== "NGN_BANK_TRANSFER"))) throw new ProviderError("Bachs", "validation", false);
    const amount = koboToNgnDecimal(input.amountKobo);
    assertIdempotency(input.idempotencyKey);
    const result = await this.call("/v1/checkout-sessions", { method: "POST", headers: { "Idempotency-Key": input.idempotencyKey }, body: JSON.stringify({ pricing: { currency: "NGN", amount }, customer: { email: input.customerEmail }, reference: input.orderReference, success_url: input.successUrl, cancel_url: input.cancelUrl, ...(input.paymentMethodTypes ? { payment_method_types: input.paymentMethodTypes } : {}) }) });
    const id = string(result.checkout_id); const url = string(result.checkout_url);
    if (!id || !url || !isHttps(url)) throw new ProviderError("Bachs", "terminal", false);
    return { providerSessionId: id, checkoutUrl: url, expiresAt: parseDate(result.expires_at), status: string(result.status) ?? "unknown" };
  }

  async getPaymentStatus(providerSessionId: string): Promise<NormalizedPaymentEvent> {
    const result = await this.call(`/v1/checkout-sessions/${encodeURIComponent(requireIdentifier(providerSessionId))}`, { method: "GET" });
    return this.normalizePaymentEvent({ id: `inquiry:${providerSessionId}`, status: result.status, data: result });
  }

  async getCheckoutSession(providerSessionId: string): Promise<BachsCheckoutRecord> {
    const result = await this.call(`/v1/checkout-sessions/${encodeURIComponent(requireIdentifier(providerSessionId))}`, { method: "GET" });
    const charge = record(result.charge);
    const checkoutId = string(result.checkout_id);
    if (!checkoutId) throw new ProviderError("Bachs", "terminal", false);
    return {
      checkoutId,
      status: string(result.status) ?? "unknown",
      paymentStatus: typeof result.payment_status === "string" ? result.payment_status : result.payment_status === null ? "none" : "unknown",
      amount: string(result.amount),
      currency: string(result.currency),
      reference: string(result.reference),
      chargeId: string(result.charge_id) ?? string(charge?.payment_id),
      chargeStatus: string(charge?.status),
      chargeAmount: string(charge?.amount),
      chargeCurrency: string(charge?.currency),
    };
  }

  async getPayment(providerPaymentId: string): Promise<BachsPaymentRecord> {
    const result = await this.call(`/v1/payments/${encodeURIComponent(requireIdentifier(providerPaymentId))}`, { method: "GET" });
    const fees = record(result.fees);
    const paymentId = string(result.payment_id);
    if (!paymentId) throw new ProviderError("Bachs", "terminal", false);
    return {
      paymentId,
      checkoutId: string(result.checkout_id),
      status: string(result.status) ?? "unknown",
      refundable: typeof result.is_refundable === "boolean" ? result.is_refundable : undefined,
      amount: string(result.amount),
      amountPaid: string(result.amount_paid),
      currency: string(result.currency),
      paymentMethod: string(result.payment_method),
      feeAmount: string(fees?.amount),
      feeCurrency: string(fees?.currency),
      merchantBearsCost: typeof result.merchant_bears_cost === "boolean" ? result.merchant_bears_cost : undefined,
      feePaidBy: typeof result.fee_paid_by === "string" ? result.fee_paid_by : null,
    };
  }

  normalizePaymentEvent(payload: unknown): NormalizedPaymentEvent {
    const root = record(payload); const data = record(root?.data) ?? root; const charge = record(data?.charge); const type = string(root?.type) ?? string(root?.status) ?? "unknown";
    const providerStatus = upper(data?.payment_status) || upper(charge?.status) || upper(data?.status);
    const status = type === "collection.succeeded" || providerStatus === "SUCCEEDED" ? "succeeded" :
      type === "collection.failed" || type === "collection.underpaid" || providerStatus === "FAILED" || providerStatus === "UNDERPAID" ? "failed" :
      type === "checkout.expired" || providerStatus === "EXPIRED" || upper(root?.status) === "EXPIRED" ? "expired" :
      providerStatus === "CANCELLED" || upper(root?.status) === "CANCELLED" ? "failed" :
      ["checkout.completed", "checkout.created", "processing", "open", "completed"].includes(type.toLowerCase()) ? "pending" : "unknown";
    return { eventId: string(root?.id) ?? "", type, status, providerSessionId: string(data?.checkout_id), chargeId: string(data?.charge_id) ?? string(charge?.payment_id), orderReference: string(data?.reference), amount: string(data?.amount) ?? string(charge?.amount), currency: string(data?.currency) ?? string(charge?.currency), createdAt: parseDate(root?.created_at) ?? undefined };
  }

  verifyWebhook(rawBody: Buffer, signatureHeader: string | undefined, timestampHeader?: string): boolean {
    const secret = this.config.webhookSecret;
    if (!secret || !Buffer.isBuffer(rawBody) || !signatureHeader) return false;
    let timestamp: string | undefined; const signatures: string[] = [];
    for (const part of signatureHeader.split(",")) { const [key, ...rest] = part.trim().split("="); const value = rest.join("="); if (key === "t") timestamp = value; else if (key === "v1" && /^[a-f0-9]{64}$/i.test(value)) signatures.push(value); }
    timestamp ??= timestampHeader;
    if (!timestamp || !/^\d{10,}$/.test(timestamp) || Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) return false;
    const expected = createHmac("sha256", secret).update(timestamp).update(".").update(rawBody).digest();
    return signatures.some((signature) => { const candidate = Buffer.from(signature, "hex"); return candidate.length === expected.length && timingSafeEqual(candidate, expected); });
  }

  async initiateRefund(input: RefundInput): Promise<RefundResult> {
    if (input.currency !== "NGN" || input.method?.toLowerCase().includes("bank")) throw new ProviderError("Bachs", "validation", false);
    assertIdempotency(input.idempotencyKey);
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(input.reference) || (input.reason !== undefined && input.reason.length > 500)) throw new ProviderError("Bachs", "validation", false);
    if (input.amountKobo !== undefined) koboToNgnDecimal(input.amountKobo);
    const body: JsonRecord = { charge_id: requireIdentifier(input.chargeId), reference: input.reference, idempotency_key: input.idempotencyKey };
    if (!this.config.refundFeeBearer) throw new ProviderError("Bachs", "configuration", false);
    body.fee_bearer = this.config.refundFeeBearer;
    if (input.amountKobo !== undefined) body.amount = koboToNgnDecimal(input.amountKobo);
    if (input.reason) body.reason = input.reason;
    const result = await this.call("/v1/refunds", { method: "POST", headers: { "Idempotency-Key": input.idempotencyKey }, body: JSON.stringify(body) });
    return refundResult(result);
  }

  async getRefundStatus(providerRefundId: string): Promise<RefundResult> {
    const result = await this.call(`/v1/refunds/${encodeURIComponent(requireIdentifier(providerRefundId))}`, { method: "GET" });
    return refundResult(record(result.refund) ?? result);
  }

  async getRefundByCharge(chargeId: string): Promise<RefundResult | null> {
    const result = await this.call(`/v1/refunds/by-charge/${encodeURIComponent(requireIdentifier(chargeId))}`, { method: "GET" }, true);
    if (!result) return null;
    const wrappedRefund = Object.prototype.hasOwnProperty.call(result, "refund");
    const refund = wrappedRefund ? record(result.refund) : result;
    if (!refund || !string(refund.refund_id) || !string(refund.charge_id) || !string(refund.reference) || !string(refund.status)) {
      throw new ProviderError("Bachs", "terminal", false, "INVALID_REFUND_RESPONSE");
    }
    return refundResult(refund);
  }

  normalizeRefundEvent(payload: unknown): NormalizedRefundEvent {
    const root = record(payload);
    const data = record(root?.data) ?? root;
    const type = string(root?.type) ?? "unknown";
    const providerStatus = upper(data?.status);
    const status = type === "refund.paid" || providerStatus === "PAID" || providerStatus === "SUCCEEDED" ? "succeeded" :
      type === "refund.failed" || providerStatus === "FAILED" ? "failed" :
      type === "refund.created" || providerStatus === "PROCESSING" || providerStatus === "CREATED" ? "pending" : "unknown";
    return {
      eventId: string(root?.id) ?? "", type, status,
      providerRefundId: string(data?.refund_id), chargeId: string(data?.charge_id), reference: string(data?.reference),
      requestedAmount: string(data?.requested_amount), refundedAmount: string(data?.refunded_amount), currency: string(data?.currency),
      feeAmount: string(data?.refund_fee_amount), feeBearer: string(data?.fee_bearer),
    };
  }

  private call(path: string, init: RequestInit): Promise<JsonRecord>;
  private call(path: string, init: RequestInit, allowNotFound: true): Promise<JsonRecord | null>;
  private async call(path: string, init: RequestInit, allowNotFound = false): Promise<JsonRecord | null> {
    if (!this.config.apiKey) throw new ProviderError("Bachs", "configuration", false);
    const controller = new AbortController(); const timer = setTimeout(() => controller.abort(), this.config.timeoutMs ?? 8000);
    try {
      let response: Response;
      try { response = await this.request(`${this.baseUrl}${path}`, { ...init, signal: controller.signal, headers: { Authorization: `Bearer ${this.config.apiKey}`, "Content-Type": "application/json", ...init.headers } }); }
      catch { throw new ProviderError("Bachs", "ambiguous", true); }
      if (!response.ok) {
        if (allowNotFound && response.status === 404) { await response.body?.cancel(); return null; }
        let errorCode: string | undefined;
        if ([400, 409, 422].includes(response.status)) {
          try { const body = record(await response.json()); const error = record(body?.error); errorCode = safeProviderCode(string(body?.error_code) ?? string(error?.code)); } catch { /* A malformed provider error remains classified by status. */ }
        }
        if (response.status === 409) {
          const inProgress = errorCode === "IDEMPOTENCY_IN_PROGRESS";
          throw new ProviderError("Bachs", inProgress ? "retryable" : "terminal", inProgress, errorCode);
        }
        if ((response.status === 400 || response.status === 422) && errorCode === "INSUFFICIENT_BALANCE") throw new ProviderError("Bachs", "terminal", false, errorCode);
        const writeOutcomeUnknown = init.method === "POST" && response.status >= 500;
        const retryable = response.status === 408 || response.status === 429 || response.status >= 500;
        throw new ProviderError("Bachs", response.status === 401 || response.status === 403 ? "permission" : writeOutcomeUnknown ? "ambiguous" : retryable ? "retryable" : "terminal", retryable);
      }
      try { const body = await response.json(); const parsed = record(body); if (!parsed) throw new Error(); return parsed; }
      catch { throw new ProviderError("Bachs", init.method === "POST" ? "ambiguous" : "terminal", init.method === "POST"); }
    } finally { clearTimeout(timer); }
  }
}

function refundResult(value: JsonRecord): RefundResult {
  const status = string(value.status)?.toLowerCase();
  const requestedAmount = string(value.requested_amount);
  const refundedAmount = string(value.refunded_amount);
  return {
    providerRefundId: string(value.refund_id) ?? "",
    status: status === "success" || status === "paid" ? "succeeded" : status === "failed" ? "failed" : status === "processing" || status === "created" ? "pending" : "unknown",
    chargeId: string(value.charge_id), reference: string(value.reference), requestedAmount, refundedAmount,
    refundedAmountPresent: Object.prototype.hasOwnProperty.call(value, "refunded_amount"),
    amount: refundedAmount ?? requestedAmount ?? null, currency: string(value.currency),
    currencyPresent: Object.prototype.hasOwnProperty.call(value, "currency"),
    feeAmount: string(value.refund_fee_amount), feeBearer: string(value.fee_bearer),
  };
}
function assertIdempotency(key: string): void { if (!/^[\x21-\x7e]{1,255}$/.test(key)) throw new ProviderError("Bachs", "validation", false); }
function requireIdentifier(value: string): string { if (!/^[A-Za-z0-9_-]{1,128}$/.test(value)) throw new ProviderError("Bachs", "validation", false); return value; }
function record(value: unknown): JsonRecord | undefined { return typeof value === "object" && value !== null && !Array.isArray(value) ? value as JsonRecord : undefined; }
function string(value: unknown): string | undefined { return typeof value === "string" && value.length > 0 ? value : undefined; }
function upper(value: unknown): string { return typeof value === "string" ? value.toUpperCase() : ""; }
function safeProviderCode(value: string | undefined): string | undefined { return value && /^[A-Z0-9_]{1,80}$/i.test(value) ? value.toUpperCase() : undefined; }
function parseDate(value: unknown): Date | null { if (typeof value !== "string") return null; const date = new Date(value); return Number.isFinite(date.getTime()) ? date : null; }
function isHttps(value: string): boolean { try { return new URL(value).protocol === "https:"; } catch { return false; } }
