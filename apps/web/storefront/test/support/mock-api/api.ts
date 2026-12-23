/**
 * In-memory mock of the public commerce API. It follows docs/api/public-commerce-api.md closely enough
 * to build every storefront state without a backend: filters, sorting, opaque cursors, server-side
 * totals, idempotent checkout, private guest orders and the documented error codes.
 *
 * Trigger error states at checkout with these customer emails:
 *   stale-policy@mock.test     → 409 POLICY_VERSION_STALE
 *   out-of-stock@mock.test     → 409 AVAILABILITY_CHANGED
 *   rate-limited@mock.test     → 429 RATE_LIMITED (Retry-After 30)
 *   unavailable@mock.test      → 503 SERVICE_UNAVAILABLE
 *   payment-pending@mock.test  → order is created, but the first payment initiation is still pending (no URL)
 *   any invalid email          → 422 VALIDATION_FAILED
 *
 * Payment: `initiatePayment` returns a local stand-in for the Bachs hosted page (/checkout/mock-payment),
 * where `mockSettlePayment` simulates success, failure, cancellation or a delayed confirmation.
 *
 * Preset guest orders (token MOCK_GUEST_TOKEN, "mock-guest-token-for-preset-orders"): AUR-MOCK-PENDING, AUR-MOCK-FAILED, AUR-MOCK-PAID.
 */
import { ApiError } from "../../../src/lib/api/errors";
import type {
  CartLine,
  CategoryQuery,
  CheckoutCreated,
  CheckoutReplay,
  CheckoutRequest,
  GuestOrder,
  GuestOrderItem,
  Money,
  Page,
  PaymentInitiation,
  Policy,
  Problem,
  Product,
  ProductQuery,
  StoreInfo,
  StorefrontApi,
  Variant,
} from "../../../src/lib/api/types";
import { mockCategories, mockProducts, type MockImageKey, type MockProductSeed } from "./catalogue";

export const MOCK_GUEST_TOKEN = "mock-guest-token-for-preset-orders";
export const DELIVERY_DISCLOSURE = "Delivery is quoted and paid separately outside this website.";

const ngn = (amountKobo: number): Money => ({ amountKobo, currency: "NGN" });

/** Deterministic UUID-shaped ids so carts survive reloads in development. */
export function mockVariantId(productIndex: number, variantIndex: number): string {
  const n = (productIndex + 1) * 100 + variantIndex + 1;
  return `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
}

function encodeCursor(offset: number): string {
  return Buffer.from(JSON.stringify({ o: offset })).toString("base64url");
}

function decodeCursor(cursor: string): number {
  try {
    const { o } = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as { o: unknown };
    if (typeof o === "number" && Number.isInteger(o) && o >= 0) return o;
  } catch {
    // fall through
  }
  throw problem(400, "INVALID_CURSOR", "Invalid cursor");
}

function problem(status: number, code: string, title: string, extra: Partial<Problem> = {}, retryAfter: number | null = null): ApiError {
  return ApiError.fromProblem(
    { type: "about:blank", status, code, title, correlationId: "00000000-0000-4000-8000-00000000c0de", ...extra },
    retryAfter,
  );
}

function buildProduct(seed: MockProductSeed, index: number, resolveImage: (key: MockImageKey) => string): Product {
  const category = mockCategories.find((c) => c.slug === seed.category);
  if (!category) throw new Error(`Unknown mock category ${seed.category}`);
  const variants: Variant[] = [];
  let v = 0;
  for (const colour of seed.colours) {
    for (const size of seed.sizes) {
      const soldOut = seed.soldOut?.includes("*") || seed.soldOut?.includes(`${size}/${colour.color}`);
      variants.push({
        id: mockVariantId(index, v++),
        size,
        color: colour.color,
        colorCode: colour.colorCode,
        price: ngn(seed.priceBySize?.[size] ?? seed.priceKobo),
        availability: { status: soldOut ? "out_of_stock" : "in_stock" },
      });
    }
  }
  return {
    slug: seed.slug,
    name: seed.name,
    description: seed.description,
    category,
    images: seed.images.map((img, position) => ({ url: resolveImage(img.key), altText: img.alt, position })),
    variants,
  };
}

const lowestPrice = (p: Product) => Math.min(...p.variants.map((v) => v.price.amountKobo));

export type MockOptions = {
  resolveImage: (key: MockImageKey) => string;
  /** Simulated network latency in ms, to exercise loading states. */
  latencyMs?: number;
  now?: () => Date;
  randomToken?: () => string;
};

export type MockPaymentOutcome = "succeeded" | "failed" | "cancelled" | "delayed";
/** Local stand-in for the Bachs hosted checkout (mock mode only). */
export const MOCK_PAYMENT_PATH = "/checkout/mock-payment";

export type MockStorefrontApi = StorefrontApi & {
  /** Simulates the provider outcome that the real API learns from verified Bachs inquiries. Mock only. */
  mockSettlePayment(orderReference: string, paymentInitiationToken: string, outcome: MockPaymentOutcome): Promise<void>;
};

type MockOrder = { token: string; paymentToken: string | null; email: string; initiations: number; settleAt: number | null; order: GuestOrder };

export function createMockApi({ resolveImage, latencyMs = 0, now = () => new Date(), randomToken }: MockOptions): MockStorefrontApi {
  const products = mockProducts.map((seed, i) => buildProduct(seed, i, resolveImage));
  const variants = new Map(products.flatMap((p) => p.variants.map((v) => [v.id, { product: p, variant: v }] as const)));
  const policy: Policy = {
    versionId: "00000000-0000-4000-8000-0000000000aa",
    version: 1,
    publishedAt: "2026-11-01T09:00:00Z",
    content: JSON.stringify({
      format: "auray-policy-bundle/v1",
      documents: [
        { slug: "terms-and-conditions", content: "# Terms and Conditions\n\nSynthetic Terms document for automated checkout tests." },
        { slug: "returns-and-refund", content: "# Returns and Refund Policy\n\nSynthetic Returns document for automated checkout tests." },
        { slug: "shipping-and-delivery", content: "# Shipping and Delivery Policy\n\nSynthetic Shipping document for automated checkout tests." },
        { slug: "privacy", content: "# Privacy Policy\n\nSynthetic Privacy document for automated checkout tests." },
        { slug: "cookies", content: "# Cookie Policy\n\nSynthetic Cookie document for automated checkout tests." },
      ],
    }),
  };
  const orders = new Map<string, MockOrder>();
  const idempotency = new Map<string, string>();
  let sequence = 1000;
  const token = randomToken ?? (() => crypto.randomUUID().replace(/-/g, "") + crypto.randomUUID().replace(/-/g, ""));

  const wait = () => (latencyMs > 0 ? new Promise((r) => setTimeout(r, latencyMs)) : Promise.resolve());

  const orderItems = (lines: CartLine[]): GuestOrderItem[] =>
    lines.map(({ variantId, quantity }) => {
      const hit = variants.get(variantId);
      if (!hit) throw new Error("unknown variant");
      const unit = hit.variant.price.amountKobo;
      return {
        productName: hit.product.name,
        sku: `MOCK-${hit.product.slug}-${hit.variant.size}-${hit.variant.color}`.toUpperCase().replace(/[^A-Z0-9-]/g, ""),
        size: hit.variant.size,
        color: hit.variant.color,
        quantity,
        unitPrice: ngn(unit),
        lineTotal: ngn(unit * quantity),
      };
    });

  const settle = (hit: MockOrder) => {
    hit.settleAt = null;
    hit.order = { ...hit.order, orderStatus: "paid", productPayment: { status: "succeeded" } };
  };

  const total = (items: GuestOrderItem[]) => ngn(items.reduce((sum, i) => sum + i.lineTotal.amountKobo, 0));

  const seedOrder = (reference: string, patch: Partial<GuestOrder>) => {
    const items = orderItems([{ variantId: mockVariantId(0, 0), quantity: 1 }, { variantId: mockVariantId(5, 2), quantity: 2 }]);
    orders.set(reference, {
      token: MOCK_GUEST_TOKEN,
      paymentToken: null,
      email: "",
      initiations: 0,
      settleAt: null,
      order: {
        orderReference: reference,
        orderStatus: "pending_payment",
        items,
        productTotal: total(items),
        productPayment: { status: "pending" },
        deliveryPayment: null,
        fulfilmentStatus: "unfulfilled",
        createdAt: "2026-11-16T10:00:00Z",
        ...patch,
      },
    });
  };
  seedOrder("AUR-MOCK-PENDING", {});
  seedOrder("AUR-MOCK-FAILED", { productPayment: { status: "failed" } });
  seedOrder("AUR-MOCK-PAID", {
    orderStatus: "paid",
    productPayment: { status: "succeeded" },
    fulfilmentStatus: "processing",
    deliveryPayment: { status: "unpaid" },
  });

  function validateLines(items: CartLine[]) {
    if (!Array.isArray(items) || items.length === 0) {
      throw problem(422, "VALIDATION_FAILED", "Invalid cart", { fieldErrors: [{ path: "items", code: "REQUIRED" }] });
    }
    const unavailable = items.filter((line) => {
      const hit = variants.get(line.variantId);
      return !hit || hit.variant.availability.status !== "in_stock" || !Number.isInteger(line.quantity) || line.quantity < 1 || line.quantity > 99;
    });
    if (unavailable.length) {
      throw problem(409, "AVAILABILITY_CHANGED", "Cart availability changed", {
        fieldErrors: unavailable.map((line) => ({
          path: `items[${items.indexOf(line)}].variantId`,
          code: "OUT_OF_STOCK",
          variantId: line.variantId,
        })),
      });
    }
  }

  return {
    async listCategories(query: CategoryQuery = {}) {
      await wait();
      const limit = Math.min(Math.max(query.limit ?? 24, 1), 100);
      const offset = query.cursor ? decodeCursor(query.cursor) : 0;
      const data = mockCategories.slice(offset, offset + limit);
      const nextOffset = offset + data.length;
      return { data, meta: { nextCursor: nextOffset < mockCategories.length ? encodeCursor(nextOffset) : null } };
    },

    async listProducts(query: ProductQuery = {}): Promise<Page<Product>> {
      await wait();
      const limit = Math.min(Math.max(query.limit ?? 24, 1), 100);
      const q = query.q?.trim().toLowerCase();
      const sort = query.sort ?? (q ? "relevance" : "newest");
      const includedCategories = new Set(query.category ? [query.category] : []);
      let addedCategory = true;
      while (addedCategory) {
        addedCategory = false;
        for (const category of mockCategories) {
          if (category.parentSlug && includedCategories.has(category.parentSlug) && !includedCategories.has(category.slug)) {
            includedCategories.add(category.slug);
            addedCategory = true;
          }
        }
      }
      let list = products
        .map((p, publishOrder) => ({ p, publishOrder }))
        .filter(({ p }) => !query.category || includedCategories.has(p.category.slug))
        .filter(({ p }) => !q || p.name.toLowerCase().includes(q))
        .filter(({ p }) =>
          !query.size && !query.color && !query.inStock
            ? true
            : p.variants.some(
                (v) =>
                  (!query.size || v.size.toLowerCase() === query.size.toLowerCase()) &&
                  (!query.color || v.color.toLowerCase() === query.color.toLowerCase()) &&
                  (!query.inStock || v.availability.status === "in_stock"),
              ),
        );
      const bySlug = (a: { p: Product }, b: { p: Product }) => a.p.slug.localeCompare(b.p.slug);
      const rank = (name: string) => (name.toLowerCase() === q ? 0 : name.toLowerCase().startsWith(q ?? "") ? 1 : 2);
      list = [...list].sort((a, b) => {
        switch (sort) {
          case "price_asc":
            return lowestPrice(a.p) - lowestPrice(b.p) || bySlug(a, b);
          case "price_desc":
            return lowestPrice(b.p) - lowestPrice(a.p) || bySlug(a, b);
          case "name_asc":
            return a.p.name.toLowerCase().localeCompare(b.p.name.toLowerCase()) || bySlug(a, b);
          case "relevance":
            return rank(a.p.name) - rank(b.p.name) || a.publishOrder - b.publishOrder || bySlug(a, b);
          default:
            return a.publishOrder - b.publishOrder || bySlug(a, b);
        }
      });
      const offset = query.cursor ? decodeCursor(query.cursor) : 0;
      const page = list.slice(offset, offset + limit).map(({ p }) => p);
      const next = offset + limit < list.length ? encodeCursor(offset + limit) : null;
      return { data: page, meta: { nextCursor: next } };
    },

    async getProduct(slug: string) {
      await wait();
      return products.find((p) => p.slug === slug) ?? null;
    },

    async getCurrentPolicy() {
      await wait();
      return policy;
    },

    async previewCheckout(items: CartLine[]) {
      await wait();
      validateLines(items);
      const lines = items.map(({ variantId, quantity }) => {
        const unit = variants.get(variantId)!.variant.price.amountKobo;
        return { variantId, quantity, unitPrice: ngn(unit), lineTotal: ngn(unit * quantity), availability: "available" as const };
      });
      return {
        items: lines,
        productTotal: ngn(lines.reduce((sum, l) => sum + l.lineTotal.amountKobo, 0)),
        deliveryChargeExcluded: true,
        deliveryDisclosure: DELIVERY_DISCLOSURE,
      };
    },

    async createCheckout(request: CheckoutRequest, idempotencyKey: string): Promise<CheckoutCreated | CheckoutReplay> {
      await wait();
      if (!idempotencyKey || idempotencyKey.length > 160) {
        throw problem(400, "INVALID_IDEMPOTENCY_KEY", "Idempotency-Key is required");
      }
      const replay = idempotency.get(idempotencyKey);
      if (replay) return { orderReference: replay, recovery: { method: "support" } };

      const email = request.customer?.email ?? "";
      if (email === "rate-limited@mock.test") throw problem(429, "RATE_LIMITED", "Too many checkout attempts", {}, 30);
      if (email === "unavailable@mock.test") throw problem(503, "SERVICE_UNAVAILABLE", "Service temporarily unavailable");
      if (email === "stale-policy@mock.test" || request.acceptedPolicyVersionId !== policy.versionId) {
        throw problem(409, "POLICY_VERSION_STALE", "Policy version changed", {
          currentPolicy: { versionId: policy.versionId, version: policy.version },
        });
      }
      if (email === "out-of-stock@mock.test") {
        throw problem(409, "AVAILABILITY_CHANGED", "Cart availability changed", {
          fieldErrors: [{ path: "items[0].variantId", code: "OUT_OF_STOCK", variantId: request.items[0]?.variantId }],
        });
      }
      const fieldErrors = [];
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fieldErrors.push({ path: "customer.email", code: "INVALID_EMAIL", message: "Enter a valid email address." });
      if (!request.customer?.name?.trim()) fieldErrors.push({ path: "customer.name", code: "REQUIRED", message: "Enter your full name." });
      if ((request.customer?.phone ?? "").replace(/\D/g, "").length < 5) fieldErrors.push({ path: "customer.phone", code: "INVALID_PHONE", message: "Enter a valid phone number." });
      if (!request.customer?.deliveryAddress?.line1?.trim()) fieldErrors.push({ path: "customer.deliveryAddress.line1", code: "REQUIRED", message: "Enter your delivery address." });
      if (request.policyAccepted !== true) fieldErrors.push({ path: "policyAccepted", code: "REQUIRED", message: "Please accept the Legal and Policies collection to continue." });
      if (fieldErrors.length) throw problem(422, "VALIDATION_FAILED", "Invalid checkout details", { fieldErrors });
      validateLines(request.items);

      const reference = `AUR-MOCK-${++sequence}`;
      const items = orderItems(request.items);
      const guestAccessToken = token();
      const paymentInitiationToken = token();
      const order: GuestOrder = {
        orderReference: reference,
        orderStatus: "pending_payment",
        items,
        productTotal: total(items),
        productPayment: { status: "created" },
        deliveryPayment: null,
        fulfilmentStatus: "unfulfilled",
        createdAt: now().toISOString(),
      };
      orders.set(reference, { token: guestAccessToken, paymentToken: paymentInitiationToken, email, initiations: 0, settleAt: null, order });
      idempotency.set(idempotencyKey, reference);
      return {
        orderReference: reference,
        orderStatus: order.orderStatus,
        productTotal: order.productTotal,
        deliveryChargeExcluded: true,
        deliveryDisclosure: DELIVERY_DISCLOSURE,
        productPayment: order.productPayment,
        guestAccessToken,
        paymentInitiationToken,
      };
    },

    async initiatePayment(orderReference: string, paymentInitiationToken: string): Promise<PaymentInitiation> {
      await wait();
      const hit = orders.get(orderReference);
      if (!hit || !hit.paymentToken || hit.paymentToken !== paymentInitiationToken) {
        throw problem(404, "GUEST_ORDER_NOT_FOUND", "Order not found");
      }
      hit.initiations += 1;
      const status = hit.order.productPayment.status;
      if (status === "succeeded" || status === "failed" || status === "cancelled" || status === "on_hold") return { status };
      if (hit.email === "payment-pending@mock.test" && hit.initiations === 1) return { status: "pending", recovery: "payment_status_inquiry" };
      return { status: "created", checkoutUrl: MOCK_PAYMENT_PATH, expiresAt: new Date(now().getTime() + 30 * 60_000).toISOString() };
    },

    async mockSettlePayment(orderReference: string, paymentInitiationToken: string, outcome: MockPaymentOutcome) {
      await wait();
      const hit = orders.get(orderReference);
      if (!hit || !hit.paymentToken || hit.paymentToken !== paymentInitiationToken) {
        throw problem(404, "GUEST_ORDER_NOT_FOUND", "Order not found");
      }
      if (outcome === "succeeded") settle(hit);
      else if (outcome === "delayed") {
        hit.order = { ...hit.order, productPayment: { status: "pending" } };
        hit.settleAt = now().getTime() + 8000;
      } else hit.order = { ...hit.order, productPayment: { status: outcome } };
    },

    async getGuestOrder(orderReference: string, guestAccessToken: string) {
      await wait();
      const hit = orders.get(orderReference);
      // Same response for unknown reference and wrong token, as the contract requires.
      if (!hit || hit.token !== guestAccessToken) throw problem(404, "GUEST_ORDER_NOT_FOUND", "Order not found");
      // A delayed confirmation arrives a few seconds later, as a verified provider inquiry would.
      if (hit.settleAt !== null && now().getTime() >= hit.settleAt) settle(hit);
      return hit.order;
    },

    async getStoreInfo(): Promise<StoreInfo> {
      await wait();
      // Synthetic values keep test pages useful before an owner configures store details.
      return {
        storeName: "Auray",
        supportEmail: "support@example.invalid",
        supportPhone: null,
        whatsapp: null,
        supportHours: "Mon–Sat, 9am–6pm (mock)",
        businessAddress: null,
      };
    },
  };
}
