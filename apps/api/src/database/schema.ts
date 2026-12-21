import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  index,
  foreignKey,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";
import type { AnyPgColumn } from "drizzle-orm/pg-core";

const id = () => uuid("id").defaultRandom().primaryKey();
const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const updatedAt = () => timestamp("updated_at", { withTimezone: true }).notNull().defaultNow();
const amount = (name: string) => bigint(name, { mode: "bigint" }).notNull();

export const adminUsers = pgTable(
  "admin_users",
  {
    id: smallint("id").primaryKey().default(1),
    email: varchar("email", { length: 320 }).notNull().unique(),
    passwordHash: text("password_hash").notNull(),
    totpSecretEncrypted: text("totp_secret_encrypted"),
    totpEnabledAt: timestamp("totp_enabled_at", { withTimezone: true }),
    totpLastStep: bigint("totp_last_step", { mode: "bigint" }),
    mfaState: varchar("mfa_state", { length: 24 }).notNull().default("initial_enrollment"),
    credentialVersion: integer("credential_version").notNull().default(1),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    disabledAt: timestamp("disabled_at", { withTimezone: true }),
  },
  (table) => [check("admin_users_single_owner_id", sql`${table.id} = 1`), check("admin_users_credential_version_positive", sql`${table.credentialVersion} > 0`), check("admin_users_mfa_state_check", sql`${table.mfaState} in ('initial_enrollment', 'active', 'recovery_pending')`)],
);

export const productCategories = pgTable(
  "product_categories",
  {
    id: id(),
    parentId: uuid("parent_id").references((): AnyPgColumn => productCategories.id, { onDelete: "restrict" }),
    slug: varchar("slug", { length: 160 }).notNull().unique(),
    name: varchar("name", { length: 160 }).notNull(),
    description: text("description"),
    sortOrder: integer("sort_order").notNull().default(0),
    isActive: boolean("is_active").notNull().default(true),
    revision: integer("revision").notNull().default(1),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [check("product_categories_revision_positive", sql`${table.revision} > 0`), index("product_categories_parent_active_idx").on(table.parentId, table.isActive)],
);

export const products = pgTable(
  "products",
  {
    id: id(),
    categoryId: uuid("category_id").notNull().references(() => productCategories.id, { onDelete: "restrict" }),
    slug: varchar("slug", { length: 180 }).notNull().unique(),
    name: varchar("name", { length: 240 }).notNull(),
    description: text("description"),
    status: varchar("status", { length: 24 }).notNull().default("draft"),
    deletionState: varchar("deletion_state", { length: 16 }).notNull().default("active"),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    revision: integer("revision").notNull().default(1),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    check("products_status_check", sql`${table.status} in ('draft', 'published', 'archived')`),
    check("products_deletion_state_check", sql`${table.deletionState} in ('active', 'deleting')`),
    check("products_revision_positive", sql`${table.revision} > 0`),
    index("products_category_status_idx").on(table.categoryId, table.status),
  ],
);

export const productMedia = pgTable(
  "product_media",
  {
    id: id(),
    productId: uuid("product_id").notNull().references(() => products.id, { onDelete: "restrict" }),
    storageKey: text("storage_key").notNull().unique(),
    publicUrl: text("public_url").notNull(),
    altText: varchar("alt_text", { length: 500 }).notNull(),
    contentType: varchar("content_type", { length: 120 }).notNull(),
    byteSize: bigint("byte_size", { mode: "number" }).notNull(),
    sortOrder: integer("sort_order").notNull().default(0),
    storageState: varchar("storage_state", { length: 16 }).notNull().default("ready"),
    uploadProtocol: varchar("upload_protocol", { length: 16 }).notNull().default("legacy"),
    createdAt: createdAt(),
  },
  (table) => [check("product_media_byte_size_positive", sql`${table.byteSize} > 0`), check("product_media_storage_state_check", sql`${table.storageState} in ('uploading', 'ready', 'deleting')`), check("product_media_upload_protocol_check", sql`${table.uploadProtocol} in ('legacy', 'conditional')`), index("product_media_product_idx").on(table.productId, table.sortOrder)],
);

export const productMediaOrphans = pgTable(
  "product_media_orphans",
  {
    id: id(),
    mediaId: uuid("media_id"),
    productId: uuid("product_id"),
    storageKey: text("storage_key").notNull().unique(),
    uploadProtocol: varchar("upload_protocol", { length: 16 }).notNull(),
    state: varchar("state", { length: 24 }).notNull().default("uploading"),
    attempts: integer("attempts").notNull().default(0),
    lastError: varchar("last_error", { length: 120 }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    fencedAt: timestamp("fenced_at", { withTimezone: true }),
  },
  (table) => [
    check("product_media_orphans_state_check", sql`${table.state} in ('uploading', 'pending', 'fenced', 'manual_review')`),
    check("product_media_orphans_protocol_check", sql`${table.uploadProtocol} in ('legacy', 'conditional')`),
    index("product_media_orphans_reconcile_idx").on(table.state, table.createdAt),
  ],
);

export const productVariants = pgTable(
  "product_variants",
  {
    id: id(),
    productId: uuid("product_id").notNull().references(() => products.id, { onDelete: "restrict" }),
    sku: varchar("sku", { length: 100 }).notNull().unique(),
    size: varchar("size", { length: 80 }).notNull(),
    color: varchar("color", { length: 100 }).notNull(),
    colorCode: varchar("color_code", { length: 16 }),
    priceKobo: amount("price_kobo"),
    isActive: boolean("is_active").notNull().default(true),
    revision: integer("revision").notNull().default(1),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex("product_variants_product_size_color_uq").on(table.productId, table.size, table.color),
    check("product_variants_price_nonnegative", sql`${table.priceKobo} >= 0`),
    check("product_variants_revision_positive", sql`${table.revision} > 0`),
    index("product_variants_product_active_idx").on(table.productId, table.isActive),
  ],
);

export const variantStock = pgTable(
  "variant_stock",
  {
    variantId: uuid("variant_id").primaryKey().references(() => productVariants.id, { onDelete: "restrict" }),
    onHand: integer("on_hand").notNull().default(0),
    reserved: integer("reserved").notNull().default(0),
    revision: integer("revision").notNull().default(1),
    updatedAt: updatedAt(),
  },
  (table) => [
    check("variant_stock_on_hand_nonnegative", sql`${table.onHand} >= 0`),
    check("variant_stock_reserved_nonnegative", sql`${table.reserved} >= 0`),
    check("variant_stock_reserved_within_on_hand", sql`${table.reserved} <= ${table.onHand}`),
    check("variant_stock_revision_positive", sql`${table.revision} > 0`),
  ],
);

export const policyDrafts = pgTable(
  "policy_drafts",
  {
    id: smallint("id").primaryKey().default(1),
    content: text("content").notNull(),
    revision: integer("revision").notNull().default(1),
    updatedBy: smallint("updated_by").references(() => adminUsers.id, { onDelete: "restrict" }),
    updatedAt: updatedAt(),
  },
  (table) => [
    check("policy_drafts_singleton_id", sql`${table.id} = 1`),
    check("policy_drafts_revision_positive", sql`${table.revision} > 0`),
  ],
);

export const policyVersions = pgTable(
  "policy_versions",
  {
    id: id(),
    versionNumber: integer("version_number").notNull().unique(),
    content: text("content").notNull(),
    contentSha256: varchar("content_sha256", { length: 64 }).notNull(),
    publishedBy: smallint("published_by").references(() => adminUsers.id, { onDelete: "restrict" }),
    publishedAt: timestamp("published_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check("policy_versions_version_positive", sql`${table.versionNumber} > 0`),
    check("policy_versions_sha256_format", sql`${table.contentSha256} ~ '^[0-9a-f]{64}$'`),
  ],
);

export const activePolicy = pgTable(
  "active_policy",
  {
    id: smallint("id").primaryKey().default(1),
    policyVersionId: uuid("policy_version_id").notNull().unique().references(() => policyVersions.id, { onDelete: "restrict" }),
    activatedAt: timestamp("activated_at", { withTimezone: true }).notNull().defaultNow(),
    activatedBy: smallint("activated_by").references(() => adminUsers.id, { onDelete: "restrict" }),
  },
  (table) => [check("active_policy_singleton_id", sql`${table.id} = 1`)],
);

export const checkoutAttempts = pgTable(
  "checkout_attempts",
  {
    id: id(),
    idempotencyKey: varchar("idempotency_key", { length: 160 }).notNull().unique(),
    status: varchar("status", { length: 24 }).notNull().default("started"),
    policyVersionId: uuid("policy_version_id").references(() => policyVersions.id, { onDelete: "restrict" }),
    productTotalKobo: amount("product_total_kobo"),
    createdAt: createdAt(),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  (table) => [
    check("checkout_attempts_status_check", sql`${table.status} in ('started', 'priced', 'ordered', 'expired', 'failed')`),
    check("checkout_attempts_total_nonnegative", sql`${table.productTotalKobo} >= 0`),
    index("checkout_attempts_status_created_idx").on(table.status, table.createdAt),
  ],
);

export const checkoutRateLimits = pgTable(
  "checkout_rate_limits",
  {
    clientKeyHash: varchar("client_key_hash", { length: 64 }).notNull(),
    windowStartedAt: timestamp("window_started_at", { withTimezone: true }).notNull(),
    requestCount: integer("request_count").notNull().default(1),
  },
  (table) => [
    primaryKey({ name: "checkout_rate_limits_pk", columns: [table.clientKeyHash, table.windowStartedAt] }),
    check("checkout_rate_limits_hash_format", sql`${table.clientKeyHash} ~ '^[0-9a-f]{64}$'`),
    check("checkout_rate_limits_count_positive", sql`${table.requestCount} > 0`),
    index("checkout_rate_limits_window_idx").on(table.windowStartedAt),
  ],
);

export const orders = pgTable(
  "orders",
  {
    id: id(),
    checkoutAttemptId: uuid("checkout_attempt_id").notNull().unique().references(() => checkoutAttempts.id, { onDelete: "restrict" }),
    orderReference: varchar("order_reference", { length: 40 }).notNull().unique(),
    orderStatus: varchar("order_status", { length: 24 }).notNull().default("pending_payment"),
    fulfilmentStatus: varchar("fulfilment_status", { length: 24 }).notNull().default("unfulfilled"),
    customerId: uuid("customer_id").references((): AnyPgColumn => customers.id, { onDelete: "restrict" }),
    customerName: varchar("customer_name", { length: 240 }).notNull(),
    customerEmail: varchar("customer_email", { length: 320 }).notNull(),
    customerPhone: varchar("customer_phone", { length: 40 }).notNull(),
    customerWhatsapp: varchar("customer_whatsapp", { length: 16 }),
    customerOrderNote: varchar("customer_order_note", { length: 500 }),
    deliveryAddress: jsonb("delivery_address").$type<Record<string, string>>().notNull(),
    productTotalKobo: amount("product_total_kobo"),
    acceptedPolicyVersionId: uuid("accepted_policy_version_id").notNull().references(() => policyVersions.id, { onDelete: "restrict" }),
    acceptedPolicyContent: text("accepted_policy_content").notNull(),
    policyAcceptedAt: timestamp("policy_accepted_at", { withTimezone: true }).notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    check("orders_status_check", sql`${table.orderStatus} in ('pending_payment', 'paid', 'on_hold', 'cancelled', 'completed')`),
    check("orders_fulfilment_status_check", sql`${table.fulfilmentStatus} in ('unfulfilled', 'processing', 'dispatched', 'delivered', 'returned')`),
    check("orders_customer_whatsapp_e164_check", sql`${table.customerWhatsapp} is null or ${table.customerWhatsapp} ~ '^\\+[1-9][0-9]{6,14}$'`),
    check("orders_product_total_nonnegative", sql`${table.productTotalKobo} >= 0`),
    index("orders_created_idx").on(table.createdAt),
    index("orders_customer_created_idx").on(table.customerId, table.createdAt, table.id),
    index("orders_status_created_idx").on(table.orderStatus, table.createdAt),
    index("orders_policy_version_idx").on(table.acceptedPolicyVersionId),
  ],
);

export const customers = pgTable(
  "customers",
  {
    id: id(),
    displayName: varchar("display_name", { length: 240 }).notNull(),
    email: varchar("email", { length: 320 }).notNull(),
    phone: varchar("phone", { length: 40 }).notNull(),
    whatsappNumber: varchar("whatsapp_number", { length: 16 }),
    normalizedName: text("normalized_name"),
    normalizedEmail: text("normalized_email"),
    normalizedPhone: varchar("normalized_phone", { length: 16 }),
    normalizerVersion: integer("normalizer_version").notNull(),
    sourceOrderId: uuid("source_order_id").references((): AnyPgColumn => orders.id, { onDelete: "restrict" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    check("customers_normalizer_version_positive", sql`${table.normalizerVersion} > 0`),
    check("customers_whatsapp_e164_check", sql`${table.whatsappNumber} is null or ${table.whatsappNumber} ~ '^\\+[1-9][0-9]{6,14}$'`),
    uniqueIndex("customers_source_order_uq").on(table.sourceOrderId).where(sql`${table.sourceOrderId} is not null`),
    index("customers_normalized_email_idx").on(table.normalizedEmail),
    index("customers_normalized_phone_idx").on(table.normalizedPhone),
    index("customers_normalized_name_idx").on(table.normalizedName),
  ],
);

export const orderItems = pgTable(
  "order_items",
  {
    id: id(),
    orderId: uuid("order_id").notNull().references(() => orders.id, { onDelete: "restrict" }),
    productId: uuid("product_id").notNull().references(() => products.id, { onDelete: "restrict" }),
    variantId: uuid("variant_id").notNull().references(() => productVariants.id, { onDelete: "restrict" }),
    productNameSnapshot: varchar("product_name_snapshot", { length: 240 }).notNull(),
    skuSnapshot: varchar("sku_snapshot", { length: 100 }).notNull(),
    sizeSnapshot: varchar("size_snapshot", { length: 80 }).notNull(),
    colorSnapshot: varchar("color_snapshot", { length: 100 }).notNull(),
    unitPriceKobo: amount("unit_price_kobo"),
    quantity: integer("quantity").notNull(),
    lineTotalKobo: amount("line_total_kobo"),
    createdAt: createdAt(),
  },
  (table) => [
    check("order_items_quantity_positive", sql`${table.quantity} > 0`),
    check("order_items_unit_price_nonnegative", sql`${table.unitPriceKobo} >= 0`),
    check("order_items_line_total_nonnegative", sql`${table.lineTotalKobo} >= 0`),
    check("order_items_line_total_matches_quantity", sql`${table.lineTotalKobo} = ${table.unitPriceKobo} * ${table.quantity}`),
    uniqueIndex("order_items_order_variant_uq").on(table.orderId, table.variantId),
    index("order_items_product_idx").on(table.productId),
    index("order_items_variant_idx").on(table.variantId),
  ],
);

export const stockReservations = pgTable(
  "stock_reservations",
  {
    id: id(),
    checkoutAttemptId: uuid("checkout_attempt_id").notNull().references(() => checkoutAttempts.id, { onDelete: "restrict" }),
    orderId: uuid("order_id").references(() => orders.id, { onDelete: "restrict" }),
    variantId: uuid("variant_id").notNull().references(() => productVariants.id, { onDelete: "restrict" }),
    quantity: integer("quantity").notNull(),
    status: varchar("status", { length: 24 }).notNull().default("active"),
    providerExpiryConfirmedAt: timestamp("provider_expiry_confirmed_at", { withTimezone: true }),
    releasedAt: timestamp("released_at", { withTimezone: true }),
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    check("stock_reservations_quantity_positive", sql`${table.quantity} > 0`),
    check("stock_reservations_status_check", sql`${table.status} in ('active', 'released', 'consumed', 'on_hold')`),
    uniqueIndex("stock_reservations_checkout_variant_uq").on(table.checkoutAttemptId, table.variantId),
    index("stock_reservations_variant_status_idx").on(table.variantId, table.status),
    index("stock_reservations_active_created_idx").on(table.createdAt).where(sql`${table.status} = 'active'`),
  ],
);

export const deliveryQuotes = pgTable(
  "delivery_quotes",
  {
    id: id(),
    orderId: uuid("order_id").notNull().references(() => orders.id, { onDelete: "restrict" }),
    quotedAmountKobo: amount("quoted_amount_kobo"),
    currency: varchar("currency", { length: 3 }).notNull().default("NGN"),
    status: varchar("status", { length: 20 }).notNull().default("quoted"),
    notes: text("notes"),
    quotedBy: smallint("quoted_by").references(() => adminUsers.id, { onDelete: "restrict" }),
    quotedAt: timestamp("quoted_at", { withTimezone: true }).notNull().defaultNow(),
    acceptedAt: timestamp("accepted_at", { withTimezone: true }),
    supersededAt: timestamp("superseded_at", { withTimezone: true }),
  },
  (table) => [
    check("delivery_quotes_amount_positive", sql`${table.quotedAmountKobo} > 0`),
    check("delivery_quotes_currency_ngn", sql`${table.currency} = 'NGN'`),
    check("delivery_quotes_status_check", sql`${table.status} in ('quoted', 'accepted', 'declined', 'superseded')`),
    index("delivery_quotes_order_created_idx").on(table.orderId, table.quotedAt),
  ],
);

export const deliveryPaymentEvents = pgTable(
  "delivery_payment_events",
  {
    id: id(),
    orderId: uuid("order_id").notNull().references(() => orders.id, { onDelete: "restrict" }),
    quoteId: uuid("quote_id").references(() => deliveryQuotes.id, { onDelete: "restrict" }),
    status: varchar("status", { length: 20 }).notNull(),
    notes: text("notes"),
    recordedBy: smallint("recorded_by").references(() => adminUsers.id, { onDelete: "restrict" }),
    recordedAt: timestamp("recorded_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check("delivery_payment_events_status_check", sql`${table.status} in ('unpaid', 'paid', 'waived', 'refunded')`),
    index("delivery_payment_events_order_recorded_idx").on(table.orderId, table.recordedAt),
  ],
);

export const guestOrderTokens = pgTable(
  "guest_order_tokens",
  {
    id: id(),
    orderId: uuid("order_id").notNull().references(() => orders.id, { onDelete: "restrict" }),
    tokenHash: varchar("token_hash", { length: 64 }).notNull().unique(),
    issuedAt: timestamp("issued_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true })
      .notNull()
      .default(sql`now() + interval '2160 hours'`),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    replacesTokenId: uuid("replaces_token_id").references((): AnyPgColumn => guestOrderTokens.id, { onDelete: "restrict" }),
  },
  (table) => [
    check("guest_order_tokens_hash_format", sql`${table.tokenHash} ~ '^[0-9a-f]{64}$'`),
    check(
      "guest_order_tokens_ninety_days",
      sql`${table.expiresAt} = (${table.issuedAt} at time zone 'UTC' + interval '2160 hours') at time zone 'UTC'`,
    ),
    uniqueIndex("guest_order_tokens_one_active_per_order_uq").on(table.orderId).where(sql`${table.revokedAt} is null`),
    uniqueIndex("guest_order_tokens_id_order_id_uq").on(table.id, table.orderId),
    index("guest_order_tokens_expiry_idx").on(table.expiresAt).where(sql`${table.revokedAt} is null`),
  ],
);

export const paymentAttempts = pgTable(
  "payment_attempts",
  {
    id: id(),
    orderId: uuid("order_id").notNull().references(() => orders.id, { onDelete: "restrict" }),
    idempotencyKey: varchar("idempotency_key", { length: 160 }).notNull().unique(),
    provider: varchar("provider", { length: 80 }).notNull(),
    status: varchar("status", { length: 24 }).notNull().default("created"),
    amountKobo: amount("amount_kobo"),
    orderCurrency: varchar("order_currency", { length: 3 }).notNull().default("NGN"),
    providerAmount: varchar("provider_amount", { length: 100 }),
    providerAmountPaid: varchar("provider_amount_paid", { length: 100 }),
    providerCurrency: varchar("provider_currency", { length: 3 }),
    providerAmountUnit: varchar("provider_amount_unit", { length: 80 }),
    providerFeeAmount: varchar("provider_fee_amount", { length: 100 }),
    providerFeeCurrency: varchar("provider_fee_currency", { length: 3 }),
    providerFeePaidBy: varchar("provider_fee_paid_by", { length: 24 }),
    providerMerchantBearsCost: boolean("provider_merchant_bears_cost"),
    providerPaymentMethod: varchar("provider_payment_method", { length: 80 }),
    providerIsRefundable: boolean("provider_is_refundable"),
    conversionBasis: jsonb("conversion_basis").$type<Record<string, unknown>>(),
    providerReference: varchar("provider_reference", { length: 180 }),
    providerSessionId: varchar("provider_session_id", { length: 128 }),
    providerCheckoutUrl: text("provider_checkout_url"),
    providerSessionExpiresAt: timestamp("provider_session_expires_at", { withTimezone: true }),
    providerRequestHash: varchar("provider_request_hash", { length: 64 }),
    providerScopeHash: varchar("provider_scope_hash", { length: 64 }),
    providerRequestDispatchedAt: timestamp("provider_request_dispatched_at", { withTimezone: true }),
    reconcileAttemptedAt: timestamp("reconcile_attempted_at", { withTimezone: true }),
    reconcileLeaseToken: uuid("reconcile_lease_token"),
    reconcileLeaseUntil: timestamp("reconcile_lease_until", { withTimezone: true }),
    initiatedAt: timestamp("initiated_at", { withTimezone: true }),
    confirmedAt: timestamp("confirmed_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    check("payment_attempts_status_check", sql`${table.status} in ('created', 'pending', 'succeeded', 'failed', 'cancelled', 'disputed', 'underpaid', 'on_hold')`),
    check("payment_attempts_succeeded_evidence_check", sql`${table.status} <> 'succeeded' or (${table.provider} = 'bachs' and ${table.providerReference} is not null and ${table.providerSessionId} is not null and ${table.providerCurrency} = 'NGN' and ${table.providerAmount} is not null and ${table.providerAmountPaid} is not null and ${table.confirmedAt} is not null)`),
    check("payment_attempts_amount_nonnegative", sql`${table.amountKobo} >= 0`),
    check("payment_attempts_order_currency_ngn", sql`${table.orderCurrency} = 'NGN'`),
    check("payment_attempts_provider_currency_format", sql`${table.providerCurrency} is null or ${table.providerCurrency} ~ '^[A-Z]{3}$'`),
    check("payment_attempts_provider_fee_currency_format", sql`${table.providerFeeCurrency} is null or ${table.providerFeeCurrency} ~ '^[A-Z]{3}$'`),
    check("payment_attempts_provider_amount_format", sql`${table.providerAmount} is null or ${table.providerAmount} ~ '^[0-9]+(\\.[0-9]+)?$'`),
    check("payment_attempts_provider_amount_paid_format", sql`${table.providerAmountPaid} is null or ${table.providerAmountPaid} ~ '^[0-9]+(\\.[0-9]+)?$'`),
    check("payment_attempts_provider_fee_format", sql`${table.providerFeeAmount} is null or ${table.providerFeeAmount} ~ '^[0-9]+(\\.[0-9]+)?$'`),
    check("payment_attempts_request_hash_format", sql`${table.providerRequestHash} is null or ${table.providerRequestHash} ~ '^[0-9a-f]{64}$'`),
    check("payment_attempts_scope_hash_format", sql`${table.providerScopeHash} is null or ${table.providerScopeHash} ~ '^[0-9a-f]{64}$'`),
    check("payment_attempts_provider_tuple_complete", sql`${table.status} = 'created' or (${table.providerAmount} is not null and ${table.providerCurrency} is not null and ${table.providerAmountUnit} is not null and (${table.providerCurrency} = 'NGN' or ${table.conversionBasis} is not null))`),
    uniqueIndex("payment_attempts_provider_reference_uq").on(table.provider, table.providerReference).where(sql`${table.providerReference} is not null`),
    uniqueIndex("payment_attempts_provider_session_uq").on(table.provider, table.providerSessionId).where(sql`${table.providerSessionId} is not null`),
    uniqueIndex("payment_attempts_one_capture_per_order_uq").on(table.orderId).where(sql`${table.provider} = 'bachs' and ${table.status} in ('succeeded', 'on_hold') and ${table.providerReference} is not null`),
    index("payment_attempts_order_created_idx").on(table.orderId, table.createdAt),
    index("payment_attempts_reconcile_idx").on(table.status, table.reconcileAttemptedAt, table.createdAt)
      .where(sql`${table.status} in ('pending', 'underpaid', 'on_hold', 'cancelled')`),
  ],
);

export const paymentInitiationTokens = pgTable(
  "payment_initiation_tokens",
  {
    id: id(),
    paymentAttemptId: uuid("payment_attempt_id").notNull().unique().references(() => paymentAttempts.id, { onDelete: "restrict" }),
    tokenHash: varchar("token_hash", { length: 64 }).notNull().unique(),
    issuedAt: timestamp("issued_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (table) => [
    check("payment_initiation_tokens_hash_format", sql`${table.tokenHash} ~ '^[0-9a-f]{64}$'`),
    check("payment_initiation_tokens_expiry_after_issue", sql`${table.expiresAt} > ${table.issuedAt}`),
    index("payment_initiation_tokens_expiry_idx").on(table.expiresAt).where(sql`${table.revokedAt} is null`),
  ],
);

export const providerWebhookEvents = pgTable(
  "provider_webhook_events",
  {
    id: id(),
    paymentAttemptId: uuid("payment_attempt_id").references(() => paymentAttempts.id, { onDelete: "restrict" }),
    providerSessionId: varchar("provider_session_id", { length: 128 }),
    providerChargeId: varchar("provider_charge_id", { length: 128 }),
    providerOrderReference: varchar("provider_order_reference", { length: 180 }),
    provider: varchar("provider", { length: 80 }).notNull(),
    providerEventId: varchar("provider_event_id", { length: 200 }).notNull(),
    eventType: varchar("event_type", { length: 160 }).notNull(),
    payloadSha256: varchar("payload_sha256", { length: 64 }).notNull(),
    signatureVerifiedAt: timestamp("signature_verified_at", { withTimezone: true }),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
    processingAttemptedAt: timestamp("processing_attempted_at", { withTimezone: true }),
    processingClaimToken: uuid("processing_claim_token"),
    processedAt: timestamp("processed_at", { withTimezone: true }),
    processingStatus: varchar("processing_status", { length: 24 }).notNull().default("received"),
    failureCode: varchar("failure_code", { length: 80 }),
  },
  (table) => [
    uniqueIndex("provider_webhook_events_provider_id_uq").on(table.provider, table.providerEventId),
    check("provider_webhook_events_hash_format", sql`${table.payloadSha256} ~ '^[0-9a-f]{64}$'`),
    check("provider_webhook_events_status_check", sql`${table.processingStatus} in ('received', 'processing', 'processed', 'failed', 'ignored')`),
    check("provider_webhook_events_processed_signature_check", sql`${table.processingStatus} <> 'processed' or ${table.signatureVerifiedAt} is not null`),
    index("provider_webhook_events_attempt_idx").on(table.paymentAttemptId),
  ],
);

export const paymentEvents = pgTable(
  "payment_events",
  {
    id: id(),
    paymentAttemptId: uuid("payment_attempt_id").notNull().references(() => paymentAttempts.id, { onDelete: "restrict" }),
    webhookEventId: uuid("webhook_event_id").references(() => providerWebhookEvents.id, { onDelete: "restrict" }),
    eventType: varchar("event_type", { length: 100 }).notNull(),
    previousStatus: varchar("previous_status", { length: 24 }),
    nextStatus: varchar("next_status", { length: 24 }).notNull(),
    details: jsonb("details").$type<Record<string, unknown>>().notNull().default({}),
    recordedAt: timestamp("recorded_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check("payment_events_next_status_check", sql`${table.nextStatus} in ('created', 'pending', 'succeeded', 'failed', 'cancelled', 'disputed', 'underpaid', 'on_hold')`),
    check("payment_events_previous_status_check", sql`${table.previousStatus} is null or ${table.previousStatus} in ('created', 'pending', 'succeeded', 'failed', 'cancelled', 'disputed', 'underpaid', 'on_hold')`),
    index("payment_events_attempt_recorded_idx").on(table.paymentAttemptId, table.recordedAt),
    uniqueIndex("payment_events_webhook_uq").on(table.webhookEventId).where(sql`${table.webhookEventId} is not null`),
  ],
);

export const refundRequests = pgTable(
  "refund_requests",
  {
    id: id(),
    paymentAttemptId: uuid("payment_attempt_id").notNull().references(() => paymentAttempts.id, { onDelete: "restrict" }),
    idempotencyKey: varchar("idempotency_key", { length: 160 }).notNull().unique(),
    requestHash: varchar("request_hash", { length: 64 }),
    providerScopeHash: varchar("provider_scope_hash", { length: 64 }),
    providerMerchantId: varchar("provider_merchant_id", { length: 128 }),
    providerEnvironment: varchar("provider_environment", { length: 16 }),
    amountKobo: amount("amount_kobo"),
    currency: varchar("currency", { length: 3 }).notNull().default("NGN"),
    status: varchar("status", { length: 24 }).notNull().default("requested"),
    requestedBy: smallint("requested_by").notNull().references(() => adminUsers.id, { onDelete: "restrict" }),
    reason: text("reason"),
    requestedAt: timestamp("requested_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: updatedAt(),
  },
  (table) => [
    check("refund_requests_amount_positive", sql`${table.amountKobo} > 0`),
    check("refund_requests_currency_ngn", sql`${table.currency} = 'NGN'`),
    check("refund_requests_status_check", sql`${table.status} in ('requested', 'pending', 'ambiguous', 'succeeded', 'failed', 'cancelled')`),
    check("refund_requests_hash_format", sql`${table.requestHash} is null or ${table.requestHash} ~ '^[0-9a-f]{64}$'`),
    check("refund_requests_scope_hash_format", sql`${table.providerScopeHash} is null or ${table.providerScopeHash} ~ '^[0-9a-f]{64}$'`),
    check("refund_requests_provider_merchant_id_format", sql`${table.providerMerchantId} is null or ${table.providerMerchantId} ~ '^[A-Za-z0-9_-]{1,128}$'`),
    check("refund_requests_provider_environment_check", sql`${table.providerEnvironment} is null or ${table.providerEnvironment} in ('sandbox','production')`),
    index("refund_requests_payment_status_idx").on(table.paymentAttemptId, table.status),
    uniqueIndex("refund_requests_one_active_per_payment_uq").on(table.paymentAttemptId)
      .where(sql`${table.status} in ('requested', 'pending', 'ambiguous', 'succeeded')`),
  ],
);

export const refundAttempts = pgTable(
  "refund_attempts",
  {
    id: id(),
    refundRequestId: uuid("refund_request_id").notNull().references(() => refundRequests.id, { onDelete: "restrict" }),
    provider: varchar("provider", { length: 80 }).notNull(),
    providerReference: varchar("provider_reference", { length: 180 }),
    providerIdempotencyKey: varchar("provider_idempotency_key", { length: 160 }),
    providerRefundId: varchar("provider_refund_id", { length: 128 }),
    providerChargeId: varchar("provider_charge_id", { length: 128 }),
    requestedAmount: varchar("requested_amount", { length: 100 }),
    refundedAmount: varchar("refunded_amount", { length: 100 }),
    providerFeeAmount: varchar("provider_fee_amount", { length: 100 }),
    providerFeeBearer: varchar("provider_fee_bearer", { length: 32 }),
    dispatchFeeBearer: varchar("dispatch_fee_bearer", { length: 16 }),
    feePolicyVersion: integer("fee_policy_version").notNull().default(1),
    status: varchar("status", { length: 24 }).notNull().default("pending"),
    providerAmount: varchar("provider_amount", { length: 100 }),
    providerCurrency: varchar("provider_currency", { length: 3 }),
    dispatchedAt: timestamp("dispatched_at", { withTimezone: true }),
    reconcileLeaseToken: uuid("reconcile_lease_token"),
    reconcileLeaseUntil: timestamp("reconcile_lease_until", { withTimezone: true }),
    failureCode: varchar("failure_code", { length: 80 }),
    initiatedAt: timestamp("initiated_at", { withTimezone: true }).notNull().defaultNow(),
    confirmedAt: timestamp("confirmed_at", { withTimezone: true }),
  },
  (table) => [
    check("refund_attempts_status_check", sql`${table.status} in ('requested', 'pending', 'ambiguous', 'succeeded', 'failed')`),
    check("refund_attempts_provider_currency_format", sql`${table.providerCurrency} is null or ${table.providerCurrency} ~ '^[A-Z]{3}$'`),
    check("refund_attempts_provider_amount_format", sql`${table.providerAmount} is null or ${table.providerAmount} ~ '^[0-9]+(\\.[0-9]+)?$'`),
    check("refund_attempts_requested_amount_format", sql`${table.requestedAmount} is null or ${table.requestedAmount} ~ '^[0-9]+(\\.[0-9]+)?$'`),
    check("refund_attempts_refunded_amount_format", sql`${table.refundedAmount} is null or ${table.refundedAmount} ~ '^[0-9]+(\\.[0-9]+)?$'`),
    check("refund_attempts_fee_amount_format", sql`${table.providerFeeAmount} is null or ${table.providerFeeAmount} ~ '^[0-9]+(\\.[0-9]+)?$'`),
    check("refund_attempts_dispatch_fee_bearer_check", sql`${table.dispatchFeeBearer} is null or ${table.dispatchFeeBearer} in ('org','customer')`),
    check("refund_attempts_fee_policy_version_check", sql`${table.feePolicyVersion} in (1,2)`),
    check("refund_attempts_v2_success_fee_evidence_check", sql`${table.feePolicyVersion} = 1 or ${table.status} <> 'succeeded' or ((
      ${table.dispatchFeeBearer} = 'org' and ${table.providerCurrency} = 'NGN' and ${table.requestedAmount} is not null
      and ${table.refundedAmount} is not null and ${table.providerAmount} is not null and ${table.providerFeeAmount} is not null
      and ${table.providerFeeBearer} = 'org' and ${table.providerFeeAmount}::numeric = 0
      and ${table.providerAmount}::numeric = ${table.requestedAmount}::numeric and ${table.refundedAmount}::numeric = ${table.requestedAmount}::numeric
    ) is true)`),
    uniqueIndex("refund_attempts_provider_reference_uq").on(table.provider, table.providerReference).where(sql`${table.providerReference} is not null`),
    uniqueIndex("refund_attempts_provider_refund_id_uq").on(table.provider, table.providerRefundId).where(sql`${table.providerRefundId} is not null`),
    uniqueIndex("refund_attempts_one_attempt_per_request_uq").on(table.refundRequestId),
    uniqueIndex("refund_attempts_one_active_per_charge_uq").on(table.provider, table.providerChargeId)
      .where(sql`${table.providerChargeId} is not null and ${table.status} in ('requested', 'pending', 'ambiguous', 'succeeded')`),
    index("refund_attempts_refund_idx").on(table.refundRequestId, table.initiatedAt),
    index("refund_attempts_reconcile_idx").on(table.status, table.initiatedAt).where(sql`${table.status} in ('pending', 'ambiguous')`),
  ],
);

export const refundEvents = pgTable(
  "refund_events",
  {
    id: id(),
    refundRequestId: uuid("refund_request_id").notNull().references(() => refundRequests.id, { onDelete: "restrict" }),
    refundAttemptId: uuid("refund_attempt_id").references(() => refundAttempts.id, { onDelete: "restrict" }),
    eventType: varchar("event_type", { length: 100 }).notNull(),
    providerEventId: varchar("provider_event_id", { length: 200 }),
    payloadSha256: varchar("payload_sha256", { length: 64 }),
    signatureVerifiedAt: timestamp("signature_verified_at", { withTimezone: true }),
    status: varchar("status", { length: 24 }).notNull(),
    details: jsonb("details").$type<Record<string, unknown>>().notNull().default({}),
    recordedAt: timestamp("recorded_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check("refund_events_status_check", sql`${table.status} in ('requested', 'pending', 'ambiguous', 'succeeded', 'failed', 'cancelled')`),
    check("refund_events_hash_format", sql`${table.payloadSha256} is null or ${table.payloadSha256} ~ '^[0-9a-f]{64}$'`),
    index("refund_events_request_recorded_idx").on(table.refundRequestId, table.recordedAt),
    uniqueIndex("refund_events_provider_event_uq").on(table.providerEventId).where(sql`${table.providerEventId} is not null`),
  ],
);

export const adminSessions = pgTable(
  "admin_sessions",
  {
    id: id(),
    adminUserId: smallint("admin_user_id").notNull().references(() => adminUsers.id, { onDelete: "restrict" }),
    tokenHash: varchar("token_hash", { length: 64 }).notNull().unique(),
    csrfTokenHash: varchar("csrf_token_hash", { length: 64 }).notNull(),
    credentialVersion: integer("credential_version").notNull(),
    createdAt: createdAt(),
    lastActivityAt: timestamp("last_activity_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (table) => [
    check("admin_sessions_hash_format", sql`${table.tokenHash} ~ '^[0-9a-f]{64}$'`),
    check("admin_sessions_expiry_after_creation", sql`${table.expiresAt} > ${table.createdAt}`),
    index("admin_sessions_user_expiry_idx").on(table.adminUserId, table.expiresAt),
    check("admin_sessions_csrf_hash_format", sql`${table.csrfTokenHash} ~ '^[0-9a-f]{64}$'`),
    check("admin_sessions_credential_version_positive", sql`${table.credentialVersion} > 0`),
    index("admin_sessions_active_expiry_idx").on(table.expiresAt).where(sql`${table.revokedAt} is null`),
  ],
);

export const adminRecoveryCodes = pgTable(
  "admin_recovery_codes",
  {
    id: id(),
    adminUserId: smallint("admin_user_id").notNull().references(() => adminUsers.id, { onDelete: "cascade" }),
    codeHash: text("code_hash").notNull(),
    createdAt: createdAt(),
    usedAt: timestamp("used_at", { withTimezone: true }),
  },
  (table) => [uniqueIndex("admin_recovery_codes_code_hash_uq").on(table.codeHash), index("admin_recovery_codes_owner_active_idx").on(table.adminUserId, table.usedAt)],
);

export const adminAuthChallenges = pgTable(
  "admin_auth_challenges",
  {
    id: id(),
    tokenHash: varchar("token_hash", { length: 64 }).notNull().unique(),
    credentialVersion: integer("credential_version").notNull(),
    csrfTokenHash: varchar("csrf_token_hash", { length: 64 }).notNull(),
    purpose: varchar("purpose", { length: 16 }).notNull(),
    pendingTotpSecretEncrypted: text("pending_totp_secret_encrypted"),
    attempts: integer("attempts").notNull().default(0),
    createdAt: createdAt(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  (table) => [
    check("admin_auth_challenges_purpose_check", sql`${table.purpose} in ('enroll', 'verify', 'recovery')`),
    check("admin_auth_challenges_attempts_check", sql`${table.attempts} >= 0 and ${table.attempts} <= 5`),
    check("admin_auth_challenges_token_hash_format", sql`${table.tokenHash} ~ '^[0-9a-f]{64}$'`),
    check("admin_auth_challenges_credential_version_positive", sql`${table.credentialVersion} > 0`),
    check("admin_auth_challenges_csrf_hash_format", sql`${table.csrfTokenHash} ~ '^[0-9a-f]{64}$'`),
    check("admin_auth_challenges_expiry_after_creation", sql`${table.expiresAt} > ${table.createdAt}`),
    index("admin_auth_challenges_expiry_idx").on(table.expiresAt),
  ],
);

export const adminMfaRecoveryGrants = pgTable(
  "admin_mfa_recovery_grants",
  {
    id: id(),
    adminUserId: smallint("admin_user_id").notNull().references(() => adminUsers.id, { onDelete: "cascade" }),
    tokenHash: varchar("token_hash", { length: 64 }).notNull().unique(),
    csrfTokenHash: varchar("csrf_token_hash", { length: 64 }).notNull(),
    pendingTotpSecretEncrypted: text("pending_totp_secret_encrypted").notNull(),
    requiresPasswordSetup: boolean("requires_password_setup").notNull().default(false),
    credentialVersion: integer("credential_version").notNull(),
    attempts: integer("attempts").notNull().default(0),
    createdAt: createdAt(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (table) => [
    check("admin_mfa_recovery_grants_hash_format", sql`${table.tokenHash} ~ '^[0-9a-f]{64}$'`),
    check("admin_mfa_recovery_grants_csrf_hash_format", sql`${table.csrfTokenHash} ~ '^[0-9a-f]{64}$'`),
    check("admin_mfa_recovery_grants_credential_version_positive", sql`${table.credentialVersion} > 0`),
    check("admin_mfa_recovery_grants_attempts_check", sql`${table.attempts} >= 0 and ${table.attempts} <= 5`),
    check("admin_mfa_recovery_grants_expiry_after_creation", sql`${table.expiresAt} > ${table.createdAt}`),
    index("admin_mfa_recovery_grants_expiry_idx").on(table.expiresAt),
  ],
);

export const adminAccountSecurityChallenges = pgTable(
  "admin_account_security_challenges",
  {
    id: id(),
    adminUserId: smallint("admin_user_id").notNull().references(() => adminUsers.id, { onDelete: "cascade" }),
    tokenHash: varchar("token_hash", { length: 64 }).notNull().unique(),
    tokenKeyId: varchar("token_key_id", { length: 32 }).notNull(),
    purpose: varchar("purpose", { length: 24 }).notNull(),
    targetEmail: varchar("target_email", { length: 320 }).notNull(),
    credentialVersion: integer("credential_version").notNull(),
    attempts: integer("attempts").notNull().default(0),
    createdAt: createdAt(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (table) => [
    check("admin_account_security_challenges_hash_format", sql`${table.tokenHash} ~ '^[0-9a-f]{64}$'`),
    check("admin_account_security_challenges_key_id_format", sql`${table.tokenKeyId} ~ '^[A-Za-z_][A-Za-z0-9_-]{0,31}$'`),
    check("admin_account_security_challenges_purpose_check", sql`${table.purpose} in ('password_reset', 'email_verification')`),
    check("admin_account_security_challenges_credential_version_positive", sql`${table.credentialVersion} > 0`),
    check("admin_account_security_challenges_attempts_check", sql`${table.attempts} >= 0 and ${table.attempts} <= 5`),
    check("admin_account_security_challenges_expiry_after_creation", sql`${table.expiresAt} > ${table.createdAt}`),
    check("admin_account_security_challenges_terminal_state_check", sql`${table.consumedAt} is null or ${table.revokedAt} is null`),
    index("admin_account_security_challenges_owner_purpose_expiry_idx").on(table.adminUserId, table.purpose, table.expiresAt),
    index("admin_account_security_challenges_expiry_idx").on(table.expiresAt),
  ],
);

export const adminAuthRateLimits = pgTable(
  "admin_auth_rate_limits",
  {
    bucketHash: varchar("bucket_hash", { length: 64 }).notNull(),
    windowStartedAt: timestamp("window_started_at", { withTimezone: true }).notNull(),
    attemptCount: integer("attempt_count").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.bucketHash, table.windowStartedAt], name: "admin_auth_rate_limits_pk" }),
    check("admin_auth_rate_limits_hash_format", sql`${table.bucketHash} ~ '^[0-9a-f]{64}$'`),
    check("admin_auth_rate_limits_count_positive", sql`${table.attemptCount} > 0`),
    index("admin_auth_rate_limits_window_idx").on(table.windowStartedAt),
  ],
);

export const customerIdentities = pgTable(
  "customer_identities",
  {
    id: id(),
    canonicalEmail: varchar("canonical_email", { length: 320 }).notNull().unique(),
    normalizerVersion: smallint("normalizer_version").notNull().default(1),
    verifiedAt: timestamp("verified_at", { withTimezone: true }).notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    disabledAt: timestamp("disabled_at", { withTimezone: true }),
  },
  (table) => [
    check("customer_identities_email_nonempty", sql`length(${table.canonicalEmail}) between 3 and 320`),
    check("customer_identities_normalizer_positive", sql`${table.normalizerVersion} > 0`),
  ],
);

export const customerAuthChallenges = pgTable(
  "customer_auth_challenges",
  {
    id: id(),
    canonicalEmail: varchar("canonical_email", { length: 320 }).notNull(),
    flowIdHash: varchar("flow_id_hash", { length: 64 }).notNull(),
    purpose: varchar("purpose", { length: 24 }).notNull().default("customer_sign_in"),
    codeMac: varchar("code_mac", { length: 64 }).notNull(),
    macKeyId: varchar("mac_key_id", { length: 32 }).notNull(),
    deliveryCiphertext: text("delivery_ciphertext"),
    deliveryKeyId: varchar("delivery_key_id", { length: 32 }),
    attemptCount: smallint("attempt_count").notNull().default(0),
    createdAt: createdAt(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    resendAfter: timestamp("resend_after", { withTimezone: true }).notNull(),
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
    supersededAt: timestamp("superseded_at", { withTimezone: true }),
    deliveryOutboxId: uuid("delivery_outbox_id"),
    metadataDeleteAfter: timestamp("metadata_delete_after", { withTimezone: true }).notNull(),
  },
  (table) => [
    check("customer_auth_challenges_email_nonempty", sql`length(${table.canonicalEmail}) between 3 and 320`),
    check("customer_auth_challenges_flow_hash_format", sql`${table.flowIdHash} ~ '^[0-9a-f]{64}$'`),
    check("customer_auth_challenges_mac_format", sql`${table.codeMac} ~ '^[0-9a-f]{64}$'`),
    check("customer_auth_challenges_key_id_format", sql`${table.macKeyId} ~ '^[A-Za-z_][A-Za-z0-9_-]{0,31}$'`),
    check("customer_auth_challenges_delivery_key_pair", sql`(${table.deliveryCiphertext} is null and ${table.deliveryKeyId} is null) or (${table.deliveryCiphertext} is not null and ${table.deliveryKeyId} is not null)`),
    check("customer_auth_challenges_delivery_key_id_format", sql`${table.deliveryKeyId} is null or ${table.deliveryKeyId} ~ '^[A-Za-z_][A-Za-z0-9_-]{0,31}$'`),
    check("customer_auth_challenges_purpose_check", sql`${table.purpose} = 'customer_sign_in'`),
    check("customer_auth_challenges_attempts_check", sql`${table.attemptCount} between 0 and 5`),
    check("customer_auth_challenges_expiry_after_creation", sql`${table.expiresAt} > ${table.createdAt}`),
    check("customer_auth_challenges_resend_after_creation", sql`${table.resendAfter} >= ${table.createdAt}`),
    check("customer_auth_challenges_terminal_state_check", sql`not (${table.consumedAt} is not null and ${table.supersededAt} is not null)`),
    index("customer_auth_challenges_email_created_idx").on(table.canonicalEmail, table.createdAt),
    index("customer_auth_challenges_flow_email_created_idx").on(table.flowIdHash, table.canonicalEmail, table.createdAt),
    index("customer_auth_challenges_expiry_idx").on(table.expiresAt),
    index("customer_auth_challenges_metadata_retention_idx").on(table.metadataDeleteAfter),
    uniqueIndex("customer_auth_challenges_outbox_uidx").on(table.deliveryOutboxId),
  ],
);

export const customerSessions = pgTable(
  "customer_sessions",
  {
    id: id(),
    identityId: uuid("identity_id").notNull().references(() => customerIdentities.id, { onDelete: "restrict" }),
    tokenHash: varchar("token_hash", { length: 64 }).notNull().unique(),
    csrfTokenHash: varchar("csrf_token_hash", { length: 64 }).notNull(),
    createdAt: createdAt(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
    idleExpiresAt: timestamp("idle_expires_at", { withTimezone: true }).notNull(),
    absoluteExpiresAt: timestamp("absolute_expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    metadataDeleteAfter: timestamp("metadata_delete_after", { withTimezone: true }).notNull(),
  },
  (table) => [
    check("customer_sessions_token_hash_format", sql`${table.tokenHash} ~ '^[0-9a-f]{64}$'`),
    check("customer_sessions_csrf_hash_format", sql`${table.csrfTokenHash} ~ '^[0-9a-f]{64}$'`),
    check("customer_sessions_idle_expiry_check", sql`${table.idleExpiresAt} <= ${table.absoluteExpiresAt}`),
    index("customer_sessions_identity_expiry_idx").on(table.identityId, table.absoluteExpiresAt),
    index("customer_sessions_metadata_retention_idx").on(table.metadataDeleteAfter),
  ],
);

export const customerOrderAccess = pgTable(
  "customer_order_access",
  {
    id: id(),
    identityId: uuid("identity_id").notNull().references(() => customerIdentities.id, { onDelete: "restrict" }),
    orderId: uuid("order_id").notNull().references(() => orders.id, { onDelete: "restrict" }),
    grantSource: varchar("grant_source", { length: 24 }).notNull(),
    grantedAt: timestamp("granted_at", { withTimezone: true }).notNull().default(sql`clock_timestamp()`),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    sourceGuestTokenId: uuid("source_guest_token_id"),
  },
  (table) => [
    check("customer_order_access_source_provenance_check", sql`(${table.grantSource} = 'verified_checkout' and ${table.sourceGuestTokenId} is null) or (${table.grantSource} = 'guest_claim' and ${table.sourceGuestTokenId} is not null)`),
    foreignKey({
      name: "customer_order_access_source_guest_token_order_fk",
      columns: [table.sourceGuestTokenId, table.orderId],
      foreignColumns: [guestOrderTokens.id, guestOrderTokens.orderId],
    }).onDelete("restrict"),
    uniqueIndex("customer_order_access_active_order_uq").on(table.orderId).where(sql`${table.revokedAt} is null`),
    index("customer_order_access_identity_active_idx").on(table.identityId, table.revokedAt, table.orderId),
    index("customer_order_access_order_idx").on(table.orderId),
  ],
);

export const customerAuthRateLimits = pgTable(
  "customer_auth_rate_limits",
  {
    scope: varchar("scope", { length: 40 }).notNull(),
    subjectKeyHash: varchar("subject_key_hash", { length: 64 }).notNull(),
    windowStartedAt: timestamp("window_started_at", { withTimezone: true }).notNull(),
    requestCount: integer("request_count").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.scope, table.subjectKeyHash, table.windowStartedAt], name: "customer_auth_rate_limits_pk" }),
    check("customer_auth_rate_limits_scope_check", sql`${table.scope} in ('challenge_email_15m', 'challenge_email_1d', 'challenge_ip_15m', 'verify_email_15m', 'verify_ip_15m', 'delivery_15m', 'delivery_1d', 'claim_ip_15m')`),
    check("customer_auth_rate_limits_hash_format", sql`${table.subjectKeyHash} ~ '^[0-9a-f]{64}$'`),
    check("customer_auth_rate_limits_count_positive", sql`${table.requestCount} > 0`),
    index("customer_auth_rate_limits_window_idx").on(table.windowStartedAt),
  ],
);

export const emailOutbox = pgTable(
  "email_outbox",
  {
    id: id(),
    idempotencyKey: varchar("idempotency_key", { length: 180 }).notNull().unique(),
    eventType: varchar("event_type", { length: 120 }).notNull(),
    recipient: varchar("recipient", { length: 320 }).notNull(),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
    status: varchar("status", { length: 20 }).notNull().default("pending"),
    attemptCount: integer("attempt_count").notNull().default(0),
    availableAt: timestamp("available_at", { withTimezone: true }).notNull().defaultNow(),
    claimedUntil: timestamp("claimed_until", { withTimezone: true }),
    deliveredAt: timestamp("delivered_at", { withTimezone: true }),
    providerMessageId: varchar("provider_message_id", { length: 200 }),
    deliveryStatus: varchar("delivery_status", { length: 24 }).notNull().default("queued"),
    senderEmail: varchar("sender_email", { length: 320 }),
    lastErrorCode: varchar("last_error_code", { length: 80 }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    check("email_outbox_status_check", sql`${table.status} in ('pending', 'processing', 'sent', 'failed', 'cancelled')`),
    check("email_outbox_attempt_count_nonnegative", sql`${table.attemptCount} >= 0`),
    index("email_outbox_pending_idx").on(table.availableAt, table.createdAt).where(sql`${table.status} in ('pending', 'processing')`),
    index("email_outbox_customer_auth_cleanup_idx").on(table.createdAt).where(sql`${table.eventType} = 'customer.auth.otp'`),
    index("email_outbox_provider_message_idx").on(table.providerMessageId).where(sql`${table.providerMessageId} is not null`),
    check("email_outbox_delivery_status_check", sql`${table.deliveryStatus} in ('queued', 'sent', 'delivered', 'bounced', 'complained', 'deferred')`),
  ],
);

export const emailDeliveryEvents = pgTable(
  "email_delivery_events",
  {
    id: id(),
    outboxId: uuid("outbox_id").notNull().references(() => emailOutbox.id, { onDelete: "restrict" }),
    provider: varchar("provider", { length: 80 }).notNull(),
    providerEventId: varchar("provider_event_id", { length: 200 }).notNull(),
    eventType: varchar("event_type", { length: 100 }).notNull(),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("email_delivery_events_provider_event_uq").on(table.provider, table.providerEventId),
    index("email_delivery_events_outbox_idx").on(table.outboxId, table.receivedAt),
  ],
);

export const auditEvents = pgTable(
  "audit_events",
  {
    id: id(),
    actorAdminId: smallint("actor_admin_id").references(() => adminUsers.id, { onDelete: "restrict" }),
    action: varchar("action", { length: 120 }).notNull(),
    entityType: varchar("entity_type", { length: 100 }).notNull(),
    entityId: varchar("entity_id", { length: 180 }),
    details: jsonb("details").$type<Record<string, unknown>>().notNull().default({}),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("audit_events_entity_idx").on(table.entityType, table.entityId, table.occurredAt), index("audit_events_actor_idx").on(table.actorAdminId, table.occurredAt)],
);

export const storeSettings = pgTable(
  "store_settings",
  {
    id: smallint("id").primaryKey().default(1),
    businessName: varchar("business_name", { length: 200 }).notNull(),
    supportEmail: varchar("support_email", { length: 320 }),
    supportPhone: varchar("support_phone", { length: 40 }),
    whatsappUrl: varchar("whatsapp_url", { length: 2048 }),
    businessAddress: text("support_address"),
    supportHours: text("support_hours"),
    lowStockThreshold: integer("low_stock_threshold").notNull().default(5),
    version: integer("version").notNull().default(1),
    createdAt: createdAt(),
    updatedBy: smallint("updated_by").references(() => adminUsers.id, { onDelete: "restrict" }),
    updatedAt: updatedAt(),
  },
  (table) => [
    check("store_settings_singleton_id", sql`${table.id} = 1`),
    check("store_settings_version_positive", sql`${table.version} > 0`),
    check("store_settings_low_stock_threshold_range", sql`${table.lowStockThreshold} between 0 and 100000`),
    check("store_settings_business_name_nonempty", sql`length(btrim(${table.businessName})) > 0`),
  ],
);

export const mcpOwnerSettings = pgTable("mcp_owner_settings", {
  id: smallint("id").primaryKey().default(1),
  accessEnabled: boolean("access_enabled").notNull().default(false),
  authorizationGeneration: integer("authorization_generation").notNull().default(1),
  writesEnabled: boolean("writes_enabled").notNull().default(false),
  writeGeneration: integer("write_generation").notNull().default(1),
  updatedAt: updatedAt(),
  updatedBy: smallint("updated_by").references(() => adminUsers.id, { onDelete: "restrict" }),
}, (table) => [check("mcp_owner_settings_singleton_id", sql`${table.id} = 1`), check("mcp_owner_settings_authorization_generation_positive", sql`${table.authorizationGeneration} > 0`), check("mcp_owner_settings_write_generation_positive", sql`${table.writeGeneration} > 0`)]);

export const mcpClients = pgTable("mcp_clients", {
  id: id(),
  clientId: text("client_id").notNull().unique(),
  clientName: varchar("client_name", { length: 160 }).notNull(),
  applicationType: varchar("application_type", { length: 16 }).notNull(),
  redirectUris: jsonb("redirect_uris").notNull(),
  createdAt: createdAt(),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
}, (table) => [
  check("mcp_clients_type_check", sql`${table.applicationType} in ('web', 'native')`),
  check("mcp_clients_redirect_array", sql`jsonb_typeof(${table.redirectUris}) = 'array'`),
]);

export const mcpGrants = pgTable("mcp_grants", {
  id: id(),
  clientRecordId: uuid("client_id").notNull().references(() => mcpClients.id, { onDelete: "restrict" }),
  providerGrantId: varchar("provider_grant_id", { length: 512 }).unique(),
  scopes: text("scopes").array().notNull(),
  version: integer("version").notNull().default(1),
  consentedAt: timestamp("consented_at", { withTimezone: true }).notNull(),
  lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
}, (table) => [
  check("mcp_grants_version_positive", sql`${table.version} > 0`),
  check("mcp_grants_scopes_nonempty", sql`cardinality(${table.scopes}) > 0`),
  uniqueIndex("mcp_grants_one_active_per_client").on(table.clientRecordId).where(sql`${table.revokedAt} is null`),
]);

export const mcpOauthRecords = pgTable("mcp_oauth_records", {
  model: varchar("model", { length: 64 }).notNull(),
  recordId: varchar("record_id", { length: 512 }).notNull(),
  payload: jsonb("payload").notNull(),
  grantId: varchar("grant_id", { length: 512 }),
  uid: varchar("uid", { length: 512 }),
  userCode: varchar("user_code", { length: 512 }),
  expiresAt: timestamp("expires_at", { withTimezone: true }),
  consumedAt: bigint("consumed_at", { mode: "bigint" }),
}, (table) => [
  primaryKey({ columns: [table.model, table.recordId], name: "mcp_oauth_records_pk" }),
  index("mcp_oauth_records_expiry_idx").on(table.expiresAt).where(sql`${table.expiresAt} is not null`),
  index("mcp_oauth_records_uid_idx").on(table.model, table.uid).where(sql`${table.uid} is not null`),
  index("mcp_oauth_records_grant_idx").on(table.grantId).where(sql`${table.grantId} is not null`),
]);

export const mcpActions = pgTable("mcp_actions", {
  id: id(),
  ownerAdminId: smallint("owner_admin_id").notNull().references(() => adminUsers.id, { onDelete: "restrict" }),
  integrationId: uuid("integration_id").notNull().references(() => mcpClients.id, { onDelete: "restrict" }),
  oauthClientId: text("oauth_client_id").notNull(),
  capability: varchar("capability", { length: 80 }).notNull(),
  schemaVersion: integer("schema_version").notNull().default(1),
  normalizedArguments: jsonb("normalized_arguments").$type<Record<string, unknown>>(),
  requestDigest: varchar("request_digest", { length: 64 }).notNull(),
  idempotencyKey: varchar("idempotency_key", { length: 128 }).notNull(),
  operationTarget: varchar("operation_target", { length: 240 }).notNull(),
  expectedState: jsonb("expected_state").$type<Record<string, unknown>>().notNull(),
  requiredScopes: text("required_scopes").array().notNull(),
  grantVersion: integer("grant_version").notNull(),
  ownerAccessGeneration: integer("owner_access_generation").notNull(),
  writeGateGeneration: integer("write_gate_generation").notNull(),
  risk: varchar("risk", { length: 16 }).notNull(),
  status: varchar("status", { length: 16 }).notNull(),
  authorizationBasis: varchar("authorization_basis", { length: 32 }).notNull().default("owner_verified"),
  approvalOwnerAdminId: smallint("approval_owner_admin_id").references(() => adminUsers.id, { onDelete: "restrict" }),
  approvedAt: timestamp("approved_at", { withTimezone: true }),
  verificationEvidence: jsonb("verification_evidence").$type<Record<string, unknown>>(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  executionStartedAt: timestamp("execution_started_at", { withTimezone: true }),
  executionFinishedAt: timestamp("execution_finished_at", { withTimezone: true }),
  outcome: varchar("outcome", { length: 16 }),
  safeResult: jsonb("safe_result").$type<Record<string, unknown>>(),
  safeFailureCode: varchar("safe_failure_code", { length: 80 }),
  providerIntentReference: varchar("provider_intent_reference", { length: 200 }),
  auditCorrelationId: uuid("audit_correlation_id").notNull().defaultRandom(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (table) => [
  uniqueIndex("mcp_actions_idempotency_uq").on(table.ownerAdminId, table.integrationId, table.capability, table.idempotencyKey),
  index("mcp_actions_owner_status_created_idx").on(table.ownerAdminId, table.status, table.createdAt),
  index("mcp_actions_integration_created_idx").on(table.integrationId, table.createdAt),
  check("mcp_actions_schema_version_positive", sql`${table.schemaVersion} > 0`),
  check("mcp_actions_request_digest_format", sql`${table.requestDigest} ~ '^[0-9a-f]{64}$'`),
  check("mcp_actions_grant_version_positive", sql`${table.grantVersion} > 0`),
  check("mcp_actions_owner_access_generation_positive", sql`${table.ownerAccessGeneration} > 0`),
  check("mcp_actions_write_gate_generation_positive", sql`${table.writeGateGeneration} > 0`),
  check("mcp_actions_risk_check", sql`${table.risk} in ('routine', 'sensitive', 'high-impact')`),
  check("mcp_actions_status_check", sql`${table.status} in ('pending', 'approved', 'rejected', 'expired', 'executing', 'committed', 'stale', 'failed', 'uncertain', 'revoked')`),
  check("mcp_actions_authorization_basis_check", sql`${table.authorizationBasis} in ('integration_scope', 'integration_delegated', 'owner_verified')`),
  check("mcp_actions_outcome_check", sql`${table.outcome} is null or ${table.outcome} in ('committed', 'failed', 'uncertain')`),
  check("mcp_actions_scopes_nonempty", sql`cardinality(${table.requiredScopes}) > 0`),
  check("mcp_actions_argument_retention_state", sql`${table.normalizedArguments} is not null or ${table.status} in ('committed', 'rejected', 'expired', 'stale', 'failed', 'uncertain', 'revoked')`),
]);

export const mcpActionEvents = pgTable("mcp_action_events", {
  id: id(),
  actionId: uuid("action_id").notNull().references(() => mcpActions.id, { onDelete: "restrict" }),
  actorType: varchar("actor_type", { length: 16 }).notNull(),
  ownerAdminId: smallint("owner_admin_id").references(() => adminUsers.id, { onDelete: "restrict" }),
  integrationId: uuid("integration_id").references(() => mcpClients.id, { onDelete: "restrict" }),
  oauthClientId: text("oauth_client_id"),
  capability: varchar("capability", { length: 80 }).notNull(),
  event: varchar("event", { length: 24 }).notNull(),
  outcome: varchar("outcome", { length: 16 }).notNull(),
  details: jsonb("details").$type<Record<string, unknown>>().notNull().default({}),
  occurredAt: createdAt(),
}, (table) => [
  check("mcp_action_events_actor_check", sql`${table.actorType} in ('owner', 'integration', 'system')`),
  check("mcp_action_events_outcome_check", sql`${table.outcome} in ('succeeded', 'denied', 'failed', 'uncertain')`),
  index("mcp_action_events_action_time_idx").on(table.actionId, table.occurredAt),
  index("mcp_action_events_recent_idx").on(table.occurredAt),
]);

export const mcpAuditEvents = pgTable("mcp_audit_events", {
  id: id(),
  clientRecordId: uuid("client_record_id").references(() => mcpClients.id, { onDelete: "set null" }),
  action: varchar("action", { length: 64 }).notNull(),
  outcome: varchar("outcome", { length: 24 }).notNull(),
  details: jsonb("details").notNull().default({}),
  occurredAt: createdAt(),
}, (table) => [
  check("mcp_audit_outcome_check", sql`${table.outcome} in ('succeeded', 'denied', 'failed')`),
  index("mcp_audit_events_recent_idx").on(table.occurredAt),
]);

export const schema = {
  activePolicy,
  customerAuthChallenges,
  customerAuthRateLimits,
  customerIdentities,
  customerOrderAccess,
  customerSessions,
  adminSessions,
  adminUsers,
  auditEvents,
  checkoutAttempts,
  checkoutRateLimits,
  customers,
  deliveryPaymentEvents,
  deliveryQuotes,
  emailDeliveryEvents,
  emailOutbox,
  guestOrderTokens,
  mcpAuditEvents,
  mcpActions,
  mcpActionEvents,
  mcpClients,
  mcpGrants,
  mcpOauthRecords,
  mcpOwnerSettings,
  orderItems,
  orders,
  paymentAttempts,
  paymentInitiationTokens,
  paymentEvents,
  policyDrafts,
  policyVersions,
  productCategories,
  productMedia,
  productMediaOrphans,
  productVariants,
  products,
  providerWebhookEvents,
  refundAttempts,
  refundEvents,
  refundRequests,
  stockReservations,
  storeSettings,
  variantStock,
};
