import { createHash } from "node:crypto";
import { ForbiddenException } from "@nestjs/common";
import type { PoolClient } from "pg";
import { z } from "zod";
import type { Database } from "../database/database.module.js";
import type { McpScope } from "./mcp-scopes.js";

const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i).transform((value) => value.toLowerCase());
const text = (max: number) => z.string().trim().min(1).max(max).refine((value) => !/\p{Cc}/u.test(value));
const nullableText = (max: number) => text(max).nullable();
const slug = (max: number) => z.string().regex(new RegExp(`^[a-z0-9]+(?:-[a-z0-9]+)*$`)).max(max);
const kobo = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const positiveKobo = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
const stock = z.number().int().min(0).max(2_147_483_647);
const revision = z.number().int().min(1).max(2_147_483_647);
const orderReference = z.string().regex(/^[A-Za-z0-9-]{1,40}$/);
const expectedOrderVersion = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/);
const reason = text(500);
const expectedQuote = z.object({ id: uuid, status: z.enum(["quoted", "accepted", "declined", "superseded"]) }).strict().nullable();
const expectedPaymentEvent = z.object({ id: uuid, status: z.enum(["unpaid", "paid", "waived", "refunded"]) }).strict().nullable();

export const MCP_WRITE_SCHEMAS = {
  create_product_draft: z.object({ categoryId: uuid, slug: slug(180), name: text(240), description: nullableText(20_000).optional() }).strict(),
  update_product_content: z.object({ id: uuid, expectedRevision: revision, patch: z.object({ categoryId: uuid.optional(), slug: slug(180).optional(), name: text(240).optional(), description: nullableText(20_000).optional() }).strict().refine((value) => Object.keys(value).length > 0) }).strict(),
  set_product_status: z.object({ id: uuid, expectedRevision: revision, expectedStatus: z.enum(["draft", "published", "archived"]), status: z.enum(["draft", "published", "archived"]) }).strict(),
  create_category: z.object({ name: text(160), slug: slug(160), description: nullableText(20_000).optional(), parentId: uuid.nullable().optional(), sortOrder: z.number().int().min(-2_147_483_648).max(2_147_483_647).optional(), isActive: z.boolean().optional() }).strict(),
  update_category: z.object({ id: uuid, expectedRevision: revision, patch: z.object({ name: text(160).optional(), slug: slug(160).optional(), description: nullableText(20_000).optional(), parentId: uuid.nullable().optional(), sortOrder: z.number().int().min(-2_147_483_648).max(2_147_483_647).optional(), isActive: z.boolean().optional() }).strict().refine((value) => Object.keys(value).length > 0) }).strict(),
  create_variant: z.object({ productId: uuid, expectedProductRevision: revision, sku: text(100), size: text(80), color: text(100), colorCode: nullableText(16).optional(), priceKobo: kobo }).strict(),
  update_variant_details: z.object({ id: uuid, expectedRevision: revision, patch: z.object({ sku: text(100).optional(), size: text(80).optional(), color: text(100).optional(), colorCode: nullableText(16).optional(), priceKobo: kobo.optional(), isActive: z.boolean().optional() }).strict().refine((value) => Object.keys(value).length > 0) }).strict(),
  adjust_variant_stock: z.object({ id: uuid, expectedStockRevision: revision, onHand: stock, reason }).strict(),
  transition_fulfilment: z.object({ orderReference, expectedVersion: expectedOrderVersion, status: z.enum(["processing", "dispatched", "delivered", "returned"]) }).strict(),
  create_delivery_quote: z.object({ orderReference, expectedVersion: expectedOrderVersion, expectedCurrentQuote: expectedQuote, expectedCurrentPayment: expectedPaymentEvent, amountKobo: positiveKobo, notes: z.string().max(1000).nullable().optional() }).strict(),
  update_delivery_quote_status: z.object({ orderReference, quoteId: uuid, expectedVersion: expectedOrderVersion, expectedCurrentQuote: expectedQuote, expectedCurrentPayment: expectedPaymentEvent, expectedStatus: z.enum(["quoted", "accepted", "declined", "superseded"]), status: z.enum(["accepted", "declined", "superseded"]) }).strict(),
  record_delivery_payment: z.object({ orderReference, expectedVersion: expectedOrderVersion, expectedCurrentQuote: expectedQuote, expectedCurrentPayment: expectedPaymentEvent, quoteId: uuid.nullable().optional(), status: z.enum(["unpaid", "paid", "waived", "refunded"]), notes: z.string().max(1000).nullable().optional() }).strict(),
  correct_order_customer_association: z.object({ orderReference, expectedCustomerId: uuid.nullable(), targetCustomerId: uuid.optional(), createSeparateProfile: z.boolean().optional(), reasonCode: z.enum(["INCORRECT_ASSOCIATION", "SHARED_CONTACT", "CUSTOMER_REQUEST", "OPERATOR_REVIEW"]) }).strict().refine((value) => (value.createSeparateProfile === true) !== (value.targetCustomerId !== undefined)),
  initiate_refund: z.object({ paymentAttemptId: uuid, amountKobo: z.string().regex(/^[1-9]\d{0,11}$/), idempotencyKey: z.string().regex(/^[A-Za-z0-9_-]{16,128}$/), reason }).strict(),
  update_business_settings: z.object({ expectedVersion: revision.nullable(), businessName: text(200), supportEmail: nullableText(320), supportPhone: nullableText(16), whatsappUrl: nullableText(2048), businessAddress: nullableText(500), lowStockThreshold: z.number().int().min(0).max(100_000) }).strict(),
} as const;

export type McpWriteCapability = keyof typeof MCP_WRITE_SCHEMAS;
export type McpWriteRisk = "routine" | "sensitive" | "high-impact";
export type McpWriteCapabilityDefinition = Readonly<{
  requiredScopes: readonly McpScope[];
  risk: McpWriteRisk;
  expectedState: "none" | "domain-version" | "order-version-and-delivery-state" | "customer-association" | "refund-eligibility";
  externallyExecutable: false;
}>;

export const MCP_WRITE_CAPABILITIES: Readonly<Record<McpWriteCapability, McpWriteCapabilityDefinition>> = {
  create_product_draft: { requiredScopes: ["catalogue:write"], risk: "routine", expectedState: "none", externallyExecutable: false },
  update_product_content: { requiredScopes: ["catalogue:write"], risk: "sensitive", expectedState: "domain-version", externallyExecutable: false },
  set_product_status: { requiredScopes: ["catalogue:write"], risk: "sensitive", expectedState: "domain-version", externallyExecutable: false },
  create_category: { requiredScopes: ["catalogue:write"], risk: "routine", expectedState: "none", externallyExecutable: false },
  update_category: { requiredScopes: ["catalogue:write"], risk: "sensitive", expectedState: "domain-version", externallyExecutable: false },
  create_variant: { requiredScopes: ["catalogue:write"], risk: "sensitive", expectedState: "domain-version", externallyExecutable: false },
  update_variant_details: { requiredScopes: ["catalogue:write"], risk: "sensitive", expectedState: "domain-version", externallyExecutable: false },
  adjust_variant_stock: { requiredScopes: ["inventory:adjust", "inventory:read"], risk: "sensitive", expectedState: "domain-version", externallyExecutable: false },
  transition_fulfilment: { requiredScopes: ["fulfilment:write"], risk: "sensitive", expectedState: "order-version-and-delivery-state", externallyExecutable: false },
  create_delivery_quote: { requiredScopes: ["delivery:write"], risk: "sensitive", expectedState: "order-version-and-delivery-state", externallyExecutable: false },
  update_delivery_quote_status: { requiredScopes: ["delivery:write"], risk: "sensitive", expectedState: "order-version-and-delivery-state", externallyExecutable: false },
  record_delivery_payment: { requiredScopes: ["delivery:write"], risk: "sensitive", expectedState: "order-version-and-delivery-state", externallyExecutable: false },
  correct_order_customer_association: { requiredScopes: ["customers:correct"], risk: "sensitive", expectedState: "customer-association", externallyExecutable: false },
  initiate_refund: { requiredScopes: ["refunds:initiate"], risk: "high-impact", expectedState: "refund-eligibility", externallyExecutable: false },
  update_business_settings: { requiredScopes: ["settings:write"], risk: "sensitive", expectedState: "domain-version", externallyExecutable: false },
};

export type McpWriteActor = Readonly<{
  kind: "mcp-integration";
  integrationId: string;
  clientId: string;
  requestId: string;
  scopes: readonly McpScope[];
  operationIdentity?: string;
  /** Approval metadata loaded from the persisted action, never from tool input. */
  trustedOwnerApproval?: McpTrustedOwnerApprovalEvidence;
  /** Internal-only callback invoked after the domain mutation with its actual saved result, before commit. */
  transactionHook?: (transaction: McpWriteTransaction, committedResult?: unknown) => Promise<void>;
  /** Internal-only authorization/action lock callback invoked at transaction entry, before domain locks and effects. */
  transactionEntryHook?: (transaction: McpWriteTransaction) => Promise<void>;
  /** Internal-only projection for values persisted as an action result. */
  transactionResultProjector?: (committedResult: unknown) => unknown;
}>;

export type McpWriteTransaction =
  | Readonly<{ kind: "drizzle"; handle: Pick<Database, "execute"> }>
  | Readonly<{ kind: "postgres"; handle: PoolClient }>;

/** Trusted approval facts supplied by COD-494, never accepted from MCP tool arguments. */
export type McpTrustedOwnerApprovalEvidence = Readonly<{
  approvalId: string;
  actionId: string;
  ownerAdminId: number;
  approvedAt: string;
  verifiedAt: string;
  operationIdentity: string;
}>;

export type McpCustomerCorrectionExecutionContract = Readonly<{
  capability: "correct_order_customer_association";
  input: z.infer<(typeof MCP_WRITE_SCHEMAS)["correct_order_customer_association"]>;
  actor: McpWriteActor;
  trustedOwnerApproval: McpTrustedOwnerApprovalEvidence;
}>;

export type McpRefundExecutionContract = Readonly<{
  capability: "initiate_refund";
  input: z.infer<(typeof MCP_WRITE_SCHEMAS)["initiate_refund"]>;
  actor: McpWriteActor;
  trustedOwnerApproval: McpTrustedOwnerApprovalEvidence;
}>;

export async function runMcpWriteTransactionEntryHook(actor: McpWriteActor | undefined, transaction: McpWriteTransaction): Promise<void> {
  await actor?.transactionEntryHook?.(transaction);
}

export async function runMcpWriteTransactionHook(actor: McpWriteActor | undefined, transaction: McpWriteTransaction, committedResult?: unknown): Promise<void> {
  const projected = actor?.transactionResultProjector && committedResult !== undefined
    ? actor.transactionResultProjector(committedResult)
    : committedResult;
  await actor?.transactionHook?.(transaction, projected);
}

export function parseMcpWriteInput<TCapability extends McpWriteCapability>(capability: TCapability, input: unknown): z.infer<(typeof MCP_WRITE_SCHEMAS)[TCapability]> {
  return MCP_WRITE_SCHEMAS[capability].parse(input) as z.infer<(typeof MCP_WRITE_SCHEMAS)[TCapability]>;
}

export function assertMcpWriteScopes(actor: McpWriteActor, capability: McpWriteCapability): void {
  const missing = MCP_WRITE_CAPABILITIES[capability].requiredScopes.some((scope) => !actor.scopes.includes(scope));
  if (actor.kind !== "mcp-integration" || !actor.integrationId || !actor.clientId || !actor.requestId || missing) throw new ForbiddenException({ code: "MCP_WRITE_NOT_AUTHORIZED" });
}

export function mcpWriteOperationIdentity(capability: McpWriteCapability, input: unknown): string {
  const normalized = parseMcpWriteInput(capability, input);
  return createHash("sha256").update(canonicalJson({ version: 1, capability, input: normalized })).digest("hex");
}

/** Canonical JSON for normalized, strict-schema arguments. Arrays preserve order and object keys are sorted recursively. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>).sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0);
  return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`).join(",")}}`;
}
