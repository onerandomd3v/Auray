export type ProviderFailureKind = "configuration" | "validation" | "permission" | "retryable" | "ambiguous" | "terminal";

export class ProviderError extends Error {
  constructor(readonly provider: string, readonly kind: ProviderFailureKind, readonly retryable: boolean, readonly code?: string) {
    super(`${provider} provider request failed (${kind}).`);
    this.name = "ProviderError";
  }
}

export interface PaymentCheckoutInput {
  orderReference: string;
  amountKobo: bigint;
  currency: "NGN";
  customerEmail: string;
  idempotencyKey: string;
  successUrl: string;
  cancelUrl: string;
  paymentMethodTypes?: Array<"NGN_CARD" | "NGN_BANK_TRANSFER">;
}
export interface PaymentCheckout { providerSessionId: string; checkoutUrl: string; expiresAt: Date | null; status: string; }
export interface NormalizedPaymentEvent {
  eventId: string; type: string; status: "succeeded" | "failed" | "pending" | "expired" | "unknown";
  providerSessionId?: string; chargeId?: string; orderReference?: string; amount?: string; currency?: string; createdAt?: Date;
}
export interface BachsCheckoutRecord {
  checkoutId: string;
  status: string;
  paymentStatus: string;
  amount?: string;
  currency?: string;
  reference?: string;
  chargeId?: string;
  chargeStatus?: string;
  chargeAmount?: string;
  chargeCurrency?: string;
}
export interface BachsPaymentRecord {
  paymentId: string;
  checkoutId?: string;
  status: string;
  refundable?: boolean;
  amount?: string;
  amountPaid?: string;
  currency?: string;
  paymentMethod?: string;
  feeAmount?: string;
  feeCurrency?: string;
  merchantBearsCost?: boolean;
  feePaidBy?: string | null;
}
export interface RefundInput { chargeId: string; amountKobo?: bigint; currency: "NGN"; feeBearer: "org" | "customer"; idempotencyKey: string; reference: string; reason?: string; method?: string; }
export interface BachsMerchantIdentity { id: string; }
export interface RefundResult {
  providerRefundId: string;
  status: "pending" | "succeeded" | "failed" | "unknown";
  chargeId?: string;
  reference?: string;
  requestedAmount?: string | null;
  refundedAmount?: string | null;
  refundedAmountPresent?: boolean;
  amount: string | null;
  currency?: string;
  currencyPresent?: boolean;
  feeAmount?: string | null;
  feeBearer?: string | null;
}
export interface NormalizedRefundEvent {
  eventId: string;
  type: string;
  status: "pending" | "succeeded" | "failed" | "unknown";
  providerRefundId?: string;
  chargeId?: string;
  reference?: string;
  requestedAmount?: string;
  refundedAmount?: string;
  currency?: string;
  feeAmount?: string;
  feeBearer?: string;
}
export interface PaymentGateway {
  getMerchantIdentity(): Promise<BachsMerchantIdentity>;
  initiateCheckout(input: PaymentCheckoutInput): Promise<PaymentCheckout>;
  getCheckoutSession(providerSessionId: string): Promise<BachsCheckoutRecord>;
  getPayment(providerPaymentId: string): Promise<BachsPaymentRecord>;
  getPaymentStatus(providerSessionId: string): Promise<NormalizedPaymentEvent>;
  normalizePaymentEvent(payload: unknown): NormalizedPaymentEvent;
  verifyWebhook(rawBody: Buffer, signatureHeader: string | undefined, timestampHeader?: string): boolean;
  initiateRefund(input: RefundInput): Promise<RefundResult>;
  getRefundStatus(providerRefundId: string): Promise<RefundResult>;
  getRefundByCharge?(chargeId: string): Promise<RefundResult | null>;
  normalizeRefundEvent?(payload: unknown): NormalizedRefundEvent;
}
export interface EmailMessage { to: string; from: string; subject: string; html: string; idempotencyKey: string; maxAttempts?: 1 | 3; }
export interface EmailSendResult { providerMessageId: string; }
export interface EmailDeliveryEvent { eventId: string; providerMessageId: string; status: "delivered" | "bounced" | "complained" | "deferred" | "unknown"; retryable: boolean; createdAt?: Date; }
export interface EmailSender {
  sendTransactional(message: EmailMessage): Promise<EmailSendResult>;
  verifyWebhook(rawBody: Buffer, signature: string | undefined, timestamp?: string): boolean;
  normalizeDeliveryEvent(payload: unknown, deliveryId?: string): EmailDeliveryEvent;
}
export interface StoredObject { key: string; body: Buffer; contentType: string; cacheControl?: string; metadata?: Record<string, string>; }
export interface ObjectStorage {
  uploadIfAbsent(object: StoredObject, signal?: AbortSignal): Promise<void>;
  putRecoveryFence(key: string): Promise<void>;
  get(key: string): Promise<StoredObject>;
  delete(key: string): Promise<void>;
}
