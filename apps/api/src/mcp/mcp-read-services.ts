import { ForbiddenException, Inject, Injectable } from "@nestjs/common";
import { CatalogueService } from "../catalogue/catalogue.service.js";
import { ProductMediaService } from "../catalogue/product-media.service.js";
import { AdminOrdersService } from "../commerce/admin-orders.service.js";
import { FulfilmentService } from "../commerce/fulfilment.service.js";
import { RefundService } from "../commerce/refund.service.js";
import { CustomersService } from "../customers/customers.service.js";
import { BusinessSettingsService } from "../settings/business-settings.service.js";
import { AnalyticsService } from "../analytics/analytics.service.js";
import { OperationsAnalyticsService } from "../analytics/queries/operations-analytics.service.js";
import type { ReportingPeriod } from "../analytics/reporting-period.js";
import type { ProductRankingSort } from "../analytics/queries/product-analytics.service.js";
import type { McpScope } from "./mcp-scopes.js";

export type McpReadActor = Readonly<{ clientId: string; integrationId: string; scopes: readonly McpScope[]; requestId: string }>;
type RecordValue = Record<string, unknown>;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function requireScopes(actor: McpReadActor, ...required: McpScope[]): void {
  if (!required.every((scope) => actor.scopes.includes(scope))) throw new ForbiddenException({ code: "NOT_AUTHORIZED" });
}
function pageValue(value: unknown, fallback: number, max: number): number {
  if (value === undefined) return fallback;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > max) throw new Error("INVALID_ARGUMENT");
  return value;
}
function shortSearch(value: unknown, max = 120): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.length > max || value.includes("\0")) throw new Error("INVALID_ARGUMENT");
  const trimmed = value.trim();
  return trimmed || undefined;
}
function uuid(value: string): string {
  if (!UUID.test(value)) throw new Error("INVALID_ARGUMENT");
  return value.toLowerCase();
}
function record(value: unknown): RecordValue { return typeof value === "object" && value !== null && !Array.isArray(value) ? value as RecordValue : {}; }

@Injectable()
export class McpAnalyticsReadService {
  constructor(@Inject(AnalyticsService) private readonly analytics: AnalyticsService, @Inject(OperationsAnalyticsService) private readonly operations: OperationsAnalyticsService, @Inject(CustomersService) private readonly customers: CustomersService) {}
  async overview(actor: McpReadActor, period: ReportingPeriod, asOf: Date) {
    requireScopes(actor, "analytics:read");
    return this.analytics.getOverview(period, asOf, actor.scopes.includes("analytics:customers:read"));
  }
  async trends(actor: McpReadActor, period: ReportingPeriod, grain: unknown, asOf: Date) {
    requireScopes(actor, "analytics:read");
    return this.analytics.getTrends(period, grain, asOf, actor.scopes.includes("analytics:customers:read"));
  }
  async rankProducts(actor: McpReadActor, period: ReportingPeriod, sort: ProductRankingSort, limit: number, asOf: Date) {
    requireScopes(actor, "analytics:read"); return this.analytics.getProducts(period, sort, limit, asOf);
  }
  async inventoryAlerts(actor: McpReadActor, limit: number, asOf: Date) {
    requireScopes(actor, "inventory:read"); return this.analytics.getInventory(limit, asOf);
  }
  async currentOperations(actor: McpReadActor, asOf: Date) {
    requireScopes(actor, "analytics:read"); return this.operations.getCurrentOperations(asOf);
  }
  async recentOrders(actor: McpReadActor, limit: number, asOf: Date) {
    requireScopes(actor, "orders:read");
    const customerAllowed = actor.scopes.includes("customers:read") && this.customers.readsEnabled();
    const result = await this.analytics.getRecentOrders(limit, asOf, customerAllowed);
    return { ...result, data: result.data.map(({ customerName, ...row }) => ({
      ...row,
      ...(customerAllowed ? { customer: { displayName: customerName } } : { customerDetails: { state: this.customers.readsEnabled() ? "not_authorized" : "unavailable" } }),
    })) };
  }
}

@Injectable()
export class McpCatalogueReadService {
  constructor(@Inject(CatalogueService) private readonly catalogue: CatalogueService, @Inject(ProductMediaService) private readonly media: ProductMediaService) {}

  listProducts(actor: McpReadActor, input: RecordValue) {
    requireScopes(actor, "catalogue:read");
    const query: Record<string, string> = { limit: String(pageValue(input.limit, 20, 100)) };
    for (const key of ["cursor", "categoryId", "status"] as const) {
      const value = input[key];
      if (value !== undefined) { if (typeof value !== "string" || value.length > 512) throw new Error("INVALID_ARGUMENT"); query[key] = value; }
    }
    const q = shortSearch(input.q); if (q) query.q = q;
    return this.catalogue.adminProducts(query);
  }

  async getProduct(actor: McpReadActor, id: string, input: RecordValue) {
    requireScopes(actor, "catalogue:read"); id = uuid(id);
    const [product, variants] = await Promise.all([this.catalogue.adminProduct(id), this.catalogue.adminVariantsPage(id, pageValue(input.limit, 25, 100), input.cursor as string | undefined)]);
    const inventoryAllowed = actor.scopes.includes("inventory:read");
    return {
      ...product,
      variants: variants.data.map((variant) => {
        const { onHand, ...details } = variant;
        return inventoryAllowed ? { ...details, onHand } : details;
      }),
      variantsNextCursor: variants.nextCursor,
      inventory: inventoryAllowed ? { state: "available" } : { state: "not_authorized" },
    };
  }

  async listCategories(actor: McpReadActor, input: RecordValue) {
    requireScopes(actor, "catalogue:read");
    return this.catalogue.adminCategoriesPage(pageValue(input.limit, 50, 100), input.cursor as string | undefined);
  }
  async listSubcategories(actor: McpReadActor, input: RecordValue) {
    requireScopes(actor, "catalogue:read"); const categoryId = uuid(String(input.categoryId ?? ""));
    return this.catalogue.adminSubcategoriesPage(categoryId, pageValue(input.limit, 50, 100), input.cursor as string | undefined);
  }
  async getCategory(actor: McpReadActor, id: string) { requireScopes(actor, "catalogue:read"); uuid(id); return this.catalogue.adminCategory(id); }
  async listVariants(actor: McpReadActor, input: RecordValue) {
    requireScopes(actor, "catalogue:read"); const productId = uuid(String(input.productId ?? ""));
    const rows = await this.catalogue.adminVariantsPage(productId, pageValue(input.limit, 50, 100), input.cursor as string | undefined);
    const inventoryAllowed = actor.scopes.includes("inventory:read");
    return { data: rows.data.map((row) => { const { onHand, ...variant } = row; return inventoryAllowed ? { ...variant, onHand } : variant; }), nextCursor: rows.nextCursor, inventory: inventoryAllowed ? { state: "available" } : { state: "not_authorized" } };
  }
  async getVariant(actor: McpReadActor, id: string) {
    requireScopes(actor, "catalogue:read"); uuid(id);
    const row = await this.catalogue.adminVariant(id); const inventoryAllowed = actor.scopes.includes("inventory:read");
    const { onHand, ...variant } = row;
    return { ...variant, ...(inventoryAllowed ? { onHand } : {}), inventory: inventoryAllowed ? { state: "available" } : { state: "not_authorized" } };
  }
  async listProductImageMetadata(actor: McpReadActor, input: RecordValue) {
    requireScopes(actor, "catalogue:read"); const productId = uuid(String(input.productId ?? ""));
    return this.media.listPublicMetadata(productId, pageValue(input.limit, 20, 50), input.cursor as string | undefined);
  }
}

@Injectable()
export class McpOrderReadService {
  constructor(
    @Inject(AdminOrdersService) private readonly orders: AdminOrdersService,
    @Inject(FulfilmentService) private readonly fulfilment: FulfilmentService,
    @Inject(CustomersService) private readonly customers: CustomersService,
  ) {}

  async searchOrders(actor: McpReadActor, input: RecordValue) {
    requireScopes(actor, "orders:read");
    const customerAllowed = actor.scopes.includes("customers:read") && this.customers.readsEnabled();
    const query = {
      q: shortSearch(input.q),
      orderStatus: enumValue(input.orderStatus, ["pending", "confirmed", "completed", "on_hold", "cancelled"] as const),
      productPaymentStatus: enumValue(input.productPaymentStatus, ["pending", "paid", "partially_refunded", "refund_pending", "refunded", "failed", "cancelled", "disputed", "underpaid", "on_hold"] as const),
      page: pageValue(input.page, 1, 1_000_000), pageSize: pageValue(input.pageSize, 25, 100),
    };
    const result = await this.orders.list(query, customerAllowed);
    const deliveryAllowed = actor.scopes.includes("delivery:read");
    return {
      ...result,
      data: result.data.map((row) => {
        const { customer, deliveryPaymentStatus, ...base } = row;
        return {
          ...base,
          ...(customerAllowed ? { customer: { name: customer.name } } : { customerDetails: { state: this.customers.readsEnabled() ? "not_authorized" : "unavailable" } }),
          ...(deliveryAllowed ? { deliveryPaymentStatus } : { deliveryDetails: { state: "not_authorized" } }),
        };
      }),
    };
  }

  async getOrder(actor: McpReadActor, referenceValue: string) {
    requireScopes(actor, "orders:read");
    const reference = orderReference(referenceValue);
    const order = await this.orders.get(reference);
    const customerAllowed = actor.scopes.includes("customers:read") && this.customers.readsEnabled();
    const deliveryAllowed = actor.scopes.includes("delivery:read");
    const { customer, deliveryPaymentStatus, deliveryAddress, orderNote } = order;
    const base = omit(order, ["customer", "deliveryPaymentStatus", "deliveryAddress", "orderNote", "history"]);
    return {
      ...base,
      ...(customerAllowed ? { customer } : {}),
      customerDetails: customerAllowed ? { state: "available" } : { state: this.customers.readsEnabled() ? "not_authorized" : "unavailable" },
      ...(customerAllowed ? { orderNote, historicalDeliveryAddress: deliveryAddress } : {}),
      deliveryDetails: deliveryAllowed ? { deliveryPaymentStatus } : { state: "not_authorized" },
    };
  }

  async listFulfilmentQueue(actor: McpReadActor, input: RecordValue) {
    requireScopes(actor, "fulfilment:read");
    const status = enumValue(input.status, ["unfulfilled", "processing", "dispatched", "delivered", "returned"] as const) ?? "unfulfilled";
    const customerAllowed = actor.scopes.includes("customers:read") && this.customers.readsEnabled();
    const deliveryAllowed = actor.scopes.includes("delivery:read");
    const result = await this.orders.fulfilmentQueue({ status, page: pageValue(input.page, 1, 1_000_000), pageSize: pageValue(input.pageSize, 25, 100) }, { includeCustomer: customerAllowed, includeDelivery: deliveryAllowed });
    return { ...result, data: result.data.map((row) => {
      const { customer, locality, deliveryPaymentStatus, ...base } = row;
      return { ...base,
        ...(customerAllowed ? { customer: { name: customer!.name } } : { customerDetails: { state: this.customers.readsEnabled() ? "not_authorized" : "unavailable" } }),
        ...(deliveryAllowed ? { deliveryPaymentStatus } : { deliveryDetails: { state: "not_authorized" } }),
        ...(customerAllowed ? { locality } : {}),
      };
    }) };
  }

  async getFulfilment(actor: McpReadActor, input: RecordValue) {
    requireScopes(actor, "fulfilment:read"); const reference = orderReference(String(input.orderReference ?? ""));
    const deliveryAllowed = actor.scopes.includes("delivery:read");
    const [read, fulfilmentHistory, deliveryHistory] = await Promise.all([
      this.fulfilment.read(reference, { includeDelivery: deliveryAllowed, includeProductPayment: false }),
      this.fulfilment.fulfilmentHistoryPage(reference, pageValue(input.historyLimit, 25, 50), input.historyCursor as string | undefined),
      deliveryAllowed ? this.fulfilment.deliveryHistoryPage(reference, pageValue(input.deliveryHistoryLimit, 25, 50), input.deliveryHistoryCursor as string | undefined) : Promise.resolve(null),
    ]);
    return {
      orderReference: read.orderReference,
      orderStatus: read.orderStatus,
      fulfilmentStatus: read.fulfilmentStatus,
      version: read.version,
      history: { data: fulfilmentHistory.data.map(safeFulfilmentEvent), nextCursor: fulfilmentHistory.nextCursor },
      deliveryDetails: deliveryAllowed
        ? { latestQuote: safeQuote(read.latestDeliveryQuote), latestPayment: safeDeliveryEvent(read.latestDeliveryPayment), history: { data: deliveryHistory?.data.map(safeFulfilmentEvent) ?? [], nextCursor: deliveryHistory?.nextCursor ?? null } }
        : { state: "not_authorized" },
    };
  }

  async listDeliveryQuotes(actor: McpReadActor, input: RecordValue) {
    requireScopes(actor, "delivery:read"); const rows = await this.fulfilment.quoteHistoryPage(orderReference(String(input.orderReference ?? "")), pageValue(input.limit, 25, 50), input.cursor as string | undefined);
    return { data: rows.data.map(safeQuote), nextCursor: rows.nextCursor };
  }
}

@Injectable()
export class McpCustomerReadService {
  constructor(@Inject(CustomersService) private readonly customers: CustomersService) {}
  async search(actor: McpReadActor, input: RecordValue) {
    requireScopes(actor, "customers:read");
    if (!this.customers.readsEnabled()) return { state: "unavailable", reason: "CUSTOMER_READS_DISABLED" };
    const financialAllowed = actor.scopes.includes("customers:financial:read");
    const result = await this.customers.list({ page: pageValue(input.page, 1, 1_000_000), pageSize: pageValue(input.pageSize, 25, 100), q: shortSearch(input.q) });
    return { ...result, data: result.data.map((row) => customerSummary(row, financialAllowed)) };
  }
  async get(actor: McpReadActor, id: string, input: RecordValue) {
    requireScopes(actor, "customers:read"); uuid(id);
    if (!this.customers.readsEnabled()) return { state: "unavailable", reason: "CUSTOMER_READS_DISABLED" };
    const financialAllowed = actor.scopes.includes("customers:financial:read");
    const result = await this.customers.detail(id, pageValue(input.page, 1, 1_000_000), pageValue(input.pageSize, 25, 100));
    const profile = omit(result, ["email", "phone", "whatsappNumber", "netProductSpendKobo", "orderCount", "paidOrderCount", "returningCustomer", "orders", "orderHistory"]);
    const { netProductSpendKobo, orderCount, paidOrderCount, returningCustomer, orders, orderHistory } = result;
    return {
      ...profile,
      financialHistory: financialAllowed ? { state: "available", netProductSpendKobo, orderCount, paidOrderCount, returningCustomer, orderHistory } : { state: "not_authorized" },
      orders: orders.map((row) => {
        const safe = omit(row, ["customerName", "customerEmail", "customerPhone", "customerWhatsapp", "productTotalKobo", "netProductSpendKobo", "successfullyPaid", "productPaymentStatus"]);
        const { productTotalKobo, netProductSpendKobo: orderNet, successfullyPaid, productPaymentStatus } = row;
        return { ...safe, ...(financialAllowed ? { financial: { productTotalKobo, netProductSpendKobo: orderNet, successfullyPaid, productPaymentStatus } } : { financialHistory: { state: "not_authorized" } }) };
      }),
    };
  }
  async correctionTargets(actor: McpReadActor, input: RecordValue) {
    requireScopes(actor, "customers:read");
    if (!this.customers.readsEnabled()) return { state: "unavailable", reason: "CUSTOMER_READS_DISABLED" };
    const result = await this.customers.correctionTargets({ page: pageValue(input.page, 1, 1_000_000), pageSize: pageValue(input.pageSize, 25, 100), q: shortSearch(input.q), excludeCustomerId: input.excludeCustomerId === undefined ? undefined : uuid(String(input.excludeCustomerId)) });
    return { ...result, data: result.data.map((row) => ({ id: row.id, displayName: row.displayName })) };
  }
}

@Injectable()
export class McpRefundSettingsReadService {
  constructor(@Inject(RefundService) private readonly refunds: RefundService, @Inject(BusinessSettingsService) private readonly settings: BusinessSettingsService) {}
  async listRefundReviewItems(actor: McpReadActor, input: RecordValue) {
    requireScopes(actor, "refunds:read");
    const page = await this.refunds.listReviewPayments(input.cursor as string | undefined);
    return { data: page.data.map((row) => ({ paymentAttemptId: row.paymentAttemptId, orderReference: row.orderReference, createdAt: row.createdAt, paymentStatus: row.paymentStatus, amountKobo: row.amountKobo, maxRefundAmountKobo: row.maxRefundAmountKobo, currency: row.currency, eligible: row.eligible, canRetry: row.canRetry, refund: row.refund })), nextCursor: page.nextCursor };
  }
  async getRefundReviewHistory(actor: McpReadActor, input: RecordValue) {
    requireScopes(actor, "refunds:read");
    const page = await this.refunds.listReviewHistory(String(input.paymentAttemptId ?? ""), input.cursor as string | undefined);
    return { data: page.data.map((row) => ({ id: row.id, eventType: row.eventType, status: row.status, at: row.at })), nextCursor: page.nextCursor };
  }
  async getRefund(actor: McpReadActor, id: string) {
    requireScopes(actor, "refunds:read"); const row = await this.refunds.get(uuid(id));
    const { id: refundId, amountKobo, currency, status, requestedAt, updatedAt, canRetry } = row;
    return { id: refundId, amountKobo, currency, status, requestedAt, updatedAt, canRetry };
  }
  async getBusinessSettings(actor: McpReadActor) {
    requireScopes(actor, "settings:read");
    const result = await this.settings.publicSettings();
    return result ?? { state: "unavailable" };
  }
}

function enumValue<const T extends readonly string[]>(value: unknown, allowed: T): T[number] | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !allowed.includes(value)) throw new Error("INVALID_ARGUMENT");
  return value as T[number];
}
function orderReference(value: string): string { if (!/^[A-Za-z0-9-]{1,40}$/.test(value)) throw new Error("INVALID_ARGUMENT"); return value; }
function customerSummary(row: RecordValue, financial: boolean) {
  const minimal = omit(row, ["email", "phone", "whatsappNumber", "netProductSpendKobo", "paidOrderCount", "returningCustomer"]);
  const { netProductSpendKobo, paidOrderCount, returningCustomer } = row;
  return { ...minimal, financialHistory: financial ? { state: "available", netProductSpendKobo, paidOrderCount, returningCustomer } : { state: "not_authorized" } };
}
function omit(value: RecordValue, fields: readonly string[]): RecordValue {
  return Object.fromEntries(Object.entries(value).filter(([key]) => !fields.includes(key)));
}
function safeQuote(value: unknown) {
  if (!value) return null;
  const row = record(value);
  return { id: row.id, amountKobo: row.amountKobo, currency: row.currency, status: row.status, quotedAt: row.quotedAt, acceptedAt: row.acceptedAt, supersededAt: row.supersededAt };
}
function safeDeliveryEvent(value: unknown) {
  if (!value) return null;
  const row = record(value); return { id: row.id, status: row.status, quoteId: row.quoteId, recordedAt: row.recordedAt };
}
function safeFulfilmentEvent(value: unknown) {
  const row = record(value); return { occurredAt: row.at, action: row.action, entityType: row.entityType };
}
