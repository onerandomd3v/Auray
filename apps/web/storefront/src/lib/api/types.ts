/**
 * Types for the public commerce contract (docs/api/public-commerce.openapi.json).
 * Keep in sync with the OpenAPI source; the storefront must depend on documented fields only.
 */
import type { Availability, DeliveryPaymentStatus, FulfilmentStatus, OrderStatus, PaymentStatus } from "../../components/ui/status";

export type Money = { amountKobo: number; currency: "NGN" };

export type Category = { slug: string; name: string; description: string | null; parentSlug: string | null };

export type ProductImage = { url: string; altText: string; position: number };

export type Variant = {
  id: string;
  size: string;
  color: string;
  /** Omitted by the API when the variant has no swatch colour. */
  colorCode?: string | null;
  price: Money;
  availability: { status: Availability };
};

export type Product = {
  slug: string;
  name: string;
  description: string | null;
  category: Category;
  images: ProductImage[];
  variants: Variant[];
};

export type PageMeta = { nextCursor: string | null };
export type Page<T> = { data: T[]; meta: PageMeta };

export type CategoryQuery = { cursor?: string; limit?: number };

export type ProductSort = "relevance" | "newest" | "price_asc" | "price_desc" | "name_asc";

export type ProductQuery = {
  q?: string;
  category?: string;
  size?: string;
  color?: string;
  inStock?: boolean;
  sort?: ProductSort;
  cursor?: string;
  limit?: number;
};

export type Policy = { versionId: string; version: number; publishedAt: string; content: string };

export type CartLine = { variantId: string; quantity: number };

export type PreviewLine = { variantId: string; quantity: number; unitPrice: Money; lineTotal: Money; availability: "available" };

export type CheckoutPreview = {
  items: PreviewLine[];
  productTotal: Money;
  deliveryChargeExcluded: true;
  deliveryDisclosure: string;
};

export type DeliveryAddress = {
  line1: string;
  line2?: string | null;
  city: string;
  state: string;
  postalCode?: string | null;
  country: string;
};

export type GuestDetails = { name: string; email: string; phone: string; whatsapp?: string; phoneRegion?: string; orderNote?: string | null; deliveryAddress: DeliveryAddress };

export type CheckoutRequest = {
  items: CartLine[];
  customer: GuestDetails;
  acceptedPolicyVersionId: string;
  policyAccepted: true;
};

export type CheckoutCreated = {
  orderReference: string;
  orderStatus: OrderStatus;
  productTotal: Money;
  deliveryChargeExcluded: true;
  deliveryDisclosure: string;
  productPayment: { status: PaymentStatus };
  /** One-time read-only secret. Never log it or put it in a URL path or query; only in a fragment or a header. */
  guestAccessToken: string;
  /** One-time 24-hour secret, used only to start or resume this order's Bachs payment. Never sent to the browser. */
  paymentInitiationToken: string;
};

/** Result of POST /guest/orders/{orderReference}/payment. A hosted checkout URL is never proof of payment. */
export type PaymentInitiation = {
  status: "pending" | "created" | "succeeded" | "failed" | "cancelled" | "on_hold";
  checkoutUrl?: string;
  expiresAt?: string | null;
  recovery?: "payment_status_inquiry";
};

export type CheckoutReplay = { orderReference: string; recovery: { method: "support" } };

export type GuestOrderItem = {
  productName: string;
  sku: string;
  size: string;
  color: string;
  quantity: number;
  unitPrice: Money;
  lineTotal: Money;
};

export type GuestOrder = {
  orderReference: string;
  orderStatus: OrderStatus;
  items: GuestOrderItem[];
  productTotal: Money;
  productPayment: { status: PaymentStatus };
  deliveryPayment: { status: DeliveryPaymentStatus } | null;
  fulfilmentStatus: FulfilmentStatus;
  createdAt: string;
};

export type FieldError = { path: string; code: string; message?: string; variantId?: string };

export type Problem = {
  type: string;
  title: string;
  status: number;
  code: string;
  correlationId: string;
  detail?: string;
  fieldErrors?: FieldError[];
  currentPolicy?: Pick<Policy, "versionId" | "version">;
};

/**
 * Public store and support details. Optional contact fields are omitted until configured by the owner.
 */
export type StoreInfo = {
  storeName: string;
  supportEmail: string | null;
  supportPhone: string | null;
  whatsapp: string | null;
  supportHours: string | null;
  businessAddress: string | null;
};

/** Everything the storefront reads from or sends to the API. */
export interface StorefrontApi {
  listCategories(query?: CategoryQuery): Promise<Page<Category>>;
  listProducts(query?: ProductQuery): Promise<Page<Product>>;
  /** Returns null when the product is unknown or unpublished (404). */
  getProduct(slug: string): Promise<Product | null>;
  getCurrentPolicy(): Promise<Policy>;
  previewCheckout(items: CartLine[]): Promise<CheckoutPreview>;
  /**
   * `clientIp` is signed for the API so rate limiting uses the verified shopper address.
   */
  createCheckout(request: CheckoutRequest, idempotencyKey: string, options?: { clientIp?: string; customerSession?: string; customerBffKey?: string; customerBffKeyId?: string; clientIpProof?: Record<string, string> }): Promise<CheckoutCreated | CheckoutReplay>;
  /** Starts or resumes the order's single Bachs payment attempt. Safe to repeat with the same token. */
  initiatePayment(orderReference: string, paymentInitiationToken: string): Promise<PaymentInitiation>;
  getGuestOrder(orderReference: string, guestAccessToken: string): Promise<GuestOrder>;
  /** Returns null when the API has no store information configured. */
  getStoreInfo(): Promise<StoreInfo | null>;
}
