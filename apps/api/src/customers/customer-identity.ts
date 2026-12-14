import { normalizePhoneNumber } from "@auray/phone-number";
import { UNICODE_CASEFOLD } from "./unicode-casefold.js";

export const CUSTOMER_NORMALIZER_VERSION = 1;
export const CUSTOMER_LOCK_NAMESPACE = "auray:customer-identity:v1:";

export interface CustomerIdentityInput {
  name: string;
  email: string;
  phone: string;
  phoneRegion?: string;
}

export interface NormalizedCustomerIdentity {
  name: string | null;
  email: string | null;
  phone: string | null;
  version: number;
}

export interface CustomerQueryResult<T = Record<string, unknown>> { rows: T[] }
export type CustomerQuery = (statement: string, values?: unknown[]) => Promise<CustomerQueryResult>;

export async function lockCustomerIdentityContacts(query: CustomerQuery, identities: NormalizedCustomerIdentity[]): Promise<void> {
  const lockKeys = identities.flatMap((identity) => [
    ...(identity.email ? [`${CUSTOMER_LOCK_NAMESPACE}email:${identity.email}`] : []),
    ...(identity.phone ? [`${CUSTOMER_LOCK_NAMESPACE}phone:${identity.phone}`] : []),
  ]);
  if (!lockKeys.length) return;
  await query(
    `select pg_advisory_xact_lock(lock_key) from (
       select distinct hashtextextended(contact_key,395398) as lock_key
         from unnest($1::text[]) as contact_keys(contact_key)
     ) ordered_locks order by lock_key`,
    [lockKeys],
  );
}

/** Version 1 uses NFKC, Unicode whitespace collapse, case folding, and the shared phone parser. */
export function normalizeCustomerIdentity(input: CustomerIdentityInput): NormalizedCustomerIdentity {
  return {
    name: normalizeCaseFold(input.name.normalize("NFKC").trim().replace(/\s+/gu, " ")),
    email: caseFold(input.email.trim()),
    phone: normalizePhoneNumber(input.phone, input.phoneRegion),
    version: CUSTOMER_NORMALIZER_VERSION,
  };
}

function normalizeCaseFold(value: string): string | null {
  return value ? caseFold(value) : null;
}

function caseFold(value: string): string | null {
  if (!value) return null;
  return Array.from(value, (character) => UNICODE_CASEFOLD[character] ?? character).join("");
}

export type CustomerMatchReason = "exact_single_match" | "no_match" | "contact_conflict" | "multiple_candidates" | "non_matchable";
export interface CustomerMatchDecision {
  customerId: string | null;
  reason: CustomerMatchReason;
  identity: NormalizedCustomerIdentity;
  candidateCount: number;
}

/** Shared checkout/backfill matcher. Caller must be inside its order transaction. */
export async function lockAndMatchCustomer(query: CustomerQuery, input: CustomerIdentityInput): Promise<CustomerMatchDecision> {
  const identity = normalizeCustomerIdentity(input);
  // Partial profiles still participate in candidate matching through either available contact.
  // Serialize their creation before deciding that the identity cannot be exactly matched.
  await lockCustomerIdentityContacts(query, [identity]);
  if (!identity.name || !identity.email || !identity.phone) {
    return { customerId: null, reason: "non_matchable", identity, candidateCount: 0 };
  }

  const result = await query(
    `select id, normalized_name as "normalizedName", normalized_email as "normalizedEmail", normalized_phone as "normalizedPhone", normalizer_version as "normalizerVersion"
       from customers where normalized_email=$1 or normalized_phone=$2`,
    [identity.email, identity.phone],
  );
  const candidates = result.rows as Array<{id:string; normalizedName:string|null; normalizedEmail:string|null; normalizedPhone:string|null; normalizerVersion:number}>;
  const exact = candidates.filter((candidate) => candidate.normalizerVersion === identity.version && candidate.normalizedName === identity.name && candidate.normalizedEmail === identity.email && candidate.normalizedPhone === identity.phone);
  if (candidates.length === 0) return { customerId: null, reason: "no_match", identity, candidateCount: 0 };
  if (candidates.length === 1 && exact.length === 1) return { customerId: exact[0]!.id, reason: "exact_single_match", identity, candidateCount: 1 };
  return { customerId: null, reason: exact.length > 1 ? "multiple_candidates" : "contact_conflict", identity, candidateCount: candidates.length };
}

export async function createCustomerForOrder(
  query: CustomerQuery,
  order: { id: string; name: string; email: string; phone: string; whatsapp: string | null },
  identity: NormalizedCustomerIdentity,
  sourceOrderId: string | null = order.id,
): Promise<string> {
  const result = await query(
    `insert into customers (display_name,email,phone,whatsapp_number,normalized_name,normalized_email,normalized_phone,normalizer_version,source_order_id)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id`,
    [order.name, order.email, order.phone, order.whatsapp, identity.name, identity.email, identity.phone, identity.version, sourceOrderId],
  );
  const row = result.rows[0] as { id?: string } | undefined;
  if (!row?.id) throw new Error("CUSTOMER_CREATE_FAILED");
  return row.id;
}
