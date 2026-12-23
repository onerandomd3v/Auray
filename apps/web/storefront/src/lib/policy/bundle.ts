import type { Policy } from "../api/types";

export const POLICY_DOCUMENTS = [
  { slug: "terms-and-conditions", title: "Terms and Conditions", description: "How orders, payments and use of the Auray store work." },
  { slug: "returns-and-refund", title: "Returns and Refund Policy", description: "Returns, exchanges, cancellations and refunds." },
  { slug: "shipping-and-delivery", title: "Shipping and Delivery Policy", description: "Delivery destinations, estimates and arrangements." },
  { slug: "privacy", title: "Privacy Policy", description: "How Auray handles personal information." },
  { slug: "cookies", title: "Cookie Policy", description: "How the store uses cookies and browser storage." },
] as const;

export type PolicyDocumentSlug = typeof POLICY_DOCUMENTS[number]["slug"];
export type PolicyDocument = Readonly<{ slug: PolicyDocumentSlug; content: string }>;
export type PolicyBundle = Readonly<{ format: "auray-policy-bundle/v1"; documents: readonly PolicyDocument[] }>;

export function isDisplayablePolicy(value: unknown): value is Policy {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const policy = value as Record<string, unknown>;
  return typeof policy.versionId === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(policy.versionId) &&
    Number.isSafeInteger(policy.version) && (policy.version as number) > 0 &&
    typeof policy.publishedAt === "string" && Number.isFinite(Date.parse(policy.publishedAt)) &&
    typeof policy.content === "string" && parsePolicyBundle(policy.content) !== null;
}

export function parsePolicyBundle(content: string): PolicyBundle | null {
  let value: unknown;
  try { value = JSON.parse(content); } catch { return null; }
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const bundle = value as Record<string, unknown>;
  if (bundle.format !== "auray-policy-bundle/v1" || !Array.isArray(bundle.documents) || bundle.documents.length !== POLICY_DOCUMENTS.length) return null;
  const allowed = new Set<string>(POLICY_DOCUMENTS.map(({ slug }) => slug));
  const seen = new Set<string>();
  const documents: PolicyDocument[] = [];
  for (const candidate of bundle.documents) {
    if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) return null;
    const document = candidate as Record<string, unknown>;
    if (typeof document.slug !== "string" || !allowed.has(document.slug) || seen.has(document.slug) ||
      typeof document.content !== "string" || !document.content.trim()) return null;
    seen.add(document.slug);
    documents.push({ slug: document.slug as PolicyDocumentSlug, content: document.content });
  }
  return seen.size === POLICY_DOCUMENTS.length ? { format: "auray-policy-bundle/v1", documents } : null;
}

export function documentForSlug(bundle: PolicyBundle, slug: string): PolicyDocument | null {
  return bundle.documents.find((document) => document.slug === slug) ?? null;
}
