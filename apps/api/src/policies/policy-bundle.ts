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

const documentSlugs = new Set<string>(POLICY_DOCUMENTS.map(({ slug }) => slug));

/** The single, canonical snapshot shape stored in policy_versions.content. */
export function serializePolicyBundle(documents: readonly PolicyDocument[]): string {
  return JSON.stringify({ format: "auray-policy-bundle/v1", documents });
}

/** Returns null for legacy single-document content or malformed/incomplete draft content. */
export function parsePolicyBundle(content: string): PolicyBundle | null {
  let value: unknown;
  try { value = JSON.parse(content); } catch { return null; }
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const bundle = value as Record<string, unknown>;
  if (bundle.format !== "auray-policy-bundle/v1" || !Array.isArray(bundle.documents) || bundle.documents.length !== POLICY_DOCUMENTS.length) return null;
  const seen = new Set<string>();
  const documents: PolicyDocument[] = [];
  for (const candidate of bundle.documents) {
    if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) return null;
    const document = candidate as Record<string, unknown>;
    if (typeof document.slug !== "string" || !documentSlugs.has(document.slug) || seen.has(document.slug) ||
      typeof document.content !== "string" || !document.content.trim() || document.content.includes("\0")) return null;
    seen.add(document.slug);
    documents.push({ slug: document.slug as PolicyDocumentSlug, content: document.content });
  }
  if (seen.size !== POLICY_DOCUMENTS.length) return null;
  return { format: "auray-policy-bundle/v1", documents };
}

export function validatePolicyBundle(content: string): boolean {
  return parsePolicyBundle(content) !== null;
}
